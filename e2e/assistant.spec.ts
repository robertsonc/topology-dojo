/**
 * The assistant's drawer (proposal 0017) in a browser, against a stand-in for
 * the workspace and assistant APIs that applies real operations. The Worker's
 * side is tested in src/testing/agent-api.test.ts.
 */
import { expect, test, type Page, type Route } from '@playwright/test';
import type { TopologyDocument } from '../src/pages/model.js';
import {
  encodeTurnEvent,
  emptyUsage,
  type AgentRefusal,
  type TurnRecord,
} from '../src/agent/model.js';
import type {
  ChangesResult,
  CommitRequest,
  WorkspaceOperation,
} from '../src/workspace/model.js';
import {
  applyOperations,
  conflictAttribution,
  diffDocuments,
  summarizeOperations,
} from '../src/workspace/operations.js';
import { bootEditor, clickNode, menuCommand, statusCount } from './helpers.js';

type Turn = (doc: TopologyDocument) => WorkspaceOperation[];

class Server {
  revision = 0;
  document!: TopologyDocument;
  readonly log: ChangesResult['changes'] = [];
  /** The document at each revision. */
  readonly states: TopologyDocument[] = [];
  turns: TurnRecord[] = [];
  readonly asked: Record<string, unknown>[] = [];
  readonly calls: string[] = [];
  /** What the next turns do. */
  turn: Turn = () => [];
  refuse: AgentRefusal | null = null;
  conflict = false;
  /** Hold the next result back for lacking these. */
  missing: string[] | null = null;
  /** The change log cannot be reached. */
  logDown = false;
  /** How many of the next reads of the diagram get lost. */
  lostReads = 0;
  /** Hold the answers to the next reads, one each, until these resolve. */
  readonly heldReads: Promise<void>[] = [];
  proposal: { id: string; operations: WorkspaceOperation[] } | null = null;
  readonly accepted: unknown[] = [];
  /** Set to hold the canvas's saves until it resolves. */
  saving: Promise<void> | null = null;
  /** Set to hold a turn until it resolves. */
  gate: Promise<void> | null = null;
  /** Drop the connection instead of answering; the turn still runs. */
  drop = false;
  stopped = false;

  constructor(private readonly me: Record<string, unknown>) {}

  commit(
    operations: WorkspaceOperation[],
    source: string,
    operationId: string,
  ): number {
    this.document = applyOperations(this.document, operations);
    this.revision += 1;
    this.states[this.revision] = this.document;
    this.log.push({
      revision: this.revision,
      baseRevision: this.revision - 1,
      operationId,
      actor: { kind: 'human', id: 'e2e', name: 'e2e' },
      source,
      createdAt: '2026-01-01T00:00:00Z',
      summary: summarizeOperations(operations),
      operations,
    } as unknown as ChangesResult['changes'][number]);
    return this.revision;
  }

