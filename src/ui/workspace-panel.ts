/**
 * Cloud diagram storage and optional agent collaboration (proposal 0016).
 *
 * The browser already has both the last-synced and edited snapshots, so this
 * compatibility adapter computes semantic operations locally. Only that small
 * batch crosses the network. Manifest/proposal polling is browser JSON traffic
 * and is never injected into an agent's model context.
 *
 * `mountWorkspacePanel(host)` owns all module state that used to live at
 * `main.ts` top level (`activeWorkspace`, `workspaceAuthenticated`,
 * `workspacePanel`, `workspaceChoices`, `workspaceDisabled`,
 * `workspaceSaveTimer`) plus the toolbar chip wiring, the panel DOM, lease
 * grant/revoke, proposal accept/reject, and the manifest polling timer. It
 * returns a narrow handle for the handful of call sites `main.ts` still needs
 * (document-replacement confirmation, the autosave→sync hook, sign-in
 * activation, and the beforeunload recovery write).
 */
import {
  applyOperations,
  diffDocuments,
  supersededTargets,
} from '../workspace/operations.js';
import {
  acceptWorkspaceProposal,
  commitWorkspaceOperations,
  createWorkspaceCheckpoint,
  createWorkspace,
  deleteWorkspaceCheckpoint,
  forkWorkspaceCheckpoint,
  getWorkspace,
  getWorkspaceSince,
  getWorkspaceChanges,
  getWorkspaceManifest,
  getWorkspaceProposal,
  grantWorkspaceLease,
  listWorkspaceCheckpoints,
  listWorkspaces,
  listWorkspaceProposals,
  openWorkspaceSocket,
  rejectWorkspaceProposal,
  restoreWorkspaceCheckpoint,
  revokeWorkspaceLease,
  WorkspaceDisabledError,
  WorkspaceRequestError,
  type WorkspaceSocketHandle,
} from '../workspace/client.js';
import {
  captureCanvas,
  grantPageAfterSync,
  reconcileCanvas,
  recoverSentTarget,
} from '../workspace/reconcile.js';
import { exceedsCommitLimits, firstCommitBatch } from '../workspace/batch.js';
import {
  cacheWorkspace,
  clearCachedWorkspace,
  readCachedWorkspace,
} from '../workspace/offline.js';
import {
  computeProposalPreview,
  operationElementIds,
  type ElementChange,
} from '../workspace/preview.js';
import { TURN_OPERATION } from '../workspace/model.js';
import type {
  ChangesResult,
  CheckpointSummary,
  CommitRequest,
  ProposalSummary,
  WorkspaceManifest,
  WorkspaceListItem,
  WorkspaceNotice,
  WorkspaceOperation,
  WorkspacePresence,
  WorkspaceSnapshot,
} from '../workspace/model.js';
import {
  assistantSteps,
  type DocumentStep,
} from '../workspace/document-step.js';
import { recentDiagrams, keepDraft, readDraft } from '../workspace/library.js';
import { openMyDiagrams } from './my-diagrams.js';
import { diagramTitle } from './diagram-name.js';
import { askConfirm } from './confirm-dialog.js';
import type { ConnectAgentTarget } from './connect-agent.js';
import { autosaveKey, parseDoc, serializeDoc } from '../pages/persist.js';
import { registerOverlay } from './overlay.js';
import { icon } from './icons.js';
import type { Page, TopologyDocument } from '../pages/model.js';
import type { ZoneConfig } from '../vendor/topology-ds.js';
import { pageToSVG } from '../editor/export.js';
import { nodeBounds, type BoundsRect } from '../api/geometry.js';
import { zoneBox } from '../render/zone-box.js';

/** One revision's stored summary (the timeline reads exactly this — no ops). */
export type ChangeSummary = ChangesResult['changes'][number];

