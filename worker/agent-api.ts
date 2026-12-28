/**
 * `/api/agent/*`: the signed-in browser's way to the in-app assistant
 * (docs/proposals/0017). Checks who is asking and what they sent; the turn
 * itself runs in the chat Durable Object (`worker/chat.ts`).
 *
 *   POST   /api/agent/chat     start a turn; answers with server-sent events
 *   POST   /api/agent/stop     end the running turn without changes
 *   POST   /api/agent/undo     restore the state before a turn
 *   GET    /api/agent/history  the conversation
 *   DELETE /api/agent/history  forget it
 *
 * There is no guest access and no API-key access: a session cookie is the only
 * way in, and anything but GET must come from this deployment's own pages.
 */
import {
  MAX_REQUEST_CHARS,
  MAX_KEPT_TURNS,
  MAX_SELECTION,
  SELECTION_KINDS,
  selectionSize,
  type AgentRefusal,
  type TurnSelection,
} from '../src/agent/model.js';
import type { SessionUser } from '../src/server/session.js';
import { currentUser } from './auth.js';
import { refused, type Refused, type TopologyChat } from './chat.js';
import { assistantEnabled, type WorkerEnv } from './env.js';
import { WorkspaceService } from './workspaces.js';

const MAX_BODY_BYTES = 64 * 1024;
const MAX_ID_CHARS = 200;
const TURN_ID = /^[A-Za-z0-9-]{8,64}$/;

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function refuse({ status, refusal }: Refused): Response {
  const response = json(refusal, status);
  if (refusal.retryAfterMs)
    response.headers.set(
      'retry-after',
      String(Math.ceil(refusal.retryAfterMs / 1000)),
    );
  return response;
}

class BadRequest extends Error {}

/** The JSON body, read no further than the limit. */
async function readBody(request: Request): Promise<Record<string, unknown>> {
  const tooLarge = new BadRequest('the request is too large');
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES)
    throw tooLarge;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value as Uint8Array<ArrayBuffer>;
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw tooLarge;
    }
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    value = JSON.parse(await new Blob(chunks).text());
  } catch {
    throw new BadRequest('the request body must be JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BadRequest('the request body must be a JSON object');
  return value as Record<string, unknown>;
}

function idField(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value || value.length > MAX_ID_CHARS)
    throw new BadRequest(`${name} is required`);
  return value;
}

function turnIdField(value: unknown): string {
  if (typeof value !== 'string' || !TURN_ID.test(value))
    throw new BadRequest('turnId must be a UUID');
  return value;
}

function undoneField(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_KEPT_TURNS)
    throw new BadRequest(`undone must be at most ${MAX_KEPT_TURNS} turn ids`);
  return value.map(turnIdField);
}

function messageField(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new BadRequest('message is required');
  if (text.length > MAX_REQUEST_CHARS)
    throw new BadRequest(
      `a message can be at most ${MAX_REQUEST_CHARS} characters`,
    );
  return text;
}

function selectionField(value: unknown): TurnSelection {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BadRequest('selection must be element ids by kind');
  const selection: TurnSelection = {};
  for (const [name, ids] of Object.entries(value)) {
    const kind = SELECTION_KINDS.find((known) => known === name);
    if (
      !kind ||
      !Array.isArray(ids) ||
      !ids.every((id) => typeof id === 'string' && id.length <= MAX_ID_CHARS)
    )
      throw new BadRequest('selection must be element ids by kind');
    selection[kind] = ids as string[];
  }
  if (selectionSize(selection) > MAX_SELECTION)
    throw new BadRequest(
      `at most ${MAX_SELECTION} elements can be selected for a message`,
    );
  return selection;
}

/** How many later revisions the person has agreed to take back as well. */
function acceptedRevisions(value: unknown): number {
  if (value === undefined) return 0;
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new BadRequest('laterRevisions must be a count');
  return value as number;
}

/** Whether a state-changing request was sent by one of our own pages. */
function sameOrigin(request: Request): boolean {
  return request.headers.get('origin') === new URL(request.url).origin;
}

function isJson(request: Request): boolean {
  const type = request.headers.get('content-type') ?? '';
  return type.split(';')[0]!.trim().toLowerCase() === 'application/json';
}

function chat(
  env: WorkerEnv,
  user: SessionUser,
  workspaceId: string,
): DurableObjectStub<TopologyChat> {
  const ns = env.CHAT_AGENT;
  return ns.get(ns.idFromName(`chat:${user.uid}:${workspaceId}`));
}