  private async chat(route: Route, body: Record<string, unknown>) {
    this.asked.push(body);
    if (this.refuse) return route.fulfill({ status: 429, json: this.refuse });
    const turn: TurnRecord = {
      id: String(body.turnId),
      at: '2026-01-01T00:00:00Z',
      request: String(body.message),
      status: 'running',
      reply: '',
      activity: [{ label: 'Read the diagram', ok: true }],
      usage: emptyUsage(),
    };
    this.turns.push(turn);
    if (this.drop) await route.abort('connectionreset');
    await this.gate;
    const operations = this.turn(this.document);
    if (this.stopped) {
      turn.status = 'stopped';
      turn.notice = { code: 'stopped', message: 'Stopped. Nothing changed.' };
    } else {
      turn.status = 'done';
      turn.activity.push(
        { label: 'Change refused', ok: false, detail: 'no such <b>node</b>' },
        { label: `Staged ${operations.length} changes`, ok: true },
      );
      turn.reply = 'Done. <img src=x onerror=alert(1)>';
      if (this.conflict || this.missing)
        turn.proposal = {
          id: 'pr_1',
          operations: operations.length,
          ...(this.missing ? { missing: this.missing } : {}),
        };
      else if (operations.length)
        turn.change = {
          revision: this.commit(operations, 'in-ui-agent', `chat_${turn.id}`),
          operations: operations.length,
          pages: this.document.pages
            .filter((page) =>
              summarizeOperations(operations).affectedPageIds.includes(page.id),
            )
            .map(({ id, name }) => ({ id, name })),
          checkpointId: `cp_chat_${turn.id}`,
        };
    }
    if (this.drop) return;
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body:
        encodeTurnEvent({ type: 'start', turnId: turn.id, model: 'm' }) +
        turn.activity
          .map((activity) => encodeTurnEvent({ type: 'activity', activity }))
          .join('') +
        (turn.change
          ? encodeTurnEvent({ type: 'committed', change: turn.change })
          : '') +
        encodeTurnEvent({ type: 'done', turn }),
    });
  }

  private restore(body: Record<string, unknown>, route: Route) {
    const turn = this.turns.find((kept) => kept.id === body.turnId)!;
    const later = this.revision - turn.change!.revision;
    if (later > Number(body.laterRevisions ?? 0))
      return route.fulfill({
        status: 409,
        json: { error: 'later_changes', message: 'x', laterRevisions: later },
      });
    const before = this.states[turn.change!.revision - 1]!;
    this.commit(
      diffDocuments(this.document, before),
      'restore',
      `restore_${turn.id}`,
    );
    return route.fulfill({ json: { revision: this.revision } });
  }

  async handle(route: Route): Promise<void> {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, json: body });
    const body = (): Record<string, unknown> =>
      request.postDataJSON() as Record<string, unknown>;
    if (path.startsWith('/api/agent/')) this.calls.push(`${method} ${path}`);
    const snapshot = () => ({
      id: 'ws_e2e',
      revision: this.revision,
      document: this.document,
      lease: null,
    });
    switch (path) {
      case '/api/me':
        return json(this.me);
      case '/api/agent/chat':
        return this.chat(route, body());
      case '/api/agent/stop':
        this.stopped = true;
        return json({ stopped: true });
      case '/api/agent/undo':
        return this.restore(body(), route);
      case '/api/agent/history':
        if (method === 'DELETE') this.turns = [];
        return json({ turns: this.turns, model: 'm' });
      case '/api/workspaces':
        if (method !== 'POST') return json([]);
        this.document = body().document as TopologyDocument;
        this.states[0] = this.document;
        return json(snapshot());
      case '/api/workspaces/ws_e2e': {
        if (this.lostReads) {
          this.lostReads -= 1;
          return route.abort('connectionreset');
        }
        // As the coordinator does; see `WorkspaceSnapshot.changes`.
        const since = url.searchParams.get('since');
        if (since === null) return json(snapshot());
        const newer = this.log.filter((c) => c.revision > Number(since));
        const turns = newer.some((c) => c.source === 'in-ui-agent');
        const changes = !turns ? [] : newer.length > 50 ? null : newer;
        const answer = structuredClone({ ...snapshot(), changes });
        await this.heldReads.shift();
        return json(answer);
      }
    }
    if (path.endsWith('/operations')) {
      const commit = body() as unknown as CommitRequest;
      await this.saving;
      // Sent again after a lost answer: it is known by its id.
      const done = this.log.find((c) => c.operationId === commit.operationId);
      if (done)
        return json({
          ok: true,
          revision: done.revision,
          rebased: done.revision > commit.baseRevision + 1,
          summary: {},
        });
      // As the coordinator does; see `supersededTargets`.
      const conflicts = conflictAttribution(
        commit.operations,
        this.log
          .filter((c) => c.revision > commit.baseRevision)
          .map((c) => ({ ...c, operations: c.operations! })),
      );
      const theirs = conflicts.every(({ revision }) =>
        ['ui', 'in-ui-agent'].includes(
          this.log.find((c) => c.revision === revision)!.source,
        ),
      );
      if (conflicts.length && !(commit.supersede && theirs))
        return json(
          {
            ok: false,
            code: 'conflict',
            revision: this.revision,
            message: 'operations overlap changes committed after them',
            conflicts,
          },
          409,
        );
      const rebased = commit.baseRevision !== this.revision;
      const revision = this.commit(commit.operations, 'ui', commit.operationId);
      return json({ ok: true, revision, rebased, summary: {} });
    }
    if (path.endsWith('/manifest'))
      return json({ id: 'ws_e2e', revision: this.revision, pages: [] });
    if (path.endsWith('/changes')) {
      if (this.logDown) return route.abort('connectionreset');
      const since = Number(url.searchParams.get('since') ?? 0);
      return json({
        revision: this.revision,
        changes: this.log.filter((change) => change.revision > since),
      });
    }
    if (path.endsWith('/accept')) {
      // The first is accepted; what is left is numbered from 0 again.
      this.accepted.push(body().selectedOperationIndices);
      const [first, ...rest] = this.proposal!.operations;
      this.commit([first!], 'proposal', `op_accept_${this.revision}`);
      this.proposal = { id: this.proposal!.id, operations: rest };
      return json({ ok: true, revision: this.revision, rebased: false });
    }
    if (path.endsWith('/proposals') && this.proposal)
      return json([
        {
          ...this.proposal,
          title: 'Two names',
          baseRevision: this.revision,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          createdBy: { kind: 'agent', id: 'x' },
          status: 'pending',
          summary: summarizeOperations(this.proposal.operations),
        },
      ]);
    if (path.endsWith('/proposals') || path.endsWith('/checkpoints'))
      return json([]);
    return json({ error: 'not found' }, 404);
  }
}

