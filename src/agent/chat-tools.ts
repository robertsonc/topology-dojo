/**
 * The tools an in-app assistant turn may use, over the same handlers and
 * argument checks remote MCP clients get (`createTools`, `parseToolArgs`).
 *
 * What differs from MCP, and why:
 * - Only the names in `CHAT_TOOLS` can be called. Nothing here shares,
 *   deletes, reads live devices, touches a private draft or leaves the
 *   workspace.
 * - The workspace is pinned. The model is not asked for a workspace id, and a
 *   call that names another one is refused.
 * - Writes are staged in the turn's working copy (`TurnWorkspace`), so the
 *   descriptions say that. The MCP ones talk about leases and proposals, which
 *   would have the model tell people to go and accept something.
 * - A result is cut to a size: every step sends the whole conversation again.
 */
import { z } from 'zod';
import { createTools, type ToolDef, type ToolDeps } from '../mcp/tools.js';
import { parseToolArgs } from '../mcp/register.js';
import { TopologyStore } from '../mcp/store.js';
import type { ElementPageResult } from '../workspace/model.js';
import { elementPage, pageSummary } from '../workspace/views.js';
import type { WorkspaceOperationInput } from '../workspace/upsert.js';
import type { TurnActivity } from './model.js';
import type { StagedWrite, TurnWorkspace } from './turn-workspace.js';

/** Most characters of one tool result the model is given (~6k tokens). */
export const MAX_RESULT_CHARS = 20_000;

/** The tool that stages changes. */
export const WRITE_TOOL = 'apply_workspace_changes';

/**
 * Tool name → what the model is told it does. The order is part of the prompt
 * and is kept stable so a provider can reuse the prefix.
 */
export const CHAT_TOOLS: Readonly<Record<string, string>> = {
  get_workspace_manifest:
    'Current state of the open diagram: title, revision, and each page with its id, name and element counts.',
  get_workspace_elements:
    'Read elements of one page, with their ids and fields. Narrow with elementIds or kinds; continue with cursor when nextCursor is set.',
  get_workspace_document:
    'Compact overview (summary: true), or everything on one page (pageIndex). Prefer get_workspace_elements.',
  get_workspace_changes: 'What was changed after a revision, newest last.',
  [WRITE_TOOL]:
    'Change the diagram. Pass an operations list; related changes belong in one call, at most 12 operations per call. The changes are staged and applied together when you finish your answer. Refused calls change nothing.',
  describe_workspace_operations:
    'The full reference for operation types. Only needed for one the instructions do not cover.',
  describe_capabilities:
    'Look up node and link types and their fields: query for a word ("loadbalancer"), or types for exact names.',
  validate_topology:
    'Check the diagram, staged changes included, for broken references, unknown types and layout problems.',
  inspect_render:
    'Check how one page looks when drawn, staged changes included: overlaps, clipped text, links through nodes.',
  list_checkpoints: 'Saved versions of this diagram.',
};

/** Arguments the turn fills in itself; the model never sees them. */
const PINNED = ['workspaceId', 'topologyId', 'baseRevision', 'operationId'];
const HIDDEN = new Set([...PINNED, 'supersede']);

/** A function tool in the shape Workers AI takes. */
export interface ModelTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/** The slice of the workspace service a turn reads through. */
export type TurnReads = Pick<
  NonNullable<ToolDeps['workspace']>,
  'manifest' | 'changes' | 'listCheckpoints'
>;

export interface ChatToolboxOptions {
  turn: TurnWorkspace;
  reads: TurnReads;
  renderDocument: ToolDeps['renderDocument'];
  catalog?: ToolDeps['catalog'];
  /** Count one write against the owner's quota; throws when it is used up. */
  consumeWrite: () => Promise<void>;
  /** Metadata-only record of the call (the admin activity trail). */
  onSettled?: (toolName: string, outcome: 'success' | 'error') => void;
}

export interface ToolOutcome {
  ok: boolean;
  /** The text the model reads. */
  content: string;
  activity: TurnActivity;
  staged?: StagedWrite;
}

const notOffered = (): never => {
  throw new Error('not available to the assistant');
};