async function undoTurn(
  env: WorkerEnv,
  user: SessionUser,
  body: Record<string, unknown>,
): Promise<Response> {
  const workspaceId = idField(body.workspaceId, 'workspaceId');
  const turnId = turnIdField(body.turnId);
  const turn = await chat(env, user, workspaceId).turn(turnId);
  if (!turn?.change)
    return refuse(
      refused(404, 'not_found', 'That message did not change the diagram.'),
    );
  const service = new WorkspaceService(env, user, {
    migrateLegacyOnAccess: false,
  });
  const { revision } = await service.manifest(workspaceId);
  const { checkpointId, revision: made } = turn.change;
  const laterChanges = (now: number) =>
    refuse(
      refused(
        409,
        'later_changes',
        'The diagram was changed after this message. Restoring takes those changes back too.',
        { laterRevisions: now - made },
      ),
    );
  if (revision - made > acceptedRevisions(body.laterRevisions))
    return laterChanges(revision);
  const kept = await service.listCheckpoints(workspaceId);
  if (!kept.some((checkpoint) => checkpoint.id === checkpointId))
    return refuse(
      refused(
        404,
        'not_found',
        'The state before this message is no longer kept. Only the last three are.',
      ),
    );
  const result = await service.restoreCheckpoint(
    workspaceId,
    checkpointId,
    // The same restore twice is one revision; after further changes it is a
    // new one.
    `undo_${turnId}_${revision}`,
    revision,
  );
  if (result.ok) return json({ revision: result.revision });
  // Someone else's edit arrived since the revision was read.
  return result.code === 'conflict'
    ? laterChanges(result.revision)
    : refuse(refused(409, 'failed', result.message));
}

export async function handleAgentApi(
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  if (!assistantEnabled(env))
    return refuse(
      refused(
        503,
        'assistant_disabled',
        'The assistant is not available here.',
      ),
    );
  const user = await currentUser(request, env);
  if (!user)
    return refuse(
      refused(401, 'sign_in_required', 'Sign in to use the assistant.'),
    );
  const { method } = request;
  const url = new URL(request.url);
  const route = url.pathname.replace(/^\/api\/agent\/?/, '');
  if (method !== 'GET' && !sameOrigin(request))
    return refuse(
      refused(403, 'bad_origin', 'This request did not come from the editor.'),
    );

  try {
    if (route === 'history') {
      const workspaceId = idField(
        url.searchParams.get('workspaceId'),
        'workspaceId',
      );
      const stub = chat(env, user, workspaceId);
      if (method === 'GET')
        return json(
          await stub.history({ uid: user.uid, login: user.login }, workspaceId),
        );
      if (method === 'DELETE') {
        await stub.clear();
        return json({ cleared: true });
      }
      return methodNotAllowed('GET, DELETE');
    }
    if (route !== 'chat' && route !== 'stop' && route !== 'undo')
      return refuse(refused(404, 'not_found', 'There is nothing here.'));
    if (method !== 'POST') return methodNotAllowed('POST');
    if (!isJson(request))
      return refuse(
        refused(415, 'bad_request', 'The request body must be JSON.'),
      );
    const body = await readBody(request);
    if (route === 'undo') return await undoTurn(env, user, body);
    const workspaceId = idField(body.workspaceId, 'workspaceId');
    const turnId = turnIdField(body.turnId);
    const stub = chat(env, user, workspaceId);
    if (route === 'stop') return json({ stopped: await stub.stopTurn(turnId) });
    const outcome = await stub.startTurn({
      user: { uid: user.uid, login: user.login },
      workspaceId,
      turnId,
      request: messageField(body.message),
      ...(body.pageId === undefined
        ? {}
        : { pageId: idField(body.pageId, 'pageId') }),
      ...(body.selection === undefined
        ? {}
        : { selection: selectionField(body.selection) }),
      ...(body.undone === undefined
        ? {}
        : { undone: undoneField(body.undone) }),
    });
    return outcome instanceof Response ? outcome : refuse(outcome as Refused);
  } catch (error) {
    if (error instanceof BadRequest)
      return refuse(refused(400, 'bad_request', error.message));
    console.error('assistant request failed', error);
    return refuse(
      refused(500, 'failed', 'The assistant ran into a problem. Try again.'),
    );
  }
}

function methodNotAllowed(allow: string): Response {
  const response = json(
    {
      error: 'bad_request',
      message: 'method not allowed',
    } satisfies AgentRefusal,
    405,
  );
  response.headers.set('allow', allow);
  return response;
}