async function serve(
  page: Page,
  me: Record<string, unknown> = { login: 'e2e', assistant: true },
): Promise<Server> {
  const server = new Server(me);
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => server.handle(route),
  );
  return server;
}

const drawer = (page: Page) => page.locator('#assistant');
const input = (page: Page) => page.getByLabel('Message to the assistant');
const label = (server: Server, index: number) =>
  server.document.pages[index]!.nodes.find((node) => node.id === 'fw')?.label;
const drawn = (page: Page, text: string) =>
  page.locator('#page-canvas').getByText(text, { exact: true });

/** Rename the firewall on each of `pages`. */
const rename =
  (to: string, pages = [0, 1]): Turn =>
  (doc) =>
    pages.map((index) => ({
      type: 'element.patch' as const,
      pageId: doc.pages[index]!.id,
      kind: 'nodes' as const,
      elementId: 'fw',
      patch: { set: { label: to } },
    }));

/** Open the drawer on a cloud diagram of two pages, showing the second. */
async function openOnCloudDiagram(page: Page): Promise<void> {
  page.on('dialog', (dialog) => void dialog.accept());
  await bootEditor(page);
  await page.getByRole('button', { name: 'Duplicate page' }).click();
  await expect(page.locator('#frames-ind')).toHaveText('2/2');
  await page.locator('#tAssistant').click();
  await expect(drawer(page)).toBeVisible();
  await drawer(page).getByRole('button', { name: 'Save to cloud' }).click();
  await expect(page.locator('#workspaceLabel')).toHaveText(/^Cloud · r\d/);
  await expect(input(page)).toBeVisible();
}

async function ask(page: Page, text: string): Promise<void> {
  await input(page).fill(text);
  await input(page).press('Enter');
}

