/**
 * The in-app assistant's conversation about one diagram (docs/proposals/0017).
 *
 * One Durable Object per user and workspace. It keeps the conversation, runs
 * one turn at a time and commits what the turn staged as one revision:
 *
 *   start → admit (Registry: one running turn, quotas) → model/tool steps on a
 *   working copy → commit once (or save as a proposal) → store the record
 *
 * The turn belongs to this object and not to the request that started it: a
 * closed tab does not stop it, and the drawer picks the result up from the
 * history. Only `/api/agent/*` (`worker/agent-api.ts`) calls in, after it has
 * checked the session.
 */
import { DurableObject } from 'cloudflare:workers';
import { ChatToolbox, WRITE_TOOL } from '../src/agent/chat-tools.js';
import {
  ASSISTANT_MODEL,
  ASSISTANT_MODEL_LABEL,
  MAX_KEPT_TURNS,
  TURN_LIMITS,
  TURN_RETENTION_DAYS,
  emptyUsage,
  encodeTurnEvent,
  type AgentRefusal,
  type ChatHistory,
  type TurnEvent,
  type TurnNoticeCode,
  type TurnRecord,
  type TurnSelection,
} from '../src/agent/model.js';
import { leftUnlinked } from '../src/agent/linking.js';
import { cleanReply, turnMessages } from '../src/agent/prompt.js';
import {
  runTurn,
  type ModelReply,
  type ModelRequest,
} from '../src/agent/turn-loop.js';
import { TurnWorkspace } from '../src/agent/turn-workspace.js';
import {
  modelFailure,
  modelInput,
  modelReply,
} from '../src/agent/workers-ai.js';
import type { ToolCallEvent } from '../src/agent-activity/model.js';
import {
  formatRateLimitError,
  rateLimitBucketForTool,
} from '../src/mcp/rate-limit.js';
import { currentRegistryName } from '../src/mcp/registry-address.js';
import { TURN_OPERATION } from '../src/workspace/model.js';
import type {
  CommitRequest,
  WorkspaceSnapshot,
  OperationOutcome,
} from '../src/workspace/model.js';
import { indexSession, loadTrail, recordTrailEvent } from './agent-activity.js';
import { workerCatalogLoader } from './catalog.js';
import type { WorkerEnv } from './env.js';
import type { TopologyRegistry } from './registry.js';
import {
  asRequested,
  fabricChoices,
  requestedFabric,
  unmetRequest,
} from '../src/agent/intent.js';
import { renderDocument } from './render.js';
import { WorkspaceService, type WorkspaceUser } from './workspaces.js';

const TURN_PREFIX = 'turn:';
const DAY_MS = 86_400_000;
/** The owner's lock outlives the turn's own time limit by the commit's. */
const LOCK_MS = TURN_LIMITS.milliseconds + 30_000;
const KEEP_ALIVE_MS = 15_000;
const RETRY_MS = 500;
/** How far two objects' clocks may be apart. */
const CLOCK_SLACK_MS = 60_000;
/** Stops remembered for turns that have not arrived yet. */
const MAX_EARLY_STOPS = 20;

export interface StartTurnInput {
  user: WorkspaceUser;
  workspaceId: string;
  turnId: string;
  request: string;
  pageId?: string;
  selection?: TurnSelection;
  /** Earlier turns the person has taken back. Only the browser knows: an undo
   * reaches the server as an edit like any other. */
  undone?: string[];
}

/** What the routes get back when a request cannot be served. */
export interface Refused {
  status: number;
  refusal: AgentRefusal;
}

export function refused(
  status: number,
  error: AgentRefusal['error'],
  message: string,
  extra: Partial<AgentRefusal> = {},
): Refused {
  return { status, refusal: { error, message, ...extra } };
}

/** The turn was ended from outside the loop: nothing of it is committed. */
class TurnEnded extends Error {
  constructor(readonly code: Extract<TurnNoticeCode, 'stopped' | 'time'>) {
    super(code);
  }
}

