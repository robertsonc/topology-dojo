/**
 * Canonical shared topology coordinator.
 *
 * One Durable Object instance owns one topology document. All accepted browser
 * and agent writes are serialized here as revisioned semantic operations. Pages
 * are stored under separate keys so aggregate documents may safely exceed the
 * Durable Object per-value limit.
 */
import { DurableObject } from 'cloudflare:workers';
import { profilesEnabled, type WorkerEnv } from './env.js';
import { assistantActor } from './workspaces.js';
import type {
  Page,
  TopologyDocument as TopologyDocumentModel,
} from '../src/pages/model.js';
import { parseDoc } from '../src/pages/persist.js';
import { TEXT_LIMITS, normalizeText } from '../src/api/text.js';
import { documentErrors, errorsBeyond } from '../src/api/validate.js';
import {
  applyOperations,
  conflictAttribution,
  conflictingTargets,
  diffDocuments,
  operationPageIds,
  operationTargets,
  subsetDependencyErrors,
  summarizeOperations,
  supersededTargets,
  type CommittedChange,
} from '../src/workspace/operations.js';
import { prepareOperations } from '../src/workspace/prepare.js';
import type { WorkspaceOperationInput } from '../src/workspace/upsert.js';
import { elementPage, pageSummary } from '../src/workspace/views.js';
import { extractFeatures } from '../src/profile/features.js';
import type { AuthoringOutcome } from '../src/profile/model.js';
import type {
  ChangesResult,
  CheckpointSummary,
  CommitRequest,
  CommitResult,
  ConflictAttribution,
  ElementKind,
  ElementPageResult,
  ProposalResult,
  ProposalSummary,
  OperationOutcome,
  WorkspaceActor,
  WorkspaceChange,
  WorkspaceLease,
  WorkspaceManifest,
  WorkspaceNotice,
  WorkspaceOperation,
  WorkspacePresence,
  WorkspaceProposal,
  WorkspaceSnapshot,
} from '../src/workspace/model.js';
import {
  sanitizeActorKind,
  sanitizeActorLabel,
} from '../src/workspace/presence.js';

import {
  MAX_COMMIT_BYTES,
  MAX_COMMIT_OPERATIONS,
} from '../src/workspace/batch.js';

const META_KEY = 'meta';
const PAGE_PREFIX = 'page:';
const CHANGE_PREFIX = 'change:';
const PROPOSAL_PREFIX = 'proposal:';
const CHECKPOINT_PREFIX = 'checkpoint:';
const REQUEST_PREFIX = 'request:';
/** Authoring-profile learner (Packet P2): the bounded agent-authorship window. */
const AGENT_WINDOW_PREFIX = 'agentwin:';
const MAX_BATCH_BYTES = MAX_COMMIT_BYTES;
/** Most revisions sent along with a snapshot; see `WorkspaceSnapshot.changes`. */
const MAX_FOLLOWED = 50;
const MAX_PAGE_BYTES = 1_800 * 1024;
const MAX_META_BYTES = 1_800 * 1024;
const MAX_OPERATIONS = MAX_COMMIT_OPERATIONS;
const HISTORY_LIMIT = 500;
const REQUEST_LIMIT = 200;
/**
 * 2 (proposal 0006): the input vocabulary accepts `element.upsert`, normalized
 * by this coordinator into `element.add` / `element.patch` before validation,
 * conflict detection, and storage — the stored vocabulary is unchanged.
 */
const OPERATION_SCHEMA_REVISION = 2;
const MAX_PENDING_PROPOSALS = 20;
const MAX_PROPOSALS = 50;
const MAX_CHECKPOINTS = 12;
/**
 * Checkpoints the in-app assistant's turns leave behind, newest kept. They are
 * made by the machine, one per turn that changed the document, so they roll
 * over and never use up the owner's named checkpoints above.
 */
const MAX_ASSISTANT_CHECKPOINTS = 3;
/** Hard bounds on the authoring-profile learner's coordinator-side window: at
 * most this many agent-authorship entries are retained (oldest evicted), and
 * the agent operations captured per entry are dropped past these limits so the
 * window never grows without bound (Packet P2). */
const MAX_AGENT_WINDOW = 8;
const MAX_AGENT_WINDOW_OPS = 100;
const MAX_AGENT_WINDOW_OPS_BYTES = 128 * 1024;
const MAX_AGENT_CORRECTION_TARGETS = 200;

interface StoredMeta {
  format: 1;
  id: string;
  ownerId: string;
  revision: number;
  historyFloor: number;
  createdAt: string;
  updatedAt: string;
  pageIds: string[];
  head: Omit<TopologyDocumentModel, 'pages'>;
  lease?: WorkspaceLease;
  requestKeys: string[];
  /** Named checkpoint ids (Packet R3). Absent on pre-R3 records ⇒ treat as []. */
  checkpointIds?: string[];
  /** The assistant's rolling checkpoints, oldest first. Absent ⇒ treat as []. */
  assistantCheckpointIds?: string[];
}

/** A stored named checkpoint: its metadata plus the document head. The page
 * copies live under `checkpoint:<id>:page:<pageId>` keys. */
interface StoredCheckpoint {
  id: string;
  name: string;
  createdBy: WorkspaceActor;
  createdAt: string;
  revision: number;
  pageIds: string[];
  head: Omit<TopologyDocumentModel, 'pages'>;
  /** Made for an assistant turn; see `MAX_ASSISTANT_CHECKPOINTS`. */
  assistant?: true;
}

/**
 * One bounded entry of the authoring-profile learner's agent-authorship window
 * (Packet P2). Recorded when an agent authors content (a leased agent commit or
 * an accepted proposal): it remembers WHICH field-granular targets the agent
 * authored at revision R, keeps a compact copy of the agent operations (for the
 * P1 target-overlap analysis), and snapshots the agent-authored document as the
 * baseline the later user correction is diffed against. `corrected` /
 * `correctionTargets` are set when a subsequent user revision overlaps those
 * targets. All of it is plain storage — hibernation-safe — and the whole
 * structure only ever exists when `PROFILES_ENABLED` is on.
 */
interface AgentWindowRecord {
  revision: number;
  targets: string[];
  operations: WorkspaceOperation[];
  baseline: TopologyDocumentModel;
  corrected: boolean;
  correctionTargets: string[];
  createdAt: string;
}

/** Narrow RPC view of the per-owner authoring-profile DO (Packet P2). Kept
 * explicit so the coordinator's cross-DO call typechecks without depending on
 * Cloudflare's conservative Stubable<> inference. */
interface AuthoringProfileRpc {
  recordOutcome(ownerId: string, outcome: AuthoringOutcome): Promise<void>;
}

/**
 * The only per-connection state (Packet S1). It lives exclusively in the
 * socket's serialized attachment so the Durable Object can hibernate/evict
 * between messages and reconstruct presence purely from `getWebSockets()`.
 */
interface SocketAttachment {
  actor: { kind: WorkspaceActor['kind']; label?: string };
  /** The page this editor last reported viewing (absent until it reports one). */
  pageId?: string;
}

interface WorkspaceStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<unknown>;
  list<T = unknown>(options?: { prefix?: string }): Promise<Map<string, T>>;
}

function nowIso(): string {
  return new Date().toISOString();
}

function bytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function assertOwner(meta: StoredMeta, ownerId: string): void {
  if (meta.ownerId !== ownerId) throw new Error('workspace access denied');
}

/**
 * Shape checks that need no document: bounds and ids. Operation validation
 * happens after `element.upsert` normalization (which needs the document),
 * via `normalizeRequest` inside the transaction.
 */
function assertRequestShape(request: CommitRequest): void {
  if (!Number.isInteger(request.baseRevision) || request.baseRevision < 0)
    throw new Error('baseRevision must be a non-negative integer');
  if (!request.operationId || request.operationId.length > 128)
    throw new Error('operationId must be 1..128 characters');
  if (!request.operations.length)
    throw new Error('at least one workspace operation is required');
  if (request.operations.length > MAX_OPERATIONS)
    throw new Error(`operation batch exceeds ${MAX_OPERATIONS} operations`);
  if (bytes(request.operations) > MAX_BATCH_BYTES)
    throw new Error('operation batch exceeds the 512 KiB limit');
}

/**
 * Resolve `element.upsert` inputs against `document` (proposal 0006) and
 * validate the resulting batch. Mutates `request.operations` in place so every
 * later consumer of the request — conflict targets, summary, the stored
 * change/proposal, the profile learner — sees only the stored vocabulary.
 */