test('a turn over two pages keeps the view and is one Ctrl+Z', async ({
  page,
}) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  const before = label(server, 0)!;
  await page.locator('#ccZoomIn').click();
  await page.locator('#ccZoomIn').click();
  const zoom = await page.locator('#ccZoom').textContent();
  const view = await page.locator('#page-canvas').getAttribute('viewBox');
  const history = await statusCount(page, 'history');

  server.turn = rename('Edge guard');
  await ask(page, 'Rename the firewalls');
  await expect(
    drawer(page).getByText(/^Applied as revision \d+: 2 changes on “/),
  ).toBeVisible();
  // What the model wrote is text, whatever it looks like.
  await expect(drawer(page)).toContainText('<img src=x onerror=alert(1)>');
  await expect(drawer(page).locator('.as-log img')).toHaveCount(0);
  expect(server.asked[0]).toMatchObject({
    workspaceId: 'ws_e2e',
    message: 'Rename the firewalls',
    pageId: server.document.pages[1]!.id,
  });

  // Same page, same place, and the keyboard is the canvas's again.
  await expect(page.locator('#frames-ind')).toHaveText('2/2');
  await expect(page.locator('#ccZoom')).toHaveText(zoom!);
  expect(await page.locator('#page-canvas').getAttribute('viewBox')).toBe(view);
  await expect(drawn(page, 'Edge guard').first()).toBeVisible();
  // The count moves with the change, not with the pointer after it.
  expect(await statusCount(page, 'history')).toBe(history + 1);

  await page.keyboard.press('Control+z');
  await expect
    .poll(() => [label(server, 0), label(server, 1)])
    .toEqual([before, before]);
  await expect(drawer(page).getByText('Undone.')).toBeVisible();
  expect(await statusCount(page, 'history')).toBe(history);
  await expect(page.locator('#frames-ind')).toHaveText('2/2');
  await page.keyboard.press('Control+y');
  await expect
    .poll(() => [label(server, 0), label(server, 1)])
    .toEqual(['Edge guard', 'Edge guard']);
  await expect(
    drawer(page).getByRole('button', { name: 'Undo', exact: true }),
  ).toBeVisible();

  // The server cannot tell an undo from another edit, so it is told.
  await page.keyboard.press('Control+z');
  await expect(drawer(page).getByText('Undone.')).toBeVisible();
  await ask(page, 'Rename them again');
  await expect.poll(() => server.asked.length).toBe(2);
  expect(server.asked[0]).not.toHaveProperty('undone');
  expect(server.asked[1]!.undone).toEqual([server.asked[0]!.turnId]);
});

test('the drawer undoes a turn under later edits, or offers the version before it', async ({
  page,
}) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  const before = label(server, 0)!;
  server.turn = rename('Edge guard');
  await ask(page, 'Rename the firewalls');
  const undo = drawer(page).getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeVisible();

  // An edit elsewhere on the page stays when the turn is taken back.
  await clickNode(page, 'ec');
  await page.keyboard.press('ArrowRight');
  const x = () =>
    server.document.pages[1]!.nodes.find((node) => node.id === 'ec')!.x;
  const moved = await expect
    .poll(() => server.log.filter((c) => c.source === 'ui').length)
    .toBeGreaterThan(0)
    .then(x);
  await undo.click();
  await expect
    .poll(() => [label(server, 0), label(server, 1)])
    .toEqual([before, before]);
  expect(x()).toBe(moved);
  await expect(drawer(page).getByText('Undone.')).toBeVisible();

  // An edit of the same thing cannot be told apart from the turn's.
  server.turn = rename('Perimeter');
  await ask(page, 'Rename them again');
  await expect(undo).toBeVisible();
  server.turn = rename('Third name', [1]);
  await ask(page, 'And once more');
  await expect(undo).toHaveCount(2);
  await undo.first().click();
  await expect(drawer(page).getByText(/Later edits overlap/)).toBeVisible();
  await drawer(page)
    .getByRole('button', { name: 'Restore the version before it' })
    .click();
  await expect
    .poll(() => [label(server, 0), label(server, 1)])
    .toEqual([before, before]);
  await expect(drawn(page, 'Third name')).toHaveCount(0);
});

test('after a reload the conversation is back and still undoes', async ({
  page,
}) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  const before = label(server, 0)!;
  server.turn = rename('Edge guard');
  await ask(page, 'Rename the firewalls');
  await expect(drawer(page).getByText(/^Applied as revision/)).toBeVisible();

  await page.reload();
  // It was open, so it is open again.
  await expect(drawer(page).getByText('Rename the firewalls')).toBeVisible();
  await drawer(page).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(drawer(page).getByText('Undone.')).toBeVisible();
  expect([label(server, 0), label(server, 1)]).toEqual([before, before]);
  await expect(drawn(page, 'Edge guard')).toHaveCount(0);

  await drawer(page)
    .getByRole('button', { name: 'Clear this conversation' })
    .click();
  await expect(drawer(page).getByText('Rename the firewalls')).toHaveCount(0);
  expect(server.turns).toEqual([]);
});