/** The MCP workspace interface, answered from the turn's working copy. */
function turnWorkspaceDeps(
  turn: TurnWorkspace,
  reads: TurnReads,
  onStaged: (staged: StagedWrite) => void,
): NonNullable<ToolDeps['workspace']> {
  const pinned = (id: string): void => {
    if (id !== turn.id) throw new Error(otherWorkspace(id));
  };
  return {
    createEmpty: notOffered,
    list: notOffered,
    propose: notOffered,
    createCheckpoint: notOffered,
    manifest: async (id) => {
      pinned(id);
      return {
        ...(await reads.manifest(id)),
        title: turn.document.title,
        revision: turn.revision,
        pages: turn.document.pages.map(pageSummary),
      };
    },
    snapshot: async (id) => {
      pinned(id);
      return { id, revision: turn.revision, document: turn.document };
    },
    changes: (id, since, limit, detail) => {
      pinned(id);
      return reads.changes(id, since, limit, detail);
    },
    listCheckpoints: (id) => {
      pinned(id);
      return reads.listCheckpoints(id);
    },
    elements: async (
      id,
      pageId,
      ids,
      kinds,
      cursor,
      limit,
      sourcedOnly,
    ): Promise<ElementPageResult> => {
      pinned(id);
      const page = turn.document.pages.find((p) => p.id === pageId);
      if (!page)
        throw new Error(
          `unknown page "${pageId}"; the pages are ${turn.document.pages
            .map((p) => `"${p.id}"`)
            .join(', ')}`,
        );
      return elementPage(turn, page, {
        ids,
        kinds,
        cursor,
        limit,
        sourcedOnly,
      });
    },
    applyAgent: async (id, request) => {
      pinned(id);
      const staged = turn.stage(
        request.operations as WorkspaceOperationInput[],
      );
      onStaged(staged);
      return {
        ok: true,
        revision: turn.revision,
        rebased: false,
        summary: {
          count: staged.added,
          byType: {},
          affectedPageIds: [],
          affectedElementIds: [],
          descriptions: [],
        },
      };
    },
  };
}

function otherWorkspace(id: string): string {
  return `"${id}" is not the open diagram; the assistant only works on the open one`;
}

