/**
 * Per-owner directory and private-draft registry. New drafts and workspace
 * directories use the stable `idFromName("user-id:<numeric-id>")`. The
 * pre-uid `idFromName("user:<login>")` name is a read-only migration source
 * so a GitHub login rename cannot orphan drafts. Both decouple owner state
 * from the ephemeral per-session `McpAgent` DO.
 *
 * It exposes exactly the `DocStorage` slice `persist-store` needs, so the same
 * rehydrate/persist logic runs unchanged against a registry stub over RPC.
 */
import {
  ACCOUNT_VERSION,
  currentRegistryName,
} from '../src/mcp/registry-address.js';
import { purgeOwnedData } from './purge.js';
import { DurableObject } from 'cloudflare:workers';
import type { WorkerEnv } from './env.js';
import {
  API_KEY_PENDING_TTL_MS,
  API_KEY_TOMBSTONE_TTL_MS,
} from '../src/server/api-key.js';
import type { DocStorage } from '../src/mcp/persist-store.js';
import {
  assistantDayLimit,
  RATE_LIMITS,
  consumeSlidingWindow,
  registryRateLimitKey,
  type RateLimitBucket,
  type RateLimitResult,
} from '../src/mcp/rate-limit.js';
import type {
  WorkspaceDirectoryRecord,
  WorkspaceListItem,
} from '../src/workspace/model.js';

const MCP_SESSION_PREFIX = 'mcp-session:';
const WORKSPACE_PREFIX = 'workspace:';
const LEGACY_PREFIX = 'tdoc:';
/** Owner index of user-tied API keys (proposal 0005): `apikey:<keyId>` → entry. */
const API_KEY_PREFIX = 'apikey:';
/** `apikeytomb:<keyId>` → ISO time: reconciliation owns this id; confirm/reserve refuse it. */
const API_KEY_TOMBSTONE_PREFIX = 'apikeytomb:';
/** The one assistant turn this owner has running, on any of their diagrams. */
const ASSISTANT_TURN_KEY = 'assistant:turn';

interface AssistantTurnLock {
  turnId: string;
  /** Epoch ms after which the lock is stale (the turn's object was lost). */
  until: number;
}

/** Whether an assistant turn may start; see `beginAssistantTurn`. */
export type AssistantTurnAdmission =
  | { ok: true; remainingToday: number }
  | { ok: false; reason: 'busy' }
  | { ok: false; reason: 'quota'; limit: RateLimitResult };

interface ApiKeyIndexRecord {
  createdAt: string;
  expiresAt?: string;
  /** True between `reserve` and `confirm`. */
  pending?: boolean;
}
export interface ApiKeyIndexEntry {
  keyId: string;
  createdAt: string;
  expiresAt?: string;
  pending: boolean;
}
function normalizeApiKeyEntry(
  raw: ApiKeyIndexRecord | string | undefined,
): ApiKeyIndexRecord | null {
  if (raw === undefined) return null;
  // Tolerate the first-cut shape (a bare createdAt string) as confirmed.
  if (typeof raw === 'string') return { createdAt: raw, pending: false };
  if (typeof raw.createdAt !== 'string') return null;
  return raw;
}