test('a turn taken back is not offered for undo again', async ({ page }) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  server.turn = rename('Edge guard');
  await ask(page, 'Rename the firewalls');
  const undo = drawer(page).getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(drawer(page).getByText('Undone.')).toBeVisible();

  // The next edit clears the redo history, and a reload all of it. Undoing
  // the turn a second time would take that edit instead.
  await clickNode(page, 'ec');
  await page.keyboard.press('ArrowRight');
  await expect(drawer(page).getByText('Undone.')).toBeVisible();
  await expect(undo).toHaveCount(0);
  await expect(page.locator('#workspaceLabel')).toHaveText(
    `Cloud · r${server.revision}`,
  );
  await page.reload();
  await expect(drawer(page).getByText('Rename the firewalls')).toBeVisible();
  await expect(drawer(page).getByText('Undone.')).toBeVisible();
  await expect(undo).toHaveCount(0);
});

test('a page deleted after a turn does not block Ctrl+Z', async ({ page }) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  const before = label(server, 1)!;
  const ec = () =>
    page.evaluate(
      () =>
        (
          JSON.parse(localStorage.getItem('topology-dojo:doc')!) as {
            pages: { nodes: { id: string; x: number; label?: string }[] }[];
          }
        ).pages.at(-1)!.nodes,
    );
  const at = async (id: string) => (await ec()).find((n) => n.id === id)!;
  const start = (await at('ec')).x;
  await clickNode(page, 'ec');
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await at('ec')).x).toBeGreaterThan(start);

  server.turn = rename('Edge guard');
  await ask(page, 'Rename the firewalls');
  await expect(drawn(page, 'Edge guard').first()).toBeVisible();
  await page.locator('[data-del="0"]').click();
  await expect(page.locator('#frames-ind')).toHaveText('1/1');

  await page.locator('#page-canvas').focus();
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await at('fw')).label).toBe(before);
  expect((await at('ec')).x).toBeGreaterThan(start);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await at('ec')).x).toBe(start);
});

test('the assistant is told everything that is selected', async ({ page }) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  await page.locator('#page-canvas').focus();
  await page.keyboard.press('Control+a');
  await ask(page, 'Make these red');
  await expect.poll(() => server.asked.length).toBe(1);
  const shown = server.document.pages[1]!;
  const ids = (list: readonly { id: string }[]) => list.map(({ id }) => id);
  expect(shown.links.length).toBeGreaterThan(1);
  expect(server.asked[0]).toMatchObject({
    selection: { nodes: ids(shown.nodes), links: ids(shown.links) },
  });
});

/** Give the firewall on the page shown a label, saved once `saved` is called. */
async function relabel(page: Page, server: Server, text: string) {
  let saved = () => {};
  server.saving = new Promise((resolve) => (saved = resolve));
  await clickNode(page, 'fw');
  const field = page.locator('#inspector input[data-key="label"]');
  await field.fill(text);
  await field.press('Enter');
  await expect(drawn(page, text).first()).toBeVisible();
  return saved;
}

test('an edit made while it works stays, also when it is saved after the turn', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const server = await serve(page);
  await openOnCloudDiagram(page);
  const before = label(server, 0)!;
  let go = () => {};
  server.gate = new Promise((resolve) => (go = resolve));
  server.turn = rename('Core 1');
  await ask(page, 'Rename the firewalls');
  await expect.poll(() => server.asked.length).toBe(1);
  const saved = await relabel(page, server, 'Mine');
  go();
  await expect.poll(() => label(server, 1)).toBe('Core 1');
  saved();

  await expect.poll(() => label(server, 1)).toBe('Mine');
  await expect(page.locator('#canvas-note')).toContainText(
    'Your version was kept',
  );
  await expect(page.locator('#workspaceLabel')).toHaveText(
    `Cloud · r${server.revision}`,
  );
  await expect(drawn(page, 'Mine').first()).toBeVisible();
  await expect(drawn(page, 'Core 1')).toHaveCount(0);
  // The rest of the turn is there.
  expect(label(server, 0)).toBe('Core 1');

  // The two overlap, so taking the turn back takes the edit too, after asking.
  await drawer(page).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(drawer(page).getByText(/Later edits overlap/)).toBeVisible();
  expect(label(server, 1)).toBe('Mine');
  await drawer(page)
    .getByRole('button', { name: 'Restore the version before it' })
    .click();
  await expect
    .poll(() => [label(server, 0), label(server, 1)])
    .toEqual([before, before]);
});