/** The commit was sent and no answer came: the turn stays "running" until
 * `recover` has asked the coordinator what became of it. */
class OutcomeUnknown extends Error {}

const ENDED_MESSAGES = {
  stopped: 'Stopped. Nothing was changed.',
  time: 'This took too long and was stopped. Nothing was changed. Try a smaller request.',
} as const;

const LIMIT_MESSAGES = {
  steps:
    'Reached the number of steps one message can take. Send another to go on.',
  tokens: 'Reached the size limit for one message. Send another to go on.',
} as const;

/** The same, when what is there was not applied: there is no going on. */
const HELD_LIMIT_MESSAGES = {
  steps:
    'Reached the number of steps one message can take before it was complete.',
  tokens: 'Reached the size limit for one message before it was complete.',
} as const;

/** A turn in progress: its events so far, and who is listening. */
class RunningTurn {
  readonly controller = new AbortController();
  /** From here on the turn can no longer be stopped. */
  committing = false;
  private readonly events: TurnEvent[] = [];
  private readonly listeners = new Set<ReadableByteStreamController>();
  private readonly encoder = new TextEncoder();
  private readonly timeout: ReturnType<typeof setTimeout>;
  private readonly keepAlive: ReturnType<typeof setInterval>;

  constructor(readonly record: TurnRecord) {
    this.timeout = setTimeout(() => this.end('time'), TURN_LIMITS.milliseconds);
    this.keepAlive = setInterval(
      () => this.write(': keep-alive\n\n'),
      KEEP_ALIVE_MS,
    );
  }

  /** Stop the turn, unless its commit has begun. */
  end(code: 'stopped' | 'time'): boolean {
    if (this.committing || this.controller.signal.aborted) return false;
    this.controller.abort(new TurnEnded(code));
    return true;
  }

  /** Settles as `work` does, or rejects as soon as the turn is ended. */
  untilEnded<T>(work: Promise<T>): Promise<T> {
    const { signal } = this.controller;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      work
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', onAbort));
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  emit(event: TurnEvent): void {
    this.events.push(event);
    this.write(encodeTurnEvent(event));
    if (event.type !== 'done') return;
    clearTimeout(this.timeout);
    clearInterval(this.keepAlive);
    for (const listener of this.listeners) {
      try {
        listener.close();
      } catch {
        // Already gone.
      }
    }
    this.listeners.clear();
  }

  /** Everything so far, then the rest as it happens. */
  stream(): ReadableStream {
    let mine: ReadableByteStreamController | undefined;
    return new ReadableStream({
      type: 'bytes',
      start: (controller) => {
        mine = controller;
        for (const event of this.events)
          controller.enqueue(this.encoder.encode(encodeTurnEvent(event)));
        this.listeners.add(controller);
      },
      cancel: () => {
        if (mine) this.listeners.delete(mine);
      },
    });
  }

  private write(text: string): void {
    const bytes = this.encoder.encode(text);
    for (const listener of this.listeners) {
      try {
        // Each listener needs its own copy: a byte stream takes the buffer.
        listener.enqueue(bytes.slice());
      } catch {
        this.listeners.delete(listener);
      }
    }
  }
}

function doneStream(turn: TurnRecord): ReadableStream {
  return new ReadableStream({
    type: 'bytes',
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(encodeTurnEvent({ type: 'done', turn })),
      );
      controller.close();
    },
  });
}