function normalizeRequest(
  request: CommitRequest,
  document: TopologyDocumentModel,
): void {
  request.operations = prepareOperations(
    document,
    request.operations as WorkspaceOperationInput[],
  );
}

function activeLease(meta: StoredMeta): WorkspaceLease | null {
  if (!meta.lease) return null;
  return Date.parse(meta.lease.expiresAt) > Date.now() ? meta.lease : null;
}

function pageScoped(operation: WorkspaceOperation, pageId: string): boolean {
  if (
    operation.type === 'document.patch' ||
    operation.type === 'page.add' ||
    operation.type === 'page.remove' ||
    operation.type === 'page.reorder'
  )
    return false;
  return operationPageIds(operation).every((id) => id === pageId);
}

function proposalSummary(proposal: WorkspaceProposal): ProposalSummary {
  const { operations: _operations, ...summary } = proposal;
  return summary;
}

/** Additive session/guidance fields for a revision. Omitted when unknown. */
function revisionActivity(
  actor: WorkspaceActor,
  inherited?: {
    sessionId?: string;
    guidanceConsultedBefore?: boolean;
  },
): Pick<WorkspaceChange, 'sessionId' | 'guidanceConsultedBefore'> {
  const sessionId = inherited?.sessionId || actor.sessionId;
  const guidance =
    inherited?.guidanceConsultedBefore || actor.guidanceConsultedBefore;
  return {
    ...(sessionId ? { sessionId } : {}),
    ...(guidance ? { guidanceConsultedBefore: true as const } : {}),
  };
}

function checkpointSummary(record: StoredCheckpoint): CheckpointSummary {
  return {
    id: record.id,
    name: record.name,
    createdBy: record.createdBy,
    createdAt: record.createdAt,
    revision: record.revision,
    pageCount: record.pageIds.length,
    ...(record.assistant ? { assistant: true } : {}),
  };
}