test('over a turn from elsewhere, the person chooses which version stays', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const server = await serve(page);
  await openOnCloudDiagram(page);
  const saved = await relabel(page, server, 'Mine');
  server.commit(
    rename('Core 1')(server.document),
    'in-ui-agent',
    'chat_elsewhere',
  );
  saved();
  await expect(page.locator('#workspaceLabel')).toHaveText(
    'Cloud · needs review',
  );
  expect(label(server, 1)).toBe('Core 1');

  await page.locator('#workspaceChip').click();
  await page.getByRole('button', { name: 'Sync local copy' }).click();
  await expect
    .poll(() => [label(server, 0), label(server, 1)])
    .toEqual(['Core 1', 'Mine']);
  await expect(page.locator('#workspaceLabel')).toHaveText(
    `Cloud · r${server.revision}`,
  );
});

test('what was selected and shown when a message is sent goes with it', async ({
  page,
}) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  await clickNode(page, 'ec');
  // The save this edit starts meets someone else's change, which reloads the
  // canvas while the message waits for it.
  let saved = () => {};
  server.saving = new Promise((resolve) => (saved = resolve));
  await page.keyboard.press('ArrowRight');
  server.commit(rename('Theirs', [0])(server.document), 'ui', 'op_theirs');
  await ask(page, 'Make this red');
  await expect(drawer(page).getByText('Saving your last edits…')).toBeVisible();
  const shown = server.document.pages[1]!.id;
  await page.locator('[data-page="0"] .frame-sel').click();
  await expect(page.locator('#frames-ind')).toHaveText('1/2');
  saved();
  await expect.poll(() => server.asked.length).toBe(1);
  expect(server.asked[0]).toMatchObject({
    pageId: shown,
    selection: { nodes: ['ec'] },
  });
});

/** Someone else renames the user on the second page. */
const otherChange = (server: Server, index: number): number =>
  server.commit(
    [
      {
        type: 'element.patch',
        pageId: server.document.pages[1]!.id,
        kind: 'nodes',
        elementId: 'user',
        patch: { set: { label: `User ${index}` } },
      },
    ],
    'ui',
    `op_other_${index}`,
  );

/** Others make `count` changes, then the assistant renames the firewalls. */
const renameAfter =
  (server: Server, count: number): Turn =>
  () => {
    for (let index = 1; index <= count; index++) otherChange(server, index);
    return rename('Edge guard')(server.document);
  };

for (const [others, still] of [
  [24, 'undoes only the turn'],
  [60, 'leaves everything as it is'],
] as const)
  test(`${others} revisions behind, Ctrl+Z ${still}`, async ({ page }) => {
    const server = await serve(page);
    await openOnCloudDiagram(page);
    const before = label(server, 1)!;
    const at = (id: string) =>
      server.document.pages[1]!.nodes.find((node) => node.id === id)!;
    const start = at('ec').x;
    await clickNode(page, 'ec');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => at('ec').x).toBeGreaterThan(start);
    const moved = at('ec').x;

    server.turn = renameAfter(server, others);
    await ask(page, 'Rename the firewalls');
    await expect(drawn(page, 'Edge guard').first()).toBeVisible();
    await page.locator('#page-canvas').focus();
    await page.keyboard.press('Control+z');
    if (others === 24) {
      await expect.poll(() => at('fw').label).toBe(before);
      await expect(drawn(page, before).first()).toBeVisible();
    } else {
      // Too far to follow step by step, so the older steps are gone too: they
      // would bring back a page from before all of it.
      await page.waitForTimeout(800);
      expect(at('fw').label).toBe('Edge guard');
      await expect(drawn(page, 'Edge guard').first()).toBeVisible();
      // The drawer still can, from the version kept before the turn.
      await drawer(page)
        .getByRole('button', { name: 'Undo', exact: true })
        .click();
      await expect.poll(() => at('fw').label).toBe(before);
      await expect(drawn(page, before).first()).toBeVisible();
    }
    expect(at('user').label).toBe(`User ${others}`);
    expect(at('ec').x).toBe(moved);
  });