function plural(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? '' : 's'}`;
}

export class ChatToolbox {
  /** The tool list for the model, in `CHAT_TOOLS` order. */
  readonly modelTools: ModelTool[];
  private readonly tools: Map<string, ToolDef>;
  private readonly store = new TopologyStore();
  private lastStaged: StagedWrite | undefined;

  constructor(private readonly options: ChatToolboxOptions) {
    const all = new Map(
      createTools(this.store, {
        renderDocument: options.renderDocument,
        ...(options.catalog ? { catalog: options.catalog } : {}),
        workspace: turnWorkspaceDeps(
          options.turn,
          options.reads,
          (staged) => (this.lastStaged = staged),
        ),
      }).map((tool) => [tool.name, tool]),
    );
    this.tools = new Map(
      Object.keys(CHAT_TOOLS).map((name) => {
        const tool = all.get(name);
        if (!tool) throw new Error(`assistant tool "${name}" does not exist`);
        return [name, tool];
      }),
    );
    this.modelTools = [...this.tools.values()].map(modelTool);
  }

  /** Run one call the model made. Never throws: a refusal is a result. */
  async call(name: string, rawArguments: string): Promise<ToolOutcome> {
    const tool = this.tools.get(name);
    let outcome: ToolOutcome;
    try {
      if (!tool)
        throw new Error(
          `there is no tool "${name}"; use one of ${[...this.tools.keys()].join(', ')}`,
        );
      outcome = await this.run(tool, this.readArguments(tool, rawArguments));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      outcome = {
        ok: false,
        content: JSON.stringify({ error: clip(detail, 1_200) }),
        activity: {
          label: failedLabel(tool ? name : ''),
          ok: false,
          detail: clip(detail, 300),
        },
      };
    }
    // Only names that exist go into the trail: the model can make one up.
    if (tool) this.options.onSettled?.(name, outcome.ok ? 'success' : 'error');
    return outcome;
  }

  private readArguments(tool: ToolDef, raw: string): Record<string, unknown> {
    let parsed: unknown;
    try {
      parsed = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      throw new Error(
        'the arguments were not complete JSON (long calls are cut off); send fewer operations per call',
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('the arguments must be a JSON object');
    const args = { ...(parsed as Record<string, unknown>) };
    const { turn } = this.options;
    for (const key of ['workspaceId', 'topologyId'])
      if (args[key] !== undefined && args[key] !== turn.id)
        throw new Error(otherWorkspace(String(args[key])));
    const values: Record<string, unknown> = {
      workspaceId: turn.id,
      topologyId: turn.id,
      baseRevision: turn.baseRevision,
      operationId: 'staged',
    };
    for (const key of HIDDEN) delete args[key];
    for (const key of PINNED)
      if (key in tool.inputShape) args[key] = values[key];
    if (
      tool.name === 'get_workspace_document' &&
      args.summary !== true &&
      args.pageIndex === undefined
    )
      throw new Error('pass summary: true, or pageIndex for one page');
    return parseToolArgs(tool, args);
  }

  private async run(
    tool: ToolDef,
    args: Record<string, unknown>,
  ): Promise<ToolOutcome> {
    const { turn, consumeWrite } = this.options;
    if (tool.name === WRITE_TOOL) {
      await consumeWrite();
      this.lastStaged = undefined;
      await tool.handler(args);
      const staged = this.lastStaged as StagedWrite | undefined;
      if (!staged) throw new Error('nothing was staged');
      return {
        ok: true,
        content: JSON.stringify({
          staged: staged.added,
          stagedInTotal: staged.total,
          projectedRevision: turn.revision,
          ...(staged.problems.length ? { fixThese: staged.problems } : {}),
        }),
        activity: {
          label: `Staged ${plural(staged.added, 'change')}`,
          ok: true,
        },
        staged,
      };
    }
    // The document tools (validate, inspect, custom types) read from a store;
    // it holds the working copy for just this call.
    this.store.load(turn.id, turn.document);
    try {
      const content = await this.boundedResult(tool, args);
      return {
        ok: true,
        content,
        activity: { label: this.readLabel(tool.name, args), ok: true },
      };
    } finally {
      this.store.unload(turn.id);
    }
  }

  /** The result as JSON, made to fit `MAX_RESULT_CHARS`. */
  private async boundedResult(
    tool: ToolDef,
    args: Record<string, unknown>,
  ): Promise<string> {
    let text = JSON.stringify(await tool.handler(args));
    if (tool.name === 'get_workspace_elements') {
      // Fewer elements and a cursor beat a refusal the model has to work out.
      let limit = Number(args.limit ?? 50);
      while (text.length > MAX_RESULT_CHARS && limit > 1) {
        limit = Math.floor(limit / 2);
        text = JSON.stringify(await tool.handler({ ...args, limit }));
      }
    }
    if (text.length > MAX_RESULT_CHARS)
      throw new Error(
        `the result is too large to read at once (${text.length} characters); ask for less`,
      );
    return text;
  }

  private readLabel(name: string, args: Record<string, unknown>): string {
    const pages = this.options.turn.document.pages;
    switch (name) {
      case 'get_workspace_manifest':
        return 'Looked over the diagram';
      case 'get_workspace_elements': {
        const page = pages.find((p) => p.id === args.pageId);
        return `Read page “${page?.name ?? String(args.pageId)}”`;
      }
      case 'get_workspace_document': {
        const page =
          args.pageIndex === undefined
            ? undefined
            : pages[Number(args.pageIndex)];
        return page ? `Read page “${page.name}”` : 'Looked over the diagram';
      }
      case 'get_workspace_changes':
        return 'Read the recent changes';
      case 'validate_topology':
        return 'Checked the diagram for problems';
      case 'inspect_render': {
        const page = pages[Number(args.pageIndex ?? 0)];
        return `Checked how page “${page?.name ?? ''}” looks`;
      }
      case 'list_checkpoints':
        return 'Read the list of checkpoints';
      default:
        return 'Looked up diagram types';
    }
  }
}

function failedLabel(name: string): string {
  if (name === WRITE_TOOL) return 'A change was refused';
  return name ? 'A read failed' : 'Tried something it cannot do';
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function modelTool(tool: ToolDef): ModelTool {
  const shape = Object.fromEntries(
    Object.entries(tool.inputShape).filter(([key]) => !HIDDEN.has(key)),
  );
  const { $schema: _dialect, ...parameters } = z.toJSONSchema(z.object(shape), {
    io: 'input',
    unrepresentable: 'any',
  }) as Record<string, unknown>;
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: CHAT_TOOLS[tool.name] ?? tool.description,
      parameters,
    },
  };
}
