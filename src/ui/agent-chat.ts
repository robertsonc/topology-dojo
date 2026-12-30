/**
 * The assistant's drawer (docs/proposals/0017): ask for a change to the open
 * cloud diagram, watch it being made, and take it back.
 *
 * The turn runs in the Worker. This file sends the request once the canvas is
 * saved, shows the turn's events, and waits for the canvas to reach the
 * revision the turn became. Closing the drawer, the tab, or losing the
 * connection does not end a turn; the conversation is read again from the
 * server, which is where it is kept.
 *
 * Everything shown here is text from a model or from a person, so it is only
 * ever set as text, never as markup.
 */
import {
  AgentRefusedError,
  clearHistory,
  getHistory,
  restoreBeforeTurn,
  sendTurn,
  stopTurn,
} from '../agent/client.js';
import {
  ASSISTANT_MODEL,
  ASSISTANT_MODEL_LABEL,
  MAX_REQUEST_CHARS,
  MAX_KEPT_TURNS,
  MAX_SELECTION,
  TURN_LIMITS,
  TURN_RETENTION_DAYS,
  emptyUsage,
  selectionSize,
  type TurnActivity,
  type TurnChange,
  type TurnRecord,
  type TurnSelection,
} from '../agent/model.js';
import { icon } from './icons.js';
import { isImeKey } from './ime.js';
import type { TurnTarget, WorkspacePanelState } from './workspace-panel.js';

/** Where a turn stands on this canvas. `unknown`: not in undo history (the
 * page was reloaded, or it happened in another browser). */
export type TurnUndoState = 'undo' | 'undone' | 'unknown';

export interface AgentChatHost {
  /** The drawer: an empty `<aside>`, closed. */
  root: HTMLElement;
  /** The top bar's button. */
  button: HTMLButtonElement;
  workspace: {
    /** Save the canvas, then say which revision it shows. */
    prepareTurn(): Promise<TurnTarget>;
    /** This turn is at work: an edit made here meanwhile wins over it. */
    turnStarted(turnId: string): void;
    /** Bring the canvas to `revision` or later. */
    reach(workspaceId: string, revision: number): Promise<boolean>;
    onStateChange(listener: (state: WorkspacePanelState) => void): unknown;
    save(): void;
    openToProposal(id?: string): void;
    openToConflict(): void;
  };
  /** The canvas shows a shared copy, not the person's own document. */
  sharedCopy(): boolean;
  emptyDocument(): boolean;
  /** The page being shown. */
  pageId(): string;
  /** What is selected on it. */
  selection(): TurnSelection;
  undoState(turnId: string): TurnUndoState;
  /** Take a turn back on the canvas. False: later edits overlap it. */
  undo(turnId: string): boolean;
  /** A turn was taken back through its checkpoint, which the undo history
   * does not know about. */
  restored(turnId: string): void;
  /** The drawer opened or closed; `byPerson`: to be remembered. */
  toggled(open: boolean): void;
  /** Hand the keyboard back to the canvas. */
  focusCanvas(): void;
}

export interface AgentChatHandle {
  isOpen(): boolean;
  setOpen(open: boolean, focus?: boolean): void;
  /** The document or its undo history changed. */
  refresh(): void;
}

const OPEN_KEY = 'tds-assistant-open';
/** How often a turn followed through the history is looked up. */
const FOLLOW_MS = 2_000;
/** A turn, and the lost connection before it was followed. */
const FOLLOW_LIMIT_MS = TURN_LIMITS.milliseconds + 60_000;
/** The coordinator keeps the state before this many turns. */
const KEPT_CHECKPOINTS = 3;

/* ── Words ──────────────────────────────────────────────────────────── */

const count = (n: number, one: string): string =>
  `${n} ${one}${n === 1 ? '' : 's'}`;

/** What to offer as a first request. An empty diagram has nothing to edit or
 * to review yet, so it is offered things to build. */
export function starterRequests(empty: boolean): readonly string[] {
  return empty
    ? [
        'Build a 2-spine, 4-leaf fabric',
        'Draw a hub and two branch sites over SD-WAN',
      ]
    : [
        'Add a firewall between the core and the edge',
        'Label every link with its ports',
        'Find problems in this diagram',
      ];
}