test('a save that meets another change keeps the undo history, log or no log', async ({
  page,
}) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  const at = () =>
    server.document.pages[1]!.nodes.find((node) => node.id === 'ec')!;
  const start = at();
  await clickNode(page, 'ec');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => at().x).toBeGreaterThan(start.x);

  server.logDown = true;
  server.commit(rename('Theirs', [0])(server.document), 'ui', 'op_theirs');
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => at().y).toBeGreaterThan(start.y);
  await expect(page.locator('#workspaceLabel')).toHaveText('Cloud · r3');

  await page.locator('#page-canvas').focus();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect.poll(() => [at().x, at().y]).toEqual([start.x, start.y]);
  expect(label(server, 0)).toBe('Theirs');
});

test('two updates that cross do not cost the undo step', async ({ page }) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  const before = label(server, 1)!;
  const arrive: (() => void)[] = [];
  for (let n = 0; n < 2; n++)
    server.heldReads.push(new Promise((resolve) => arrive.push(resolve)));

  // The first brings the turn, as far back as can be followed; the second is
  // asked from the same revision and is one too many.
  server.turn = renameAfter(server, 49);
  await ask(page, 'Rename the firewalls');
  await expect.poll(() => server.heldReads.length).toBe(1);
  otherChange(server, 50);
  await page.locator('#workspaceChip').click();
  await expect.poll(() => server.heldReads.length).toBe(0);
  arrive[0]!();
  await expect(drawn(page, 'Edge guard').first()).toBeVisible();
  arrive[1]!();
  await expect(page.locator('#workspaceLabel')).toHaveText(
    `Cloud · r${server.revision}`,
  );

  await page.keyboard.press('Escape');
  await page.locator('#page-canvas').focus();
  await page.keyboard.press('Control+z');
  await expect.poll(() => label(server, 1)).toBe(before);
});

test('a partly accepted proposal is not offered with its old numbering', async ({
  page,
}) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  server.proposal = {
    id: 'pr_1',
    operations: rename('Edge guard')(server.document),
  };
  await page.locator('#workspaceChip').click();
  const accept = page.getByRole('button', { name: 'Accept selected' });
  await expect(accept).toBeVisible();
  await page.locator('.ws-op-check').nth(1).uncheck();
  // It is accepted, but the diagram that came of it does not arrive.
  server.lostReads = 1;
  await accept.click();
  await expect(page.locator('.ws-error')).toBeVisible();
  expect(server.accepted).toEqual([[0]]);
  // Either nothing is offered or, once it has been read again, the rest.
  await expect(page.locator('.ws-op-check')).not.toHaveCount(2);
});

test('Escape closes the drawer and leaves the turn running; Stop ends it', async ({
  page,
}) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  let release = (): void => {};
  server.gate = new Promise((resolve) => (release = resolve));
  server.turn = rename('Edge guard');
  await ask(page, 'Rename the firewalls');
  const stop = drawer(page).getByRole('button', { name: 'Stop' });
  await expect(stop).toBeVisible();
  await expect(drawer(page).getByRole('button', { name: 'Send' })).toBeHidden();

  await input(page).press('Escape');
  await expect(drawer(page)).toBeHidden();
  await expect(page.locator('#tAssistant')).toBeFocused();
  expect(server.calls).not.toContain('POST /api/agent/stop');

  await page.locator('#tAssistant').click();
  await stop.click();
  await expect.poll(() => server.stopped).toBe(true);
  release();
  await expect(
    drawer(page).getByText('Stopped. Nothing changed.'),
  ).toBeVisible();
  await expect(
    drawer(page).getByRole('button', { name: 'Send' }),
  ).toBeVisible();
  expect(server.revision).toBe(0);
});

