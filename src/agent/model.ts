/**
 * The in-app assistant's shared shapes: its limits, a turn's record, and the
 * events a running turn streams to the drawer. Used by the chat Durable
 * Object (`worker/chat.ts`) and the drawer (`src/ui/agent-chat.ts`), so types,
 * constants and pure encoding only.
 */

/** The model every turn uses in Phase 1 (docs/proposals/0017). */
export const ASSISTANT_MODEL = '@cf/zai-org/glm-4.7-flash';
/** How the drawer names it. */
export const ASSISTANT_MODEL_LABEL = 'GLM-4.7-Flash';

/** What one turn may use. Every number is a cost or a waiting-time bound. */
export const TURN_LIMITS = {
  /** Model calls, the closing summary included. */
  steps: 8,
  /** Tokens one model call may write. */
  outputTokensPerStep: 2_048,
  /** Tokens all model calls of the turn may write together. */
  outputTokens: 4_096,
  /** Tokens read, summed over the calls (each one reads the whole prompt). */
  inputTokens: 80_000,
  /** Steps in a row in which every tool call was refused. */
  failedSteps: 3,
  /** Wall clock; nothing is committed after it. */
  milliseconds: 90_000,
} as const;

/** Longest message the drawer sends. */
export const MAX_REQUEST_CHARS = 4_000;
/** Turns a conversation keeps, and for how long. */
export const MAX_KEPT_TURNS = 50;
export const TURN_RETENTION_DAYS = 30;

/** One line of the activity feed, in plain language. */
export interface TurnActivity {
  /** e.g. `Read page "Core"`, `Staged 12 changes`. */
  label: string;
  ok: boolean;
  /** Why a call was refused. */
  detail?: string;
}

export interface TurnChange {
  /** The revision the turn became. */
  revision: number;
  operations: number;
  /** Pages the turn changed, by name at commit time. */
  pages: { id: string; name: string }[];
  /** The state before the turn, for "restore" when a local undo is unsafe. */
  checkpointId: string;
}

export const SELECTION_KINDS = ['nodes', 'links', 'anchors', 'zones'] as const;
/** What is selected on the open page: element ids by kind. An id alone would
 * not do, because a link and a node can have the same one. */
export type TurnSelection = Partial<
  Record<(typeof SELECTION_KINDS)[number], string[]>
>;
/** Every one of them is told to the model, and one message can make at most
 * 250 changes. */
export const MAX_SELECTION = 200;

export function selectionSize(selection: TurnSelection): number {
  return SELECTION_KINDS.reduce(
    (total, kind) => total + (selection[kind]?.length ?? 0),
    0,
  );
}

/** Why a turn did not end with the model finishing. */
export type TurnNoticeCode =
  | 'steps'
  | 'tokens'
  | 'rejected'
  | 'time'
  | 'stopped'
  | 'interrupted'
  | 'budget'
  | 'unavailable'
  | 'failed';

export interface TurnUsage {
  model: string;
  steps: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
}

export function emptyUsage(): TurnUsage {
  return {
    model: ASSISTANT_MODEL,
    steps: 0,
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
  };
}

/** One request and what came of it, as stored and as the drawer shows it. */
export interface TurnRecord {
  id: string;
  at: string;
  request: string;
  status: 'running' | 'done' | 'stopped' | 'failed';
  reply: string;
  activity: TurnActivity[];
  /** Present when the turn changed the diagram. */
  change?: TurnChange;
  /** Present when it could not be applied and was saved for review instead. */
  proposal?: {
    id: string;
    operations: number;
    /** What it lacks of the request, when that is why. Otherwise the diagram
     * changed meanwhile. */
    missing?: string[];
  };
  notice?: { code: TurnNoticeCode; message: string };
  usage: TurnUsage;
}

/** What `GET /api/agent/history` answers. */
export interface ChatHistory {
  turns: TurnRecord[];
  model: string;
}

export type TurnEvent =
  | { type: 'start'; turnId: string; model: string }
  | { type: 'activity'; activity: TurnActivity }
  /** Changes waiting to be committed, in total. */
  | { type: 'staged'; operations: number }
  | { type: 'committing'; operations: number }
  | { type: 'committed'; change: TurnChange }
  | { type: 'proposal'; id: string; operations: number }
  /** Always the last event; carries the finished record. */
  | { type: 'done'; turn: TurnRecord };

/** The refusal bodies of `/api/agent/*`: a stable code plus words to show. */
export interface AgentRefusal {
  error:
    | 'assistant_disabled'
    | 'sign_in_required'
    | 'bad_origin'
    | 'bad_request'
    | 'unknown_workspace'
    | 'busy'
    | 'quota'
    | 'later_changes'
    | 'not_found'
    | 'failed';
  message: string;
  /** With `quota`: when to try again. */
  retryAfterMs?: number;
  /** With `later_changes`: revisions made after the turn. */
  laterRevisions?: number;
}

/** One server-sent event. */
export function encodeTurnEvent(event: TurnEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Split a growing SSE buffer into whole events plus the unfinished rest.
 * Comment lines (`: keep-alive`) and frames that do not parse are skipped.
 */
export function decodeTurnEvents(buffer: string): {
  events: TurnEvent[];
  rest: string;
} {
  const frames = buffer.split('\n\n');
  const rest = frames.pop() ?? '';
  const events: TurnEvent[] = [];
  for (const frame of frames) {
    const data = frame
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data) continue;
    try {
      const event = JSON.parse(data) as TurnEvent;
      if (event && typeof event.type === 'string') events.push(event);
    } catch {
      // Not one of ours; the final `done` event carries the whole record.
    }
  }
  return { events, rest };
}