export class TopologyRegistry
  extends DurableObject<WorkerEnv>
  implements DocStorage
{
  private deleting = false;

  async accountVersion(): Promise<string | null> {
    if (this.deleting) return null;
    return (await this.ctx.storage.get<string>(ACCOUNT_VERSION)) ?? '';
  }

  // The global recent-activity index can evict older sessions. Keep the
  // session ids here as well so a purge can reach their per-session stores.
  async registerMcpSession(id: string, version: string): Promise<void> {
    if ((await this.accountVersion()) !== version || this.deleting)
      throw new Error('Session revoked. Connect again.');
    await this.ctx.storage.put(MCP_SESSION_PREFIX + id, true);
  }

  // Only this owner's registry coordinates deletion. Recheck the signed
  // session generation here to fence simultaneous submissions and retries.
  async purgeAccount(
    uid: string,
    version: string,
  ): Promise<'busy' | 'stale' | 'deleted'> {
    if (
      !this.ctx.id.equals(
        this.env.TOPOLOGY_REGISTRY.idFromName(currentRegistryName(uid)),
      )
    )
      throw new Error('Wrong registry');
    if (this.deleting) return 'busy';
    this.deleting = true;
    try {
      const storage = this.ctx.storage;
      if (((await storage.get<string>(ACCOUNT_VERSION)) ?? '') !== version)
        return 'stale';
      const lock = await storage.get<AssistantTurnLock>(ASSISTANT_TURN_KEY);
      if (lock && lock.until > Date.now()) return 'busy';
      // Invalidate pre-delete cookies and grants first. Keep the directory
      // until dependent stores finish so a failed cleanup can be retried.
      await storage.put(ACCOUNT_VERSION, crypto.randomUUID());
      const keys = await storage.list({ prefix: API_KEY_PREFIX });
      const sessions = await storage.list({ prefix: MCP_SESSION_PREFIX });
      await purgeOwnedData(
        this.env,
        uid,
        await this.workspaceIds(),
        new Set([...keys.keys()].map((k) => k.slice(API_KEY_PREFIX.length))),
        new Set(
          [...sessions.keys()].map((k) => k.slice(MCP_SESSION_PREFIX.length)),
        ),
      );
      // Retain only the session generation and abuse limits.
      for (const prefix of [
        MCP_SESSION_PREFIX,
        WORKSPACE_PREFIX,
        LEGACY_PREFIX,
        API_KEY_PREFIX,
        API_KEY_TOMBSTONE_PREFIX,
        ASSISTANT_TURN_KEY,
      ]) {
        for (;;) {
          const batch = await storage.list({ prefix, limit: 32 });
          if (!batch.size) break;
          await storage.delete([...batch.keys()]);
        }
      }
      return 'deleted';
    } finally {
      this.deleting = false;
    }
  }

  async list<T = string>(options: { prefix: string }): Promise<Map<string, T>> {
    return this.ctx.storage.list<T>(options);
  }

  async put(key: string, value: string): Promise<void> {
    if (this.deleting) throw new Error('Account deletion in progress');
    await this.ctx.storage.put(key, value);
  }

  async delete(key: string): Promise<boolean> {
    return this.ctx.storage.delete(key);
  }

  async legacyDocument(id: string): Promise<string | null> {
    return (await this.ctx.storage.get<string>(LEGACY_PREFIX + id)) ?? null;
  }

  async workspaceRecord(id: string): Promise<WorkspaceDirectoryRecord | null> {
    return (
      (await this.ctx.storage.get<WorkspaceDirectoryRecord>(
        WORKSPACE_PREFIX + id,
      )) ?? null
    );
  }

  async hasWorkspace(id: string): Promise<boolean> {
    return Boolean(await this.workspaceRecord(id));
  }

  async markWorkspace(record: WorkspaceDirectoryRecord): Promise<void> {
    if (this.deleting) throw new Error('Account deletion in progress');
    const key = WORKSPACE_PREFIX + record.id;
    await this.ctx.storage.transaction(async (tx) => {
      const current = await tx.get<WorkspaceDirectoryRecord>(key);
      if (current && current.revision > record.revision) return;
      await tx.put(key, {
        ...record,
        ...(current?.archived ? { archived: true } : {}),
      });
    });
  }

  /** Archiving changes the owner's directory, never the coordinator or grants. */
  async setArchived(id: string, archived: boolean): Promise<void> {
    const key = WORKSPACE_PREFIX + id;
    await this.ctx.storage.transaction(async (tx) => {
      const current = await tx.get<WorkspaceDirectoryRecord>(key);
      if (!current) throw new Error('unknown workspace');
      await tx.put(key, { ...current, archived });
    });
  }

  async workspaceIds(): Promise<string[]> {
    const records = await this.ctx.storage.list<WorkspaceDirectoryRecord>({
      prefix: WORKSPACE_PREFIX,
    });
    return [...records.values()].map((record) => record.id);
  }

  /**
   * Per-user request quota (issue #227). The registry DO is already one
   * instance per GitHub login — the same place draft persist lives — so a
   * sliding window here applies across every MCP session the user opens
   * without a new Durable Object class or migration.
   */
  /* ── API key owner index (proposal 0005) ──────────────────────────────
   * The credential records live in OAUTH_KV (global, edge-cached reads on
   * the auth path); the OWNER INDEX and the per-user cap live here because a
   * Durable Object executes one request at a time — a count-then-put inside
   * one method cannot interleave with another create, so the cap is strict
   * and the index never loses an entry to a lost read-modify-write.
   *
   * Lifecycle of a slot: `reserve` (pending) → the caller writes the KV
   * record → `confirm`. A reservation that is never confirmed (the record
   * write failed AND the release failed) expires on its own after
   * API_KEY_PENDING_TTL_MS, so no failure sequence can strand a slot forever.
   * Expired keys are pruned here by their own `expiresAt`. Nothing in this
   * object consults KV: a confirmed slot is released only by an explicit
   * `release` (revoke, or the store's grace-gated orphan reconciliation).
   */

  /** Reserve a pending slot for `keyId`; false when the owner already holds `max` live keys. Idempotent. */
  async apiKeyReserve(
    keyId: string,
    max: number,
    expiresAt?: string,
  ): Promise<boolean> {
    if (this.deleting) return false;
    if (await this.apiKeyTombstoned(keyId)) return false;
    const live = await this.liveApiKeyEntries();
    if (live.has(keyId)) return true;
    if (live.size >= max) return false;
    const entry: ApiKeyIndexRecord = {
      createdAt: new Date().toISOString(),
      pending: true,
      ...(expiresAt ? { expiresAt } : {}),
    };
    await this.ctx.storage.put(API_KEY_PREFIX + keyId, entry);
    return true;
  }

  /**
   * Mark the slot durable once its KV record exists. If the pending
   * reservation was pruned meanwhile (a create that stalled past the pending
   * TTL), the slot is re-acquired under the same `max` rule — never
   * resurrected unconditionally — so a resumed create cannot confirm an
   * eleventh key. Returns false when there is no capacity; the caller then
   * deletes the record it wrote.
   */
  async apiKeyConfirm(
    keyId: string,
    max: number,
    expiresAt?: string,
  ): Promise<boolean> {
    if (this.deleting) return false;
    if (await this.apiKeyTombstoned(keyId)) return false;
    const live = await this.liveApiKeyEntries();
    const prior = live.get(keyId);
    if (!prior && live.size >= max) return false;
    const entry: ApiKeyIndexRecord = {
      createdAt: prior?.createdAt ?? new Date().toISOString(),
      pending: false,
      ...((expiresAt ?? prior?.expiresAt)
        ? { expiresAt: expiresAt ?? prior?.expiresAt }
        : {}),
    };
    await this.ctx.storage.put(API_KEY_PREFIX + keyId, entry);
    return true;
  }

  /**
   * Reconciliation's atomic claim on an id it wants to purge. Runs inside the
   * DO, so it is serialized against `apiKeyConfirm`: if the id holds a live
   * slot (pending or confirmed) the claim is refused and the record is kept;
   * otherwise a tombstone is written and every later confirm/reserve of that
   * id is refused, so a create that raced past its pending TTL fails cleanly
   * (409, record discarded) instead of returning a token whose record the
   * reconciliation deleted. Idempotent. Tombstones expire on their own.
   */
  async apiKeyTombstone(keyId: string): Promise<boolean> {
    if (await this.apiKeyTombstoned(keyId)) return true;
    const live = await this.liveApiKeyEntries();
    if (live.has(keyId)) return false;
    await this.ctx.storage.put(
      API_KEY_TOMBSTONE_PREFIX + keyId,
      new Date().toISOString(),
    );
    return true;
  }

  private async apiKeyTombstoned(
    keyId: string,
    nowMs = Date.now(),
  ): Promise<boolean> {
    const stamp = await this.ctx.storage.get<string>(
      API_KEY_TOMBSTONE_PREFIX + keyId,
    );
    if (typeof stamp !== 'string') return false;
    if (Date.parse(stamp) + API_KEY_TOMBSTONE_TTL_MS <= nowMs) {
      await this.ctx.storage.delete(API_KEY_TOMBSTONE_PREFIX + keyId);
      return false;
    }
    return true;
  }

  async apiKeyRelease(keyId: string): Promise<void> {
    await this.ctx.storage.delete(API_KEY_PREFIX + keyId);
  }

  /** The owner's live entries (confirmed and still-pending), oldest first. */
  async apiKeyEntries(): Promise<ApiKeyIndexEntry[]> {
    const live = await this.liveApiKeyEntries();
    return [...live.entries()]
      .sort(
        (a, b) =>
          a[1].createdAt.localeCompare(b[1].createdAt) ||
          a[0].localeCompare(b[0]),
      )
      .map(([keyId, entry]) => ({
        keyId,
        createdAt: entry.createdAt,
        pending: entry.pending === true,
        ...(entry.expiresAt ? { expiresAt: entry.expiresAt } : {}),
      }));
  }

  /** Entries that are neither expired nor stale-pending; the rest are deleted on the way. */
  private async liveApiKeyEntries(
    nowMs = Date.now(),
  ): Promise<Map<string, ApiKeyIndexRecord>> {
    const held = await this.ctx.storage.list<ApiKeyIndexRecord | string>({
      prefix: API_KEY_PREFIX,
    });
    const live = new Map<string, ApiKeyIndexRecord>();
    for (const [key, raw] of held) {
      const entry = normalizeApiKeyEntry(raw);
      if (!entry) {
        await this.ctx.storage.delete(key);
        continue;
      }
      const expired =
        entry.expiresAt !== undefined && Date.parse(entry.expiresAt) <= nowMs;
      const stalePending =
        entry.pending === true &&
        Date.parse(entry.createdAt) + API_KEY_PENDING_TTL_MS <= nowMs;
      if (expired || stalePending) {
        await this.ctx.storage.delete(key);
        continue;
      }
      live.set(key.slice(API_KEY_PREFIX.length), entry);
    }
    return live;
  }

  async consumeQuota(
    bucket: RateLimitBucket,
    now = Date.now(),
  ): Promise<RateLimitResult> {
    const spec = RATE_LIMITS[bucket];
    const key = registryRateLimitKey(bucket);
    const hits = (await this.ctx.storage.get<number[]>(key)) ?? [];
    const outcome = consumeSlidingWindow(hits, now, spec);
    await this.ctx.storage.put(key, outcome.hits);
    return outcome.result;
  }

  /**
   * Admit one assistant turn for this owner: at most one runs at a time across
   * all their diagrams, 6 a minute and 50 a day
   * (`assistantDayLimit`). All three are checked before
   * anything is recorded, so a refused turn uses up nothing. The lock expires
   * after `ttlMs` in case the chat object is lost before it can release it.
   */
  async beginAssistantTurn(
    turnId: string,
    ttlMs: number,
    now = Date.now(),
  ): Promise<AssistantTurnAdmission> {
    if (this.deleting) return { ok: false, reason: 'busy' };
    return this.ctx.storage.transaction(async (tx) => {
      const lock = await tx.get<AssistantTurnLock>(ASSISTANT_TURN_KEY);
      if (lock && lock.until > now) return { ok: false, reason: 'busy' };
      const windows: { key: string; hits: number[] }[] = [];
      let remainingToday = 0;
      for (const bucket of ['assistant-minute', 'assistant-day'] as const) {
        const key = registryRateLimitKey(bucket);
        const outcome = consumeSlidingWindow(
          (await tx.get<number[]>(key)) ?? [],
          now,
          bucket === 'assistant-day'
            ? assistantDayLimit(this.env)
            : RATE_LIMITS[bucket],
        );
        if (!outcome.result.allowed)
          return { ok: false, reason: 'quota', limit: outcome.result };
        remainingToday = outcome.result.remaining;
        windows.push({ key, hits: outcome.hits });
      }
      for (const { key, hits } of windows) await tx.put(key, hits);
      const next: AssistantTurnLock = { turnId, until: now + ttlMs };
      await tx.put(ASSISTANT_TURN_KEY, next);
      return { ok: true, remainingToday };
    });
  }

  /** Release the lock, if `turnId` still holds it. */
  async endAssistantTurn(turnId: string): Promise<void> {
    await this.ctx.storage.transaction(async (tx) => {
      const lock = await tx.get<AssistantTurnLock>(ASSISTANT_TURN_KEY);
      if (lock?.turnId === turnId) await tx.delete(ASSISTANT_TURN_KEY);
    });
  }

  /**
   * Directory listing used by both browser and MCP. Legacy values have no
   * metadata key, so their title/page count is read defensively in-place; the
   * full JSON never leaves this registry RPC merely to produce a listing.
   */
  async listWorkspaceSources(browser = false): Promise<WorkspaceListItem[]> {
    const [workspaces, legacy] = await Promise.all([
      this.ctx.storage.list<WorkspaceDirectoryRecord>({
        prefix: WORKSPACE_PREFIX,
      }),
      this.ctx.storage.list<string>({ prefix: LEGACY_PREFIX }),
    ]);
    const migrated = new Set(
      [...workspaces.values()].map((record) => record.id),
    );
    const current: WorkspaceListItem[] = [...workspaces.values()].map(
      (record) => ({
        id: record.id,
        title: record.title,
        pages: record.pages,
        revision: record.revision,
        migrated: true,
        updatedAt: record.updatedAt,
        ...(browser && record.archived ? { archived: true } : {}),
        ...(browser && record.thumbnail ? { thumbnail: record.thumbnail } : {}),
      }),
    );
    for (const [key, json] of legacy) {
      const id = key.slice(LEGACY_PREFIX.length);
      if (migrated.has(id)) continue;
      let title = 'Untitled';
      let pages = 0;
      try {
        const raw = JSON.parse(json) as { title?: unknown; pages?: unknown };
        if (typeof raw.title === 'string') title = raw.title;
        if (Array.isArray(raw.pages)) pages = raw.pages.length;
      } catch {
        // Keep corrupt legacy entries visible; opening one reports the parse error.
      }
      current.push({ id, title, pages, revision: null, migrated: false });
    }
    return current.sort((a, b) => a.title.localeCompare(b.title));
  }
}