test('a lost connection does not lose the turn', async ({ page }) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  server.drop = true;
  server.turn = rename('Edge guard');
  await ask(page, 'Rename the firewalls');
  await expect(drawer(page).getByText(/^Applied as revision/)).toBeVisible();
  await expect(drawn(page, 'Edge guard').first()).toBeVisible();
});

test('a refused message comes back to be sent again', async ({ page }) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  server.refuse = {
    error: 'quota',
    message: 'You have used today’s 50 messages.',
  };
  await ask(page, 'Rename the firewalls');
  await expect(drawer(page).getByRole('alert')).toHaveText(
    'You have used today’s 50 messages.',
  );
  await expect(input(page)).toHaveValue('Rename the firewalls');
  await expect(drawer(page).locator('.as-turn')).toHaveCount(0);
});

test('a turn that lacks what was asked for says what, and is not applied', async ({
  page,
}) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  server.missing = ['2 data centers were asked for and 1 is there'];
  server.turn = rename('Edge guard');
  await ask(page, 'Build 2 data centers');
  await expect(drawer(page)).toContainText(
    'This is not all that you asked for, so nothing was applied: 2 data centers were asked for and 1 is there. Its 2 changes are saved as a proposal.',
  );
  await expect(
    drawer(page).getByRole('button', { name: 'Review the proposal' }),
  ).toBeVisible();
});

test('a turn that could not be applied leads to its proposal', async ({
  page,
}) => {
  const server = await serve(page);
  await openOnCloudDiagram(page);
  server.conflict = true;
  server.turn = rename('Edge guard');
  await ask(page, 'Rename the firewalls');
  await expect(drawer(page)).toContainText('nothing was applied');
  await expect(
    drawer(page).getByRole('button', { name: 'Undo', exact: true }),
  ).toHaveCount(0);
  await drawer(page)
    .getByRole('button', { name: 'Review the proposal' })
    .click();
  await expect(page.locator('.workspace-panel')).toBeVisible();
});

test('it is offered only where there is one, and guests are asked to sign in', async ({
  page,
}) => {
  await serve(page, { login: 'e2e', assistant: false });
  await bootEditor(page);
  await expect(page.locator('#userChip')).toBeVisible();
  await expect(page.locator('#tAssistant')).toBeHidden();

  await page.unroute((url) => url.pathname.startsWith('/api/'));
  const server = await serve(page, { login: null, assistant: true });
  await page.reload();
  await page.locator('#tAssistant').click();
  const prompt = page.locator('#signInPrompt');
  await expect(prompt).toContainText('Sign in to use the assistant.');
  await expect(prompt.locator('#signInGo')).toHaveAttribute('href', /^\/login/);
  await expect(drawer(page)).toBeHidden();
  expect(server.calls).toEqual([]);
});

test('the drawer shares the right edge with the properties panel', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await serve(page);
  await bootEditor(page);
  const properties = page.locator('#inspector-body');
  const open = page.locator('#tAssistant');
  await expect(properties).toBeVisible();
  // The button is its icon here, so the workspace chip keeps its words.
  await expect(page.locator('#workspaceLabel')).toBeVisible();
  await open.click();
  await expect(drawer(page)).toBeVisible();
  await expect(properties).toBeHidden();
  // Closing it gives the panel back; opening the panel closes it.
  await open.click();
  await expect(properties).toBeVisible();
  await open.click();
  await menuCommand(page, 'view.toggleProperties');
  await expect(properties).toBeVisible();
  await expect(drawer(page)).toBeHidden();

  // With room for both, both.
  await page.setViewportSize({ width: 1440, height: 800 });
  await open.click();
  await expect(drawer(page)).toBeVisible();
  await expect(properties).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(properties).toBeHidden();
  await expect(drawer(page)).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 800 });
  await expect(properties).toBeVisible();

  // On a phone it is a sheet over the whole stage.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(properties).toBeHidden();
  const sheet = (await drawer(page).boundingBox())!;
  expect([sheet.x, sheet.width]).toEqual([0, 390]);
});