export class TopologyDocument extends DurableObject<WorkerEnv> {
  /**
   * WebSocket upgrade entry (Packet S1). The browser route authenticates the
   * owner before forwarding here and injects the actor identity as query
   * params; this method only accepts the socket (via the hibernation API) and
   * stashes the actor + requested page in the socket's attachment. Query
   * `actorLabel` is clamped and stripped of control characters; `actorKind`
   * is allow-listed. No other state is kept — presence is reconstructed from
   * `getWebSockets()`.
   */
  override async fetch(request: Request): Promise<Response> {
    if ((request.headers.get('Upgrade') ?? '').toLowerCase() !== 'websocket') {
      return new Response('expected a websocket upgrade', { status: 426 });
    }
    const url = new URL(request.url);
    const kind = sanitizeActorKind(url.searchParams.get('actorKind'));
    const label = sanitizeActorLabel(url.searchParams.get('actorLabel'));
    const pageId = url.searchParams.get('pageId') ?? undefined;
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    const attachment: SocketAttachment = {
      actor: { kind, ...(label ? { label } : {}) },
      ...(pageId ? { pageId } : {}),
    };
    server.serializeAttachment(attachment);
    // Send the joining socket the current state immediately, and tell any
    // already-connected editors that presence changed.
    await this.broadcast();
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Hibernation handler: the only client message is a presence update. */
  override async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(
        typeof message === 'string'
          ? message
          : new TextDecoder().decode(message),
      );
    } catch {
      return; // ignore malformed frames — the socket stays a pure accelerant
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      (parsed as { type?: unknown }).type !== 'presence'
    )
      return;
    const pageId = (parsed as { pageId?: unknown }).pageId;
    const current = ws.deserializeAttachment() as SocketAttachment | null;
    const next: SocketAttachment = {
      actor: current?.actor ?? { kind: 'user' },
      ...(typeof pageId === 'string' && pageId ? { pageId } : {}),
    };
    ws.serializeAttachment(next);
    await this.broadcast();
  }

  /** Hibernation handler: a socket closed — recompute presence without it. */
  override async webSocketClose(ws: WebSocket): Promise<void> {
    try {
      ws.close();
    } catch {
      // already closing/closed
    }
    await this.broadcast(ws);
  }

  /** Hibernation handler: a socket errored — treat it like a close. */
  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.broadcast(ws);
  }

  /**
   * Push a compact notice to every open socket. Reads live state cheaply (meta
   * revision + lease, a proposal-prefix scan for the count, and presence from
   * socket attachments) — never document content. Must only be called *after*
   * any storage transaction has committed, so a rolled-back mutation never
   * notifies. `exclude` drops a socket that is closing/erroring from both the
   * recipient set and the presence roster.
   */
  private async broadcast(exclude?: WebSocket): Promise<void> {
    const sockets = this.ctx.getWebSockets();
    if (!sockets.length) return;
    const meta = await this.ctx.storage.get<StoredMeta>(META_KEY);
    if (!meta) return;
    const proposals = await this.ctx.storage.list<WorkspaceProposal>({
      prefix: PROPOSAL_PREFIX,
    });
    const proposalCount = [...proposals.values()].filter(
      (proposal) =>
        proposal.status === 'pending' ||
        proposal.status === 'partially-accepted' ||
        proposal.status === 'conflicted',
    ).length;
    const notice: WorkspaceNotice = {
      type: 'notice',
      revision: meta.revision,
      proposalCount,
      lease: activeLease(meta),
      presence: this.presenceFrom(sockets, exclude),
    };
    const payload = JSON.stringify(notice);
    for (const ws of sockets) {
      if (ws === exclude) continue;
      try {
        ws.send(payload);
      } catch {
        try {
          ws.close();
        } catch {
          // best-effort drop of a dead socket
        }
      }
    }
  }

  private presenceFrom(
    sockets: WebSocket[],
    exclude?: WebSocket,
  ): WorkspacePresence[] {
    const presence: WorkspacePresence[] = [];
    for (const ws of sockets) {
      if (ws === exclude) continue;
      const attachment = ws.deserializeAttachment() as SocketAttachment | null;
      if (!attachment) continue;
      const kind = sanitizeActorKind(attachment.actor.kind);
      const label = sanitizeActorLabel(attachment.actor.label);
      presence.push({
        kind,
        ...(label ? { label } : {}),
        ...(attachment.pageId ? { pageId: attachment.pageId } : {}),
      });
    }
    return presence;
  }

  async purge(ownerId: string): Promise<void> {
    if (!(await this.isInitialized(ownerId))) return;
    for (const socket of this.ctx.getWebSockets())
      socket.close(1000, 'Account deleted');
    await this.ctx.storage.deleteAll();
  }

  /** True only when this coordinator has been initialized for this owner. */
  async isInitialized(ownerId: string): Promise<boolean> {
    const meta = await this.ctx.storage.get<StoredMeta>(META_KEY);
    if (!meta) return false;
    assertOwner(meta, ownerId);
    return true;
  }

  /** Idempotent, transactionally complete initialization (new or lazy-migrated). */
  async initialize(
    ownerId: string,
    id: string,
    input: TopologyDocumentModel,
  ): Promise<WorkspaceSnapshot> {
    const parsed = parseDoc(input);
    if (!parsed) throw new Error('invalid topology document');
    this.assertDocumentSizes(parsed);
    return this.ctx.storage.transaction(async (tx) => {
      const existing = await tx.get<StoredMeta>(META_KEY);
      if (existing) {
        assertOwner(existing, ownerId);
        return this.snapshotFrom(tx, existing);
      }
      const timestamp = nowIso();
      const { pages, ...head } = parsed;
      const meta: StoredMeta = {
        format: 1,
        id,
        ownerId,
        revision: 0,
        historyFloor: 0,
        createdAt: timestamp,
        updatedAt: timestamp,
        pageIds: pages.map((page) => page.id),
        head,
        requestKeys: [],
      };
      await tx.put(META_KEY, meta);
      for (const page of pages) await tx.put(PAGE_PREFIX + page.id, page);
      return { id, revision: 0, document: parsed, lease: null };
    });
  }

  async getSnapshot(
    ownerId: string,
    since?: number,
  ): Promise<WorkspaceSnapshot> {
    const meta = await this.requiredMeta(this.ctx.storage, ownerId);
    const snapshot = await this.snapshotFrom(this.ctx.storage, meta);
    return since === undefined
      ? snapshot
      : { ...snapshot, changes: await this.changesWithTurns(meta, since) };
  }

  /** See `WorkspaceSnapshot.changes`. */
  private async changesWithTurns(
    meta: StoredMeta,
    since: number,
  ): Promise<WorkspaceChange[] | null> {
    if (since < meta.historyFloor) return null;
    let turns = false;
    let changes: WorkspaceChange[] | null = [];
    let size = 0;
    for (let revision = since + 1; revision <= meta.revision; revision++) {
      const record = await this.ctx.storage.get<
        WorkspaceChange & { superseded?: string[] }
      >(this.changeKey(revision));
      if (!record) return null;
      const { superseded: _replayTargets, ...change } = record;
      turns ||= change.source === 'in-ui-agent';
      size += bytes(change);
      if (revision - since > MAX_FOLLOWED || size > MAX_BATCH_BYTES)
        changes = null;
      changes?.push(change);
      if (turns && !changes) return null;
    }
    return turns ? changes : [];
  }

  async getManifest(ownerId: string): Promise<WorkspaceManifest> {
    const meta = await this.requiredMeta(this.ctx.storage, ownerId);
    const document = await this.loadDocument(this.ctx.storage, meta);
    const proposals = await this.ctx.storage.list<WorkspaceProposal>({
      prefix: PROPOSAL_PREFIX,
    });
    return {
      id: meta.id,
      title: document.title,
      revision: meta.revision,
      operationSchemaRevision: OPERATION_SCHEMA_REVISION,
      historyFloor: meta.historyFloor,
      updatedAt: meta.updatedAt,
      pages: document.pages.map(pageSummary),
      lease: activeLease(meta),
      pendingProposals: [...proposals.values()].filter(
        (proposal) =>
          proposal.status === 'pending' ||
          proposal.status === 'partially-accepted' ||
          proposal.status === 'conflicted',
      ).length,
    };
  }

  async getChanges(
    ownerId: string,
    sinceRevision: number,
    limit = 20,
    includeOperations = false,
  ): Promise<ChangesResult> {
    const meta = await this.requiredMeta(this.ctx.storage, ownerId);
    const boundedLimit = Math.max(
      1,
      Math.min(includeOperations ? 10 : 50, limit),
    );
    if (sinceRevision < meta.historyFloor) {
      return {
        revision: meta.revision,
        historyFloor: meta.historyFloor,
        checkpointRequired: true,
        changes: [],
        nextRevision: null,
      };
    }
    const end = Math.min(meta.revision, sinceRevision + boundedLimit);
    const changes: ChangesResult['changes'] = [];
    let lastRevision = sinceRevision;
    let responseBytes = 0;
    for (let revision = sinceRevision + 1; revision <= end; revision++) {
      const record = await this.ctx.storage.get<
        WorkspaceChange & { superseded?: string[] }
      >(this.changeKey(revision));
      if (!record) continue;
      const { superseded: _replayTargets, ...change } = record;
      if (includeOperations) {
        const changeBytes = bytes(change);
        if (changes.length && responseBytes + changeBytes > MAX_BATCH_BYTES)
          break;
        changes.push(change);
        responseBytes += changeBytes;
      } else {
        const { operations: _operations, ...summary } = change;
        changes.push(summary);
      }
      lastRevision = revision;
    }
    return {
      revision: meta.revision,
      historyFloor: meta.historyFloor,
      checkpointRequired: false,
      changes,
      nextRevision: lastRevision < meta.revision ? lastRevision : null,
    };
  }

  async getElements(
    ownerId: string,
    pageId: string,
    ids: string[] | undefined,
    kinds: ElementKind[] | undefined,
    cursor?: number,
    limit?: number,
    sourcedOnly?: boolean,
  ): Promise<ElementPageResult> {
    const meta = await this.requiredMeta(this.ctx.storage, ownerId);
    if (!meta.pageIds.includes(pageId))
      throw new Error(`unknown page "${pageId}"`);
    const page = await this.ctx.storage.get<Page>(PAGE_PREFIX + pageId);
    if (!page) throw new Error(`workspace page "${pageId}" is unavailable`);
    return elementPage(meta, page, { ids, kinds, cursor, limit, sourcedOnly });
  }

  async applyUserOperations(
    ownerId: string,
    actor: WorkspaceActor,
    request: CommitRequest,
  ): Promise<CommitResult> {
    if (actor.kind !== 'user')
      throw new Error('UI commits require a user actor');
    return this.commit(ownerId, actor, request, 'ui', false);
  }

  async applyAgentOperations(
    ownerId: string,
    actor: WorkspaceActor,
    request: CommitRequest,
  ): Promise<CommitResult> {
    if (actor.kind !== 'agent')
      throw new Error('leased commits require an agent actor');
    return this.commit(ownerId, actor, request, 'agent-lease', true);
  }

  /**
   * Commit one in-app assistant turn as one revision, with no page lease.
   *
   * A lease lets a remote agent write one page for a while; it does not fit a
   * turn the owner started from their own signed-in editor, which may touch
   * several pages and has to land (and be undone) as one change. So this is a
   * separate entry with its own source in the log. Only the chat Durable
   * Object calls it (`worker/chat.ts`): no route and no MCP tool reaches it,
   * and the lease rule for remote agents is unchanged.
   *
   * The state before the turn is kept as a rolling checkpoint in the same
   * transaction, so it exists exactly when the revision does.
   */
  async applyChatTurn(
    ownerId: string,
    actor: WorkspaceActor,
    request: CommitRequest,
    checkpoint: { id: string; name: string },
  ): Promise<CommitResult> {
    if (actor.kind !== 'agent')
      throw new Error('assistant turns require an agent actor');
    if (request.supersede)
      throw new Error('assistant turns never supersede other writes');
    return this.commit(
      ownerId,
      actor,
      request,
      'in-ui-agent',
      false,
      checkpoint,
    );
  }

  /**
   * Settle an operation whose answer was lost: say whether it was committed
   * and, if it was not, make sure a late copy of it never is. `since` is when
   * the operation was made; nothing older in the log can be it.
   */
  async closeOperation(
    ownerId: string,
    operationId: string,
    since: string,
  ): Promise<OperationOutcome> {
    return this.ctx.storage.transaction(async (tx) => {
      const meta = await this.requiredMeta(tx, ownerId);
      const answer = await tx.get<CommitResult>(REQUEST_PREFIX + operationId);
      if (answer)
        return answer.ok
          ? {
              state: 'committed',
              revision: answer.revision,
              summary: answer.summary,
            }
          : { state: 'refused' };
      let older = meta.historyFloor === 0;
      for (let at = meta.revision; at > meta.historyFloor; at--) {
        const change = await tx.get<WorkspaceChange>(this.changeKey(at));
        if (!change) continue;
        if (change.operationId === operationId)
          return {
            state: 'committed',
            revision: change.revision,
            summary: change.summary,
          };
        if (change.createdAt < since) {
          older = true;
          break;
        }
      }
      if (!older) return { state: 'unknown' };
      const closed: CommitResult = {
        ok: false,
        code: 'conflict',
        revision: meta.revision,
        message: 'this operation was given up before it arrived',
      };
      await this.rememberRequest(tx, meta, operationId, closed);
      return { state: 'refused' };
    });
  }

  async propose(
    ownerId: string,
    actor: WorkspaceActor,
    request: CommitRequest,
    title: string,
    rationale?: string,
  ): Promise<ProposalResult> {
    if (actor.kind !== 'agent')
      throw new Error('proposals require an agent actor');
    assertRequestShape(request);
    const titleNorm = normalizeText(title);
    if (!titleNorm) throw new Error('proposal title is required');
    const rationaleNorm =
      rationale === undefined
        ? ''
        : normalizeText(rationale, { multiline: true });
    const result = await this.ctx.storage.transaction(async (tx) => {
      const meta = await this.requiredMeta(tx, ownerId);
      const duplicate = await tx.get<ProposalResult>(
        REQUEST_PREFIX + request.operationId,
      );
      if (duplicate) return duplicate;
      if (request.baseRevision > meta.revision)
        throw new Error(
          `base revision ${request.baseRevision} is ahead of current revision ${meta.revision}`,
        );
      if (request.baseRevision < meta.historyFloor) {
        const result: ProposalResult = {
          ok: false,
          code: 'checkpoint-required',
          revision: meta.revision,
          message: `revision ${request.baseRevision} predates history floor ${meta.historyFloor}`,
        };
        await this.rememberRequest(tx, meta, request.operationId, result);
        return result;
      }
      const document = await this.loadDocument(tx, meta);
      normalizeRequest(request, document);
      const { targets, conflicts } = await this.conflictsSince(
        tx,
        request.baseRevision,
        meta.revision,
        request.operations,
      );
      // Same-author supersede (issue #269): a stale base whose every conflict
      // was last written by this same agent's own accepted work is not a
      // conflict when the agent asked to supersede it.
      const superseded =
        conflicts.length && request.supersede
          ? supersededTargets(conflicts, actor)
          : null;
      const blocked = conflicts.length > 0 && !superseded;
      if (!blocked) {
        try {
          applyOperations(document, request.operations);
        } catch (error) {
          if (!superseded) throw error;
          throw new Error(
            `cannot supersede own writes on revision ${meta.revision}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
      await this.makeProposalRoom(tx);
      const timestamp = nowIso();
      const proposal: WorkspaceProposal = {
        id: `pr_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
        title: titleNorm.slice(0, TEXT_LIMITS.title),
        ...(rationaleNorm
          ? { rationale: rationaleNorm.slice(0, TEXT_LIMITS.rationale) }
          : {}),
        baseRevision: request.baseRevision,
        createdAt: timestamp,
        updatedAt: timestamp,
        createdBy: actor,
        status: blocked ? 'conflicted' : 'pending',
        operations: structuredClone(request.operations),
        summary: summarizeOperations(request.operations),
        ...(blocked ? { conflictingTargets: targets, conflicts } : {}),
        ...(request.supersede ? { supersede: true } : {}),
        ...(superseded ? { superseded } : {}),
      };
      await tx.put(PROPOSAL_PREFIX + proposal.id, proposal);
      const result: ProposalResult = { ok: true, proposal };
      await this.rememberRequest(tx, meta, request.operationId, result);
      return result;
    });
    // A new proposal (or its resolution) changes the pending count editors show.
    await this.broadcast();
    return result;
  }

  async listProposals(
    ownerId: string,
    includeResolved = true,
  ): Promise<ProposalSummary[]> {
    await this.requiredMeta(this.ctx.storage, ownerId);
    const records = await this.ctx.storage.list<WorkspaceProposal>({
      prefix: PROPOSAL_PREFIX,
    });
    return [...records.values()]
      .filter(
        (proposal) =>
          includeResolved ||
          proposal.status === 'pending' ||
          proposal.status === 'partially-accepted' ||
          proposal.status === 'conflicted',
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100)
      .map(proposalSummary);
  }

  async getProposal(ownerId: string, id: string): Promise<WorkspaceProposal> {
    await this.requiredMeta(this.ctx.storage, ownerId);
    const proposal = await this.ctx.storage.get<WorkspaceProposal>(
      PROPOSAL_PREFIX + id,
    );
    if (!proposal) throw new Error(`unknown proposal "${id}"`);
    return proposal;
  }

  async acceptProposal(
    ownerId: string,
    actor: WorkspaceActor,
    id: string,
    operationId: string,
    /** Accept only these operation indices (a coherent subset). Omit to accept
     * the whole proposal. Duplicates and order are normalized. */
    selectedOperationIndices?: number[],
    /** Same-author supersede (issue #269): rebase over conflicts whose last
     * writer is the proposal author's own accepted work. Also honoured when
     * the proposal itself was submitted with `supersede`. */
    supersede = false,
  ): Promise<CommitResult> {
    if (actor.kind !== 'user')
      throw new Error('only a browser user can accept proposals');
    // Captured for the authoring-profile learner (Packet P2): an accepted
    // proposal's operations are AGENT-authored content, even though a user
    // triggered the accept. Recorded after the transaction commits.
    let acceptedForWindow: {
      ops: WorkspaceOperation[];
      revision: number;
    } | null = null;
    const outcome: CommitResult = await this.ctx.storage.transaction(
      async (tx) => {
        const meta = await this.requiredMeta(tx, ownerId);
        const requestKey = REQUEST_PREFIX + operationId;
        const duplicate = await tx.get<CommitResult>(requestKey);
        if (duplicate) return duplicate;
        const proposal = await tx.get<WorkspaceProposal>(PROPOSAL_PREFIX + id);
        if (!proposal) throw new Error(`unknown proposal "${id}"`);
        if (proposal.status === 'accepted')
          return {
            ok: true,
            revision: proposal.acceptedRevision ?? meta.revision,
            rebased: proposal.baseRevision < meta.revision,
            summary: proposal.summary,
          };
        if (proposal.status === 'rejected')
          throw new Error('a rejected proposal cannot be accepted');

        // Resolve which operations this accept applies: a coherent subset when
        // indices are given, otherwise the whole (remaining) proposal.
        const total = proposal.operations.length;
        let opsToApply = proposal.operations;
        let residual: WorkspaceOperation[] = [];
        if (selectedOperationIndices !== undefined) {
          const indices = [...new Set(selectedOperationIndices)].sort(
            (a, b) => a - b,
          );
          if (indices.some((i) => !Number.isInteger(i) || i < 0 || i >= total))
            throw new Error('selected operation index out of range');
          if (indices.length === 0)
            throw new Error('no operations selected for acceptance');
          if (indices.length < total) {
            const depErrors = subsetDependencyErrors(
              proposal.operations,
              indices,
            );
            if (depErrors.length) {
              const missing = [...new Set(depErrors.map((e) => e.missingId))];
              const result: CommitResult = {
                ok: false,
                code: 'incoherent-subset',
                revision: meta.revision,
                message: `selected operations reference ${missing
                  .map((m) => `"${m}"`)
                  .join(', ')}, which only unselected operations create`,
                missingDependencies: missing,
              };
              await this.rememberRequest(tx, meta, operationId, result);
              return result;
            }
            const chosen = new Set(indices);
            opsToApply = proposal.operations.filter((_, i) => chosen.has(i));
            residual = proposal.operations.filter((_, i) => !chosen.has(i));
          }
        }

        if (proposal.baseRevision < meta.historyFloor) {
          const result: CommitResult = {
            ok: false,
            code: 'checkpoint-required',
            revision: meta.revision,
            message: 'proposal base revision is older than retained history',
          };
          await this.rememberRequest(tx, meta, operationId, result);
          return result;
        }
        const result = await this.commitWithin(
          tx,
          meta,
          actor,
          {
            baseRevision: proposal.baseRevision,
            operationId,
            operations: opsToApply,
            ...(supersede || proposal.supersede ? { supersede: true } : {}),
          },
          'proposal',
          {
            proposalId: id,
            author: proposal.createdBy,
            sessionId: proposal.createdBy.sessionId,
            guidanceConsultedBefore: proposal.createdBy.guidanceConsultedBefore,
            conflictMessage:
              'proposal overlaps changes committed after its base revision',
          },
        );
        if (!result.ok && result.code === 'conflict') {
          proposal.status = 'conflicted';
          proposal.conflictingTargets = result.conflictingTargets ?? [];
          proposal.conflicts = result.conflicts ?? [];
          delete proposal.superseded;
          proposal.updatedAt = nowIso();
          await tx.put(PROPOSAL_PREFIX + id, proposal);
        }
        if (result.ok) {
          // The learner is about the owner's own agents, not the assistant.
          if (proposal.createdBy.id !== assistantActor(ownerId).id)
            acceptedForWindow = { ops: opsToApply, revision: result.revision };
          proposal.updatedAt = nowIso();
          delete proposal.conflictingTargets;
          delete proposal.conflicts;
          if (result.superseded) proposal.superseded = result.superseded;
          else delete proposal.superseded;
          if (residual.length) {
            // Partial acceptance: keep the remainder reviewable, rebased onto the
            // revision the accepted subset just produced (the residual ops were
            // authored to run after the accepted ones), so its next accept/view
            // re-validates against the new canonical state.
            proposal.operations = residual;
            proposal.summary = summarizeOperations(residual);
            proposal.baseRevision = result.revision;
            proposal.status = 'partially-accepted';
            proposal.acceptedRevision = result.revision;
          } else {
            proposal.status = 'accepted';
            proposal.acceptedRevision = result.revision;
          }
          await tx.put(PROPOSAL_PREFIX + id, proposal);
        }
        return result;
      },
    );
    // Revision and/or proposal status may have changed — notify open editors.
    await this.broadcast();
    // Authoring-profile learner (Packet P2): record the agent-authored accept
    // as a window entry, gated + best-effort so it never affects the response.
    if (acceptedForWindow && profilesEnabled(this.env)) {
      const captured: { ops: WorkspaceOperation[]; revision: number } =
        acceptedForWindow;
      await this.recordAgentWindow(captured.ops, captured.revision);
    }
    return outcome;
  }

  async rejectProposal(
    ownerId: string,
    actor: WorkspaceActor,
    id: string,
  ): Promise<WorkspaceProposal> {
    if (actor.kind !== 'user')
      throw new Error('only a browser user can reject proposals');
    const proposal = await this.ctx.storage.transaction(async (tx) => {
      await this.requiredMeta(tx, ownerId);
      const record = await tx.get<WorkspaceProposal>(PROPOSAL_PREFIX + id);
      if (!record) throw new Error(`unknown proposal "${id}"`);
      if (record.status === 'accepted')
        throw new Error('an accepted proposal cannot be rejected');
      record.status = 'rejected';
      record.updatedAt = nowIso();
      await tx.put(PROPOSAL_PREFIX + id, record);
      return record;
    });
    // The pending proposal count dropped — notify open editors.
    await this.broadcast();
    return proposal;
  }

  /** Snapshot the current document as a named checkpoint. Agents may checkpoint
   * (e.g. before a risky batch); restore/fork remain browser-owner actions. */
  async createCheckpoint(
    ownerId: string,
    actor: WorkspaceActor,
    name: string,
  ): Promise<CheckpointSummary> {
    if (actor.kind === 'system')
      throw new Error('system actors cannot create checkpoints');
    const trimmed = normalizeText(String(name ?? ''));
    if (!trimmed) throw new Error('checkpoint name is required');
    if (trimmed.length > TEXT_LIMITS.checkpointName)
      throw new Error(
        `checkpoint name exceeds ${TEXT_LIMITS.checkpointName} characters`,
      );
    const summary = await this.ctx.storage.transaction(async (tx) => {
      const meta = await this.requiredMeta(tx, ownerId);
      const ids = meta.checkpointIds ?? [];
      // Hard cap: never silently evict a named checkpoint — the owner deletes one.
      if (ids.length >= MAX_CHECKPOINTS)
        throw new Error(
          `checkpoint limit (${MAX_CHECKPOINTS}) reached — delete one before creating another`,
        );
      const document = await this.loadDocument(tx, meta);
      // Copies are of an already-valid document, but assert before any write so
      // an oversize state fails visibly rather than mid-mutation.
      this.assertDocumentSizes(document);
      const id = crypto.randomUUID();
      const record = await this.writeCheckpoint(tx, document, {
        id,
        name: trimmed,
        createdBy: actor,
        revision: meta.revision,
      });
      meta.checkpointIds = [...ids, id];
      await tx.put(META_KEY, meta);
      return checkpointSummary(record);
    });
    // Authoring-profile learner (Packet P2): a checkpoint is the persistence
    // guardrail — user corrections that survived to here are emitted as one
    // compact structured outcome each, off the response path via waitUntil.
    // Gated: when PROFILES_ENABLED is unset this is a no-op and the checkpoint
    // response is unchanged.
    this.scheduleAuthoringOutcomes();
    return summary;
  }

  /** Store a copy of `document` under the checkpoint keys (list it yourself). */
  private async writeCheckpoint(
    tx: WorkspaceStorage,
    document: TopologyDocumentModel,
    fields: Pick<
      StoredCheckpoint,
      'id' | 'name' | 'createdBy' | 'revision' | 'assistant'
    >,
  ): Promise<StoredCheckpoint> {
    const { pages, ...head } = document;
    const record: StoredCheckpoint = {
      ...fields,
      createdAt: nowIso(),
      pageIds: pages.map((page) => page.id),
      head,
    };
    for (const page of pages)
      await tx.put(this.checkpointPageKey(record.id, page.id), page);
    await tx.put(CHECKPOINT_PREFIX + record.id, record);
    return record;
  }

  private async removeCheckpoint(
    tx: WorkspaceStorage,
    record: StoredCheckpoint,
  ): Promise<void> {
    for (const pageId of record.pageIds)
      await tx.delete(this.checkpointPageKey(record.id, pageId));
    await tx.delete(CHECKPOINT_PREFIX + record.id);
  }

  /** Keep the state before an assistant turn, dropping the oldest such copy
   * past `MAX_ASSISTANT_CHECKPOINTS`. */
  private async keepAssistantCheckpoint(
    tx: WorkspaceStorage,
    meta: StoredMeta,
    before: TopologyDocumentModel,
    revision: number,
    actor: WorkspaceActor,
    checkpoint: { id: string; name: string },
  ): Promise<void> {
    await this.writeCheckpoint(tx, before, {
      id: checkpoint.id,
      name:
        normalizeText(checkpoint.name).slice(0, TEXT_LIMITS.checkpointName) ||
        'Before an assistant change',
      createdBy: actor,
      revision,
      assistant: true,
    });
    const ids = [...(meta.assistantCheckpointIds ?? []), checkpoint.id];
    while (ids.length > MAX_ASSISTANT_CHECKPOINTS) {
      const old = ids.shift();
      const record = old
        ? await tx.get<StoredCheckpoint>(CHECKPOINT_PREFIX + old)
        : undefined;
      if (record) await this.removeCheckpoint(tx, record);
    }
    meta.assistantCheckpointIds = ids;
    await tx.put(META_KEY, meta);
  }

  async listCheckpoints(ownerId: string): Promise<CheckpointSummary[]> {
    const meta = await this.requiredMeta(this.ctx.storage, ownerId);
    const summaries: CheckpointSummary[] = [];
    for (const id of [
      ...(meta.checkpointIds ?? []),
      ...(meta.assistantCheckpointIds ?? []),
    ]) {
      const record = await this.ctx.storage.get<StoredCheckpoint>(
        CHECKPOINT_PREFIX + id,
      );
      if (record) summaries.push(checkpointSummary(record));
    }
    return summaries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async deleteCheckpoint(
    ownerId: string,
    actor: WorkspaceActor,
    id: string,
  ): Promise<void> {
    if (actor.kind !== 'user')
      throw new Error('only a browser user can delete checkpoints');
    return this.ctx.storage.transaction(async (tx) => {
      const meta = await this.requiredMeta(tx, ownerId);
      const record = await tx.get<StoredCheckpoint>(CHECKPOINT_PREFIX + id);
      if (!record) throw new Error(`unknown checkpoint "${id}"`);
      await this.removeCheckpoint(tx, record);
      meta.checkpointIds = (meta.checkpointIds ?? []).filter(
        (candidate) => candidate !== id,
      );
      if (record.assistant)
        meta.assistantCheckpointIds = (
          meta.assistantCheckpointIds ?? []
        ).filter((candidate) => candidate !== id);
      await tx.put(META_KEY, meta);
    });
  }

  /** Restore a checkpoint forward-only: the checkpoint document is diffed against
   * the current state and applied as one new attributed revision. History is
   * never rewritten. Idempotent per operationId. With `expectedRevision` it is
   * refused once the workspace has moved on from there. */
  async restoreCheckpoint(
    ownerId: string,
    actor: WorkspaceActor,
    id: string,
    operationId: string,
    expectedRevision?: number,
  ): Promise<CommitResult> {
    if (actor.kind !== 'user')
      throw new Error('only a browser user can restore checkpoints');
    const restored = await this.ctx.storage.transaction(async (tx) => {
      const meta = await this.requiredMeta(tx, ownerId);
      const duplicate = await tx.get<CommitResult>(
        REQUEST_PREFIX + operationId,
      );
      if (duplicate) return duplicate;
      if (expectedRevision !== undefined && expectedRevision !== meta.revision)
        return {
          ok: false,
          code: 'conflict',
          revision: meta.revision,
          message: `the workspace is at revision ${meta.revision}, not ${expectedRevision}`,
        } satisfies CommitResult;
      const target = await this.loadCheckpointDocument(tx, id);
      this.assertDocumentSizes(target);
      const current = await this.loadDocument(tx, meta);
      const operations = diffDocuments(current, target);
      if (!operations.length) {
        const result: CommitResult = {
          ok: true,
          revision: meta.revision,
          rebased: false,
          summary: summarizeOperations([]),
        };
        await this.rememberRequest(tx, meta, operationId, result);
        return result;
      }
      // Applied as one revision, bypassing the client batch-size cap (this is a
      // trusted, server-computed whole-document replace, not a client batch).
      const revision = meta.revision + 1;
      const timestamp = nowIso();
      const change: WorkspaceChange = {
        revision,
        baseRevision: meta.revision,
        operationId,
        actor,
        source: 'restore',
        createdAt: timestamp,
        summary: summarizeOperations(operations),
        operations: structuredClone(operations),
      };
      await this.saveDocument(tx, meta, current, target, revision, timestamp);
      await tx.put(this.changeKey(revision), change);
      await this.compactHistory(tx, meta, revision);
      const result: CommitResult = {
        ok: true,
        revision,
        rebased: false,
        summary: change.summary,
      };
      await this.rememberRequest(tx, meta, operationId, result);
      return result;
    });
    // A successful restore may have produced a new revision — notify editors.
    if (restored.ok) await this.broadcast();
    return restored;
  }

  /** The checkpoint's full document — used by the fork path to seed a new
   * workspace via the normal initialize flow. */
  async getCheckpointDocument(
    ownerId: string,
    id: string,
  ): Promise<TopologyDocumentModel> {
    await this.requiredMeta(this.ctx.storage, ownerId);
    return this.loadCheckpointDocument(this.ctx.storage, id);
  }

  async grantPageLease(
    ownerId: string,
    actor: WorkspaceActor,
    pageId: string,
    ttlSeconds = 600,
  ): Promise<WorkspaceLease> {
    if (actor.kind !== 'user')
      throw new Error('only a browser user can grant an agent lease');
    const leaseResult = await this.ctx.storage.transaction(async (tx) => {
      const meta = await this.requiredMeta(tx, ownerId);
      if (!meta.pageIds.includes(pageId))
        throw new Error(`unknown page "${pageId}"`);
      const ttl = Math.max(60, Math.min(900, Math.round(ttlSeconds)));
      const granted = new Date();
      const lease: WorkspaceLease = {
        id: `lease_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        scope: { kind: 'page', pageId },
        grantedBy: actor,
        grantedAt: granted.toISOString(),
        expiresAt: new Date(granted.getTime() + ttl * 1000).toISOString(),
      };
      meta.lease = lease;
      meta.updatedAt = nowIso();
      await tx.put(META_KEY, meta);
      return lease;
    });
    // The lease field changed — notify open editors so suggest-only vs.
    // leased state updates without waiting for the next poll.
    await this.broadcast();
    return leaseResult;
  }

  async revokeLease(ownerId: string, actor: WorkspaceActor): Promise<boolean> {
    if (actor.kind !== 'user')
      throw new Error('only a browser user can revoke an agent lease');
    const hadLease = await this.ctx.storage.transaction(async (tx) => {
      const meta = await this.requiredMeta(tx, ownerId);
      const existed = Boolean(meta.lease);
      delete meta.lease;
      meta.updatedAt = nowIso();
      await tx.put(META_KEY, meta);
      return existed;
    });
    await this.broadcast();
    return hadLease;
  }

  private async commit(
    ownerId: string,
    actor: WorkspaceActor,
    request: CommitRequest,
    source: WorkspaceChange['source'],
    requireLease: boolean,
    /** Keep the state before this commit as an assistant checkpoint. */
    checkpoint?: { id: string; name: string },
  ): Promise<CommitResult> {
    assertRequestShape(request);
    const { result, created } = await this.ctx.storage.transaction(
      async (tx) => {
        const meta = await this.requiredMeta(tx, ownerId);
        const duplicate = await tx.get<CommitResult>(
          REQUEST_PREFIX + request.operationId,
        );
        if (duplicate) return { result: duplicate, created: false };
        if (requireLease) {
          const lease = activeLease(meta);
          if (!lease) {
            const expired = Boolean(meta.lease);
            const result: CommitResult = {
              ok: false,
              code: expired ? 'lease-expired' : 'lease-required',
              revision: meta.revision,
              message: expired
                ? 'the UI-granted agent lease has expired'
                : 'suggest-only mode is active; submit a proposal or request a UI-granted lease',
            };
            await this.rememberRequest(tx, meta, request.operationId, result);
            return { result, created: false };
          }
          if (
            !request.operations.every((operation) =>
              pageScoped(operation, lease.scope.pageId),
            )
          ) {
            const result: CommitResult = {
              ok: false,
              code: 'out-of-scope',
              revision: meta.revision,
              message: `agent lease is limited to page "${lease.scope.pageId}"`,
            };
            await this.rememberRequest(tx, meta, request.operationId, result);
            return { result, created: false };
          }
        }
        const previous = meta.revision;
        const before = checkpoint ? await this.loadDocument(tx, meta) : null;
        const result = await this.commitWithin(
          tx,
          meta,
          actor,
          request,
          source,
          {},
        );
        const created = result.ok && result.revision > previous;
        if (created && before && checkpoint)
          await this.keepAssistantCheckpoint(
            tx,
            meta,
            before,
            previous,
            actor,
            checkpoint,
          );
        return { result, created };
      },
    );
    // A retry acknowledged from the cache or log must not emit another
    // notice or teach the profile learner a second time.
    if (!created) return result;
    // Broadcast only after the transaction commits, and only when a revision
    // was actually created — a conflict/lease rejection changes no state.
    if (result.ok) await this.broadcast();
    // Authoring-profile learner (Packet P2), strictly gated + best-effort. A
    // leased agent commit is agent authorship; a UI commit may be the user's
    // correction of earlier agent authorship. When PROFILES_ENABLED is unset
    // this branch is never entered, so the response is unchanged.
    if (result.ok && profilesEnabled(this.env)) {
      if (source === 'agent-lease')
        await this.recordAgentWindow(request.operations, result.revision);
      else if (source === 'ui')
        await this.markAgentCorrection(request.operations);
    }
    return result;
  }

  private async commitWithin(
    tx: WorkspaceStorage,
    meta: StoredMeta,
    actor: WorkspaceActor,
    request: CommitRequest,
    source: WorkspaceChange['source'],
    options: {
      proposalId?: string;
      /** The content author when it is not `actor` (an accepted proposal's
       * creator). Recorded on the change and used for same-author supersede. */
      author?: WorkspaceActor;
      sessionId?: string;
      guidanceConsultedBefore?: boolean;
      conflictMessage?: string;
    },
  ): Promise<CommitResult> {
    const { proposalId, conflictMessage } = options;
    const author = options.author ?? actor;
    assertRequestShape(request);
    const current = await this.loadDocument(tx, meta);
    normalizeRequest(request, current);
    if (request.baseRevision > meta.revision)
      throw new Error(
        `base revision ${request.baseRevision} is ahead of current revision ${meta.revision}`,
      );
    if (request.baseRevision < meta.historyFloor) {
      const result: CommitResult = {
        ok: false,
        code: 'checkpoint-required',
        revision: meta.revision,
        message: `revision ${request.baseRevision} predates history floor ${meta.historyFloor}`,
      };
      await this.rememberRequest(tx, meta, request.operationId, result);
      return result;
    }
    const { targets, conflicts, turns, replay } = await this.conflictsSince(
      tx,
      request.baseRevision,
      meta.revision,
      request.operations,
      proposalId ? undefined : { operationId: request.operationId, source },
    );
    if (replay) return replay;
    const conflictResult = (message: string): CommitResult => ({
      ok: false,
      code: 'conflict',
      revision: meta.revision,
      message,
      conflictingTargets: targets,
      conflicts,
    });
    // Same-author supersede (issue #269): every conflicting target was last
    // written by this author's own accepted proposal or direct commit, and
    // none collides with a removal — the incoming values replace them. For
    // the owner's editor that takes in what they had the assistant do.
    const superseded =
      conflicts.length && request.supersede
        ? supersededTargets(
            conflicts,
            author,
            source === 'ui' ? turns : undefined,
          )
        : null;
    if (conflicts.length && !superseded) {
      const result = conflictResult(
        conflictMessage ??
          'operations overlap changes committed after their base revision',
      );
      await this.rememberRequest(tx, meta, request.operationId, result);
      return result;
    }
    let next: TopologyDocumentModel;
    try {
      next = applyOperations(current, request.operations);
    } catch (error) {
      if (!superseded) throw error;
      const result = conflictResult(
        `cannot supersede own writes on revision ${meta.revision}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      await this.rememberRequest(tx, meta, request.operationId, result);
      return result;
    }
    // Different elements do not overlap, yet one can need the other: a link to
    // a node that was removed meanwhile. Nobody reviews an assistant turn
    // before it lands, so such a one goes to review instead.
    if (source === 'in-ui-agent' && request.baseRevision < meta.revision) {
      const [broken] = errorsBeyond(documentErrors(current), next);
      if (broken) {
        const result = conflictResult(
          `the changes no longer fit the diagram: ${broken}`,
        );
        await this.rememberRequest(tx, meta, request.operationId, result);
        return result;
      }
    }
    this.assertDocumentSizes(next);
    const revision = meta.revision + 1;
    const timestamp = nowIso();
    const change: WorkspaceChange = {
      revision,
      baseRevision: request.baseRevision,
      operationId: request.operationId,
      actor,
      source,
      createdAt: timestamp,
      summary: summarizeOperations(request.operations),
      operations: structuredClone(request.operations),
      ...(proposalId ? { proposalId } : {}),
      ...(options.author ? { author: options.author } : {}),
      ...revisionActivity(actor, options),
    };
    await this.saveDocument(tx, meta, current, next, revision, timestamp);
    await tx.put(this.changeKey(revision), {
      ...change,
      ...(superseded ? { superseded } : {}),
    });
    await this.compactHistory(tx, meta, revision);
    const result: CommitResult = {
      ok: true,
      revision,
      rebased: request.baseRevision < revision - 1,
      summary: change.summary,
      ...(superseded ? { superseded } : {}),
    };
    await this.rememberRequest(tx, meta, request.operationId, result);
    return result;
  }

  private async requiredMeta(
    storage: WorkspaceStorage,
    ownerId: string,
  ): Promise<StoredMeta> {
    const meta = await storage.get<StoredMeta>(META_KEY);
    if (!meta) throw new Error('workspace is not initialized');
    assertOwner(meta, ownerId);
    return meta;
  }

  private async snapshotFrom(
    storage: WorkspaceStorage,
    meta: StoredMeta,
  ): Promise<WorkspaceSnapshot> {
    return {
      id: meta.id,
      revision: meta.revision,
      document: await this.loadDocument(storage, meta),
      lease: activeLease(meta),
    };
  }

  private async loadDocument(
    storage: WorkspaceStorage,
    meta: StoredMeta,
  ): Promise<TopologyDocumentModel> {
    const pages: Page[] = [];
    for (const id of meta.pageIds) {
      const page = await storage.get<Page>(PAGE_PREFIX + id);
      if (!page) throw new Error(`workspace page "${id}" is unavailable`);
      pages.push(page);
    }
    const parsed = parseDoc({ ...meta.head, pages });
    if (!parsed) throw new Error('stored workspace document is invalid');
    return parsed;
  }

  private checkpointPageKey(id: string, pageId: string): string {
    return `${CHECKPOINT_PREFIX}${id}:page:${pageId}`;
  }

  private async loadCheckpointDocument(
    storage: WorkspaceStorage,
    id: string,
  ): Promise<TopologyDocumentModel> {
    const record = await storage.get<StoredCheckpoint>(CHECKPOINT_PREFIX + id);
    if (!record) throw new Error(`unknown checkpoint "${id}"`);
    const pages: Page[] = [];
    for (const pageId of record.pageIds) {
      const page = await storage.get<Page>(this.checkpointPageKey(id, pageId));
      if (!page) throw new Error(`checkpoint page "${pageId}" is unavailable`);
      pages.push(page);
    }
    const parsed = parseDoc({ ...record.head, pages });
    if (!parsed) throw new Error('stored checkpoint document is invalid');
    return parsed;
  }

  private async saveDocument(
    storage: WorkspaceStorage,
    meta: StoredMeta,
    current: TopologyDocumentModel,
    next: TopologyDocumentModel,
    revision: number,
    timestamp: string,
  ): Promise<void> {
    const nextIds = new Set(next.pages.map((page) => page.id));
    for (const page of current.pages)
      if (!nextIds.has(page.id)) await storage.delete(PAGE_PREFIX + page.id);
    const currentById = new Map(current.pages.map((page) => [page.id, page]));
    for (const page of next.pages) {
      if (JSON.stringify(currentById.get(page.id)) !== JSON.stringify(page))
        await storage.put(PAGE_PREFIX + page.id, page);
    }
    const { pages, ...head } = next;
    meta.head = head;
    meta.pageIds = pages.map((page) => page.id);
    meta.revision = revision;
    meta.updatedAt = timestamp;
    await storage.put(META_KEY, meta);
  }

  private assertPageSizes(pages: Page[]): void {
    for (const page of pages)
      if (bytes(page) > MAX_PAGE_BYTES)
        throw new Error(
          `page "${page.id}" exceeds the 1.8 MiB workspace page limit`,
        );
  }

  private assertDocumentSizes(document: TopologyDocumentModel): void {
    this.assertPageSizes(document.pages);
    const { pages: _pages, ...head } = document;
    if (bytes(head) > MAX_META_BYTES)
      throw new Error('document metadata exceeds the 1.8 MiB workspace limit');
  }

  /**
   * Conflicts between `incoming` (authored against `baseRevision`) and every
   * revision committed since. `targets` is the sorted conflicting-target list
   * (the compatibility shape); `conflicts` attributes each target to the last
   * committed write behind it (issue #269). Identical field writes commute
   * and appear in neither.
   */
  private async conflictsSince(
    storage: WorkspaceStorage,
    baseRevision: number,
    currentRevision: number,
    incoming: WorkspaceOperation[],
    directCommit?: Pick<WorkspaceChange, 'operationId' | 'source'>,
  ): Promise<{
    targets: string[];
    conflicts: ConflictAttribution[];
    /** The revisions among them that are assistant turns. */
    turns: ReadonlySet<number>;
    replay?: CommitResult;
  }> {
    const committed: CommittedChange[] = [];
    const turns = new Set<number>();
    for (
      let revision = baseRevision + 1;
      revision <= currentRevision;
      revision++
    ) {
      const change = await storage.get<
        WorkspaceChange & { superseded?: string[] }
      >(this.changeKey(revision));
      if (!change) continue;
      // The request cache can expire before retained history (#305). A
      // repeated commit must be in this already-bounded scan, even when it
      // originally rebased. Older bases were refused at the history floor.
      if (
        directCommit &&
        change.operationId === directCommit.operationId &&
        change.source === directCommit.source &&
        change.baseRevision === baseRevision
      ) {
        return {
          targets: [],
          conflicts: [],
          turns,
          replay: {
            ok: true,
            revision: change.revision,
            rebased: change.baseRevision < change.revision - 1,
            summary: change.summary,
            ...(change.superseded ? { superseded: change.superseded } : {}),
          },
        };
      }
      if (change.source === 'in-ui-agent') turns.add(change.revision);
      const author = await this.changeAuthor(storage, change);
      committed.push({
        revision: change.revision,
        operationId: change.operationId,
        ...(change.proposalId ? { proposalId: change.proposalId } : {}),
        ...(author ? { author } : {}),
        operations: change.operations,
      });
    }
    const conflicts = conflictAttribution(incoming, committed);
    return {
      targets: conflicts.map((conflict) => conflict.target),
      conflicts,
      turns,
    };
  }

  /**
   * The content author of a committed change: the recorded `author` (accepted
   * proposals since issue #269), else the proposal's creator for an older
   * proposal-sourced record whose proposal is still retained, else the
   * committing actor for a direct commit. Undefined when unrecoverable, which
   * makes the change un-supersedable.
   */
  private async changeAuthor(
    storage: WorkspaceStorage,
    change: WorkspaceChange,
  ): Promise<WorkspaceActor | undefined> {
    if (change.author) return change.author;
    if (change.source !== 'proposal') return change.actor;
    if (!change.proposalId) return undefined;
    const proposal = await storage.get<WorkspaceProposal>(
      PROPOSAL_PREFIX + change.proposalId,
    );
    return proposal?.createdBy;
  }

  private async makeProposalRoom(storage: WorkspaceStorage): Promise<void> {
    const records = await storage.list<WorkspaceProposal>({
      prefix: PROPOSAL_PREFIX,
    });
    const proposals = [...records.entries()];
    const unresolved = proposals.filter(
      ([, proposal]) =>
        proposal.status === 'pending' || proposal.status === 'conflicted',
    );
    if (unresolved.length >= MAX_PENDING_PROPOSALS)
      throw new Error(
        `workspace already has ${MAX_PENDING_PROPOSALS} unresolved proposals`,
      );
    if (proposals.length < MAX_PROPOSALS) return;
    const resolved = proposals
      .filter(
        ([, proposal]) =>
          proposal.status === 'accepted' || proposal.status === 'rejected',
      )
      .sort((a, b) => a[1].updatedAt.localeCompare(b[1].updatedAt));
    while (records.size >= MAX_PROPOSALS && resolved.length) {
      const oldest = resolved.shift();
      if (!oldest) break;
      await storage.delete(oldest[0]);
      records.delete(oldest[0]);
    }
    if (records.size >= MAX_PROPOSALS)
      throw new Error(`workspace proposal limit (${MAX_PROPOSALS}) reached`);
  }

  private async compactHistory(
    storage: WorkspaceStorage,
    meta: StoredMeta,
    revision: number,
  ): Promise<void> {
    const newFloor = Math.max(0, revision - HISTORY_LIMIT);
    if (newFloor <= meta.historyFloor) return;
    for (let old = meta.historyFloor + 1; old <= newFloor; old++)
      await storage.delete(this.changeKey(old));
    meta.historyFloor = newFloor;
    await storage.put(META_KEY, meta);
  }

  private async rememberRequest(
    storage: WorkspaceStorage,
    meta: StoredMeta,
    operationId: string,
    result: unknown,
  ): Promise<void> {
    const key = REQUEST_PREFIX + operationId;
    await storage.put(key, result);
    meta.requestKeys = [
      ...meta.requestKeys.filter((candidate) => candidate !== key),
      key,
    ];
    while (meta.requestKeys.length > REQUEST_LIMIT) {
      const old = meta.requestKeys.shift();
      if (old) await storage.delete(old);
    }
    await storage.put(META_KEY, meta);
  }

  private changeKey(revision: number): string {
    return CHANGE_PREFIX + String(revision).padStart(12, '0');
  }

  /* ── authoring-profile learner (Packet P2, observe-only) ──────────────
   *
   * Everything below is BEST-EFFORT and only runs when PROFILES_ENABLED is on.
   * It records agent authorship, marks user corrections that overlap it, and —
   * gated on the persistence checkpoint — emits one compact structured outcome
   * per corrected window to the owner's AuthoringProfile DO. It never blocks or
   * alters a commit/accept/checkpoint response, never sends raw documents or
   * operations off-DO, and swallows every failure. */

  private agentWindowKey(revision: number): string {
    return AGENT_WINDOW_PREFIX + String(revision).padStart(12, '0');
  }

  /**
   * Record agent authorship at `revision`: the targets it touched, a compacted
   * copy of the agent operations, and the agent-authored document as the
   * baseline a later user correction is diffed against. Bounded — the oldest
   * entry is evicted past `MAX_AGENT_WINDOW`. Best-effort: any failure is
   * swallowed so authorship-bookkeeping never affects the commit that already
   * succeeded.
   */
  private async recordAgentWindow(
    operations: WorkspaceOperation[],
    revision: number,
  ): Promise<void> {
    try {
      const meta = await this.ctx.storage.get<StoredMeta>(META_KEY);
      if (!meta) return;
      const baseline = await this.loadDocument(this.ctx.storage, meta);
      const targets = [...new Set(operations.flatMap(operationTargets))];
      // Compact the captured ops: keep them for target-overlap analysis, but
      // drop them past the bounds (targets alone still detect overlap).
      const compactOps =
        operations.length <= MAX_AGENT_WINDOW_OPS &&
        bytes(operations) <= MAX_AGENT_WINDOW_OPS_BYTES
          ? structuredClone(operations)
          : [];
      const record: AgentWindowRecord = {
        revision,
        targets,
        operations: compactOps,
        baseline,
        corrected: false,
        correctionTargets: [],
        createdAt: nowIso(),
      };
      const existing = await this.ctx.storage.list<AgentWindowRecord>({
        prefix: AGENT_WINDOW_PREFIX,
      });
      const keys = [...existing.keys()].sort();
      // Keys are zero-padded by revision, so the lexicographically smallest is
      // the oldest — evict oldest-first to make room for the new entry.
      while (keys.length >= MAX_AGENT_WINDOW) {
        const oldest = keys.shift();
        if (oldest) await this.ctx.storage.delete(oldest);
      }
      await this.ctx.storage.put(this.agentWindowKey(revision), record);
    } catch {
      // best-effort — learning must never affect editing
    }
  }

  /**
   * Mark any agent-authorship window whose targets a user commit overlapped as
   * corrected, accumulating the overlapping targets (bounded). One editing
   * burst of several user commits therefore folds into a single corrected
   * window → a single emitted outcome at the next checkpoint. Best-effort.
   */
  private async markAgentCorrection(
    operations: WorkspaceOperation[],
  ): Promise<void> {
    try {
      const entries = await this.ctx.storage.list<AgentWindowRecord>({
        prefix: AGENT_WINDOW_PREFIX,
      });
      if (!entries.size) return;
      const userTargets = operations.flatMap(operationTargets);
      for (const [key, entry] of entries) {
        // Overlap against the captured agent ops when present, else fall back
        // to a direct target-set comparison (ops may have been compacted out).
        const overlap = entry.operations.length
          ? conflictingTargets(operations, entry.operations)
          : userTargets.filter((t) => entry.targets.includes(t));
        if (!overlap.length) continue;
        const nextTargets = [
          ...new Set([...entry.correctionTargets, ...overlap]),
        ].slice(0, MAX_AGENT_CORRECTION_TARGETS);
        const updated: AgentWindowRecord = {
          ...entry,
          corrected: true,
          correctionTargets: nextTargets,
        };
        await this.ctx.storage.put(key, updated);
      }
    } catch {
      // best-effort
    }
  }

  /** Gate + schedule outcome emission off the checkpoint response path. */
  private scheduleAuthoringOutcomes(): void {
    if (!profilesEnabled(this.env)) return;
    this.ctx.waitUntil(this.emitAuthoringOutcomes());
  }

  /**
   * For every corrected agent-authorship window, compute the settled difference
   * from the agent baseline to the current document, run P1 feature extraction,
   * and — if the correction carried a real semantic change and survived to this
   * checkpoint — send ONE compact outcome to the owner's profile DO. Each
   * window is consumed (deleted) whether or not it emitted, so a burst yields
   * exactly one outcome and nothing is re-counted at a later checkpoint. The
   * whole method is wrapped so a failure anywhere is swallowed.
   */
  private async emitAuthoringOutcomes(): Promise<void> {
    try {
      const meta = await this.ctx.storage.get<StoredMeta>(META_KEY);
      if (!meta) return;
      const entries = await this.ctx.storage.list<AgentWindowRecord>({
        prefix: AGENT_WINDOW_PREFIX,
      });
      const corrected = [...entries.entries()].filter(([, e]) => e.corrected);
      if (!corrected.length) return;
      const current = await this.loadDocument(this.ctx.storage, meta);
      for (const [key, entry] of corrected) {
        try {
          // The settled difference (proposal: "only the settled difference is
          // evaluated"). An empty diff means the correction was reverted before
          // the checkpoint — it did not survive, so nothing is learned.
          const settled = diffDocuments(entry.baseline, current);
          if (!settled.length) continue;
          const features = extractFeatures(settled, {
            document: current,
            agentDocument: entry.baseline,
            agentOperations: entry.operations,
          });
          const { addedTraits, removedTraits } = features.correction;
          // A purely cosmetic settled change (no trait added or removed) is
          // evidence at most, never a candidate — skip it.
          if (!addedTraits.length && !removedTraits.length) continue;
          const outcome: AuthoringOutcome = {
            archetype: features.archetype,
            addedTraits,
            removedTraits,
            scope: { kind: 'user' },
            sourceRevisionRef: `${meta.id}@r${entry.revision}`,
            documentRef: meta.id,
            summary: features.correction.summary,
          };
          const ns = this.env.AUTHORING_PROFILE;
          const stub = ns.get(
            ns.idFromName(meta.ownerId),
          ) as unknown as AuthoringProfileRpc;
          await stub.recordOutcome(meta.ownerId, outcome);
        } catch {
          // best-effort per entry
        } finally {
          // Consume the window either way: one burst → at most one outcome, and
          // never a retry storm at the next checkpoint.
          await this.ctx.storage.delete(key);
        }
      }
    } catch {
      // best-effort — learning must never affect editing
    }
  }
}
