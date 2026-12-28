/** The browser's client for `/api/agent/*` (worker/agent-api.ts). */
import {
  decodeTurnEvents,
  type AgentRefusal,
  type ChatHistory,
  type TurnEvent,
  type TurnRecord,
  type TurnSelection,
} from './model.js';

const REQUEST_TIMEOUT_MS = 30_000;
/** The server writes a keep-alive every 15 s: past this the stream is dead. */
const STREAM_IDLE_MS = 45_000;

/** The server answered, and refused. `message` is written to be shown. */
export class AgentRefusedError extends Error {
  constructor(readonly refusal: AgentRefusal) {
    super(refusal.message);
    this.name = 'AgentRefusedError';
  }
}

async function refusalOf(response: Response): Promise<AgentRefusedError> {
  let body: Partial<AgentRefusal> | null = null;
  try {
    body = (await response.json()) as Partial<AgentRefusal> | null;
  } catch {
    // Not from our API (a proxy's error page): the status has to do.
  }
  return new AgentRefusedError({
    ...body,
    error: body?.error ?? 'failed',
    message:
      typeof body?.message === 'string'
        ? body.message
        : `The assistant did not answer (HTTP ${response.status}).`,
  });
}

async function call<T>(
  path: string,
  init: { method: 'GET' | 'POST' | 'DELETE'; body?: unknown },
): Promise<T> {
  const response = await fetch(`/api/agent/${path}`, {
    method: init.method,
    headers: {
      accept: 'application/json',
      ...(init.body === undefined
        ? {}
        : { 'content-type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw await refusalOf(response);
  return (await response.json()) as T;
}

const historyPath = (workspaceId: string): string =>
  `history?workspaceId=${encodeURIComponent(workspaceId)}`;

export function getHistory(workspaceId: string): Promise<ChatHistory> {
  return call(historyPath(workspaceId), { method: 'GET' });
}

export async function clearHistory(workspaceId: string): Promise<void> {
  await call(historyPath(workspaceId), { method: 'DELETE' });
}

/** False when it was too late: the changes were being applied already. */
export async function stopTurn(
  workspaceId: string,
  turnId: string,
): Promise<boolean> {
  const { stopped } = await call<{ stopped: boolean }>('stop', {
    method: 'POST',
    body: { workspaceId, turnId },
  });
  return stopped;
}

/** Restore the state before a turn; the revision that did it. Refused with
 * `later_changes` when more than `laterRevisions` came after the turn. */
export async function restoreBeforeTurn(
  workspaceId: string,
  turnId: string,
  laterRevisions: number,
): Promise<number> {
  const { revision } = await call<{ revision: number }>('undo', {
    method: 'POST',
    body: { workspaceId, turnId, laterRevisions },
  });
  return revision;
}

export interface TurnRequest {
  workspaceId: string;
  turnId: string;
  message: string;
  pageId: string;
  selection: TurnSelection;
}

/**
 * Start a turn and report its events as they come. Resolves with the finished
 * record, or null when the connection ended before the turn did: the turn
 * carries on without it, and the history says how it ended. Rejects with an
 * `AgentRefusedError` when the server did not start it.
 */
export async function sendTurn(
  request: TurnRequest,
  onEvent: (event: TurnEvent) => void,
  signal: AbortSignal,
): Promise<TurnRecord | null> {
  const idle = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const alive = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(), STREAM_IDLE_MS);
  };
  alive();
  try {
    const response = await fetch('/api/agent/chat', {
      method: 'POST',
      headers: {
        accept: 'text/event-stream',
        'content-type': 'application/json',
      },
      body: JSON.stringify(request),
      signal: AbortSignal.any([signal, idle.signal]),
    });
    if (!response.ok) throw await refusalOf(response);
    if (!response.body) return null;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return null;
      alive();
      const { events, rest } = decodeTurnEvents(
        buffer + decoder.decode(value, { stream: true }),
      );
      buffer = rest;
      for (const event of events) {
        if (event.type === 'done') return event.turn;
        onEvent(event);
      }
    }
  } catch (error) {
    if (error instanceof AgentRefusedError) throw error;
    // The network failed, or we gave up on it. Whether the turn started is
    // the history's to say.
    if (!signal.aborted) console.warn('assistant connection lost', error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