// Local copy of main.ts's `esc()` — the codebase's established pattern for
// this trivial helper (see `src/nodes/render.ts`, `src/nodes/designer.ts`)
// is a small per-module copy rather than a shared import, which also keeps
// this module free of a circular import back into `main.ts`.
function esc(s: string): string {
  return s.replace(/[<>&"]/g, (c) =>
    c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : '&quot;',
  );
}

const WORKSPACE_LINK_KEY = 'topology-dojo:workspace-link';
/** How many recent revisions the timeline requests (server caps summaries at 50). */
const TIMELINE_LIMIT = 30;
interface StoredWorkspaceLink {
  owner?: string;
  id: string;
  revision: number;
  syncedFingerprint: string;
  pending?: CommitRequest;
  sentFingerprint?: string;
  /** The actual canvas in this tab, including gestures after sending. */
  canvasFingerprint?: string;
}
export interface ActiveWorkspace {
  id: string;
  revision: number;
  lastSynced: TopologyDocument;
  manifest: WorkspaceManifest | null;
  proposals: ProposalSummary[];
  checkpoints: CheckpointSummary[];
  /** Recent change log (summaries) + history floor for the revision timeline. */
  timeline: ChangesResult | null;
  /** Live presence roster from the push socket (Packet S1). Empty when the
   * socket is down — presence is an accelerant, never part of correctness. */
  presence: WorkspacePresence[];
  pending: CommitRequest | null;
  pendingTarget: TopologyDocument | null;
  syncing: boolean;
  paused: boolean;
  status: string;
  error: string | null;
}

/** Everything the panel needs from `main.ts`'s app shell — the narrow seam. */
export interface WorkspacePanelHost {
  /** The live, mutable document instance (never reassigned by main.ts). */
  getDoc(): TopologyDocument;
  getOwner(): string;
  localSlot(): boolean;
  /** Has another tab replaced this tab’s last autosave? */
  foreignAutosave(): boolean;
  blank(title: string): TopologyDocument;
  connect(): void;
  /**
   * Replace the whole document (open / new / adopt a workspace snapshot).
   * `sameDocument`: this is the open workspace document at another revision,
   * not a different document — the editor keeps its undo history.
   */
  loadDoc(next: TopologyDocument, sync?: boolean, sameDocument?: boolean): void;
  /**
   * Put assistant turns that just reached the canvas into undo history. Null:
   * there are turns that cannot be steps. The history is then forgotten,
   * because an older step would bring back a page from before them.
   */
  recordSteps(steps: readonly DocumentStep[] | null): void;
  /** An assistant turn changed what the person was changing, and gave way. */
  keptOwnEdit(): void;
  /** The page id the browser is currently viewing (for lease grants). */
  getCurrentPageId(): string;
  /**
   * Drain the semantic operations the editor emitted for gestures since the last
   * call (Packet S2). The commit funnel prefers these intent-faithful ops when
   * they reproduce the current document, and falls back to a snapshot diff
   * otherwise. Returns [] when the editor emitted nothing.
   */
  takePendingOperations(): WorkspaceOperation[];
  persist(next: TopologyDocument): boolean;
  cloudStatus(saved: boolean): void;
  /** The `#workspaceChip` toolbar button. */
  chip: HTMLButtonElement;
  /** The `#workspaceLabel` span inside the chip. */
  chipLabel: HTMLElement;
  /** The `#workspaceDiv` divider shown alongside the chip. */
  chipDivider: HTMLElement;
}

/**
 * Snapshot of workspace state the app shell may surface outside the panel
 * (issue #212 — the toolbar chip's badge/conflict/offline indicators).
 * Computed by `computeWorkspacePanelState`, delivered via `onStateChange`.
 */
export interface WorkspacePanelState {
  /** Whether a workspace is active at all. */
  active: boolean;
  /** Which one, or null. */
  workspaceId: string | null;
  /** Canonical revision, or null with no active workspace. */
  revision: number | null;
  /** Pending agent proposals awaiting review. */
  pendingProposals: number;
  /** A sync/accept conflict (or any workspace error) needs attention. */
  conflict: boolean;
  /** The browser is offline (indicator only — sync retries regardless). */
  offline: boolean;
  /** Unacknowledged operations queued for replay. */
  pendingOps: number;
  /** The current error message, when `conflict` is true. */
  error: string | null;
}

/** What an assistant turn starts from, or why it cannot start now. */
export type TurnTarget =
  | ConnectAgentTarget
  | { problem: 'local' | 'shared' | 'offline' | 'conflict' | 'slow' };

/** How long a turn waits for the canvas to be saved, and the canvas for a
 * turn to reach it. */
const TURN_WAIT_MS = 20_000;

/** The call sites `main.ts` still needs into workspace behavior. */
export interface WorkspacePanelHandle {
  save(): void;
  saveAs(): void;
  newCloud(): void;
  diagrams(): void;
  target(): ConnectAgentTarget | null;
  /** Save the canvas, then say which revision it shows. */
  prepareTurn(): Promise<TurnTarget>;
  /** This assistant turn is at work: an edit made here meanwhile wins. */
  turnStarted(turnId: string): void;
  /** Bring the canvas to `revision` or later. False: it did not get there. */
  reach(workspaceId: string, revision: number): Promise<boolean>;
  /** Confirms/tears down an active workspace before New/Open replace `doc`. */
  closeForDocumentReplacement(): boolean;
  /** The autosave hook — schedules a debounced sync of local edits. */
  notifyDocChanged(): void;
  /** Reveals the toolbar chip and reconnects once sign-in is confirmed. */
  enable(): void;
  resumeLocal(): void;
  /** Best-effort recovery write on `beforeunload`. */
  flushBeforeUnload(): void;
  /** The browser navigated to a different page — report it as presence. */
  notifyPageChanged(): void;
  /**
   * Subscribe to workspace-state changes (issue #212). The listener fires
   * immediately with the current state, then on every change (deduped).
   * Returns an unsubscribe function.
   */
  onStateChange(listener: (state: WorkspacePanelState) => void): () => void;
  /** Open the panel scrolled to the given pending proposal (or the first
   * one), briefly calling attention to its card. */
  openToProposal(id?: string): void;
  /** Open the panel scrolled to the current conflict/error notice. */
  openToConflict(): void;
}

/** Server refusals of the same commit before sync stops retrying it. */
const MAX_SYNC_REFUSALS = 3;

export interface WorkspaceChipState {
  on: boolean;
  conflict: boolean;
  label: string;
  title: string;
}

/** Pure: the toolbar chip's visual state for a given workspace (or none).
 * The label surfaces what needs attention as explicit text (issue #212), the
 * dot color reinforces it. Offline status includes queued edits, while a
 * connected workspace shows conflict, sync, proposal or revision state. */
export function computeWorkspaceChipState(
  workspace: ActiveWorkspace | null,
  online = true,
): WorkspaceChipState {
  const title = workspace
    ? `${workspace.id} · ${workspace.status}`
    : 'Workspace · Save to cloud or open My diagrams';
  const on = Boolean(workspace);
  const conflict = Boolean(workspace?.error);
  let label = 'Local only';
  if (workspace) {
    const state = computeWorkspacePanelState(workspace, online);
    if (state.offline)
      label = state.pendingOps
        ? 'Offline · ' + state.pendingOps + ' pending'
        : 'Offline';
    else if (state.conflict) label = 'Cloud · needs review';
    else if (workspace.syncing || workspace.pending) label = 'Saving…';
    else if (state.pendingProposals > 0)
      label = `Cloud · ${state.pendingProposals} proposal${state.pendingProposals === 1 ? '' : 's'}`;
    else label = `Cloud · r${workspace.revision}`;
  }
  return { on, conflict, label, title };
}

/** Pure: the shell-facing state snapshot for a given workspace (or none).
 * `pendingProposals` prefers the server manifest's count (authoritative) and
 * falls back to the fetched proposal list. */
export function computeWorkspacePanelState(
  workspace: ActiveWorkspace | null,
  online: boolean,
): WorkspacePanelState {
  return {
    active: Boolean(workspace),
    workspaceId: workspace?.id ?? null,
    revision: workspace?.revision ?? null,
    pendingProposals: workspace
      ? (workspace.manifest?.pendingProposals ??
        workspace.proposals.filter((p) => p.status === 'pending').length)
      : 0,
    conflict: Boolean(workspace?.error),
    offline: !online,
    pendingOps: workspace?.pending?.operations.length ?? 0,
    error: workspace?.error ?? null,
  };
}

/**
 * Pure: what (if anything) the polite live region should announce for a state
 * change (issue #212). Announces TRANSITIONS only — a poll refresh that leaves
 * the state unchanged (or merely bumps `revision`/`pendingOps`) says nothing:
 * - a conflict appearing;
 * - the pending-proposal count changing to a new non-zero value (a fresh
 *   proposal, or the first sight of existing ones when `prev` is null);
 * - going offline with operations queued.
 * Returns null when nothing needs announcing.
 */
export function computeChipAnnouncement(
  prev: WorkspacePanelState | null,
  next: WorkspacePanelState,
): string | null {
  if (next.conflict && !prev?.conflict)
    return 'Agent workspace conflict — attention needed.';
  if (
    next.pendingProposals > 0 &&
    next.pendingProposals !== (prev?.pendingProposals ?? 0)
  )
    return `${next.pendingProposals} agent proposal${next.pendingProposals === 1 ? '' : 's'} awaiting review.`;
  if (next.offline && next.pendingOps > 0 && !prev?.offline)
    return `Workspace offline — ${next.pendingOps} change${next.pendingOps === 1 ? '' : 's'} pending sync.`;
  return null;
}

/** Pure: the panel body when workspaces are disabled on this deployment. */
export function renderWorkspaceDisabledHtml(): string {
  return (
    `<div class="hint">Workspaces are not enabled on this deployment.</div>` +
    `<div class="card"><div class="hint">The agent workspace surface is turned off for this deployment. Local editing and autosave still work as usual.</div>` +
    `<div class="ws-actions"><button class="btn btn-sm" id="wsRefreshList">Check again</button></div></div>`
  );
}

/** Pure: the panel body when there's no active workspace (handoff/open list). */
export function renderWorkspaceChoicesHtml(
  choices: WorkspaceListItem[],
): string {
  const choicesHtml = choices.some((item) => !item.archived)
    ? `<h4 class="section-label">Existing workspaces</h4>` +
      recentDiagrams(choices)
        .slice(0, 5)
        .map(
          (item) =>
            `<div class="card"><div class="ws-row"><span class="ws-v">${esc(item.title)}</span>` +
            `<button class="btn btn-sm ws-open" data-wid="${esc(item.id)}">open</button></div>` +
            `<div class="hint"><span class="data">${esc(item.id)}</span> · ${item.pages} page${item.pages === 1 ? '' : 's'} · ${item.migrated ? `<span class="data">r${item.revision ?? 0}</span>` : 'legacy · migrates on open'}</div></div>`,
        )
        .join('')
    : '';
  return (
    `<div class="hint">A workspace saves this diagram and its history to your account. Open it on another device or keep working here. No agent or public link required.</div>` +
    `<div class="card"><div class="ws-row"><span class="ws-k">Default</span><span class="ws-v ws-policy">Suggest only</span></div>` +
    `<div class="hint">Connected agents can read cloud diagrams and suggest changes. Only a page lease allows direct edits.</div>` +
    `<div class="ws-actions"><button class="btn btn-sm btn-primary" id="wsHandoff">Save to cloud</button><button class="btn btn-sm" id="wsRefreshList">Refresh list</button></div></div>` +
    choicesHtml
  );
}

/** Pure: the named-checkpoint section — a create row plus the list, each with
 * restore / fork / delete (all browser-owner actions). */
export function renderCheckpointsHtml(workspace: ActiveWorkspace): string {
  // Those the assistant keeps come and go by themselves, outside the limit.
  const own = workspace.checkpoints.filter((c) => !c.assistant).length;
  const atCap = own >= 12;
  const list = workspace.checkpoints.length
    ? workspace.checkpoints
        .map(
          (checkpoint) =>
            `<div class="ws-checkpoint" data-cid="${esc(checkpoint.id)}">` +
            `<div class="ws-checkpoint-head"><span class="ws-v">${esc(checkpoint.name)}</span>` +
            `<span class="hint"><span class="data">r${checkpoint.revision}</span> · ${checkpoint.pageCount} page${checkpoint.pageCount === 1 ? '' : 's'} · ${checkpoint.assistant ? 'assistant' : esc(checkpoint.createdBy.kind)}</span></div>` +
            `<div class="ws-actions">` +
            `<button class="btn btn-sm ws-cp-restore" data-cid="${esc(checkpoint.id)}">Restore</button>` +
            `<button class="btn btn-sm ws-cp-fork" data-cid="${esc(checkpoint.id)}">Fork</button>` +
            `<button class="btn btn-sm btn-danger ws-cp-delete" data-cid="${esc(checkpoint.id)}">Delete</button>` +
            `</div></div>`,
        )
        .join('')
    : `<div class="hint">No checkpoints yet.</div>`;
  return (
    `<h4 class="section-label">Checkpoints <span class="data">(${own}/12)</span></h4>` +
    `<div class="card"><div class="ws-row">` +
    `<input id="wsCheckpointName" class="field" type="text" maxlength="120" placeholder="Name this checkpoint…" aria-label="Checkpoint name"${atCap ? ' disabled' : ''}>` +
    `<button class="btn" id="wsCheckpointCreate"${atCap ? ' disabled' : ''}>Save</button></div>` +
    (atCap
      ? `<div class="hint">Checkpoint limit reached — delete one to save another.</div>`
      : '') +
    list +
    `</div>`
  );
}

/** Human label per change source for the timeline badge. */
const TIMELINE_SOURCE_LABEL: Record<string, string> = {
  ui: 'edit',
  'agent-lease': 'agent',
  'in-ui-agent': 'assistant',
  proposal: 'proposal',
  restore: 'restore',
  migration: 'migration',
};

/** Pure: the revision timeline — newest first, with actor, summary, a source
 * badge, proposal-acceptance and checkpoint markers, and the history floor. */
export function renderTimelineHtml(workspace: ActiveWorkspace): string {
  const log = workspace.timeline;
  if (!log || log.changes.length === 0) {
    return (
      `<h4 class="section-label">Timeline</h4>` +
      `<div class="card"><div class="hint">No revisions yet.</div></div>`
    );
  }
  const checkpointsAt = new Map<number, string[]>();
  for (const checkpoint of workspace.checkpoints) {
    const at = checkpointsAt.get(checkpoint.revision) ?? [];
    at.push(checkpoint.name);
    checkpointsAt.set(checkpoint.revision, at);
  }
  const rows = [...log.changes]
    .sort((a, b) => b.revision - a.revision)
    .map((change) => {
      const actor = change.actor.label || change.actor.kind;
      const source = TIMELINE_SOURCE_LABEL[change.source] ?? change.source;
      const marks = checkpointsAt.get(change.revision) ?? [];
      const first = change.summary.descriptions[0];
      return (
        `<div class="ws-rev">` +
        `<div class="ws-rev-head"><span class="ws-rev-n data">r${change.revision}</span>` +
        `<span class="badge ws-src-${esc(change.source)}${change.source === 'proposal' ? ' badge-accent' : change.source === 'restore' ? ' badge-warn' : ''}">${esc(source)}</span>` +
        `<span class="hint">${esc(actor)}</span></div>` +
        `<div class="hint">${change.summary.count} op${change.summary.count === 1 ? '' : 's'}${first ? ` · ${esc(first)}` : ''}</div>` +
        (change.proposalId
          ? `<div class="hint">${icon('check')} accepted proposal</div>`
          : '') +
        (change.guidanceConsultedBefore
          ? `<div class="hint" title="get_authoring_guidance ran in the same MCP session before this revision. This is not a claim that the guidance caused the edit.">Guidance was consulted before this edit</div>`
          : '') +
        marks
          .map(
            (name) =>
              `<div class="hint">${icon('checkpoint')} checkpoint “${esc(name)}”</div>`,
          )
          .join('') +
        `</div>`
      );
    })
    .join('');
  const floor =
    log.historyFloor > 0
      ? `<div class="hint ws-rev-floor">Older revisions compacted (floor r${log.historyFloor}).</div>`
      : '';
  return (
    `<h4 class="section-label">Timeline <span class="data">(r${log.revision})</span></h4>` +
    `<div class="card ws-timeline">${rows}${floor}</div>`
  );
}

/** Pure: the presence roster (Packet S1) — a small chip per connected editor,
 * labeled with who they are and, when known, which page they're viewing. Empty
 * output when nobody is reported present (socket down or nobody connected), so
 * the section simply vanishes rather than claiming a stale roster. */
export function renderPresenceHtml(presence: WorkspacePresence[]): string {
  if (!presence.length) return '';
  const chips = presence
    .map((entry) => {
      const who = esc(entry.label || entry.kind);
      const where = entry.pageId
        ? `<span class="ws-presence-page data">${esc(entry.pageId)}</span>`
        : '';
      return (
        `<span class="badge${entry.kind === 'agent' ? ' badge-accent' : ''} ws-presence-chip ws-presence-${esc(entry.kind)}">` +
        `${who}${where}</span>`
      );
    })
    .join('');
  return (
    `<h4 class="section-label">Present <span class="data">(${presence.length})</span></h4>` +
    `<div class="card ws-presence">${chips}</div>`
  );
}

/** Pure: the offline / pending-replay indicator (Packet S3). Shows the browser's
 * connectivity and how many unacknowledged operations are queued for replay. It
 * renders nothing when online with nothing pending — the common, quiet case —
 * so the panel only speaks up when there is something to say. `online` is the
 * live `navigator.onLine` signal (defaulted for the pure render tests). */
export function renderOfflineStatusHtml(
  workspace: ActiveWorkspace,
  online: boolean,
): string {
  const pendingOps = workspace.pending?.operations.length ?? 0;
  if (online && pendingOps === 0) return '';
  const label = !online
    ? pendingOps > 0
      ? `offline · ${pendingOps} pending`
      : 'offline · cached'
    : `${pendingOps} pending`;
  return (
    `<div class="ws-offline" data-online="${online ? 'true' : 'false'}">` +
    `<span class="ws-offline-dot" aria-hidden="true"></span>${esc(label)}</div>`
  );
}

/**
 * Whether a workspace refresh should replace the canvas with the server
 * snapshot, attempt a rebase push, or leave the local document alone.
 *
 * Sync now, the 8s poll, and socket notices pass `pullCanvas: true` so a
 * server-ahead revision lands on the canvas when the browser has nothing
 * unsynced (issue #223). Metadata-only refreshes after a local mutation
 * that already updated the document pass `false`.
 */
export function decideCanvasRefresh(input: {
  pullCanvas: boolean;
  serverRevision: number;
  localRevision: number;
  hasLocalChanges: boolean;
  hasPending: boolean;
  paused: boolean;
}): 'adopt' | 'rebase' | 'none' {
  if (!input.pullCanvas || input.serverRevision <= input.localRevision)
    return 'none';
  if (!input.hasLocalChanges && !input.hasPending) return 'adopt';
  if (!input.paused) return 'rebase';
  return 'none';
}

/**
 * Pure: a conflicted proposal's attribution line and whether the owner may
 * accept it with same-author supersede (issue #269). `supersedable` is true
 * only when every conflicting target was last written by the proposal's own
 * author (an earlier accepted proposal of theirs) and none is a removal.
 */
export function describeProposalConflicts(
  proposal: Pick<
    ProposalSummary,
    'status' | 'conflictingTargets' | 'conflicts' | 'createdBy'
  >,
): { note: string; supersedable: boolean } | null {
  if (proposal.status !== 'conflicted') return null;
  const conflicts = proposal.conflicts ?? [];
  const count = proposal.conflictingTargets?.length ?? conflicts.length;
  const plural = count === 1 ? '' : 's';
  if (!conflicts.length)
    return {
      note: `${count} conflicting target${plural} since its base revision.`,
      supersedable: false,
    };
  const revisions = [...new Set(conflicts.map((c) => c.revision))].sort(
    (a, b) => a - b,
  );
  const where =
    revisions.length === 1
      ? `r${revisions[0]}`
      : `r${revisions[0]}–r${revisions[revisions.length - 1]}`;
  const supersedable =
    supersededTargets(conflicts, proposal.createdBy) !== null;
  return {
    note: supersedable
      ? `${count} conflicting target${plural}, all last written at ${where} by this agent's own earlier accepted proposal${
          new Set(conflicts.map((c) => c.proposalId)).size === 1 ? '' : 's'
        } — “Accept · supersede” applies the newer values.`
      : `${count} conflicting target${plural} last written at ${where}, including writes by others; the agent must resubmit against the current revision.`,
    supersedable,
  };
}

/** Pure: the panel body for an active workspace (revision/sync/lease/proposals). */
export function renderActiveWorkspaceHtml(
  workspace: ActiveWorkspace,
  online = true,
): string {
  const lease = workspace.manifest?.lease;
  const leaseLive = lease && Date.parse(lease.expiresAt) > Date.now();
  const firstPending = workspace.proposals.findIndex(
    (p) => p.status === 'pending',
  );
  const proposalHtml = workspace.proposals.length
    ? workspace.proposals
        .map(
          (proposal, index) =>
            `<div class="card" data-proposal="${esc(proposal.id)}">` +
            `<div class="ws-proposal-title">${esc(proposal.title)}</div>` +
            `<div class="ws-proposal-meta hint">${proposal.summary.count} operation${proposal.summary.count === 1 ? '' : 's'} · base <span class="data">r${proposal.baseRevision}</span> · ${esc(proposal.status)}</div>` +
            (proposal.rationale
              ? `<div class="hint">${esc(proposal.rationale)}</div>`
              : '') +
            (() => {
              const detail = describeProposalConflicts(proposal);
              return detail
                ? `<div class="hint ws-conflict-note">${esc(detail.note)}</div>`
                : '';
            })() +
            // The description is a button (interactive content inside the
            // label, so clicking it never toggles the checkbox): it opens the
            // preview and flashes the operation's changed geometry.
            `<ul class="ws-ops">${proposal.summary.descriptions
              .map(
                (line, i) =>
                  `<li><label class="ws-op"><input type="checkbox" class="ws-op-check" data-pid="${esc(proposal.id)}" data-op-index="${i}" checked> ` +
                  `<button type="button" class="ws-op-jump" data-pid="${esc(proposal.id)}" data-op-index="${i}" title="Locate this change in the preview">${esc(line)}</button></label></li>`,
              )
              .join('')}${
              proposal.summary.count > proposal.summary.descriptions.length
                ? `<li class="hint">…and ${proposal.summary.count - proposal.summary.descriptions.length} more (use “Accept all”)</li>`
                : ''
            }</ul>` +
            `<div class="ws-actions"><button class="btn btn-sm${index === firstPending ? ' btn-primary' : ''} ws-accept" data-pid="${esc(proposal.id)}">Accept all</button>` +
            `<button class="btn btn-sm ws-accept-selected" data-pid="${esc(proposal.id)}">Accept selected</button>` +
            (describeProposalConflicts(proposal)?.supersedable
              ? `<button class="btn btn-sm ws-accept-supersede" data-pid="${esc(proposal.id)}" title="Rebase over this agent's own earlier writes and apply the newer values">Accept · supersede</button>`
              : '') +
            // Reject comes last so that, when the row wraps, the destructive
            // action never leads a line on its own.
            `<button class="btn btn-sm ws-preview-toggle" data-pid="${esc(proposal.id)}" aria-pressed="false">Preview</button>` +
            `<button class="btn btn-sm btn-danger ws-reject" data-pid="${esc(proposal.id)}">Reject</button></div>` +
            `<div class="ws-preview" data-pid="${esc(proposal.id)}" hidden></div></div>`,
        )
        .join('')
    : `<div class="hint">No pending agent proposals.</div>`;

  return (
    `<div class="card">` +
    `<div class="ws-kv">` +
    `<div class="ws-row"><span class="ws-k">Workspace</span><span class="ws-v data">${esc(workspace.id)}</span><button class="btn btn-sm btn-ghost" id="wsCopy">copy</button></div>` +
    `<div class="ws-row"><span class="ws-k">Revision</span><span class="ws-v data">r${workspace.revision}</span></div>` +
    `<div class="ws-row"><span class="ws-k">Policy</span><span class="ws-v ws-policy">Suggest only</span></div>` +
    `<div class="ws-row"><span class="ws-k">Status</span><span class="ws-v">${esc(workspace.status)}</span></div>` +
    `</div>` +
    (workspace.error
      ? `<div class="ws-error">${esc(workspace.error)}</div>`
      : '') +
    renderOfflineStatusHtml(workspace, online) +
    `<div class="ws-actions"><button class="btn btn-sm" id="wsSync" title="Push local edits and apply newer server revisions to the canvas">Sync now</button>` +
    (workspace.paused
      ? `<button class="btn btn-sm" id="wsResume" title="Treat this browser document as intended and sync it">Sync local copy</button>`
      : '') +
    `<button class="btn btn-sm" id="wsReload" title="Discard unsynced browser edits and load the canonical workspace">Reload server</button><button class="btn btn-sm" id="wsDetach">Close workspace</button></div></div>` +
    renderPresenceHtml(workspace.presence) +
    `<h4 class="section-label">Agent control</h4>` +
    `<div class="card"><div class="hint">${
      leaseLive
        ? `Direct agent edits allowed only on page <span class="data">${esc(lease.scope.pageId)}</span> until <span class="data">${esc(new Date(lease.expiresAt).toLocaleTimeString())}</span>.`
        : 'No lease. Agent changes must be proposals.'
    }</div><div class="ws-actions">` +
    (leaseLive
      ? `<button class="btn btn-sm btn-danger" id="wsRevoke">Revoke now</button>`
      : `<button class="btn btn-sm" id="wsLease">Grant current page · 10 min</button>`) +
    `</div></div>` +
    `<h4 class="section-label">Proposals <span class="data">(${workspace.proposals.length})</span></h4>` +
    proposalHtml +
    renderCheckpointsHtml(workspace) +
    renderTimelineHtml(workspace)
  );
}

/** One rendered before/after frame pair — SVG already produced by the engine
 * (or null: "before" is null for a page the proposal adds, "after" is null
 * for a page it removes). Kept separate from the engine call itself so the
 * HTML layout below is testable without a loaded browser engine. */
export interface RenderedPreviewFrame {
  pageId: string;
  pageName: string;
  beforeSvg: string | null;
  afterSvg: string | null;
}

/** CSS class per change type. Colors AND dash patterns differ (solid = add,
 * dotted = remove, dashed = modify) so the distinction never rides on color
 * alone — see the `.ws-hl-*` rules in src/styles/workspace.css. */
const HL_CHANGE_CLASS: Record<ElementChange['change'], string> = {
  added: 'ws-hl-add',
  removed: 'ws-hl-remove',
  modified: 'ws-hl-mod',
};

/** The doc-space center of a link/flow-path endpoint: a node or an anchor. */
function elementPoint(page: Page, id: string): { x: number; y: number } | null {
  const node = page.nodes.find((n) => n.id === id);
  if (node) return { x: node.x, y: node.y };
  const anchor = page.anchors.find((a) => a.id === id);
  return anchor ? { x: anchor.x, y: anchor.y } : null;
}

/** The zone's drawn rectangle, mirroring the engine's `_renderZoneRect` math
 * (see render/zone-box: member centres ± 40×30, hit boxes and label blocks,
 * expanded by `padding`, default 40). Null when no member resolves — the
 * engine draws nothing then, so neither do we. */
function zoneRect(page: Page, zone: ZoneConfig): BoundsRect | null {
  return zoneBox(page, zone);
}

/** SVG `points` attribute for a polyline through resolved doc-space points. */
function polylinePoints(points: Array<{ x: number; y: number }>): string {
  return points.map((p) => `${p.x},${p.y}`).join(' ');
}

/**
 * Pure: the highlight markup for one changed element on `page`, or '' when
 * its geometry can't be resolved (dangling endpoint, empty zone, unknown id).
 * Per-kind geometry, all doc-space:
 * - nodes: padded AABB rect (`api/geometry.ts`), the original behavior;
 * - links: a stroked halo polyline from→waypoints→to through node/anchor
 *   centers (not the engine's exact routed curve — close enough to point at);
 * - flowPaths: the same halo through the waypoint node/anchor centers;
 * - zones: a padded outline around the engine's computed zone rect;
 * - anchors: a ring at the anchor's coordinates;
 * - policyMarkers: a ring at the badge position (node AABB + align offset,
 *   mirroring the engine's `_markerPos` margin of 14, stacking ignored).
 */
function changeHighlightMarkup(page: Page, change: ElementChange): string {
  const attrs = (shape: string): string =>
    `class="ws-hl ws-hl-${shape} ${HL_CHANGE_CLASS[change.change]}" data-el="${esc(change.elementId)}"`;
  const id = change.elementId;
  switch (change.kind) {
    case 'nodes': {
      const node = page.nodes.find((n) => n.id === id);
      if (!node) return '';
      const pad = 6;
      const b = nodeBounds(node);
      return (
        `<rect x="${b.x - pad}" y="${b.y - pad}" width="${b.w + pad * 2}" ` +
        `height="${b.h + pad * 2}" rx="6" ${attrs('node')}/>`
      );
    }
    case 'links': {
      const link = page.links.find((l) => l.id === id);
      if (!link) return '';
      const from = elementPoint(page, link.from);
      const to = elementPoint(page, link.to);
      const points = [from, ...(link.waypoints ?? []), to].filter(
        (p): p is { x: number; y: number } => Boolean(p),
      );
      if (points.length < 2) return '';
      return `<polyline points="${polylinePoints(points)}" ${attrs('link')}/>`;
    }
    case 'flowPaths': {
      const path = page.flowPaths.find((f) => f.id === id);
      if (!path) return '';
      const points = path.waypoints
        .map((ref) => elementPoint(page, ref))
        .filter((p): p is { x: number; y: number } => Boolean(p));
      if (points.length < 2) return '';
      return `<polyline points="${polylinePoints(points)}" ${attrs('flow')}/>`;
    }
    case 'zones': {
      const zone = page.zones.find((z) => z.id === id);
      const rect = zone ? zoneRect(page, zone) : null;
      if (!rect) return '';
      const pad = 5;
      return (
        `<rect x="${rect.x - pad}" y="${rect.y - pad}" width="${rect.w + pad * 2}" ` +
        `height="${rect.h + pad * 2}" rx="10" ${attrs('zone')}/>`
      );
    }
    case 'anchors': {
      const anchor = page.anchors.find((a) => a.id === id);
      if (!anchor) return '';
      return `<circle cx="${anchor.x}" cy="${anchor.y}" r="10" ${attrs('anchor')}/>`;
    }
    case 'policyMarkers': {
      const marker = page.policyMarkers.find((m) => m.id === id);
      const node = marker
        ? page.nodes.find((n) => n.id === marker.nodeId)
        : null;
      if (!marker || !node) return '';
      const b = nodeBounds(node);
      const margin = 14; // the engine's badge offset from the node AABB
      const a = marker.align ?? 'NE';
      const cx = a.includes('E')
        ? node.x + b.w / 2 + margin
        : a.includes('W')
          ? node.x - b.w / 2 - margin
          : node.x;
      const cy = a.includes('N')
        ? node.y - b.h / 2 - margin
        : a.includes('S')
          ? node.y + b.h / 2 + margin
          : node.y;
      return `<circle cx="${cx}" cy="${cy}" r="13" ${attrs('marker')}/>`;
    }
  }
}

/**
 * Pure: highlight `<g>` for the changed elements on `page`, appended as a
 * sibling of the engine's own SVG markup (never edits it in place). `frame`
 * picks which changes belong on this side: removals highlight on "before",
 * additions on "after", modifications on both. Every element kind gets
 * geometry (see `changeHighlightMarkup`); each shape carries a
 * `data-el="<id>"` hook for the operation-list click-to-flash wiring.
 */
export function renderChangedElementOverlay(
  page: Page,
  changes: ElementChange[],
  frame: 'before' | 'after',
): string {
  const shapes = changes
    .filter((change) =>
      frame === 'before'
        ? change.change !== 'added'
        : change.change !== 'removed',
    )
    .map((change) => changeHighlightMarkup(page, change))
    .join('');
  return shapes ? `<g class="ws-preview-highlight">${shapes}</g>` : '';
}

/** Pure: the preview body for one proposal from already-rendered SVG frames
 * (capped upstream to `frames.length`; `totalAffected` may exceed it). */
export function renderProposalPreviewHtml(
  frames: RenderedPreviewFrame[],
  totalAffected: number,
): string {
  if (!frames.length)
    return (
      `<div class="hint">No page-level preview for this proposal — ` +
      `it only changes document-level settings (see the operation list above).</div>`
    );
  const more = totalAffected - frames.length;
  return (
    `<div class="ws-preview-pages scroll-slim">` +
    frames
      .map(
        (frame) =>
          `<div class="ws-preview-page">` +
          `<div class="ws-preview-page-name">${esc(frame.pageName)}</div>` +
          `<div class="ws-preview-frames">` +
          `<div class="ws-preview-frame"><div class="ws-preview-frame-label">Before</div>` +
          (frame.beforeSvg ??
            `<div class="hint ws-preview-empty">New page</div>`) +
          `</div>` +
          `<div class="ws-preview-frame"><div class="ws-preview-frame-label">After</div>` +
          (frame.afterSvg ??
            `<div class="hint ws-preview-empty">Page removed</div>`) +
          `</div></div></div>`,
      )
      .join('') +
    `</div>` +
    (more > 0
      ? `<div class="hint ws-preview-more">+${more} more page${more === 1 ? '' : 's'} affected</div>`
      : '')
  );
}

/** Pure: the preview body when preview computation/rendering failed —
 * the accept/reject actions above stay intact either way. */
export function renderProposalPreviewErrorHtml(message: string): string {
  return (
    `<div class="hint">Preview unavailable (${esc(message)}) — ` +
    `see the operation list above.</div>`
  );
}

export function mountWorkspacePanel(
  host: WorkspacePanelHost,
): WorkspacePanelHandle {
  let activeWorkspace: ActiveWorkspace | null = null;
  let workspaceAuthenticated = false;
  let switching = false;
  let naming = false;
  let restoringLink = false;
  let workspacePanel: HTMLElement | null = null;
  let workspaceChoices: WorkspaceListItem[] = [];
  // Set from the empty-state `listWorkspaces()` call in refreshWorkspaceChoices;
  // swaps the panel's hand-off/open card for a plain disabled notice instead of
  // offering actions that would just 503 (see WorkspaceDisabledError).
  let workspaceDisabled = false;
  let workspaceSaveTimer: ReturnType<typeof setTimeout> | undefined;
  /** Consecutive commits the server answered with a refusal (see
   * `syncWorkspace`); reset by a success or a manual sync. */
  let syncRefusals = 0;
  /** Operation ids of the turns that ran while this page was open. Edits are
   * saved before a turn starts, so one that overlaps it was made meanwhile. */
  const turnsHere = new Set<string>();
  // The push socket (Packet S1) — a pure accelerant over the 8s poll below.
  // Null whenever it is closed/down; the poll loop keeps running regardless.
  let workspaceSocket: WorkspaceSocketHandle | null = null;

  // Rendered before/after proposal preview (Packet R1) state. Kept apart
  // from `ActiveWorkspace` because it's a lazy, per-proposal-id UI cache —
  // reset whenever the active workspace changes, never part of sync/commit.
  type ProposalPreviewState =
    | { status: 'loading' }
    | {
        status: 'ready';
        frames: RenderedPreviewFrame[];
        totalAffected: number;
        /** Per proposal-operation index: the element ids it touches, for the
         * operation-list click → flash-in-preview wiring. */
        opElements: string[][];
      }
    | { status: 'error'; message: string };
  const previewOpen = new Set<string>();
  const previewState = new Map<string, ProposalPreviewState>();

  function resetProposalPreviews(): void {
    previewOpen.clear();
    previewState.clear();
  }

  function closeWorkspaceSocket(): void {
    workspaceSocket?.close();
    workspaceSocket = null;
  }

  /** The browser's connectivity signal — defaults to online when `navigator`
   * doesn't expose `onLine` (drives the offline/pending indicator only; sync
   * correctness never depends on it). */
  function isOnline(): boolean {
    return typeof navigator === 'undefined' || navigator.onLine !== false;
  }

  /**
   * Mirror the current workspace's confirmed snapshot + unacked batch into the
   * IndexedDB cache (Packet S3). Fire-and-forget: `cacheWorkspace` never rejects
   * and degrades to a no-op when IndexedDB is unavailable, so a cache failure can
   * never block editing or sync. Paired with every `writeWorkspaceLink` call —
   * the localStorage link stays the lightweight pointer/index, the IDB cache
   * holds the heavy document + pending so state survives a fully offline reload.
   */
  function cacheActiveWorkspace(pending: CommitRequest | null = null): void {
    const workspace = activeWorkspace;
    if (!workspace) return;
    void cacheWorkspace(workspace.id, {
      revision: workspace.revision,
      document: workspace.lastSynced,
      pending,
    });
  }

  /**
   * (Re)open the push socket for the active workspace. A notice just triggers an
   * immediate cheap `refreshWorkspaceState` (same path the poll uses) and paints
   * the presence roster; if the socket goes down the poll loop already covers
   * correctness, so we only clear the roster and let polling continue. This is
   * what makes "a lost message degrades to polling" true by construction.
   */
  function connectWorkspaceSocket(): void {
    closeWorkspaceSocket();
    const workspace = activeWorkspace;
    if (!workspace || !workspaceAuthenticated) return;
    workspaceSocket = openWorkspaceSocket(workspace.id, {
      pageId: host.getCurrentPageId(),
      onNotice: (notice: WorkspaceNotice) => {
        // Ignore a notice that arrives after the workspace changed underneath.
        if (activeWorkspace !== workspace) return;
        workspace.presence = notice.presence;
        // The notice carries no content — re-hydrate through the poll path.
        void refreshWorkspaceState(true);
      },
      onDown: () => {
        if (activeWorkspace !== workspace) return;
        workspaceSocket = null;
        workspace.presence = [];
        renderWorkspacePanel();
        // Polling (the 8s loop) remains the baseline — nothing else to do.
      },
    });
  }

  function findPreviewContainer(proposalId: string): HTMLElement | null {
    const containers =
      workspacePanel?.querySelectorAll<HTMLElement>('.ws-preview');
    if (!containers) return null;
    for (const el of containers) if (el.dataset.pid === proposalId) return el;
    return null;
  }

  /** Paint the cached preview state for one proposal into its container
   * without touching the rest of the panel (keeps other proposals/scroll
   * position stable across a poll-driven full re-render). */
  function paintProposalPreview(proposalId: string): void {
    const container = findPreviewContainer(proposalId);
    if (!container) return;
    const state = previewState.get(proposalId);
    if (!state) {
      container.innerHTML = '';
      return;
    }
    if (state.status === 'loading')
      container.innerHTML = `<div class="hint">Rendering preview…</div>`;
    else if (state.status === 'error')
      container.innerHTML = renderProposalPreviewErrorHtml(state.message);
    else
      container.innerHTML = renderProposalPreviewHtml(
        state.frames,
        state.totalAffected,
      );
  }

  /**
   * Lazily fetch proposal detail (operations) + the current canonical
   * snapshot, compute the pure preview, and render each affected page (capped
   * at 3) through the same browser SVG engine path the editor/export use
   * (`pageToSVG`, `{ calm: true }` for a static frame), with geometry-aware
   * change-highlight overlays on both frames (removals on "before", additions
   * on "after", modifications on both). Never mutates the live document —
   * `computeProposalPreview` and the snapshot are both clones/fresh fetches.
   * Any failure (network, invalid operations, engine render) degrades to the
   * existing semantic summary already shown above the toggle; it never
   * touches accept/reject.
   */
  async function loadProposalPreview(proposalId: string): Promise<void> {
    const workspace = activeWorkspace;
    if (!workspace) return;
    previewState.set(proposalId, { status: 'loading' });
    paintProposalPreview(proposalId);
    try {
      const [detail, snapshot] = await Promise.all([
        getWorkspaceProposal(workspace.id, proposalId),
        getWorkspace(workspace.id),
      ]);
      const pages = computeProposalPreview(
        snapshot.document.pages,
        detail.operations,
      );
      const shown = pages.slice(0, 3);
      const frames: RenderedPreviewFrame[] = shown.map((page) => ({
        pageId: page.pageId,
        pageName: page.pageName,
        beforeSvg: page.before
          ? pageToSVG(
              page.before,
              { calm: true },
              renderChangedElementOverlay(page.before, page.changes, 'before'),
            )
          : null,
        afterSvg: page.after
          ? pageToSVG(
              page.after,
              { calm: true },
              renderChangedElementOverlay(page.after, page.changes, 'after'),
            )
          : null,
      }));
      if (activeWorkspace !== workspace) return; // workspace changed under the fetch
      previewState.set(proposalId, {
        status: 'ready',
        frames,
        totalAffected: pages.length,
        opElements: detail.operations.map(operationElementIds),
      });
    } catch (error) {
      previewState.set(proposalId, {
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
    paintProposalPreview(proposalId);
  }

  /** Mirror whether a proposal's preview is open onto its toggle button. */
  function syncPreviewToggle(proposalId: string): void {
    workspacePanel
      ?.querySelectorAll<HTMLElement>('.ws-preview-toggle')
      .forEach((button) => {
        if (button.dataset.pid === proposalId)
          button.setAttribute(
            'aria-pressed',
            String(previewOpen.has(proposalId)),
          );
      });
  }

  function toggleProposalPreview(proposalId: string): void {
    const container = findPreviewContainer(proposalId);
    if (previewOpen.has(proposalId)) {
      previewOpen.delete(proposalId);
      if (container) container.hidden = true;
      syncPreviewToggle(proposalId);
      return;
    }
    previewOpen.add(proposalId);
    if (container) container.hidden = false;
    syncPreviewToggle(proposalId);
    if (previewState.has(proposalId)) paintProposalPreview(proposalId);
    else void loadProposalPreview(proposalId);
  }

  /** Scroll the first highlight shape for `opIndex`'s elements into view and
   * pulse a stronger outline on all of them (both frames), so a click on an
   * operation description points straight at the geometry it changes. */
  function flashOperationGeometry(proposalId: string, opIndex: number): void {
    const state = previewState.get(proposalId);
    const container = findPreviewContainer(proposalId);
    if (!container || state?.status !== 'ready') return;
    const ids = state.opElements[opIndex] ?? [];
    const targets: Element[] = [];
    for (const id of ids)
      container
        .querySelectorAll(`[data-el="${CSS.escape(id)}"]`)
        .forEach((el) => targets.push(el));
    if (!targets.length) return;
    targets[0]!.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    for (const el of targets) el.classList.remove('ws-hl-focus');
    // Re-add on the next frame so a repeat click restarts the CSS animation.
    requestAnimationFrame(() => {
      for (const el of targets) el.classList.add('ws-hl-focus');
    });
    setTimeout(() => {
      for (const el of targets) el.classList.remove('ws-hl-focus');
    }, 1800);
  }

  /** Operation-description click: make sure the proposal's preview is open
   * and rendered (loading it on first use), then flash that operation's
   * changed geometry. A load already in flight repaints on completion; the
   * flash is then a no-op rather than a duplicate fetch. */
  async function focusOperationGeometry(
    proposalId: string,
    opIndex: number,
  ): Promise<void> {
    if (!previewOpen.has(proposalId)) {
      previewOpen.add(proposalId);
      syncPreviewToggle(proposalId);
      const container = findPreviewContainer(proposalId);
      if (container) container.hidden = false;
      if (previewState.has(proposalId)) paintProposalPreview(proposalId);
    }
    if (!previewState.has(proposalId)) await loadProposalPreview(proposalId);
    flashOperationGeometry(proposalId, opIndex);
  }

  function closeWorkspaceForDocumentReplacement(): boolean {
    if (switching || restoringLink) {
      alert('Wait for the workspace operation to finish.');
      return false;
    }
    const workspace = activeWorkspace;
    if (!workspace) {
      // Explicitly replacing a shared copy must not attach the new document
      // to a workspace parked before the public link opened.
      if (!host.localSlot()) localStorage.removeItem(WORKSPACE_LINK_KEY);
      return true;
    }
    const unsynced = workspaceHasLocalChanges(workspace) || workspace.pending;
    if (
      !confirm(
        `Close shared workspace ${workspace.id} and start a separate local document? The canonical workspace remains at revision ${workspace.revision}.${unsynced ? ' Unsynced browser edits will be discarded.' : ''}`,
      )
    )
      return false;
    clearTimeout(workspaceSaveTimer);
    closeWorkspaceSocket();
    void clearCachedWorkspace(workspace.id);
    activeWorkspace = null;
    workspaceChoices = [];
    resetProposalPreviews();
    localStorage.removeItem(WORKSPACE_LINK_KEY);
    updateWorkspaceChip();
    renderWorkspacePanel();
    return true;
  }

  function workspaceFingerprint(value: TopologyDocument): string {
    return serializedFingerprint(serializeDoc(value));
  }

  function serializedFingerprint(source: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < source.length; i++) {
      hash ^= source.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return `${source.length}:${(hash >>> 0).toString(36)}`;
  }

  function readWorkspaceLink(): StoredWorkspaceLink | null {
    try {
      const raw = localStorage.getItem(WORKSPACE_LINK_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<StoredWorkspaceLink>;
      return (!parsed.owner || parsed.owner === host.getOwner()) &&
        typeof parsed.id === 'string' &&
        typeof parsed.revision === 'number' &&
        typeof parsed.syncedFingerprint === 'string'
        ? (parsed as StoredWorkspaceLink)
        : null;
    } catch {
      return null;
    }
  }

  function writeWorkspaceLink(
    pending?: CommitRequest,
    workspace = activeWorkspace,
    canvas = host.getDoc(),
  ): boolean {
    if (!workspace || !host.localSlot()) return false;
    const value: StoredWorkspaceLink = {
      owner: host.getOwner(),
      id: workspace.id,
      revision: workspace.revision,
      syncedFingerprint: workspaceFingerprint(workspace.lastSynced),
      canvasFingerprint: workspaceFingerprint(canvas),
      ...(pending ? { pending } : {}),
      ...(pending && workspace.pendingTarget
        ? { sentFingerprint: workspaceFingerprint(workspace.pendingTarget) }
        : {}),
    };
    try {
      localStorage.setItem(WORKSPACE_LINK_KEY, JSON.stringify(value));
      return true;
    } catch {
      workspace.error =
        'Could not save workspace recovery state in this browser. Export JSON before closing.';
      return false;
    }
  }

  function operationId(prefix: string): string {
    return `${prefix}_${crypto.randomUUID()}`;
  }

  /**
   * Choose the operations to commit for the local changes between `lastSynced`
   * and `target` (Packet S2 — the runtime referee).
   *
   * The editor emits intent-faithful ops per gesture; the snapshot diff
   * reconstructs ops from the two document states. We prefer the emitted ops,
   * but only after proving they reproduce the exact same document the diff
   * would — otherwise (an un-instrumented gesture, undo/redo, a page switch, or
   * any emission bug) we fall back to the diff. Because the fallback is today's
   * behavior and the emitted path is committed only when byte-identical to it,
   * the resulting document is never corrupted; fidelity only improves as gesture
   * coverage grows.
   */
  function chooseCommitOperations(
    lastSynced: TopologyDocument,
    target: TopologyDocument,
  ): WorkspaceOperation[] {
    const diffOps = diffDocuments(lastSynced, target);
    const emitted = host.takePendingOperations();
    // Nothing changed on net, or the editor emitted nothing → today's behavior.
    if (!diffOps.length || !emitted.length) return diffOps;
    try {
      const viaEmitted = applyOperations(lastSynced, emitted);
      const viaDiff = applyOperations(lastSynced, diffOps);
      if (JSON.stringify(viaEmitted) === JSON.stringify(viaDiff))
        return emitted;
      warnRefereeDivergence(emitted, diffOps);
    } catch (error) {
      warnRefereeDivergence(emitted, diffOps, error);
    }
    return diffOps;
  }

  /** Dev-only: surface a gap between emitted intent and the snapshot diff so it
   * is discoverable. Enabled via `localStorage['tds-op-referee']`. */
  function warnRefereeDivergence(
    emitted: WorkspaceOperation[],
    diffOps: WorkspaceOperation[],
    error?: unknown,
  ): void {
    let on = false;
    try {
      on = Boolean(localStorage.getItem('tds-op-referee'));
    } catch {
      on = false;
    }
    if (!on) return;
    console.warn(
      '[tds-op-referee] emitted operations did not reproduce the snapshot diff; falling back to diff.',
      { emitted, diffOps, ...(error ? { error } : {}) },
    );
  }

  function workspaceHasLocalChanges(workspace: ActiveWorkspace): boolean {
    return diffDocuments(workspace.lastSynced, host.getDoc()).length > 0;
  }

  // Shell-facing state listeners (issue #212). Emission is deduped on the
  // serialized snapshot, so hooking the two render chokepoints below is safe
  // no matter how often they run — announcements/toasts fire on transitions
  // only, never on a poll refresh with unchanged state.
  const stateListeners = new Set<(state: WorkspacePanelState) => void>();
  let lastEmittedState = '';
  let prevState: WorkspacePanelState | null = null;

  /** Polite live region for chip-state announcements (issue #212). Created
   * lazily so the test-friendly mount path stays DOM-light until needed. */
  let liveRegion: HTMLElement | null = null;
  function announce(text: string): void {
    if (!liveRegion) {
      liveRegion = document.createElement('div');
      liveRegion.className = 'visually-hidden';
      liveRegion.setAttribute('aria-live', 'polite');
      document.body.appendChild(liveRegion);
    }
    // Clear first so an identical message later still re-announces.
    liveRegion.textContent = '';
    liveRegion.textContent = text;
  }

  /** Transient click-through toast near the chip when a NEW proposal arrives
   * while the panel is closed (issue #212). */
  let proposalToast: HTMLElement | null = null;
  let proposalToastTimer: ReturnType<typeof setTimeout> | undefined;
  function dismissProposalToast(): void {
    clearTimeout(proposalToastTimer);
    proposalToast?.remove();
    proposalToast = null;
  }
  function showProposalToast(count: number): void {
    dismissProposalToast();
    const toast = document.createElement('button');
    toast.type = 'button';
    toast.className = 'ws-toast';
    toast.textContent = `${count} agent proposal${count === 1 ? '' : 's'} awaiting review — click to open`;
    const r = host.chip.getBoundingClientRect();
    toast.style.top = `${Math.round(r.bottom + 8)}px`;
    toast.style.right = `${Math.round(Math.max(8, window.innerWidth - r.right))}px`;
    toast.addEventListener('click', () => {
      dismissProposalToast();
      openToProposal();
    });
    document.body.appendChild(toast);
    proposalToast = toast;
    proposalToastTimer = setTimeout(dismissProposalToast, 8000);
  }

  function emitPanelState(): void {
    const state = computeWorkspacePanelState(activeWorkspace, isOnline());
    const key = JSON.stringify(state);
    if (key === lastEmittedState) return;
    lastEmittedState = key;
    const announcement = computeChipAnnouncement(prevState, state);
    if (announcement) announce(announcement);
    // Toast only for an increase while the panel is closed; the initial
    // restore is covered by the chip text + announcement.
    if (
      prevState &&
      !workspacePanel &&
      state.pendingProposals > prevState.pendingProposals
    )
      showProposalToast(state.pendingProposals);
    if (state.pendingProposals === 0) dismissProposalToast();
    prevState = state;
    for (const listener of stateListeners) listener(state);
  }

  function updateWorkspaceChip(): void {
    const state = computeWorkspaceChipState(activeWorkspace, isOnline());
    host.chip.classList.toggle('on', state.on);
    host.chip.classList.toggle('conflict', state.conflict);
    host.chipLabel.textContent = state.label;
    host.chip.title = state.title;
    host.chip.setAttribute('aria-label', 'Workspace · ' + state.label);
    emitPanelState();
  }

  function scheduleWorkspaceSync(): void {
    const workspace = activeWorkspace;
    if (
      !host.localSlot() ||
      !workspace ||
      workspace.paused ||
      !workspaceAuthenticated
    )
      return;
    if (workspaceHasLocalChanges(workspace)) host.cloudStatus(false);
    clearTimeout(workspaceSaveTimer);
    workspaceSaveTimer = setTimeout(() => void syncWorkspace(), 300);
  }

  /** `supersede`: the person chose this copy over what is in the cloud. */
  async function syncWorkspace(
    force = false,
    supersede = false,
  ): Promise<boolean> {
    const workspace = activeWorkspace;
    if (!host.localSlot() || !workspace || workspace.paused) return false;
    if (workspace.syncing) return false;

    // A replay may return an old success even after the server has moved on.
    const replay = Boolean(workspace.pending);
    let request = workspace.pending;
    let target = workspace.pendingTarget;
    if (force) {
      clearTimeout(workspaceSaveTimer);
      syncRefusals = 0;
    }
    // A stored batch over the coordinator's limits was refused before any of
    // it applied, so replaying it can never succeed (and nothing is lost by
    // dropping it: the edits are still in the local document). Rebuild it
    // from the diff below, which splits.
    if (request && exceedsCommitLimits(request.operations)) {
      request = null;
      target = null;
      workspace.pending = null;
      workspace.pendingTarget = null;
    }
    if (!request) {
      target = structuredClone(host.getDoc());
      let operations = chooseCommitOperations(workspace.lastSynced, target);
      if (!operations.length) {
        host.cloudStatus(true);
        workspace.status = 'synced';
        workspace.error = null;
        updateWorkspaceChip();
        renderWorkspacePanel();
        return true;
      }
      // One commit holds at most 250 operations / 512 KiB. A larger change
      // (a generated fabric, a big paste, a layout over a large page) goes up
      // as consecutive commits: send the leading batch, advance `lastSynced`
      // by exactly that batch, and let the "still has local changes" check
      // after a successful commit schedule the next one.
      if (exceedsCommitLimits(operations)) {
        operations = firstCommitBatch(operations);
        target = applyOperations(workspace.lastSynced, operations);
      }
      request = {
        baseRevision: workspace.revision,
        operationId: operationId('ui'),
        operations,
        ...(supersede ? { supersede } : {}),
      };
      workspace.pending = request;
      workspace.pendingTarget = target;
    }

    if (!target) {
      workspace.paused = true;
      workspace.status = 'local recovery paused';
      workspace.error =
        'Cannot verify the pending save against this browser copy. Download JSON before reloading the server or choosing Sync local copy.';
      updateWorkspaceChip();
      renderWorkspacePanel();
      return false;
    }
    workspace.syncing = true;
    workspace.status = `syncing ${request.operations.length} change${request.operations.length === 1 ? '' : 's'}…`;
    workspace.error = null;
    writeWorkspaceLink(request);
    // Persist the unacked batch alongside the confirmed snapshot so a crash
    // mid-flight preserves it for idempotent replay (its operationId dedupes).
    cacheActiveWorkspace(request);
    updateWorkspaceChip();
    renderWorkspacePanel();
    try {
      let result = await commitWorkspaceOperations(workspace.id, request);
      if (activeWorkspace !== workspace || workspace.pending !== request)
        return false;
      if (
        !result.ok &&
        result.conflicts?.length &&
        result.conflicts.every((c) => turnsHere.has(c.operationId))
      ) {
        // Under a new id: the refusal is remembered under this one.
        request = {
          ...request,
          operationId: operationId('ui'),
          supersede: true,
        };
        workspace.pending = request;
        writeWorkspaceLink(request);
        cacheActiveWorkspace(request);
        result = await commitWorkspaceOperations(workspace.id, request);
        if (activeWorkspace !== workspace || workspace.pending !== request)
          return false;
        if (result.ok) host.keptOwnEdit();
      }
      if (!result.ok) {
        workspace.status = 'needs review';
        workspace.error = result.message;
        // Keep the base revision paired with the actual confirmed snapshot.
        workspace.paused = true;
        writeWorkspaceLink(request);
        cacheActiveWorkspace(request);
        return false;
      }
      // A rebased result is an acknowledgement, not the merged document
      // (#304). Keep the pending id and original baseline until the fetch and
      // reconciliation succeed, so network failures retry the same request.
      let revision = result.revision;
      if (result.rebased || replay) {
        const snapshot = await getWorkspaceSince(
          workspace.id,
          workspace.revision,
        );
        if (activeWorkspace !== workspace || workspace.pending !== request)
          return false;
        const next =
          snapshot.id === workspace.id && snapshot.revision >= result.revision
            ? reconcileCanvas(target, host.getDoc(), snapshot.document)
            : null;
        if (!next) {
          workspace.status = 'needs review';
          workspace.error =
            'Could not safely merge newer browser edits. Download JSON to keep a copy before reloading the server.';
          workspace.paused = true;
          return false;
        }
        const steps = stepsFor(snapshot, request.operationId);
        host.loadDoc(next, false, true);
        host.recordSteps(steps);
        target = snapshot.document;
        revision = snapshot.revision;
      }
      workspace.revision = revision;
      workspace.lastSynced = target;
      workspace.pending = null;
      workspace.pendingTarget = null;
      workspace.status = result.rebased ? 'synced · rebased' : 'synced';
      workspace.error = null;
      syncRefusals = 0;
      writeWorkspaceLink();
      cacheActiveWorkspace();
      if (workspaceHasLocalChanges(workspace)) {
        workspace.status = 'changes pending';
        host.cloudStatus(false);
        scheduleWorkspaceSync();
        // Callers such as Close must wait for the remaining edits too.
        return false;
      }
      host.cloudStatus(true);
      return true;
    } catch (error) {
      if (activeWorkspace !== workspace || workspace.pending !== request)
        return false;
      workspace.error = error instanceof Error ? error.message : String(error);
      writeWorkspaceLink(request);
      cacheActiveWorkspace(request);
      clearTimeout(workspaceSaveTimer);
      // The server answered and refused the request (a 4xx other than "sign
      // in again" / "slow down"). That is not being offline: the same batch
      // will be refused again, so retrying it forever just hides the reason
      // behind an "offline" label. Allow a few retries, because the API also
      // reports a transient coordinator error as 400, then stop and show the
      // server's message; "Sync now" or "Reload server" recovers.
      const refused =
        error instanceof WorkspaceRequestError &&
        error.status >= 400 &&
        error.status < 500 &&
        ![401, 408, 429].includes(error.status);
      if (refused && ++syncRefusals >= MAX_SYNC_REFUSALS) {
        workspace.status = 'sync rejected';
        workspace.paused = true;
        return false;
      }
      workspace.status =
        error instanceof WorkspaceRequestError
          ? 'sync failed · retrying'
          : 'offline · retry pending';
      workspaceSaveTimer = setTimeout(() => void syncWorkspace(), 5000);
      return false;
    } finally {
      workspace.syncing = false;
      updateWorkspaceChip();
      renderWorkspacePanel();
    }
  }

  /** The undo steps for a snapshot that is about to reach the canvas; see
   * `recordSteps`. The canvas shows the revision it was asked for with. */
  function stepsFor(
    { changes = [] }: WorkspaceSnapshot,
    ownOperationId?: string,
  ): DocumentStep[] | null {
    return changes && assistantSteps(host.getDoc(), changes, ownOperationId);
  }

  function adoptWorkspaceSnapshot(
    snapshot: WorkspaceSnapshot,
    status = 'synced',
    sameDocument = true,
  ): void {
    const workspace = activeWorkspace;
    if (
      !host.localSlot() ||
      !workspace ||
      snapshot.id !== workspace.id ||
      snapshot.revision < workspace.revision
    )
      return;
    const steps = stepsFor(snapshot);
    workspace.revision = snapshot.revision;
    workspace.lastSynced = structuredClone(snapshot.document);
    workspace.pending = null;
    workspace.pendingTarget = null;
    workspace.paused = false;
    workspace.status = status;
    workspace.error = null;
    host.loadDoc(snapshot.document, false, sameDocument);
    host.recordSteps(steps);
    host.cloudStatus(true);
    writeWorkspaceLink();
    cacheActiveWorkspace();
    updateWorkspaceChip();
  }

  async function refreshWorkspaceState(autoPull = true): Promise<void> {
    const workspace = activeWorkspace;
    if (!workspace || !host.localSlot()) return;
    try {
      const [manifest, proposals, checkpoints] = await Promise.all([
        getWorkspaceManifest(workspace.id),
        listWorkspaceProposals(workspace.id),
        listWorkspaceCheckpoints(workspace.id),
      ]);
      if (activeWorkspace !== workspace) return;
      workspace.manifest = manifest;
      workspace.proposals = proposals;
      workspace.checkpoints = checkpoints;
      // Recent revisions for the timeline (compact summaries only). Fetched
      // relative to the just-learned head so the newest changes always show.
      try {
        workspace.timeline = await getWorkspaceChanges(
          workspace.id,
          Math.max(0, manifest.revision - TIMELINE_LIMIT),
          TIMELINE_LIMIT,
        );
      } catch {
        // A timeline fetch failure is non-fatal — leave the last-known log.
      }
      if (
        activeWorkspace !== workspace ||
        workspace.syncing ||
        !host.localSlot()
      )
        return;
      const action = decideCanvasRefresh({
        pullCanvas: autoPull,
        serverRevision: manifest.revision,
        localRevision: workspace.revision,
        hasLocalChanges: workspaceHasLocalChanges(workspace),
        hasPending: Boolean(workspace.pending),
        paused: workspace.paused,
      });
      if (action === 'adopt') {
        const since = workspace.revision;
        const snapshot = await getWorkspaceSince(workspace.id, since);
        if (
          activeWorkspace !== workspace ||
          workspace.syncing ||
          workspace.pending ||
          workspace.paused ||
          workspaceHasLocalChanges(workspace) ||
          snapshot.revision <= workspace.revision
        )
          return;
        // Another refresh got the canvas further meanwhile: go on from there.
        if (workspace.revision !== since) return await refreshWorkspaceState();
        adoptWorkspaceSnapshot(snapshot, 'synced · agent update received');
      } else if (action === 'rebase') {
        await syncWorkspace(); // coordinator rebases disjoint work or reports conflict
      }
    } catch (error) {
      workspace.error = error instanceof Error ? error.message : String(error);
    }
    updateWorkspaceChip();
    renderWorkspacePanel();
  }

  function target(): ConnectAgentTarget | null {
    const w = activeWorkspace;
    if (
      !w ||
      restoringLink ||
      switching ||
      !isOnline() ||
      !host.localSlot() ||
      w.paused ||
      w.pending ||
      w.syncing ||
      w.error ||
      workspaceHasLocalChanges(w)
    )
      return null;
    return {
      workspaceId: w.id,
      pageId: host.getCurrentPageId(),
      revision: w.revision,
    };
  }

  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms));

  async function prepareTurn(): Promise<TurnTarget> {
    const until = Date.now() + TURN_WAIT_MS;
    for (let tries = 0; ; tries++) {
      const workspace = activeWorkspace;
      if (!host.localSlot()) return { problem: 'shared' };
      if (!workspace) return { problem: 'local' };
      if (!isOnline()) return { problem: 'offline' };
      if (workspace.paused) return { problem: 'conflict' };
      const ready = target();
      if (ready) return ready;
      if (Date.now() > until) return { problem: 'slow' };
      if (restoringLink || switching || workspace.syncing) await pause(150);
      // A large change goes up as several commits, one per call.
      else if (!(await syncWorkspace(tries === 0)))
        await pause(workspace.error ? 1_000 : 150);
    }
  }

  async function reach(
    workspaceId: string,
    revision: number,
  ): Promise<boolean> {
    const until = Date.now() + TURN_WAIT_MS;
    while (activeWorkspace?.id === workspaceId) {
      if (activeWorkspace.revision >= revision) return true;
      if (activeWorkspace.paused || Date.now() > until) return false;
      await refreshWorkspaceState(true);
      if (activeWorkspace?.id === workspaceId) {
        if (activeWorkspace.revision >= revision) return true;
        await pause(400);
      }
    }
    return false;
  }

  function reportFailure(error: unknown) {
    alert(error instanceof Error ? error.message : String(error));
  }

  // The old canvas remains in place until the destination has loaded. If
  // another edit wins the race, leave the destination in My diagrams.
  async function switchDiagram(
    load: () => Promise<Awaited<ReturnType<typeof getWorkspace>>>,
    mode: 'promote' | 'replace',
  ): Promise<boolean> {
    if (switching || restoringLink)
      throw new Error('Wait for the workspace operation to finish.');
    if (!workspaceAuthenticated || !host.localSlot())
      throw new Error('Return to your own document first.');
    switching = true;
    host.chip.disabled = true;
    try {
      const previous = activeWorkspace;
      if (
        previous &&
        (previous.syncing ||
          previous.paused ||
          previous.pending ||
          workspaceHasLocalChanges(previous))
      ) {
        if (!(await syncWorkspace()) || activeWorkspace !== previous)
          throw new Error(
            'Finish syncing the current workspace before switching. Your diagram is still open.',
          );
      }
      const before = serializeDoc(host.getDoc());
      if (!previous && mode === 'replace') preserveLocal();
      host.chipLabel.textContent = mode === 'promote' ? 'Saving…' : 'Opening…';
      const snapshot = await load();
      if (
        previous !== activeWorkspace ||
        !host.localSlot() ||
        before !== serializeDoc(host.getDoc()) ||
        previous?.pending ||
        previous?.syncing
      ) {
        throw new Error(
          'The canvas changed while loading. It is still open. Check My diagrams for the cloud copy.',
        );
      }
      const next: ActiveWorkspace = {
        id: snapshot.id,
        revision: snapshot.revision,
        lastSynced: structuredClone(snapshot.document),
        manifest: null,
        proposals: [],
        checkpoints: [],
        timeline: null,
        presence: [],
        pending: null,
        pendingTarget: null,
        syncing: false,
        paused: false,
        status: 'synced',
        error: null,
      };
      // Install the pointer and autosave together before changing the canvas.
      // On quota failure, roll back the pointer while the old canvas is intact.
      const oldLink = localStorage.getItem(WORKSPACE_LINK_KEY);
      const destination =
        mode === 'promote' ? host.getDoc() : snapshot.document;
      if (!writeWorkspaceLink(undefined, next, destination))
        throw new Error(
          'Cannot store the workspace link. Your diagram is still open. Check My diagrams for the cloud copy.',
        );
      if (!host.persist(destination)) {
        if (oldLink === null) localStorage.removeItem(WORKSPACE_LINK_KEY);
        else localStorage.setItem(WORKSPACE_LINK_KEY, oldLink);
        throw new Error(
          'Cannot save this diagram in browser storage. Your current diagram is still open.',
        );
      }
      clearTimeout(workspaceSaveTimer);
      closeWorkspaceSocket();
      resetProposalPreviews();
      syncRefusals = 0;
      activeWorkspace = next;
      if (mode === 'promote') {
        cacheActiveWorkspace();
        if (workspaceHasLocalChanges(activeWorkspace)) scheduleWorkspaceSync();
        else host.cloudStatus(true);
      } else adoptWorkspaceSnapshot(snapshot, 'synced', false);
      updateWorkspaceChip();
      connectWorkspaceSocket();
      void refreshWorkspaceState(false);
      return true;
    } finally {
      switching = false;
      host.chip.disabled = false;
      updateWorkspaceChip();
      renderWorkspacePanel();
    }
  }

  function preserveLocal() {
    try {
      keepDraft(localStorage, host.getOwner(), host.getDoc());
    } catch {
      throw new Error(
        'Could not protect this browser draft. Download JSON and free browser storage before switching.',
      );
    }
  }

  async function create(mode: 'new' | 'copy' | 'promote') {
    if (switching || naming || !host.localSlot()) return;
    if (mode === 'promote') {
      try {
        await switchDiagram(
          () => createWorkspace(structuredClone(host.getDoc())),
          'promote',
        );
      } catch (error) {
        reportFailure(error);
      }
      return;
    }

    // Unlike a native prompt, this dialog leaves sync, autosave and other
    // tabs running. Never submit a different canvas than the one named.
    naming = true;
    let created = false;
    try {
      const owner = host.getOwner();
      const workspace = activeWorkspace;
      const canvas = serializeDoc(host.getDoc());
      const checkSource = () => {
        if (
          owner !== host.getOwner() ||
          workspace !== activeWorkspace ||
          !host.localSlot() ||
          canvas !== serializeDoc(host.getDoc())
        ) {
          throw new Error(
            'The diagram changed. Review your current diagram before continuing.',
          );
        }
        if (host.foreignAutosave()) {
          throw new Error(
            'Another tab changed the browser draft. Review that draft before switching diagrams.',
          );
        }
      };
      const title = await diagramTitle(
        mode,
        mode === 'new' ? 'Untitled' : host.getDoc().title + ' copy',
      );
      if (!title) return;
      checkSource();
      await switchDiagram(async () => {
        // Flushing unsaved changes may have rebased the source.
        checkSource();
        const snapshot = await createWorkspace(
          mode === 'new'
            ? host.blank(title)
            : { ...structuredClone(host.getDoc()), title },
        );
        created = true;
        checkSource();
        return snapshot;
      }, 'replace');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        await askConfirm(document.body, {
          title: created
            ? 'Cloud diagram created'
            : 'Could not open cloud diagram',
          message: created
            ? 'The new diagram is in My diagrams. Open it there instead of creating it again. ' +
              message
            : message,
          action: 'My diagrams',
        })
      )
        diagrams();
    } finally {
      naming = false;
    }
  }

  function save() {
    if (activeWorkspace) {
      if (activeWorkspace.paused) {
        openToConflict();
        return;
      }
      void syncWorkspace(true).then((ok) => {
        if (ok) void refreshWorkspaceState(true);
        else if (activeWorkspace?.error) openToConflict();
      });
    } else if (
      confirm(
        'Save this diagram to your cloud workspace? Connected agents can read it and suggest changes. No public link or edit lease will be created.',
      )
    )
      void create('promote');
  }

  function diagrams() {
    if (!host.localSlot()) {
      alert('Return to your own document before opening My diagrams.');
      return;
    }
    closeWorkspacePanel();
    openMyDiagrams({
      owner: host.getOwner(),
      current: () => activeWorkspace?.id,
      open: openExistingWorkspace,
      newCloud: () => void create('new'),
      recover: (key) => {
        if (switching || restoringLink || !host.localSlot())
          throw new Error('Wait for the current operation to finish.');
        const draft = readDraft(localStorage, key);
        const w = activeWorkspace;
        if (
          w &&
          (w.pending || w.syncing || w.paused || workspaceHasLocalChanges(w))
        )
          throw new Error('Sync your changes before restoring a local draft.');
        if (!w) preserveLocal();
        if (!host.persist(draft))
          throw new Error(
            'Cannot restore this diagram in browser storage. Your current diagram is still open.',
          );
        localStorage.removeItem(WORKSPACE_LINK_KEY);
        clearTimeout(workspaceSaveTimer);
        closeWorkspaceSocket();
        resetProposalPreviews();
        activeWorkspace = null;
        host.loadDoc(draft, false, false);
        updateWorkspaceChip();
      },
    });
  }

  async function refreshWorkspaceChoices(): Promise<void> {
    if (!workspaceAuthenticated || activeWorkspace) return;
    try {
      workspaceChoices = await listWorkspaces();
      workspaceDisabled = false;
    } catch (error) {
      workspaceChoices = [];
      workspaceDisabled = error instanceof WorkspaceDisabledError;
    }
    renderWorkspacePanel();
  }

  async function openExistingWorkspace(
    item: WorkspaceListItem,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (
      !item.migrated &&
      !confirm(
        'Convert this legacy draft to a cloud workspace? Future edits will use the workspace.',
      )
    )
      return false;
    return switchDiagram(async () => {
      signal?.throwIfAborted();
      const snapshot = await getWorkspace(item.id, signal);
      signal?.throwIfAborted();
      if (snapshot.id !== item.id)
        throw new Error('Unexpected workspace response.');
      return snapshot;
    }, 'replace');
  }

  function matchesCanvas(expected: string | null): boolean {
    const live = serializeDoc(host.getDoc());
    if (serializedFingerprint(live) === expected) return true;
    // Loading a diagram normalizes optional fields and property order.
    // Accept the original bytes only if they normalize to this exact canvas.
    try {
      const raw = localStorage.getItem(autosaveKey());
      if (!raw || serializedFingerprint(raw) !== expected) return false;
      const parsed = parseDoc(raw);
      return !!parsed && serializeDoc(parsed) === live;
    } catch {
      return false;
    }
  }

  async function restoreWorkspace(): Promise<void> {
    const saved = readWorkspaceLink();
    if (!saved || !host.localSlot()) return;

    // Packet S3: reconstruct the workspace from the IndexedDB cache *first*, so
    // the chip/panel and the confirmed baseline (lastSynced + revision) come up
    // even fully offline — no server round-trip required. The editor's live
    // document is already restored by `main.ts`'s own autosave and may hold
    // unsynced edits, so we never clobber it here; the cache supplies only the
    // workspace baseline. An asynchronous cache write can lag behind the
    // link, so use only a matching baseline and the link's current batch.
    const record = await readCachedWorkspace(saved.id);
    const cached =
      record &&
      record.revision === saved.revision &&
      workspaceFingerprint(record.document) === saved.syncedFingerprint
        ? record
        : null;
    if (
      !host.localSlot() ||
      activeWorkspace ||
      JSON.stringify(readWorkspaceLink()) !== JSON.stringify(saved)
    )
      return;
    const pending =
      saved.pending ??
      (saved.canvasFingerprint === undefined ? cached?.pending : null) ??
      null;
    const sent =
      pending && cached
        ? recoverSentTarget(cached.document, cached.revision, pending)
        : null;
    // Tabs share a single autosave. Confirm its provenance BEFORE installing
    // any cached session: online events, polling and replay can all write.
    // An older link can prove only its sent target or a clean baseline.
    const expected =
      saved.canvasFingerprint ??
      (pending
        ? (saved.sentFingerprint ?? (sent && workspaceFingerprint(sent)))
        : saved.syncedFingerprint);
    if (!matchesCanvas(expected)) {
      // Keep a displaced batch available for manual recovery without ever
      // associating the unlinked local draft with this cloud workspace.
      if (sent && saved.owner === host.getOwner()) {
        try {
          keepDraft(localStorage, saved.owner, sent);
        } catch {
          announce(
            'Could not copy unsynced work to Browser drafts. Free browser storage before switching.',
          );
        }
      }
      return;
    }
    const pendingTarget =
      sent ??
      (pending && saved.sentFingerprint === expected
        ? structuredClone(host.getDoc())
        : null);
    if (cached) {
      activeWorkspace = {
        id: saved.id,
        revision: cached.revision,
        lastSynced: structuredClone(cached.document),
        manifest: null,
        proposals: [],
        checkpoints: [],
        timeline: null,
        presence: [],
        pending,
        pendingTarget,
        syncing: false,
        paused: false,
        status: isOnline() ? 'reconnecting…' : 'offline · cached',
        error: null,
      };
      updateWorkspaceChip();
      renderWorkspacePanel();
    }

    try {
      const restoring = activeWorkspace;
      const snapshot = await getWorkspace(saved.id);
      if (
        !host.localSlot() ||
        snapshot.id !== saved.id ||
        activeWorkspace !== restoring ||
        readWorkspaceLink()?.id !== saved.id ||
        restoring?.syncing ||
        (restoring && restoring.revision !== cached?.revision)
      )
        return;
      // No cache (feature absent / first run on this browser) — reconstruct from
      // the server exactly as before, preserving the original recovery behavior.
      if (!activeWorkspace) {
        activeWorkspace = {
          id: saved.id,
          revision: snapshot.revision,
          lastSynced: structuredClone(snapshot.document),
          manifest: null,
          proposals: [],
          checkpoints: [],
          timeline: null,
          presence: [],
          pending,
          pendingTarget:
            pendingTarget ??
            (pending
              ? recoverSentTarget(snapshot.document, snapshot.revision, pending)
              : null),
          syncing: false,
          paused: false,
          status: 'reconnecting…',
          error: null,
        };
      }

      // Replay the unacknowledged batch (idempotent — its operationId dedupes at
      // the coordinator). A stale cached baseRevision rebases or reports a
      // conflict through the existing commit path; no new conflict path here.
      if (activeWorkspace.pending) {
        // syncWorkspace fetches and reconciles replays itself. A second
        // unconditional adoption here would discard edits made in flight.
        const recovering = activeWorkspace;
        await syncWorkspace();
        if (activeWorkspace !== recovering) return;
      } else if (matchesCanvas(saved.syncedFingerprint)) {
        adoptWorkspaceSnapshot(snapshot);
      } else {
        activeWorkspace.paused = true;
        activeWorkspace.status = 'local recovery paused';
        activeWorkspace.error =
          'This browser has local edits newer than its last confirmed workspace sync. Choose “sync local copy” or “reload server” below.';
      }
      connectWorkspaceSocket();
      await refreshWorkspaceState(false);
    } catch (error) {
      // Offline (server unreachable). When we have a cached workspace, keep it
      // live and wait for reconnect (the online listener + retry timer replay
      // any pending batch); otherwise fall back to today's give-up behavior.
      if (readWorkspaceLink()?.id !== saved.id) return;
      if (activeWorkspace && cached) {
        activeWorkspace.status = 'offline · cached';
        renderWorkspacePanel();
      } else {
        activeWorkspace = null;
        console.error('workspace reconnect failed', error);
      }
    }
    updateWorkspaceChip();
  }

  let releasePanelOverlay: (() => void) | null = null;

  function closeWorkspacePanel(): void {
    workspacePanel?.remove();
    workspacePanel = null;
    host.chip.setAttribute('aria-expanded', 'false');
    releasePanelOverlay?.();
    releasePanelOverlay = null;
  }

  /** Workspaces with a checkpoint save in flight: one save at a time each. */
  const savingCheckpoint = new Set<string>();

  /** A checkpoint name being typed, with where the caret is. Rendering
   * replaces the field, so what was typed is read before and put back after
   * (issue #370). */
  interface CheckpointDraft {
    workspaceId: string;
    value: string;
    focused: boolean;
    start: number | null;
    end: number | null;
    direction: 'forward' | 'backward' | 'none' | null;
  }

  function readCheckpointDraft(body: HTMLElement): CheckpointDraft | null {
    const field = body.querySelector<HTMLInputElement>('#wsCheckpointName');
    const workspaceId = body.dataset.wid;
    if (!field || !workspaceId) return null;
    return {
      workspaceId,
      value: field.value,
      focused: document.activeElement === field,
      start: field.selectionStart,
      end: field.selectionEnd,
      direction: field.selectionDirection,
    };
  }

  /** The operations of each proposal that the owner unticked, and the
   * checkbox that had focus. Rendering ticks every box again, so the choice
   * is read before and put back after (issue #371). */
  interface ProposalSelection {
    workspaceId: string;
    /** By proposal id: the operations as listed, and those unticked. */
    proposals: Map<string, { listed: string[]; unticked: Set<number> }>;
    focused: { proposalId: string; index: number } | null;
  }

  const operationChecks = (body: HTMLElement) =>
    [...body.querySelectorAll<HTMLInputElement>('.ws-op-check')].map(
      (check) => ({
        check,
        proposalId: check.dataset.pid!,
        index: Number(check.dataset.opIndex),
        // What the owner read beside the box when choosing.
        line: check.closest('label')?.textContent ?? '',
      }),
    );

  function readProposalSelection(body: HTMLElement): ProposalSelection | null {
    const workspaceId = body.dataset.wid;
    if (!workspaceId) return null;
    const selection: ProposalSelection = {
      workspaceId,
      proposals: new Map(),
      focused: null,
    };
    for (const { check, proposalId, index, line } of operationChecks(body)) {
      let proposal = selection.proposals.get(proposalId);
      if (!proposal)
        selection.proposals.set(
          proposalId,
          (proposal = { listed: [], unticked: new Set() }),
        );
      proposal.listed[index] = line;
      if (!check.checked) proposal.unticked.add(index);
      if (document.activeElement === check)
        selection.focused = { proposalId, index };
    }
    return selection;
  }

  function restoreProposalSelection(
    body: HTMLElement,
    selection: ProposalSelection,
  ): void {
    const checks = operationChecks(body);
    const listedNow = new Map<string, string[]>();
    for (const { proposalId, index, line } of checks) {
      if (!listedNow.has(proposalId)) listedNow.set(proposalId, []);
      listedNow.get(proposalId)![index] = line;
    }
    for (const { check, proposalId, index } of checks) {
      const before = selection.proposals.get(proposalId);
      const now = listedNow.get(proposalId)!;
      // A proposal that was accepted in part comes back under its id with
      // what is left numbered anew: a choice is only for the list it was
      // made in.
      if (
        !before ||
        before.listed.length !== now.length ||
        before.listed.some((line, i) => line !== now[i])
      )
        continue;
      if (before.unticked.has(index)) check.checked = false;
      if (
        selection.focused?.proposalId === proposalId &&
        selection.focused.index === index
      )
        check.focus({ preventScroll: true });
    }
  }

  function renderWorkspacePanel(): void {
    emitPanelState(); // proposal/pending changes reach here even when the chip text doesn't change
    if (!workspacePanel) return;
    const workspace = activeWorkspace;
    const body = workspacePanel.querySelector<HTMLElement>('#wsBody');
    if (!body) return;
    const checkpointDraft = readCheckpointDraft(body);
    const proposalSelection = readProposalSelection(body);
    delete body.dataset.wid;
    if (!workspace) {
      if (!host.localSlot()) {
        body.innerHTML =
          '<p class="hint">This shared copy is separate from your diagrams. Return to your document or keep the copy before saving to the cloud.</p>';
        return;
      }
      if (workspaceDisabled) {
        body.innerHTML = renderWorkspaceDisabledHtml();
        body
          .querySelector('#wsRefreshList')
          ?.addEventListener('click', () => void refreshWorkspaceChoices());
        return;
      }
      body.innerHTML = renderWorkspaceChoicesHtml(workspaceChoices);
      body
        .querySelector('#wsHandoff')
        ?.addEventListener('click', () => void create('promote'));
      body
        .querySelector('#wsRefreshList')
        ?.addEventListener('click', () => void refreshWorkspaceChoices());
      body.querySelectorAll<HTMLButtonElement>('.ws-open').forEach((button) => {
        button.addEventListener('click', () => {
          const item = workspaceChoices.find(
            (choice) => choice.id === button.dataset.wid,
          );
          if (!item) return;
          void openExistingWorkspace(item).catch((error) =>
            alert(
              error instanceof Error
                ? error.message
                : 'Could not open workspace.',
            ),
          );
        });
      });
      return;
    }

    body.innerHTML = renderActiveWorkspaceHtml(workspace, isOnline());
    body.dataset.wid = workspace.id;
    if (proposalSelection?.workspaceId === workspace.id)
      restoreProposalSelection(body, proposalSelection);

    // A name typed for one workspace is never shown in another.
    const checkpointName =
      body.querySelector<HTMLInputElement>('#wsCheckpointName');
    if (checkpointName && checkpointDraft?.workspaceId === workspace.id) {
      checkpointName.value = checkpointDraft.value;
      if (checkpointDraft.focused && !checkpointName.disabled) {
        checkpointName.focus({ preventScroll: true });
        if (checkpointDraft.start !== null && checkpointDraft.end !== null)
          checkpointName.setSelectionRange(
            checkpointDraft.start,
            checkpointDraft.end,
            checkpointDraft.direction ?? undefined,
          );
      }
    }
    const checkpointCreate = body.querySelector<HTMLButtonElement>(
      '#wsCheckpointCreate',
    );
    if (checkpointCreate && savingCheckpoint.has(workspace.id))
      checkpointCreate.disabled = true;

    body.querySelector('#wsCopy')?.addEventListener('click', () => {
      void navigator.clipboard.writeText(workspace.id).catch(() => undefined);
    });
    body.querySelector('#wsSync')?.addEventListener('click', () => {
      workspace.paused = false;
      // Bidirectional: push local edits, then pull server-ahead revisions
      // onto the canvas (issue #223). A metadata-only refresh left the
      // timeline current while leased agent edits stayed off-canvas.
      void syncWorkspace(true).then(() => refreshWorkspaceState(true));
    });
    body.querySelector('#wsResume')?.addEventListener('click', () => {
      workspace.paused = false;
      workspace.error = null;
      workspace.pending = null;
      workspace.pendingTarget = null;
      void syncWorkspace(true, true).then(() => refreshWorkspaceState(true));
    });
    // The panel can re-render or the owner can open another diagram while
    // an action is in flight. Never apply the old response to a new session.
    const isCurrent = () =>
      activeWorkspace === workspace &&
      host.localSlot() &&
      !switching &&
      !restoringLink;
    const syncBeforeAction = async () =>
      isCurrent() &&
      (await syncWorkspace()) &&
      isCurrent() &&
      !workspace.pending &&
      !workspaceHasLocalChanges(workspace);
    const actionFailure = (error: unknown) => {
      if (!isCurrent()) return;
      workspace.error = error instanceof Error ? error.message : String(error);
      updateWorkspaceChip();
      renderWorkspacePanel();
    };
    // If edits appeared during an accepted proposal or a checkpoint restore,
    // let the normal conflict-aware sync path reconcile the newer server head.
    const loadActionResult = async (
      unchanged: () => boolean,
      revision: number,
      status: string,
    ) => {
      if (!isCurrent()) return;
      const snapshot = await getWorkspaceSince(
        workspace.id,
        workspace.revision,
      );
      if (!isCurrent()) return;
      if (
        unchanged() &&
        snapshot.revision >= revision &&
        !workspace.syncing &&
        !workspace.paused
      ) {
        adoptWorkspaceSnapshot(snapshot, status);
        await refreshWorkspaceState(false);
      } else await refreshWorkspaceState(true);
    };
    body.querySelector('#wsReload')?.addEventListener('click', () => {
      if (!isCurrent()) return;
      if (
        (workspaceHasLocalChanges(workspace) || workspace.pending) &&
        !confirm(
          'Discard this browser’s unsynced edits and reload the canonical workspace?',
        )
      )
        return;
      const unchanged = captureCanvas(workspace, isCurrent, () =>
        host.getDoc(),
      );
      void getWorkspaceSince(workspace.id, workspace.revision)
        .then((snapshot) => {
          if (!unchanged()) return;
          adoptWorkspaceSnapshot(snapshot, 'reloaded · synced');
          void refreshWorkspaceState(false);
        })
        .catch(actionFailure);
    });
    body.querySelector('#wsDetach')?.addEventListener('click', () => {
      void (async () => {
        if (!isCurrent() || workspace.syncing) return;
        if (
          (workspace.pending || workspaceHasLocalChanges(workspace)) &&
          !(await syncBeforeAction())
        )
          return;
        if (!isCurrent()) return;
        clearTimeout(workspaceSaveTimer);
        closeWorkspaceSocket();
        void clearCachedWorkspace(workspace.id);
        activeWorkspace = null;
        resetProposalPreviews();
        localStorage.removeItem(WORKSPACE_LINK_KEY);
        workspaceChoices = [];
        updateWorkspaceChip();
        renderWorkspacePanel();
        await refreshWorkspaceChoices();
      })();
    });
    body.querySelector('#wsLease')?.addEventListener('click', () => {
      void grantPageAfterSync(
        () => (isCurrent() ? host.getCurrentPageId() : null),
        syncBeforeAction,
        (pageId) => grantWorkspaceLease(workspace.id, pageId, 600),
      )
        .then((granted) => {
          if (granted && isCurrent()) return refreshWorkspaceState(false);
        })
        .catch(actionFailure);
    });
    body.querySelector('#wsRevoke')?.addEventListener('click', () => {
      void revokeWorkspaceLease(workspace.id)
        .then(() => refreshWorkspaceState(false))
        .catch((error) => {
          workspace.error =
            error instanceof Error ? error.message : String(error);
          renderWorkspacePanel();
        });
    });
    const runAccept = (
      proposalId: string,
      selectedOperationIndices?: number[],
      supersede?: boolean,
    ): void => {
      void (async () => {
        if (!(await syncBeforeAction()) || !isCurrent()) return;
        const unchanged = captureCanvas(workspace, isCurrent, () =>
          host.getDoc(),
        );
        const result = await acceptWorkspaceProposal(
          workspace.id,
          proposalId,
          operationId('ui_accept'),
          selectedOperationIndices,
          supersede,
        );
        if (!isCurrent()) return;
        if (!result.ok) {
          workspace.error = result.message;
          workspace.status =
            result.code === 'incoherent-subset'
              ? 'incomplete selection'
              : 'proposal conflict';
          renderWorkspacePanel();
          return;
        }
        previewOpen.delete(proposalId);
        previewState.delete(proposalId);
        // What is left of it is numbered anew, so the old list must not be
        // used again, even if loading the result fails.
        workspace.proposals = workspace.proposals.filter(
          (proposal) => proposal.id !== proposalId,
        );
        await loadActionResult(
          unchanged,
          result.revision,
          selectedOperationIndices
            ? 'proposal partially accepted · synced'
            : 'proposal accepted · synced',
        );
      })().catch(actionFailure);
    };

    body.querySelectorAll<HTMLButtonElement>('.ws-accept').forEach((button) => {
      button.addEventListener('click', () => runAccept(button.dataset.pid!));
    });
    body
      .querySelectorAll<HTMLButtonElement>('.ws-accept-supersede')
      .forEach((button) => {
        button.addEventListener('click', () =>
          runAccept(button.dataset.pid!, undefined, true),
        );
      });
    body
      .querySelectorAll<HTMLButtonElement>('.ws-accept-selected')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const proposalId = button.dataset.pid!;
          const checks = body.querySelectorAll<HTMLInputElement>(
            `.ws-op-check[data-pid="${CSS.escape(proposalId)}"]`,
          );
          const selected = [...checks]
            .filter((check) => check.checked)
            .map((check) => Number(check.dataset.opIndex));
          if (selected.length === 0) {
            workspace.error = 'Select at least one operation to accept.';
            renderWorkspacePanel();
            return;
          }
          // Everything ticked → a full accept (also folds in any operations
          // beyond the listed first 100). A strict subset sends the indices.
          runAccept(
            proposalId,
            selected.length === checks.length ? undefined : selected,
          );
        });
      });
    body.querySelectorAll<HTMLButtonElement>('.ws-reject').forEach((button) => {
      button.addEventListener('click', () => {
        const proposalId = button.dataset.pid!;
        void rejectWorkspaceProposal(workspace.id, proposalId)
          .then(() => {
            previewOpen.delete(proposalId);
            previewState.delete(proposalId);
            return refreshWorkspaceState(false);
          })
          .catch((error) => {
            workspace.error =
              error instanceof Error ? error.message : String(error);
            renderWorkspacePanel();
          });
      });
    });
    body
      .querySelectorAll<HTMLButtonElement>('.ws-preview-toggle')
      .forEach((button) => {
        button.addEventListener('click', () =>
          toggleProposalPreview(button.dataset.pid!),
        );
      });
    body
      .querySelectorAll<HTMLButtonElement>('.ws-op-jump')
      .forEach((button) => {
        button.addEventListener('click', () => {
          void focusOperationGeometry(
            button.dataset.pid!,
            Number(button.dataset.opIndex),
          );
        });
      });
    // A poll-driven re-render replaces the whole body; repaint any preview
    // the owner had left open instead of silently collapsing it.
    body.querySelectorAll<HTMLElement>('.ws-preview').forEach((container) => {
      const proposalId = container.dataset.pid!;
      if (previewOpen.has(proposalId)) {
        container.hidden = false;
        syncPreviewToggle(proposalId);
        paintProposalPreview(proposalId);
      }
    });

    const checkpointFailure = (error: unknown): void => {
      workspace.error = error instanceof Error ? error.message : String(error);
      renderWorkspacePanel();
    };
    checkpointCreate?.addEventListener('click', () => {
      if (savingCheckpoint.has(workspace.id)) return;
      const name = checkpointName?.value.trim();
      if (!name) {
        workspace.error = 'Name the checkpoint before saving.';
        renderWorkspacePanel();
        return;
      }
      savingCheckpoint.add(workspace.id);
      checkpointCreate.disabled = true;
      void (async () => {
        try {
          await createWorkspaceCheckpoint(workspace.id, name);
        } finally {
          savingCheckpoint.delete(workspace.id);
        }
        // The name is saved: empty the field, which may have been rendered
        // again meanwhile, unless another name was typed while this one was
        // on its way. A save that failed keeps the name to try again.
        const shown = workspacePanel?.querySelector<HTMLElement>('#wsBody');
        const field =
          shown?.querySelector<HTMLInputElement>('#wsCheckpointName');
        if (
          field &&
          shown?.dataset.wid === workspace.id &&
          field.value.trim() === name
        )
          field.value = '';
        renderWorkspacePanel(); // the refresh below does not always render
        await refreshWorkspaceState(false);
      })().catch(checkpointFailure);
    });
    body
      .querySelectorAll<HTMLButtonElement>('.ws-cp-restore')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const checkpointId = button.dataset.cid!;
          if (
            !confirm(
              'Restore this checkpoint as a new forward revision? Any local edits sync first; history is not rewritten.',
            )
          )
            return;
          void (async () => {
            if (!(await syncBeforeAction()) || !isCurrent()) return;
            const unchanged = captureCanvas(workspace, isCurrent, () =>
              host.getDoc(),
            );
            const result = await restoreWorkspaceCheckpoint(
              workspace.id,
              checkpointId,
              operationId('ui_restore'),
            );
            if (!isCurrent()) return;
            if (!result.ok) {
              workspace.error = result.message;
              workspace.status = 'restore conflict';
              renderWorkspacePanel();
              return;
            }
            await loadActionResult(
              unchanged,
              result.revision,
              'checkpoint restored · synced',
            );
          })().catch(actionFailure);
        });
      });
    body
      .querySelectorAll<HTMLButtonElement>('.ws-cp-fork')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const checkpointId = button.dataset.cid!;
          void (async () => {
            const fork = await forkWorkspaceCheckpoint(
              workspace.id,
              checkpointId,
            );
            workspace.error = null;
            workspace.status = `forked into ${fork.workspaceId}`;
            renderWorkspacePanel();
          })().catch(checkpointFailure);
        });
      });
    body
      .querySelectorAll<HTMLButtonElement>('.ws-cp-delete')
      .forEach((button) => {
        button.addEventListener('click', () => {
          const checkpointId = button.dataset.cid!;
          if (!confirm('Delete this checkpoint? This cannot be undone.'))
            return;
          void (async () => {
            await deleteWorkspaceCheckpoint(workspace.id, checkpointId);
            await refreshWorkspaceState(false);
          })().catch(checkpointFailure);
        });
      });
  }

  function openWorkspacePanel(): void {
    if (workspacePanel) {
      closeWorkspacePanel();
      return;
    }
    workspacePanel = document.createElement('div');
    workspacePanel.className = 'workspace-panel';
    workspacePanel.setAttribute('role', 'dialog');
    workspacePanel.setAttribute('aria-label', 'Workspace');
    workspacePanel.innerHTML =
      `<div class="panel-head"><h3 class="panel-title">Workspace</h3><button class="icon-btn" id="wsClose" title="Close" aria-label="Close">${icon('x')}</button></div>` +
      `<div class="ws-actions ws-navigation"><button class="btn" id="wsLibrary">My diagrams</button><button class="btn" id="wsConnect">Connect an agent…</button></div>` +
      `<div id="wsBody" class="ws-body scroll-slim"></div>`;
    document.body.appendChild(workspacePanel);
    workspacePanel
      .querySelector('#wsLibrary')
      ?.addEventListener('click', diagrams);
    workspacePanel
      .querySelector('#wsConnect')
      ?.addEventListener('click', () => {
        closeWorkspacePanel();
        host.connect();
      });
    workspacePanel
      .querySelector('#wsClose')
      ?.addEventListener('click', () => closeWorkspacePanel());
    host.chip.setAttribute('aria-expanded', 'true');
    // Focus trap + Escape + focus restore (issue #209).
    releasePanelOverlay = registerOverlay(workspacePanel, {
      close: closeWorkspacePanel,
    });
    dismissProposalToast(); // the panel itself now shows the proposals
    renderWorkspacePanel();
    if (activeWorkspace) void refreshWorkspaceState(true);
    else if (host.localSlot()) void refreshWorkspaceChoices();
  }

  function enableWorkspaceUi(): void {
    workspaceAuthenticated = true;
    host.chip.hidden = false;
    host.chipDivider.hidden = false;
    host.chip.addEventListener('click', (event) => {
      event.stopPropagation();
      // Attention-first click routing (issue #212): a conflict lands on the
      // conflict notice, pending proposals on the first proposal card;
      // otherwise the existing open/close toggle.
      const state = computeWorkspacePanelState(activeWorkspace, isOnline());
      if (state.conflict) openToConflict();
      else if (state.pendingProposals > 0) openToProposal();
      else openWorkspacePanel();
    });
    updateWorkspaceChip();
    resumeLocal();
  }

  function resumeLocal() {
    if (
      !workspaceAuthenticated ||
      !host.localSlot() ||
      restoringLink ||
      activeWorkspace
    )
      return;
    restoringLink = true;
    void restoreWorkspace().finally(() => {
      restoringLink = false;
    });
  }

  function flushBeforeUnload(): void {
    const workspace = activeWorkspace;
    if (!workspace || !host.localSlot()) return;
    // main.ts just flushed this tab's dirty canvas. A different stored
    // value belongs to another tab (or our flush failed). Preserve our work
    // separately instead of replacing the other tab's recovery pointer.
    try {
      if (localStorage.getItem(autosaveKey()) !== serializeDoc(host.getDoc())) {
        if (workspace.pending || workspaceHasLocalChanges(workspace))
          preserveLocal();
        return;
      }
    } catch {
      return; // Keep the previous link and IndexedDB recovery record.
    }
    if (workspace.pending) writeWorkspaceLink(workspace.pending);
    else {
      const operations = diffDocuments(workspace.lastSynced, host.getDoc());
      writeWorkspaceLink(
        operations.length
          ? {
              baseRevision: workspace.revision,
              operationId: operationId('ui_recovery'),
              operations,
            }
          : undefined,
      );
    }
  }

  setInterval(() => {
    if (activeWorkspace && !activeWorkspace.syncing)
      void refreshWorkspaceState(true);
  }, 8000);

  // Packet S3: the browser's online/offline transitions drive the indicator and
  // accelerate replay. Coming back online, flush any pending batch (idempotent
  // replay) and re-hydrate; the 8s poll and the 5s retry timer already cover
  // correctness, so these listeners are a pure accelerant, never a dependency.
  if (
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  ) {
    window.addEventListener('online', () => {
      const workspace = activeWorkspace;
      if (!workspace) return;
      void (async () => {
        if (!workspaceSocket) connectWorkspaceSocket();
        if (workspace.pending && !workspace.paused) await syncWorkspace();
        await refreshWorkspaceState(true);
      })();
    });
    window.addEventListener('offline', () => {
      if (!activeWorkspace) return;
      activeWorkspace.status = 'offline · cached';
      updateWorkspaceChip();
      renderWorkspacePanel();
    });
  }

  function notifyPageChanged(): void {
    if (activeWorkspace) workspaceSocket?.sendPresence(host.getCurrentPageId());
  }

  /** Scroll the panel to the first element `find` yields and flash it.
   * Retries briefly: opening the panel kicks off an async refresh, so the
   * target card may not be in the DOM yet. Best-effort — gives up quietly. */
  function scrollPanelTo(find: () => HTMLElement | null, attempts = 6): void {
    const el = find();
    if (el) {
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      el.classList.add('ws-attention');
      setTimeout(() => el.classList.remove('ws-attention'), 1800);
      return;
    }
    if (attempts > 0) setTimeout(() => scrollPanelTo(find, attempts - 1), 350);
  }

  function openToProposal(id?: string): void {
    if (!workspacePanel) openWorkspacePanel();
    scrollPanelTo(() => {
      const cards = workspacePanel?.querySelectorAll<HTMLElement>(
        '.card[data-proposal]',
      );
      if (!cards?.length) return null;
      if (!id) return cards[0] ?? null;
      for (const card of cards) if (card.dataset.proposal === id) return card;
      return null;
    });
  }

  function openToConflict(): void {
    if (!workspacePanel) openWorkspacePanel();
    scrollPanelTo(
      () => workspacePanel?.querySelector<HTMLElement>('.ws-error') ?? null,
    );
  }

  return {
    target,
    prepareTurn,
    turnStarted: (turnId) => void turnsHere.add(TURN_OPERATION + turnId),
    reach,
    save,
    saveAs: () => void create('copy'),
    newCloud: () => void create('new'),
    diagrams,
    closeForDocumentReplacement: closeWorkspaceForDocumentReplacement,
    notifyDocChanged: scheduleWorkspaceSync,
    enable: enableWorkspaceUi,
    resumeLocal,
    flushBeforeUnload,
    notifyPageChanged,
    onStateChange(listener) {
      stateListeners.add(listener);
      listener(computeWorkspacePanelState(activeWorkspace, isOnline()));
      return () => {
        stateListeners.delete(listener);
      };
    },
    openToProposal,
    openToConflict,
  };
}
