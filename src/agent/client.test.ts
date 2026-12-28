import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRefusedError, restoreBeforeTurn, sendTurn } from './client.js';
import {
  emptyUsage,
  encodeTurnEvent,
  type TurnEvent,
  type TurnRecord,
} from './model.js';

const request = {
  workspaceId: 'ws_1',
  turnId: 'turn-0001',
  message: 'hello',
  pageId: 'p1',
  selection: [],
};
const turn: TurnRecord = {
  id: 'turn-0001',
  at: '2026-01-01T00:00:00Z',
  request: 'hello',
  status: 'done',
  reply: 'Überprüft ✓',
  activity: [],
  usage: emptyUsage(),
};

/** A stream that sends `chunks`, then ends, fails or stays open. */
function answer(
  chunks: Uint8Array[],
  end: 'close' | 'fail' | 'hang' = 'close',
): (url: string, init: RequestInit) => Promise<Response> {
  return (_, init) =>
    Promise.resolve(
      new Response(
        new ReadableStream({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(chunk);
            if (end === 'close') controller.close();
            if (end === 'fail') controller.error(new TypeError('reset'));
            init.signal?.addEventListener('abort', () =>
              controller.error(init.signal!.reason),
            );
          },
        }),
      ),
    );
}
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('sendTurn', () => {
  it('reports events as they come, however the bytes are split', async () => {
    const all = bytes(
      encodeTurnEvent({ type: 'start', turnId: turn.id, model: 'm' }) +
        ': keep-alive\n\n' +
        encodeTurnEvent({ type: 'staged', operations: 3 }) +
        encodeTurnEvent({ type: 'done', turn }),
    );
    // One byte at a time: through the middle of events and of characters.
    vi.stubGlobal('fetch', answer([...all].map((byte) => Uint8Array.of(byte))));
    const seen: TurnEvent[] = [];
    const record = await sendTurn(
      request,
      (event) => seen.push(event),
      new AbortController().signal,
    );
    expect(record).toEqual(turn);
    expect(seen.map((event) => event.type)).toEqual(['start', 'staged']);
  });

  it('rejects with the reason when the server does not start the turn', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(
        Response.json(
          { error: 'busy', message: 'One at a time.' },
          { status: 409 },
        ),
      ),
    );
    const refused = sendTurn(request, () => {}, new AbortController().signal);
    await expect(refused).rejects.toBeInstanceOf(AgentRefusedError);
    await expect(refused).rejects.toThrow('One at a time.');
  });

  it('leaves a lost turn to the history', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const start = bytes(
      encodeTurnEvent({ type: 'start', turnId: turn.id, model: 'm' }),
    );
    for (const end of ['close', 'fail'] as const) {
      vi.stubGlobal('fetch', answer([start], end));
      expect(
        await sendTurn(request, () => {}, new AbortController().signal),
      ).toBeNull();
    }
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    expect(
      await sendTurn(request, () => {}, new AbortController().signal),
    ).toBeNull();
    expect(warned).toHaveBeenCalledTimes(2);
  });

  it('gives up on a stream that has gone silent', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', answer([], 'hang'));
    let ended = false;
    const lost = sendTurn(request, () => {}, new AbortController().signal).then(
      (record) => {
        ended = true;
        return record;
      },
    );
    await vi.advanceTimersByTimeAsync(40_000);
    expect(ended).toBe(false); // three missed keep-alives are the limit
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await lost).toBeNull();
  });
});

describe('restoreBeforeTurn', () => {
  it('says how many later changes may go, and explains an answer that is not ours', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return Promise.resolve(Response.json({ revision: 7 }));
    });
    expect(await restoreBeforeTurn('ws_1', 'turn-0001', 0)).toBe(7);
    await restoreBeforeTurn('ws_1', 'turn-0001', 3);
    expect(bodies).toEqual([
      { workspaceId: 'ws_1', turnId: 'turn-0001', laterRevisions: 0 },
      { workspaceId: 'ws_1', turnId: 'turn-0001', laterRevisions: 3 },
    ]);
    vi.stubGlobal('fetch', () =>
      Promise.resolve(new Response('<html>', { status: 502 })),
    );
    await expect(restoreBeforeTurn('ws_1', 't', 0)).rejects.toThrow('HTTP 502');
  });
});