/** “Applied as revision 5: 12 changes on “Core”.” */
export function changeSummary(change: TurnChange): string {
  const names = change.pages.map((page) => `“${page.name}”`);
  const where =
    names.length > 3
      ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more pages`
      : names.length > 1
        ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
        : (names[0] ?? 'the document');
  return `Applied as revision ${change.revision}: ${count(change.operations, 'change')} on ${where}.`;
}

/** The head of the activity list once the turn is over. */
export function workSummary(activity: readonly TurnActivity[]): string {
  const refused = activity.filter((step) => !step.ok).length;
  return `Worked in ${count(activity.length, 'step')}${refused ? `, ${refused} refused` : ''}`;
}

/** Why a turn could not start, in words. */
export function prepareProblem(
  problem: Extract<TurnTarget, { problem: unknown }>['problem'],
): string {
  switch (problem) {
    case 'local':
      return 'Save this diagram to the cloud first.';
    case 'shared':
      return 'This is a shared copy. Go back to your own document first.';
    case 'offline':
      return 'You are offline. The assistant needs a connection.';
    case 'conflict':
      return 'Your last edits could not be saved to the cloud. Review them first.';
    case 'slow':
      return 'Your last edits are still being saved. Try again in a moment.';
  }
}

/** Why a message cannot be about what is selected, in words. */
export function selectionProblem(selection: TurnSelection): string {
  const size = selectionSize(selection);
  return size > MAX_SELECTION
    ? `${size} elements are selected, and a message can be about ${MAX_SELECTION} at most. Select fewer, or select nothing and say which you mean.`
    : '';
}

/* ── One turn ───────────────────────────────────────────────────────── */

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = '',
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

function button(label: string, run: () => void): HTMLButtonElement {
  const el = element('button', 'btn btn-sm', label);
  el.type = 'button';
  el.addEventListener('click', run);
  return el;
}

function activityItem(step: TurnActivity): HTMLLIElement {
  const item = element('li', step.ok ? 'as-step' : 'as-step as-refused');
  const mark = element('span', 'as-mark');
  mark.innerHTML = icon(step.ok ? 'check' : 'warning', { size: 14 });
  item.append(mark);
  if (step.ok || !step.detail) item.append(element('span', '', step.label));
  else {
    const more = element('details', '');
    more.append(
      element('summary', '', step.label),
      element('p', 'as-detail', step.detail),
    );
    item.append(more);
  }
  return item;
}

/** A request and what is shown under it. Parts are added as they come, so a
 * screen reader hears each once. */
class TurnView {
  readonly el = element('article', 'as-turn');
  private readonly work = element('details', 'as-work');
  private readonly head = element('summary', '');
  private readonly list = element('ul', 'as-steps');
  private readonly outcome = element('div', 'as-outcome');
  /** Said in place of the undo button, once it has been used. */
  private undoNote = '';

  constructor(
    public turn: TurnRecord,
    private readonly actions: {
      undoState(turn: TurnRecord): TurnUndoState;
      canRestore(turn: TurnRecord): boolean;
      undo(view: TurnView): void;
      restore(view: TurnView): void;
      review(proposalId: string): void;
    },
  ) {
    this.el.dataset.turn = turn.id;
    this.work.append(this.head, this.list);
    this.el.append(element('p', 'as-request', turn.request), this.work);
    this.work.open = true;
    if (turn.status !== 'running') this.finish(turn);
  }

  progress(text: string): void {
    this.work.classList.add('as-busy');
    if (this.head.textContent !== text) this.head.textContent = text;
  }

  addActivity(step: TurnActivity): void {
    this.list.append(activityItem(step));
  }

  /** The turn as the server recorded it so far. */
  sync(turn: TurnRecord): void {
    this.turn = turn;
    for (const step of turn.activity.slice(this.list.children.length))
      this.addActivity(step);
  }

  finish(turn: TurnRecord): void {
    this.sync(turn);
    this.work.classList.remove('as-busy');
    this.work.open = false;
    this.work.hidden = turn.activity.length === 0;
    this.head.textContent = workSummary(turn.activity);
    if (turn.reply) this.el.append(element('p', 'as-reply', turn.reply));
    if (turn.notice) {
      const notice = element('p', 'as-notice', turn.notice.message);
      notice.dataset.code = turn.notice.code;
      this.el.append(notice);
    }
    if (turn.proposal) {
      const { id, operations, missing } = turn.proposal;
      const why = missing
        ? `This is not all that you asked for, so nothing was applied: ${missing.join('; ')}.`
        : 'The diagram changed while the assistant worked, so nothing was applied.';
      const row = element('div', 'as-outcome');
      row.append(
        element(
          'p',
          '',
          `${why} Its ${count(operations, 'change')} ${operations === 1 ? 'is' : 'are'} saved as a proposal.`,
        ),
        button('Review the proposal', () => this.actions.review(id)),
      );
      this.el.append(row);
    }
    if (turn.change) this.el.append(this.outcome);
    this.refreshUndo();
  }

  /** Say something about undoing this turn in place of the button. */
  noteUndo(text: string): void {
    this.undoNote = text;
    this.refreshUndo();
  }

  refreshUndo(): void {
    const { change } = this.turn;
    if (!change || !this.outcome.isConnected) return;
    const state = this.actions.undoState(this.turn);
    const offer = state !== 'unknown' || this.actions.canRestore(this.turn);
    const key = JSON.stringify([state, offer, this.undoNote]);
    if (this.outcome.dataset.key === key) return;
    this.outcome.dataset.key = key;
    const held = this.outcome.contains(document.activeElement);
    const summary =
      this.outcome.querySelector('.as-applied') ??
      element('p', 'as-applied', changeSummary(change));
    const rest: HTMLElement[] = [];
    if (state === 'undone') rest.push(element('p', 'hint', 'Undone.'));
    else if (this.undoNote) {
      rest.push(element('p', 'hint', this.undoNote));
      if (this.actions.canRestore(this.turn))
        rest.push(
          button('Restore the version before it', () =>
            this.actions.restore(this),
          ),
        );
    } else if (offer) rest.push(button('Undo', () => this.actions.undo(this)));
    this.outcome.replaceChildren(summary, ...rest);
    if (held) this.outcome.querySelector('button')?.focus();
  }
}

/* ── The drawer ─────────────────────────────────────────────────────── */

const MARKUP = `
  <div class="panel-head as-head">
    <h2 class="panel-title">Assistant <span class="as-model" title="${ASSISTANT_MODEL}, on Cloudflare Workers AI">${ASSISTANT_MODEL_LABEL}</span></h2>
    <button type="button" class="icon-btn" id="asClear" title="Clear this conversation. It is forgotten after ${TURN_RETENTION_DAYS} days otherwise." aria-label="Clear this conversation" hidden>${icon('delete')}</button>
    <button type="button" class="icon-btn" id="asClose" title="Close" aria-label="Close the assistant">${icon('x')}</button>
  </div>
  <div class="as-body scroll-slim" id="asBody">
    <div class="as-offer" id="asOffer" hidden></div>
    <div class="as-starters" id="asStarters" hidden></div>
    <div class="as-log" id="asLog" role="log" aria-live="polite" aria-label="Conversation"></div>
  </div>
  <form class="as-form" id="asForm">
    <div class="as-problem" id="asProblem" role="alert"></div>
    <textarea class="field as-input" id="asInput" rows="3" maxlength="${MAX_REQUEST_CHARS}" aria-label="Message to the assistant" placeholder="Ask for a change to this diagram"></textarea>
    <div class="as-actions">
      <span class="hint">It can make mistakes. Check the result.</span>
      <button type="button" class="btn" id="asStop" hidden>Stop</button>
      <button type="submit" class="btn btn-primary" id="asSend">Send</button>
    </div>
  </form>`;

export function mountAgentChat(host: AgentChatHost): AgentChatHandle {
  const { root } = host;
  root.innerHTML = MARKUP;
  const part = <T extends HTMLElement>(id: string): T =>
    root.querySelector<T>(`#${id}`)!;
  const body = part('asBody');
  const offer = part('asOffer');
  const log = part('asLog');
  const starters = part('asStarters');
  const form = part<HTMLFormElement>('asForm');
  const problem = part('asProblem');
  const input = part<HTMLTextAreaElement>('asInput');
  const stop = part<HTMLButtonElement>('asStop');
  const send = part<HTMLButtonElement>('asSend');
  const clear = part<HTMLButtonElement>('asClear');

  let workspaceId: string | null = null;
  const views = new Map<string, TurnView>();
  /** The turn being made. `stopped`: Stop was pressed before it was sent. */
  let running: {
    turnId: string;
    sent: boolean;
    stopped: boolean;
    readonly connection: AbortController;
  } | null = null;
  /** The conversation has been read from the server. */
  let loaded = false;
  /** Rises whenever what is awaited no longer matters (another diagram). */
  let generation = 0;

  const isOpen = (): boolean => !root.classList.contains('collapsed');

  /* Views */

  const changedTurns = (): TurnRecord[] =>
    [...views.values()].map((view) => view.turn).filter((turn) => turn.change);

  const actions = {
    undoState: (turn: TurnRecord): TurnUndoState => host.undoState(turn.id),
    // Oldest first: the server keeps the state before the last few changes.
    canRestore: (turn: TurnRecord): boolean =>
      changedTurns().slice(-KEPT_CHECKPOINTS).includes(turn),
    undo: (view: TurnView): void => {
      showProblem('');
      if (host.undoState(view.turn.id) === 'unknown') void restore(view);
      else if (host.undo(view.turn.id)) refresh();
      else
        view.noteUndo(
          'Later edits overlap these changes, so they cannot be undone alone.',
        );
    },
    restore: (view: TurnView): void => void restore(view),
    review: (proposalId: string): void =>
      host.workspace.openToProposal(proposalId),
  };

  function addView(turn: TurnRecord): TurnView {
    const view = new TurnView(turn, actions);
    views.set(turn.id, view);
    log.append(view.el);
    view.refreshUndo();
    return view;
  }

  function dropView(turnId: string): void {
    views.get(turnId)?.el.remove();
    views.delete(turnId);
  }

  const toEnd = (): void => {
    body.scrollTop = body.scrollHeight;
  };
  /** Do something that adds to the end, and keep the end in sight if it was. */
  function growing(add: () => void): void {
    const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 80;
    add();
    if (atEnd) toEnd();
  }

  function showProblem(
    text: string,
    action?: { label: string; run: () => void },
  ): void {
    problem.replaceChildren();
    if (!text) return;
    problem.append(element('p', '', text));
    if (action) problem.append(button(action.label, action.run));
  }

  function refresh(): void {
    const sharedCopy = host.sharedCopy();
    const ready = workspaceId !== null && !sharedCopy;
    form.hidden = !ready;
    offer.hidden = ready;
    log.hidden = !ready;
    if (!ready) showOffer(sharedCopy);
    const idle = ready && loaded && views.size === 0;
    if (idle) showStarters();
    starters.hidden = !idle;
    clear.hidden = !ready || views.size === 0 || running !== null;
    stop.hidden = running === null;
    stop.disabled = running?.stopped ?? false;
    send.hidden = running !== null;
    if (isOpen()) for (const view of views.values()) view.refreshUndo();
  }

  function showOffer(sharedCopy: boolean): void {
    if (offer.dataset.for === String(sharedCopy)) return;
    offer.dataset.for = String(sharedCopy);
    offer.replaceChildren(
      element(
        'p',
        '',
        sharedCopy
          ? 'This is a shared copy. The assistant works on your own diagrams: keep this copy or go back to your document.'
          : 'The assistant works on diagrams saved to the cloud. This one is only in this browser.',
      ),
    );
    if (sharedCopy) return;
    const save = button('Save to cloud', () => host.workspace.save());
    save.classList.add('btn-primary');
    offer.append(save);
  }

  function showStarters(): void {
    const empty = host.emptyDocument();
    if (starters.dataset.for === String(empty)) return;
    starters.dataset.for = String(empty);
    starters.replaceChildren(
      element(
        'p',
        'hint',
        empty
          ? 'Say what to draw. For example:'
          : 'Say what to change, or ask about the diagram. For example:',
      ),
      ...starterRequests(empty).map((text) => {
        const chip = element('button', 'chip', text);
        chip.type = 'button';
        chip.addEventListener('click', () => void ask(text));
        return chip;
      }),
    );
  }

  /* The conversation */

  async function load(): Promise<void> {
    const id = workspaceId;
    if (!id) return;
    const mine = generation;
    try {
      const history = await getHistory(id);
      if (mine !== generation) return;
      // Not read out: it is what was said before. A message sent since this
      // was asked for stays, after the older ones.
      log.setAttribute('aria-live', 'off');
      const newer = [...views];
      views.clear();
      for (const turn of history.turns)
        if (!newer.some(([id]) => id === turn.id)) addView(turn);
      for (const [id, view] of newer) {
        views.set(id, view);
        log.append(view.el);
      }
      requestAnimationFrame(() => log.setAttribute('aria-live', 'polite'));
      loaded = true;
      const last = history.turns.at(-1);
      if (last?.status === 'running' && !running) {
        running = {
          turnId: last.id,
          sent: true,
          stopped: false,
          connection: new AbortController(),
        };
        host.workspace.turnStarted(last.id);
        views.get(last.id)?.progress('Working…');
        void settle(last.id, null, mine);
      }
      toEnd();
    } catch (error) {
      if (mine !== generation) return;
      showProblem(`Could not load the conversation. ${words(error)}`, {
        label: 'Try again',
        run: () => void load(),
      });
      return;
    } finally {
      if (mine === generation) refresh();
    }
    showProblem('');
  }

  const words = (error: unknown): string =>
    error instanceof AgentRefusedError
      ? error.message
      : 'The server could not be reached.';

  async function ask(text: string): Promise<void> {
    const request = text.trim();
    if (!request || running || !workspaceId) return;
    // As they are now: saving can reload the canvas, which selects nothing,
    // and another page can be opened meanwhile.
    const pageId = host.pageId();
    const selection = host.selection();
    const tooMuch = selectionProblem(selection);
    if (tooMuch) {
      showProblem(tooMuch);
      return;
    }
    const undone = [...views.keys()].filter(
      (id) => host.undoState(id) === 'undone',
    );
    const mine = generation;
    const turnId = crypto.randomUUID();
    const turn = {
      turnId,
      sent: false,
      stopped: false,
      connection: new AbortController(),
    };
    running = turn;
    showProblem('');
    input.value = '';
    const view = addView({
      id: turnId,
      at: new Date().toISOString(),
      request,
      status: 'running',
      reply: '',
      activity: [],
      usage: emptyUsage(),
    });
    view.progress('Saving your last edits…');
    refresh();
    toEnd();
    /** It never started: the words go back to where they were typed. */
    const giveBack = (): void => {
      dropView(turnId);
      if (!input.value) input.value = request;
      running = null;
      refresh();
    };

    const target = await host.workspace.prepareTurn();
    if (mine !== generation) return;
    if (turn.stopped) return giveBack();
    if ('problem' in target) {
      giveBack();
      showProblem(
        prepareProblem(target.problem),
        target.problem === 'conflict'
          ? { label: 'Review', run: () => host.workspace.openToConflict() }
          : undefined,
      );
      return;
    }
    turn.sent = true;
    host.workspace.turnStarted(turnId);
    view.progress('Working…');
    let applying: Promise<boolean> | null = null;
    let record: TurnRecord | null;
    try {
      record = await sendTurn(
        {
          workspaceId: target.workspaceId,
          turnId,
          message: request,
          pageId,
          selection,
          ...(undone.length ? { undone: undone.slice(-MAX_KEPT_TURNS) } : {}),
        },
        (event) => {
          if (mine !== generation) return;
          if (event.type === 'activity') {
            growing(() => view.addActivity(event.activity));
          } else if (event.type === 'staged')
            view.progress(
              `Working… ${count(event.operations, 'change')} ready`,
            );
          else if (event.type === 'committing') view.progress('Applying…');
          else if (event.type === 'committed')
            applying = host.workspace.reach(
              target.workspaceId,
              event.change.revision,
            );
        },
        turn.connection.signal,
      );
    } catch (error) {
      if (mine !== generation) return;
      giveBack();
      showProblem(words(error));
      return;
    }
    if (mine !== generation) return;
    await settle(turnId, record, mine, applying);
  }

  /** See a turn to its end: from its record, or by asking until there is one. */
  async function settle(
    turnId: string,
    record: TurnRecord | null,
    mine: number,
    applying: Promise<boolean> | null = null,
  ): Promise<void> {
    const view = views.get(turnId);
    const id = workspaceId;
    if (!view || !id) return;
    const until = Date.now() + FOLLOW_LIMIT_MS;
    let turn = record;
    while (!turn || turn.status === 'running') {
      try {
        const { turns } = await getHistory(id);
        if (mine !== generation) return;
        const found = turns.find((kept) => kept.id === turnId);
        if (!found) {
          // The request never arrived.
          dropView(turnId);
          if (!input.value) input.value = view.turn.request;
          running = null;
          refresh();
          showProblem('The connection was lost before the message was sent.');
          return;
        }
        turn = found;
        if (found.status === 'running') growing(() => view.sync(found));
      } catch {
        // Still offline, or the server is busy: ask again.
      }
      if (turn && turn.status !== 'running') break;
      if (Date.now() > until) {
        running = null;
        view.progress(
          'No answer yet. Reopen this diagram to see how it ended.',
        );
        refresh();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, FOLLOW_MS));
      if (mine !== generation) return;
    }
    if (turn.change) {
      view.progress('Applying…');
      const shown = await (applying ??
        host.workspace.reach(id, turn.change.revision));
      if (mine !== generation) return;
      if (!shown)
        showProblem(
          'The changes are saved, but this canvas has not caught up with them yet.',
        );
    }
    const ended = turn;
    growing(() => view.finish(ended));
    running = null;
    refresh();
    // Ctrl+Z is for the canvas now, unless the next message is being typed.
    if (turn.change && root.contains(document.activeElement) && !input.value)
      host.focusCanvas();
  }

  async function stopRunning(): Promise<void> {
    const turn = running;
    const id = workspaceId;
    if (!turn || !id || turn.stopped) return;
    turn.stopped = true;
    refresh();
    if (!turn.sent) return; // ask() sees it before it sends
    try {
      // Too late to stop is no error: the reply then has an Undo.
      await stopTurn(id, turn.turnId);
    } catch (error) {
      if (running !== turn) return;
      turn.stopped = false;
      refresh();
      showProblem(`Could not stop it. ${words(error)}`);
    }
  }

  /** Go back to the state before a turn, through its checkpoint. */
  async function restore(view: TurnView): Promise<void> {
    const mine = generation;
    const { id: turnId } = view.turn;
    showProblem('');
    const target = await host.workspace.prepareTurn();
    if (mine !== generation) return;
    if ('problem' in target) {
      showProblem(prepareProblem(target.problem));
      return;
    }
    // `accepted`: how many later changes the person agreed to lose. More of
    // them can arrive while they read the question, and it is then asked again.
    const attempt = async (accepted: number): Promise<number | null> => {
      try {
        return await restoreBeforeTurn(target.workspaceId, turnId, accepted);
      } catch (error) {
        if (
          error instanceof AgentRefusedError &&
          error.refusal.error === 'later_changes'
        ) {
          const later = error.refusal.laterRevisions ?? 1;
          return confirm(
            `The diagram was changed ${later === 1 ? 'once' : `${later} times`} after this message. Restoring the version before it takes those changes back too. Continue?`,
          )
            ? attempt(later)
            : null;
        }
        throw error;
      }
    };
    try {
      const revision = await attempt(0);
      if (revision === null || mine !== generation) return;
      host.restored(turnId);
      await host.workspace.reach(target.workspaceId, revision);
    } catch (error) {
      if (mine === generation)
        showProblem(`Could not undo it. ${words(error)}`);
    }
    if (mine === generation) refresh();
  }

  /* The drawer itself */

  function setOpen(open: boolean, focus = false): void {
    if (open === isOpen()) {
      if (open && focus) input.focus();
      return;
    }
    const held = root.contains(document.activeElement);
    root.classList.toggle('collapsed', !open);
    host.button.setAttribute('aria-expanded', String(open));
    try {
      localStorage.setItem(OPEN_KEY, open ? '1' : '0');
    } catch {
      /* storage unavailable: it starts closed next time */
    }
    host.toggled(open);
    if (open) {
      if (workspaceId && !loaded) void load();
      refresh();
      toEnd();
      if (focus) (form.hidden ? part('asClose') : input).focus();
    } else if (held) host.button.focus({ preventScroll: true });
  }

  host.workspace.onStateChange((state) => {
    if (state.workspaceId === workspaceId) return;
    workspaceId = state.workspaceId;
    generation++;
    running?.connection.abort(); // the turn itself carries on
    running = null;
    loaded = false;
    views.clear();
    log.replaceChildren();
    showProblem('');
    refresh();
    if (isOpen()) void load();
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void ask(input.value);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || isImeKey(e)) return;
    e.preventDefault();
    void ask(input.value);
  });
  // Escape closes the drawer; a running turn carries on.
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || isImeKey(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setOpen(false);
  });
  stop.addEventListener('click', () => void stopRunning());
  part('asClose').addEventListener('click', () => setOpen(false));
  clear.addEventListener('click', () => {
    const id = workspaceId;
    if (!id || !confirm('Clear this conversation? The diagram stays as it is.'))
      return;
    const mine = generation;
    clearHistory(id).then(
      () => {
        if (mine !== generation) return;
        views.clear();
        log.replaceChildren();
        refresh();
        input.focus();
      },
      (error: unknown) => {
        if (mine === generation)
          showProblem(`Could not clear it. ${words(error)}`);
      },
    );
  });

  let stored = false;
  try {
    stored = localStorage.getItem(OPEN_KEY) === '1';
  } catch {
    /* storage unavailable */
  }
  refresh();
  if (stored) setOpen(true);

  return { isOpen, setOpen, refresh };
}