function eventStream(body: ReadableStream): Response {
  return new Response(body, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function turnKey(record: Pick<TurnRecord, 'at' | 'id'>): string {
  return `${TURN_PREFIX}${record.at}:${record.id}`;
}

/** Try something idempotent a second time when its answer does not come. */
async function twice<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    return run();
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class TopologyChat extends DurableObject<WorkerEnv> {
  private running: RunningTurn | undefined;
  /** Turns stopped before they had started: the two requests can cross. */
  private readonly earlyStops = new Set<string>();

  /** Begin a turn (or join it, when this one is already known). */
  async startTurn(input: StartTurnInput): Promise<Response | Refused> {
    const known = (await this.turns()).find((t) => t.id === input.turnId);
    if (this.running?.record.id === input.turnId)
      return eventStream(this.running.stream());
    if (known) return eventStream(doneStream(known));

    const service = new WorkspaceService(this.env, input.user, {
      migrateLegacyOnAccess: false,
    });
    try {
      await service.manifest(input.workspaceId);
    } catch (error) {
      console.error('assistant could not open the workspace', error);
      return refused(
        404,
        'unknown_workspace',
        'This diagram is not in your cloud workspaces.',
      );
    }
    // A turn lost to a restart still holds the lock.
    await this.recoverLost(input.user, input.workspaceId);
    const registry = this.registry(input.user);
    const admission = await registry.beginAssistantTurn(input.turnId, LOCK_MS);
    if (!admission.ok)
      return admission.reason === 'busy'
        ? refused(
            409,
            'busy',
            'The assistant is still working on your last message.',
          )
        : refused(429, 'quota', quotaMessage(admission.limit), {
            retryAfterMs: admission.limit.retryAfterMs,
          });

    // Read only now: until the lock was free, another turn could change it.
    let snapshot: WorkspaceSnapshot;
    try {
      snapshot = await service.snapshot(input.workspaceId);
    } catch (error) {
      await registry.endAssistantTurn(input.turnId);
      throw error;
    }
    const earlier = await this.turns();
    const turn = new RunningTurn({
      id: input.turnId,
      at: new Date().toISOString(),
      request: input.request,
      status: 'running',
      reply: '',
      activity: [],
      usage: emptyUsage(),
    });
    this.running = turn;
    if (this.earlyStops.delete(input.turnId)) turn.end('stopped');
    await this.ctx.storage.put(turnKey(turn.record), turn.record);
    // Set here, not only when a turn ends: this one may never.
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(
        Date.now() + TURN_RETENTION_DAYS * DAY_MS,
      );
    turn.emit({
      type: 'start',
      turnId: input.turnId,
      model: ASSISTANT_MODEL_LABEL,
    });
    this.ctx.waitUntil(
      this.runToEnd(turn, input, service, snapshot, earlier).finally(() =>
        registry.endAssistantTurn(input.turnId),
      ),
    );
    return eventStream(turn.stream());
  }

  /** Stop a turn. False when it is over or already being applied. */
  async stopTurn(turnId: string): Promise<boolean> {
    const known = await this.turn(turnId);
    if (this.running?.record.id === turnId) return this.running.end('stopped');
    if (known) return false;
    this.earlyStops.add(turnId);
    if (this.earlyStops.size > MAX_EARLY_STOPS)
      for (const oldest of this.earlyStops) {
        this.earlyStops.delete(oldest);
        break;
      }
    return true;
  }

  async history(
    user: WorkspaceUser,
    workspaceId: string,
  ): Promise<ChatHistory> {
    const turns = await this.recoverLost(user, workspaceId);
    return {
      model: ASSISTANT_MODEL_LABEL,
      turns: turns.map((turn) =>
        turn.id === this.running?.record.id ? this.running.record : turn,
      ),
    };
  }

  async purge(): Promise<void> {
    if (this.running) throw new Error('Assistant is still running');
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.earlyStops.clear();
  }

  /** Forget the conversation. The diagram and its checkpoints stay. */
  async clear(): Promise<void> {
    const keep = this.running && turnKey(this.running.record);
    const keys = [...(await this.stored()).keys()].filter((k) => k !== keep);
    if (keys.length) await this.ctx.storage.delete(keys);
  }

  async turn(turnId: string): Promise<TurnRecord | null> {
    return (await this.turns()).find((turn) => turn.id === turnId) ?? null;
  }

  /** The tool-call trail, as the admin dashboard reads it from MCP sessions. */
  async getActivityTrail(): Promise<ToolCallEvent[]> {
    return loadTrail(this.ctx.storage);
  }

  /** Forget turns that are past their time in a conversation nobody opens. */
  override async alarm(): Promise<void> {
    await this.prune();
  }

  private async runToEnd(
    turn: RunningTurn,
    input: StartTurnInput,
    service: WorkspaceService,
    snapshot: WorkspaceSnapshot,
    earlier: TurnRecord[],
  ): Promise<void> {
    const { record } = turn;
    const startedAt = Date.now();
    try {
      await this.runSteps(turn, input, service, snapshot, earlier);
      record.status = 'done';
    } catch (error) {
      const reason: unknown = turn.controller.signal.aborted
        ? turn.controller.signal.reason
        : error;
      if (reason instanceof OutcomeUnknown) {
        console.error('assistant turn has no known outcome', reason.message);
      } else if (reason instanceof TurnEnded) {
        record.status = reason.code === 'stopped' ? 'stopped' : 'failed';
        record.notice = {
          code: reason.code,
          message: ENDED_MESSAGES[reason.code],
        };
      } else {
        console.error('assistant turn failed', errorText(error));
        const failure = modelFailure(error);
        record.status = 'failed';
        record.notice = {
          code: failure.code,
          message: `${failure.message} Nothing was changed.`,
        };
      }
    }
    try {
      await this.ctx.storage.put(turnKey(record), record);
      await this.prune();
    } catch (error) {
      console.error('assistant turn could not be stored', errorText(error));
    }
    this.running = undefined;
    turn.emit({ type: 'done', turn: record });
    logTurn(record, Date.now() - startedAt);
    await this.indexActivity(input.user);
  }

  private async runSteps(
    turn: RunningTurn,
    input: StartTurnInput,
    service: WorkspaceService,
    snapshot: WorkspaceSnapshot,
    earlier: TurnRecord[],
  ): Promise<void> {
    const { record } = turn;
    const { signal } = turn.controller;
    signal.throwIfAborted();
    const work = new TurnWorkspace(
      input.workspaceId,
      snapshot.revision,
      snapshot.document,
    );
    let trail = loadTrail(this.ctx.storage);
    // Read from the person's words, not from what the model makes of them.
    const asked = requestedFabric(input.request);
    const toolbox = new ChatToolbox({
      asRequested: (intent) => (asked ? asRequested(asked, intent) : intent),
      request: input.request,
      turn: work,
      openPageId: input.pageId,
      reads: service,
      renderDocument,
      catalog: workerCatalogLoader(this.env.ASSETS),
      consumeWrite: () => this.consumeWrite(input.user),
      onSettled: (toolName, outcome) => {
        // One after another: each write is the whole trail.
        trail = trail.then((events) =>
          recordTrailEvent(this.ctx.storage, events, { toolName, outcome }),
        );
        this.ctx.waitUntil(trail);
      },
    });

    const unmet = (): string[] =>
      asked && work.changesDocument()
        ? unmetRequest(asked, work.base, work.document)
        : [];

    const result = await runTurn({
      messages: turnMessages(
        input.request,
        {
          revision: snapshot.revision,
          document: snapshot.document,
          pageId: input.pageId,
          selection: input.selection,
          undone: input.undone,
        },
        earlier,
      ),
      tools: toolbox.modelTools,
      callModel: (request) =>
        turn.untilEnded(this.callModel(request, input.user.uid, signal)),
      callTool: (name, args) => turn.untilEnded(toolbox.call(name, args)),
      checkpoint: () => signal.throwIfAborted(),
      onActivity: (activity) => {
        record.activity.push(activity);
        turn.emit({ type: 'activity', activity });
      },
      onStaged: (operations) => turn.emit({ type: 'staged', operations }),
      problems: () => work.problems(),
      // Pointed out once. A device may be meant to stand alone, so the
      // change is not held back for it.
      unmet: () => [
        ...unmet(),
        ...leftUnlinked(input.request, work.base, work.document),
      ],
      usage: record.usage,
    });
    record.reply = cleanReply(result.reply);
    const [broken] = work.problems();
    if (broken && result.limit !== 'rejected') {
      // What it says it did is not what happens.
      record.reply = '';
      record.notice = {
        code: 'rejected',
        message: `The changes would have left errors in the diagram, so nothing was changed. First error: ${broken}`,
      };
    } else if (result.limit === 'rejected') {
      record.notice = {
        code: 'rejected',
        message: `The changes were refused, so nothing was changed.${result.refusal ? ` Last reason: ${result.refusal}` : ''}`,
      };
    } else {
      signal.throwIfAborted();
      const missing = unmet();
      if (missing.length) {
        // Applied, it would pass for what was asked. The model's answer
        // would say that it is.
        record.reply = '';
        turn.committing = true;
        await this.propose(turn, input, service, work, missing);
      } else if (work.changesDocument()) {
        turn.committing = true;
        await this.commit(turn, input, service, work);
      }
      if (result.limit)
        record.notice ??= {
          code: result.limit,
          message: missing.length
            ? HELD_LIMIT_MESSAGES[result.limit]
            : LIMIT_MESSAGES[result.limit],
        };
    }
    record.reply ||= fallbackReply(record);
    // Not left to the model, which mostly does not say it.
    const built = work.document.pages.find(
      (page) => page.id === toolbox.fabricPageId,
    );
    if (
      built &&
      (record.change || record.proposal) &&
      !record.proposal?.missing
    )
      record.reply = `${record.reply}\n\n${fabricChoices(asked, built)}`.trim();
  }

  private async commit(
    turn: RunningTurn,
    input: StartTurnInput,
    service: WorkspaceService,
    work: TurnWorkspace,
  ): Promise<void> {
    const { record } = turn;
    const request = commitRequest(record, work);
    turn.emit({ type: 'committing', operations: request.operations.length });
    const committed = await this.commitOnce(service, input, record, request);
    if (committed) {
      record.change = turnChange(record, committed, [
        ...work.document.pages,
        ...work.base.pages,
      ]);
      turn.emit({ type: 'committed', change: record.change });
      return;
    }
    await this.propose(turn, input, service, work);
  }

  /** Save the turn's changes for review: the diagram changed meanwhile, or
   * they lack what is `missing`. */
  private async propose(
    turn: RunningTurn,
    input: StartTurnInput,
    service: WorkspaceService,
    work: TurnWorkspace,
    missing?: string[],
  ): Promise<void> {
    const { record } = turn;
    const request = commitRequest(record, work);
    const operations = request.operations.length;
    try {
      // The coordinator remembers its answer per operation id, so the
      // proposal needs one of its own.
      const saved = await twice(() =>
        service.proposeChatTurn(
          input.workspaceId,
          { ...request, operationId: `${commitId(record.id)}_proposal` },
          clip(record.request, 100),
          missing ? `Missing: ${missing.join('; ')}` : record.reply,
        ),
      );
      if (!saved.ok) throw new Error(saved.message);
      record.proposal = {
        id: saved.proposal.id,
        operations,
        ...(missing ? { missing } : {}),
      };
      turn.emit({ type: 'proposal', id: saved.proposal.id, operations });
    } catch (error) {
      console.error('assistant turn could not be proposed', errorText(error));
      record.notice = {
        code: 'failed',
        message:
          'The changes could not be applied to the current diagram. Nothing was changed.',
      };
    }
  }

  /**
   * Commit the turn's changes. Null when the coordinator turned them down. An
   * error is not an answer: the commit may have gone through before it, so it
   * is sent again under its id, and then asked about.
   */
  private async commitOnce(
    service: WorkspaceService,
    { workspaceId }: StartTurnInput,
    record: TurnRecord,
    request: CommitRequest,
  ): Promise<Committed | null> {
    try {
      const result = await twice(() =>
        service.applyChatTurn(workspaceId, request, {
          id: checkpointId(record.id),
          name: `Before “${clip(record.request, 60)}”`,
        }),
      );
      if (result.ok) return result;
      console.error('assistant turn was not committed', result.message);
      return null;
    } catch (error) {
      console.error('assistant turn commit failed', errorText(error));
    }
    let outcome: OperationOutcome;
    try {
      outcome = await this.commitOutcome(service, workspaceId, record);
    } catch (error) {
      throw new OutcomeUnknown(errorText(error));
    }
    if (outcome.state === 'unknown')
      throw new OutcomeUnknown('the change log is too short to tell');
    return outcome.state === 'committed' ? outcome : null;
  }

  private commitOutcome(
    service: WorkspaceService,
    workspaceId: string,
    record: TurnRecord,
  ): Promise<OperationOutcome> {
    return service.closeChatTurn(
      workspaceId,
      commitId(record.id),
      new Date(Date.parse(record.at) - CLOCK_SLACK_MS).toISOString(),
    );
  }

  private async callModel(
    request: ModelRequest,
    uid: string,
    signal: AbortSignal,
  ): Promise<ModelReply> {
    const gateway = this.env.IN_UI_AGENT_GATEWAY;
    const run = async () =>
      modelReply(
        await this.env.AI.run(
          ASSISTANT_MODEL,
          modelInput(request) as unknown as ChatCompletionsInput,
          {
            signal,
            ...(gateway
              ? {
                  gateway: {
                    id: gateway,
                    // Prompts carry diagram content: no logs, no cache.
                    collectLog: false,
                    skipCache: true,
                    // What the gateway's per-user spending limit goes by.
                    metadata: { user_id: uid },
                  },
                }
              : {}),
          },
        ),
      );
    try {
      return await run();
    } catch (error) {
      if (signal.aborted || !modelFailure(error).retry) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      signal.throwIfAborted();
      return run();
    }
  }

  private async consumeWrite(user: WorkspaceUser): Promise<void> {
    const bucket = rateLimitBucketForTool(WRITE_TOOL);
    if (!bucket) return;
    const result = await this.registry(user).consumeQuota(bucket);
    if (!result.allowed) throw new Error(formatRateLimitError(result));
  }

  /** The conversation, with what a restart left unfinished brought to an end. */
  private async recoverLost(
    user: WorkspaceUser,
    workspaceId: string,
  ): Promise<TurnRecord[]> {
    const turns = await this.turns();
    for (const turn of turns)
      if (turn.status === 'running' && turn.id !== this.running?.record.id)
        await this.recover(turn, user, workspaceId);
    return turns;
  }

  /**
   * A record says "running" but this object is not running it: the object was
   * restarted mid-turn, or the commit's answer was lost. The coordinator knows
   * whether the commit got through.
   */
  private async recover(
    record: TurnRecord,
    user: WorkspaceUser,
    workspaceId: string,
  ): Promise<void> {
    try {
      const service = new WorkspaceService(this.env, user, {
        migrateLegacyOnAccess: false,
      });
      const outcome = await this.commitOutcome(service, workspaceId, record);
      if (outcome.state === 'committed') {
        const { pages } = await service.manifest(workspaceId);
        record.change = turnChange(record, outcome, pages);
        record.status = 'done';
        record.reply ||= 'The changes were applied.';
      } else {
        record.status = 'failed';
        record.reply = '';
        record.notice = {
          code: 'interrupted',
          message:
            outcome.state === 'refused'
              ? 'This was interrupted. Nothing was changed. Try again.'
              : 'This was interrupted. Its changes may have been applied: look for them in the timeline before you try again.',
        };
      }
      await this.ctx.storage.put(turnKey(record), record);
      // The lost turn could not do this itself.
      await this.registry(user).endAssistantTurn(record.id);
    } catch (error) {
      // Leave it for the next read rather than say something untrue.
      console.error('assistant turn could not be recovered', errorText(error));
    }
  }

  private registry(user: WorkspaceUser): DurableObjectStub<TopologyRegistry> {
    const ns = this.env.TOPOLOGY_REGISTRY;
    return ns.get(ns.idFromName(currentRegistryName(user.uid)));
  }

  private stored(): Promise<Map<string, TurnRecord>> {
    return this.ctx.storage.list<TurnRecord>({ prefix: TURN_PREFIX });
  }

  /** The conversation, oldest first. */
  private async turns(): Promise<TurnRecord[]> {
    return [...(await this.stored()).values()];
  }

  private async prune(): Promise<void> {
    const entries = [...(await this.stored()).entries()];
    const oldest = Date.now() - TURN_RETENTION_DAYS * DAY_MS;
    const drop = entries
      .filter(
        ([, turn], index) =>
          index < entries.length - MAX_KEPT_TURNS ||
          Date.parse(turn.at) <= oldest,
      )
      .map(([key]) => key);
    if (drop.length) await this.ctx.storage.delete(drop);
    const next = entries.find(([key]) => !drop.includes(key));
    if (next)
      await this.ctx.storage.setAlarm(
        Date.parse(next[1].at) + TURN_RETENTION_DAYS * DAY_MS,
      );
  }

  private async indexActivity(user: WorkspaceUser): Promise<void> {
    const toolCallCount = (await loadTrail(this.ctx.storage)).length;
    if (!toolCallCount) return;
    await indexSession(this.env, {
      sessionId: this.ctx.id.toString(),
      ownerId: user.uid,
      ownerLogin: user.login,
      lastToolAt: new Date().toISOString(),
      toolCallCount,
      surface: 'assistant',
    });
  }
}

function commitId(turnId: string): string {
  return TURN_OPERATION + turnId;
}

function commitRequest(record: TurnRecord, work: TurnWorkspace): CommitRequest {
  return {
    operationId: commitId(record.id),
    baseRevision: work.baseRevision,
    operations: [...work.operations],
  };
}

function checkpointId(turnId: string): string {
  return `cp_chat_${turnId}`;
}

type Committed = Pick<
  Extract<OperationOutcome, { state: 'committed' }>,
  'revision' | 'summary'
>;

function turnChange(
  { id: turnId }: TurnRecord,
  { revision, summary }: Committed,
  pages: readonly { id: string; name: string }[],
): NonNullable<TurnRecord['change']> {
  return {
    revision,
    operations: summary.count,
    pages: summary.affectedPageIds.map((id) => ({
      id,
      name: pages.find((page) => page.id === id)?.name ?? id,
    })),
    checkpointId: checkpointId(turnId),
  };
}

function clip(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function quotaMessage(limit: { limit: number; windowMs: number }): string {
  return limit.windowMs >= DAY_MS
    ? `You have used the ${limit.limit} messages you can send in a day.`
    : `You can send ${limit.limit} messages a minute. Wait a moment.`;
}

/** Words for a turn the model ended without any. */
function fallbackReply(record: TurnRecord): string {
  if (record.change) return 'Done.';
  if (record.notice || record.proposal) return '';
  return 'I have nothing to change.';
}

/** Metadata only: never the request, the reply or anything from the diagram. */
function logTurn(record: TurnRecord, durationMs: number): void {
  console.log(
    JSON.stringify({
      event: 'assistant_turn',
      turnId: record.id,
      status: record.status,
      notice: record.notice?.code ?? null,
      outcome: record.change
        ? 'committed'
        : record.proposal
          ? 'proposed'
          : record.status === 'running'
            ? 'unknown'
            : 'unchanged',
      operations: record.change?.operations ?? record.proposal?.operations ?? 0,
      // How many findings held it back.
      unmet: record.proposal?.missing?.length ?? 0,
      durationMs,
      ...record.usage,
    }),
  );
}
