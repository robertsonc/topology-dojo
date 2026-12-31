/**
 * `/api/agent/*` end to end inside workerd: the real routes, chat object,
 * coordinator and registry, with only the model replaced by a script. The
 * script is chosen by a word in the request (`#fabric`, `#hang`, …), so what
 * the assistant would be told is also what drives it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildWorkerBundle,
  startMiniflare,
  type MiniflareHandle,
} from './worker-harness.js';
import { signSession } from '../server/session.js';
import {
  decodeTurnEvents,
  type AgentRefusal,
  type ChatHistory,
  type TurnEvent,
  type TurnRecord,
} from '../agent/model.js';

const SECRET = 'agent-api-test-secret';
const ORIGIN = 'http://worker.test';

const FIXTURE = String.raw`
import { defaultHandler } from './worker/default-handler.ts';
import { TopologyChat as RealChat } from './worker/chat.ts';
import { TopologyDocument as RealDocument } from './worker/document.ts';
import { TopologyRegistry as RealRegistry } from './worker/registry.ts';
export { AnalyticsLog } from './worker/analytics.ts';

const calls = [];
const admissions = [];
let release = () => {};

const op = (type, rest) => ({ type, ...rest });
const node = (pageId, id, x) => op('element.add', { pageId, kind: 'nodes', element: { id, type: 'switch', x, y: 200, label: id } });
const label = (pageId, elementId, text) => op('element.patch', { pageId, kind: 'nodes', elementId, patch: { set: { label: text } } });

function reply(content, tools = []) {
  return {
    choices: [{
      finish_reason: tools.length ? 'tool_calls' : 'stop',
      message: { role: 'assistant', content, tool_calls: tools.map(([name, args], i) => ({ id: 'c' + i, type: 'function', function: { name, arguments: JSON.stringify(args) } })) },
    }],
    usage: { prompt_tokens: 1200, completion_tokens: 40, total_tokens: 1240, prompt_tokens_details: { cached_tokens: 1000 } },
  };
}
const write = (...operations) => reply('', [['apply_workspace_changes', { operations }]]);

const leaves = (...ns) => reply('', [['add_elements', {
  nodes: [...['spine-1', 'spine-2'], ...ns.map((n) => 'leaf-' + n)].map((id) => ({ id, type: 'switch', label: id })),
  mesh: [{ from: ['spine-1', 'spine-2'], to: ns.map((n) => 'leaf-' + n) }],
}]]);
const link = (id, to) => op('element.add', { pageId: 'p1', kind: 'links', element: { id, type: 'line', from: 'a', to } });

const scripts = {
  // Leaves a link to nothing, and does or does not mind being told.
  broken: (step) => step ? reply('Linked.') : write(link('l', 'ghost')),
  repair: (step, signal, messages) => {
    if (step === 0) return write(link('l', 'ghost'));
    if (step === 2) return reply('Added the switch and linked it.');
    return messages.at(-1).role === 'user' ? write(node('p1', 'ghost', 400)) : reply('Linked.');
  },
  lateLink: async (step) => {
    if (step) return reply('Linked.');
    await new Promise((resolve) => { release = resolve; });
    return write(node('p1', 'new', 400), link('l', 'new'));
  },
  rename: (step) => step ? reply('Renamed.') : write(op('page.patch', { pageId: 'p1', patch: { set: { name: 'Campus' } } })),
  question: () => reply('It has one switch.'),
  fabric: (step) => [
    () => reply('', [['get_workspace_elements', { pageId: 'p1' }]]),
    () => write(node('p1', 'spine', 300), label('p1', 'a', 'Leaf')),
    () => write(node('p2', 'edge', 300)),
    () => reply('Added a spine and an edge switch.'),
  ][step](),
  mesh: (step) => step
    ? reply('Added a fabric. [Applied as revision 1: 9 changes]')
    : reply('', [['add_elements', {
        nodes: ['spine-1', 'spine-2', 'leaf-1', 'leaf-2'].map((id) => ({ id, type: 'switch', label: id, row: id.startsWith('spine') ? 1 : 2 })),
        mesh: [{ from: ['spine-1', 'spine-2'], to: ['leaf-1', 'leaf-2'] }],
      }]]),
  wan: (step) => step ? reply('Built two data centers with 18 spokes.') : reply('', [['build_fabric', { dcs: 2, spinesPerDc: 2, leavesPerDc: 2, borderLeavesPerDc: 2, spokes: 18 }]]),
  // One more spoke, with lines to the hubs whatever the others have.
  spoke: (step) => step ? reply('Added Spoke 19.') : reply('', [['add_elements', {
    nodes: [{ id: 'spoke-19', type: 'ec', label: 'Spoke 19' }],
    links: ['dc1-hub-1', 'dc1-hub-2', 'dc2-hub-1', 'dc2-hub-2'].map((to) => ({ from: 'spoke-19', to, type: 'line' })),
  }]]),
  // Two more switches of which one is linked, whatever it is told.
  lonely: (step, signal, messages) => step ? reply(messages.at(-1).role === 'user' ? 'Added both: ' + messages.at(-1).content : 'Added both.') : reply('', [['add_elements', {
    nodes: ['b', 'c'].map((id) => ({ id, type: 'switch', label: id })),
    links: [{ from: 'a', to: 'b' }],
  }]]),
  // Asks for one data center of two, and for the hubs in all in each of them.
  wanWrong: (step) => step ? reply('Built it.') : reply('', [['build_fabric', { dcs: 1, spinesPerDc: 2, leavesPerDc: 2, borderLeavesPerDc: 2, spokes: 18, hubsPerDc: 4 }]]),
  // Half the leaves, whatever it is told; all of them once it is told; and
  // half of them when the steps run out.
  half: (step) => step ? reply('Built it all.') : leaves(1, 2),
  whole: (step, signal, messages) => step === 1 && messages.at(-1).role === 'user' ? leaves(3, 4) : step ? reply('Built it all.') : leaves(1, 2),
  endless: (step, signal, messages) => !step ? leaves(1, 2) : messages.at(-1).role === 'user' ? reply('Built it all.') : reply('', [['get_workspace_elements', { pageId: 'p1' }]]),
  label: (step) => step ? reply('Renamed.') : write(label('p1', 'a', 'Assistant')),
  refused: () => write(label('p1', 'missing', 'x')),
  late: async (step, signal) => {
    if (step) return reply('Renamed.');
    await new Promise((resolve) => { release = resolve; });
    return write(label('p1', 'a', 'Assistant'));
  },
  hang: (step, signal) => step ? new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('3008: aborted')))) : write(label('p1', 'a', 'Never')),
  busy: () => { throw new Error('3040: Capacity temporarily exceeded, please try again.'); },
  budget: () => { throw new Error('Spending limit exceeded'); },
};

const AI = {
  async run(model, input, options) {
    const { signal, ...rest } = options;
    calls.push({ model, input: structuredClone(input), options: rest });
    const last = input.messages.findLast((m) => m.role === 'user' && m.content.includes('Request: '));
    const name = /#(\w+)/.exec(last.content.split('Request: ').at(-1))[1];
    const step = input.messages.filter((m) => m.role === 'tool').length;
    return scripts[name](step, signal, input.messages);
  },
};

// A coordinator whose next answers can get lost after it has done the work,
// and which someone else can edit in the middle of a request.
export class TopologyDocument extends RealDocument {
  lost = {};
  between;
  async arrange({ lost = {}, between }) {
    this.lost = lost;
    this.between = between;
  }
  lose(method, result) {
    if (!this.lost[method]) return result;
    this.lost[method]--;
    throw new Error('Network connection lost.');
  }
  async applyChatTurn(...args) { return this.lose('applyChatTurn', await super.applyChatTurn(...args)); }
  async propose(...args) { return this.lose('propose', await super.propose(...args)); }
  async getSnapshot(...args) { return this.lose('getSnapshot', await super.getSnapshot(...args)); }
  async closeOperation(...args) {
    if (this.lost.closeOperation) return this.lose('closeOperation');
    return super.closeOperation(...args);
  }
  async listCheckpoints(ownerId) {
    const kept = await super.listCheckpoints(ownerId);
    if (this.between) {
      const { baseRevision, label: text } = this.between;
      this.between = undefined;
      await this.applyUserOperations(ownerId, { kind: 'user', id: ownerId }, { operationId: crypto.randomUUID(), baseRevision, operations: [label('p1', 'a', text)] });
    }
    return kept;
  }
}

// Someone else's change can land just before a turn gets the lock.
export class TopologyRegistry extends RealRegistry {
  async beginAssistantTurn(...args) {
    const plan = admissions.shift();
    if (plan) {
      const ns = this.env.TOPOLOGY_DOCUMENT;
      const stub = ns.get(ns.idFromName(plan.name));
      if (plan.breaks) await stub.arrange({ lost: { getSnapshot: 1 } });
      else await stub.applyUserOperations(plan.uid, { kind: 'user', id: plan.uid }, { operationId: crypto.randomUUID(), baseRevision: 0, operations: [label('p1', 'a', 'Theirs')] });
    }
    return super.beginAssistantTurn(...args);
  }
}

export class TopologyChat extends RealChat {
  constructor(ctx, env) {
    super(ctx, { ...env, AI });
    this.stubEnv = env;
  }
  // The state a restart leaves: a stored running turn that nothing runs.
  async abandon(record) {
    await this.ctx.storage.put('turn:' + record.at + ':' + record.id, record);
  }
  async retentionAlarm() { return this.ctx.storage.getAlarm(); }
  async crash() { this.ctx.abort('restart'); }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/__calls') return Response.json(calls.splice(0));
    if (url.pathname === '/__release') { release(); return new Response('ok'); }
    if (url.pathname === '/__abandon') {
      const { name, record } = await request.json();
      const ns = env.CHAT_AGENT;
      await ns.get(ns.idFromName(name)).abandon(record);
      return new Response('ok');
    }
    if (url.pathname === '/__admission') {
      admissions.push(await request.json());
      return new Response('ok');
    }
    if (url.pathname === '/__arrange') {
      const { name, plan } = await request.json();
      const ns = env.TOPOLOGY_DOCUMENT;
      await ns.get(ns.idFromName(name)).arrange(plan);
      return new Response('ok');
    }
    if (url.pathname === '/__chat') {
      const ns = env.CHAT_AGENT;
      const chat = ns.get(ns.idFromName(url.searchParams.get('name')));
      if (url.searchParams.has('crash')) {
        await chat.crash().catch(() => {});
        return new Response('ok');
      }
      return Response.json(await chat.retentionAlarm());
    }
    return defaultHandler.fetch(request, {
      ...env,
      ASSETS: { fetch: async () => new Response('Not Found', { status: 404 }) },
    }, ctx);
  },
};
`;

let handle: MiniflareHandle;
let off: MiniflareHandle;

const node = (id: string) => ({
  id,
  type: 'switch',
  x: 100,
  y: 100,
  label: id,
});
const blank = (id: string, name: string, nodes: unknown[]) => ({
  id,
  name,
  viewBox: '0 0 1050 700',
  nodes,
  links: [],
  anchors: [],
  zones: [],
  flowPaths: [],
  policyMarkers: [],
});

/** One signed-in person with one two-page workspace. */
class Person {
  private constructor(
    readonly uid: string,
    readonly cookie: string,
    readonly workspaceId: string,
  ) {}

  static async create(uid: string): Promise<Person> {
    const token = await signSession({ uid, login: `user${uid}` }, SECRET);
    const cookie = `tdg_session=${token}`;
    const res = await handle.fetch('/api/workspaces', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        document: {
          title: 'Lab',
          customNodes: [],
          pages: [
            blank('p1', 'Core', [node('a')]),
            blank('p2', 'WAN', [node('b')]),
          ],
        },
      }),
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const { id } = (await res.json()) as { id: string };
    return new Person(uid, cookie, id);
  }

  post(route: string, body: object, headers: Record<string, string> = {}) {
    return handle.fetch(`/api/agent/${route}`, {
      method: 'POST',
      headers: {
        cookie: this.cookie,
        origin: ORIGIN,
        'content-type': 'application/json',
        ...headers,
      },
      body: JSON.stringify({ workspaceId: this.workspaceId, ...body }),
    });
  }

  chat(
    message: string,
    turnId: string = crypto.randomUUID(),
    pageId: string = 'p1',
  ) {
    return this.post('chat', { turnId, message, pageId });
  }

  /** Send a message and wait for its end. */
  async turn(message: string, turnId?: string, pageId?: string) {
    const res = await this.chat(message, turnId, pageId);
    expect(res.status, message).toBe(200);
    const events = await readEvents(res);
    const last = events.at(-1);
    if (last?.type !== 'done') throw new Error('the stream had no end');
    return { events, record: last.turn };
  }

  async history(): Promise<ChatHistory> {
    const res = await handle.fetch(
      `/api/agent/history?workspaceId=${this.workspaceId}`,
      { headers: { cookie: this.cookie } },
    );
    return (await res.json()) as ChatHistory;
  }

  async workspace<T>(path = '', init: object = {}): Promise<T> {
    const res = await handle.fetch(
      `/api/workspaces/${this.workspaceId}${path}`,
      {
        headers: { cookie: this.cookie, 'content-type': 'application/json' },
        ...init,
      },
    );
    expect(res.ok, `${path}: ${await res.clone().text()}`).toBe(true);
    return (await res.json()) as T;
  }

  get chatName(): string {
    return `chat:${this.uid}:${this.workspaceId}`;
  }

  /** What is to go wrong in this workspace's coordinator. */
  async arrange(plan: {
    lost?: Partial<
      Record<'applyChatTurn' | 'propose' | 'closeOperation', number>
    >;
    between?: { baseRevision: number; label: string };
  }): Promise<void> {
    await handle.fetch('/__arrange', {
      method: 'POST',
      body: JSON.stringify({
        name: `document:${this.uid}:${this.workspaceId}`,
        plan,
      }),
    });
  }

  /** What happens right before this person's next turn gets the lock. */
  async beforeAdmission(plan: { breaks?: boolean } = {}): Promise<void> {
    await handle.fetch('/__admission', {
      method: 'POST',
      body: JSON.stringify({
        name: `document:${this.uid}:${this.workspaceId}`,
        uid: this.uid,
        ...plan,
      }),
    });
  }

  async revision(): Promise<number> {
    return (await this.workspace<{ revision: number }>()).revision;
  }

  async label(id: string): Promise<string | undefined> {
    const { document } = await this.workspace<{
      document: { pages: { nodes: { id: string; label: string }[] }[] };
    }>();
    return document.pages.flatMap((p) => p.nodes).find((n) => n.id === id)
      ?.label;
  }

  async edit(baseRevision: number, label: string): Promise<void> {
    await this.workspace('/operations', {
      method: 'POST',
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        baseRevision,
        operations: [
          {
            type: 'element.patch',
            pageId: 'p1',
            kind: 'nodes',
            elementId: 'a',
            patch: { set: { label } },
          },
        ],
      }),
    });
  }
}

async function readEvents(res: {
  text(): Promise<string>;
}): Promise<TurnEvent[]> {
  const { events, rest } = decodeTurnEvents(await res.text());
  expect(rest).toBe('');
  return events;
}

/** Read a turn as it streams, up to the first event of `type`; the function
 * returned reads the rest and gives all of it. */
async function readUntil(
  res: Response,
  type: TurnEvent['type'],
): Promise<() => Promise<TurnEvent[]>> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const more = async (): Promise<boolean> => {
    const { done, value } = await reader.read();
    if (!done) text += decoder.decode(value, { stream: true });
    return !done;
  };
  while (!decodeTurnEvents(text).events.some((e) => e.type === type))
    if (!(await more())) throw new Error(`no "${type}" event in: ${text}`);
  return async () => {
    while (await more());
    const { events, rest } = decodeTurnEvents(text);
    expect(rest).toBe('');
    return events;
  };
}

async function modelCalls() {
  return (await (await handle.fetch('/__calls')).json()) as {
    model: string;
    input: { messages: { role: string; content: string }[] };
    options: Record<string, unknown>;
  }[];
}

beforeAll(async () => {
  const options = {
    kvNamespaces: ['TOPOLOGY_KV', 'OAUTH_KV'],
    durableObjects: {
      TOPOLOGY_DOCUMENT: { className: 'TopologyDocument', useSQLite: true },
      TOPOLOGY_REGISTRY: { className: 'TopologyRegistry', useSQLite: true },
      ANALYTICS: { className: 'AnalyticsLog', useSQLite: true },
      CHAT_AGENT: { className: 'TopologyChat', useSQLite: true },
    },
  };
  const vars = {
    GITHUB_CLIENT_ID: 'test-client-id',
    GITHUB_CLIENT_SECRET: SECRET,
    ANALYTICS_ENABLED: 'true',
    ADMIN_GITHUB_ID: '1',
  };
  const build = () =>
    buildWorkerBundle(FIXTURE, { sourcefile: 'agent-api-fixture.ts' });
  [handle, off] = await Promise.all([
    startMiniflare({
      ...options,
      bundle: await build(),
      vars: {
        ...vars,
        IN_UI_AGENT_ENABLED: 'true',
        IN_UI_AGENT_GATEWAY: 'gw-test',
      },
    }),
    startMiniflare({ ...options, bundle: await build(), vars }),
  ]);
}, 60_000);

afterAll(async () => {
  await handle?.dispose();
  await off?.dispose();
});

describe('who may use it', () => {
  it('nobody while the flag is off, and the editor is told so', async () => {
    const res = await off.fetch('/api/agent/history?workspaceId=w');
    expect(res.status).toBe(503);
    expect(((await res.json()) as AgentRefusal).error).toBe(
      'assistant_disabled',
    );
    const me = async (h: MiniflareHandle) =>
      (await (await h.fetch('/api/me?optional=1')).json()) as object;
    expect(await me(off)).toEqual({ login: null, assistant: false });
    expect(await me(handle)).toEqual({ login: null, assistant: true });
  });

  it('nobody without a session', async () => {
    for (const [method, route] of [
      ['POST', 'chat'],
      ['POST', 'stop'],
      ['POST', 'undo'],
      ['GET', 'history'],
      ['DELETE', 'history'],
    ] as const) {
      const res = await handle.fetch(`/api/agent/${route}?workspaceId=w`, {
        method,
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        ...(method === 'POST' ? { body: '{}' } : {}),
      });
      expect(res.status, `${method} ${route}`).toBe(401);
    }
  });

  it('no other site on the behalf of someone signed in', async () => {
    const me = await Person.create('100');
    const body = { turnId: crypto.randomUUID(), message: '#label' };
    for (const origin of ['https://evil.test', 'null', ''])
      expect((await me.post('chat', body, { origin })).status).toBe(403);
    // A form post cannot send JSON.
    expect(
      (await me.post('chat', body, { 'content-type': 'text/plain' })).status,
    ).toBe(415);
    const del = await handle.fetch(
      `/api/agent/history?workspaceId=${me.workspaceId}`,
      { method: 'DELETE', headers: { cookie: me.cookie } },
    );
    expect(del.status).toBe(403);
    expect(await modelCalls()).toEqual([]);
  });

  it('nobody on a diagram of someone else, and that costs no quota', async () => {
    const owner = await Person.create('101');
    const other = await Person.create('102');
    const res = await other.post('chat', {
      workspaceId: owner.workspaceId,
      turnId: crypto.randomUUID(),
      message: '#label',
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as AgentRefusal).error).toBe(
      'unknown_workspace',
    );
    expect(await modelCalls()).toEqual([]);
    expect((await owner.turn('#question')).record.status).toBe('done');
  });

  it('only with a well-formed message', async () => {
    const me = await Person.create('103');
    const turnId = crypto.randomUUID();
    for (const body of [
      { turnId, message: '  ' },
      { turnId, message: 'x'.repeat(4_001) },
      { turnId, message: 'x'.repeat(40_000) },
      { turnId: 'a:b', message: 'hi' },
      { turnId, message: 'hi', selection: ['a'] },
      { turnId, message: 'hi', selection: { nodes: [1] } },
      { turnId, message: 'hi', selection: { pages: ['p1'] } },
      { turnId, message: 'hi', undone: turnId },
      { turnId, message: 'hi', undone: ['a:b'] },
      { turnId, message: 'hi', undone: Array(51).fill(turnId) },
      {
        turnId,
        message: 'hi',
        selection: { nodes: Array(150).fill('a'), links: Array(51).fill('l') },
      },
      { turnId, message: 'hi', workspaceId: 5 },
    ])
      expect((await me.post('chat', body)).status).toBe(400);
  });
});

describe('a turn', () => {
  it('starts from the diagram as it is once the turn before it is over', async () => {
    const me = await Person.create('220');
    await me.beforeAdmission();
    const { record } = await me.turn('#label');
    // On the older diagram this would have been a conflict, so a proposal.
    expect(record).toMatchObject({ status: 'done', change: { revision: 2 } });
    expect(record.proposal).toBeUndefined();
    expect(await me.label('a')).toBe('Assistant');
  });

  it('reaches a canvas that was behind with all it takes to undo it', async () => {
    const me = await Person.create('222');
    type Behind = {
      revision: number;
      changes?: { revision: number; source: string; operations: unknown[] }[];
    };
    const since = (n: string) => me.workspace<Behind>(`?since=${n}`);
    await me.edit(0, 'Mine');
    expect((await since('0')).changes).toEqual([]);
    expect(await me.workspace<Behind>()).not.toHaveProperty('changes');

    await me.turn('#label');
    const behind = await since('0');
    expect(behind.revision).toBe(2);
    expect(behind.changes).toMatchObject([
      { revision: 1, source: 'ui', operations: [{}] },
      { revision: 2, source: 'in-ui-agent', operations: [{}] },
    ]);
    expect((await since('2')).changes).toEqual([]);

    for (let n = 2; n < 50; n++) await me.edit(n, `Mine ${n}`);
    expect((await since('0')).changes).toHaveLength(50);
    await me.edit(50, 'Mine 50');
    expect((await since('0')).changes).toBeNull();
    expect((await since('1')).changes).toHaveLength(50);
    // Nothing of the assistant's in what is missing.
    expect((await since('2')).changes).toEqual([]);
    const bad = await handle.fetch(
      `/api/workspaces/${me.workspaceId}?since=-1`,
      { headers: { cookie: me.cookie } },
    );
    expect(bad.status).toBe(400);
  });

  it('that cannot read the diagram does not block the next one', async () => {
    const me = await Person.create('221');
    await me.beforeAdmission({ breaks: true });
    const res = await me.chat('#label');
    expect(res.status).toBe(500);
    expect(((await res.json()) as AgentRefusal).error).toBe('failed');
    expect((await me.turn('#label')).record.status).toBe('done');
  });

  it('changes two pages as one revision and reports each step', async () => {
    const me = await Person.create('200');
    await modelCalls();
    const { events, record } = await me.turn('Build it #fabric');

    expect(events.map((e) => e.type)).toEqual([
      'start',
      'activity',
      'activity',
      'staged',
      'activity',
      'staged',
      'committing',
      'committed',
      'done',
    ]);
    expect(record).toMatchObject({
      status: 'done',
      reply: 'Added a spine and an edge switch.',
      activity: [
        { label: 'Read page “Core”' },
        { label: 'Staged 2 changes' },
        { label: 'Staged 1 change' },
      ],
      change: {
        revision: 1,
        operations: 3,
        pages: [
          { id: 'p1', name: 'Core' },
          { id: 'p2', name: 'WAN' },
        ],
      },
      usage: {
        steps: 4,
        inputTokens: 4_800,
        cachedTokens: 4_000,
        outputTokens: 160,
      },
    });
    const changes = await me.workspace<{
      changes: { source: string; actor: { label: string } }[];
    }>('/changes?since=0');
    expect(changes.changes).toHaveLength(1);
    expect(changes.changes[0]).toMatchObject({
      source: 'in-ui-agent',
      actor: { label: 'In-UI assistant' },
    });
    expect(await me.label('edge')).toBe('edge');
    expect((await me.history()).turns).toEqual([record]);
  });

  it('puts devices given as a list on the page that is open', async () => {
    const me = await Person.create('202');
    const { record } = await me.turn('Build it #mesh', undefined, 'p2');
    expect(record).toMatchObject({
      status: 'done',
      reply: 'Added a fabric.',
      change: { revision: 1, operations: 8, pages: [{ id: 'p2' }] },
    });
    const { document } = await me.workspace<{
      document: { pages: { nodes: { y: number }[]; links: object[] }[] };
    }>();
    const [core, wan] = document.pages;
    expect(core!.nodes).toHaveLength(1);
    expect(wan!.links).toHaveLength(4);
    const rows = new Set(wan!.nodes.slice(-4).map((node) => node.y));
    expect(rows.size).toBe(2);
  });

  it('calls the model through the gateway, unlogged, as this user', async () => {
    const me = await Person.create('201');
    await modelCalls();
    await me.turn('#question');
    const [call] = await modelCalls();
    expect(call!.model).toBe('@cf/zai-org/glm-4.7-flash');
    expect(call!.options).toEqual({
      gateway: {
        id: 'gw-test',
        collectLog: false,
        skipCache: true,
        metadata: { user_id: '201' },
      },
    });
    expect(JSON.stringify(call!.input)).not.toContain('user201');
  });

  it('leaves no revision when it only answers, or is refused', async () => {
    const me = await Person.create('202');
    const question = await me.turn('How many? #question');
    expect(question.record.change).toBeUndefined();
    const refusedTurn = await me.turn('#refused');
    expect(refusedTurn.record.notice).toMatchObject({ code: 'rejected' });
    expect(refusedTurn.record.notice!.message).toContain('missing');
    expect(refusedTurn.record.activity).toHaveLength(3);
    expect((await me.workspace<{ revision: number }>()).revision).toBe(0);
  });

  it('remembers what was said and done before', async () => {
    const me = await Person.create('203');
    await me.turn('Rename it #label');
    await modelCalls();
    await me.turn('And now? #question');
    const [call] = await modelCalls();
    const text = call!.input.messages.map((m) => `${m.role}: ${m.content}`);
    expect(text[1]).toBe(
      'user: Earlier request (applied as revision 1, 1 changes): Rename it #label',
    );
    expect(text[2]).toBe('assistant: Renamed.');

    // Taken back in the browser, it is not told of as if it were in effect.
    const { turns } = await me.history();
    const res = await me.post('chat', {
      turnId: crypto.randomUUID(),
      message: 'Again #question',
      pageId: 'p1',
      undone: [turns[0]!.id],
    });
    expect(res.status).toBe(200);
    await readEvents(res);
    const said = JSON.stringify((await modelCalls())[0]!.input.messages);
    expect(said).not.toContain('Renamed.');
    expect(said).toContain('undone since');
  });

  it('is one turn however often it is sent', async () => {
    const me = await Person.create('204');
    const id = crypto.randomUUID();
    const first = await me.turn('#label', id);
    const again = await me.turn('#label', id);
    expect(again.record).toEqual(first.record);
    expect((await me.workspace<{ revision: number }>()).revision).toBe(1);
  });

  it('never overwrites an edit made meanwhile', async () => {
    const me = await Person.create('205');
    const res = await me.chat('#late');
    await me.edit(0, 'Mine');
    await handle.fetch('/__release');
    const events = await readEvents(res);
    const record = (events.at(-1) as { turn: TurnRecord }).turn;
    expect(record.change).toBeUndefined();
    expect(record.proposal).toMatchObject({ operations: 1 });
    expect(await me.label('a')).toBe('Mine');
    const proposals =
      await me.workspace<{ id: string; status: string }[]>('/proposals');
    expect(proposals).toEqual([
      expect.objectContaining({
        id: record.proposal!.id,
        status: 'conflicted',
      }),
    ]);
  });

  it('gives way to an edit of its owner, but only when asked to', async () => {
    const me = await Person.create('2051');
    const { record } = await me.turn('#label');
    expect(record.change).toMatchObject({ revision: 1 });
    const theirs = await me.label('a');
    // The canvas has not seen revision 1 when this is saved.
    const save = (supersede?: boolean) =>
      handle.fetch(`/api/workspaces/${me.workspaceId}/operations`, {
        method: 'POST',
        headers: { cookie: me.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          operationId: crypto.randomUUID(),
          baseRevision: 0,
          operations: [
            {
              type: 'element.patch',
              pageId: 'p1',
              kind: 'nodes',
              elementId: 'a',
              patch: { set: { label: 'Mine' } },
            },
          ],
          ...(supersede ? { supersede } : {}),
        }),
      });
    // Asked for nothing special, the coordinator picks no winner.
    for (const _ of [1, 2]) {
      const refused = await save();
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        code: 'conflict',
        conflicts: [{ operationId: `chat_${record.id}` }],
      });
    }
    expect(await me.label('a')).toBe(theirs);
    const saved = await save(true);
    expect(await saved.json()).toMatchObject({ ok: true, rebased: true });
    expect(await me.label('a')).toBe('Mine');
  });

  it('never leaves the diagram broken', async () => {
    const me = await Person.create('207');
    const { record } = await me.turn('#broken');
    expect(record).toMatchObject({
      status: 'done',
      reply: '',
      notice: { code: 'rejected' },
    });
    expect(record.notice!.message).toContain('ghost');
    expect(await me.revision()).toBe(0);
    // Told what is wrong, it can still put it right.
    const repaired = await me.turn('#repair');
    expect(repaired.record).toMatchObject({
      reply: 'Added the switch and linked it.',
      change: { revision: 1, operations: 2 },
    });
  });

  it('builds data centers and their WAN as one revision', async () => {
    const ask =
      'Create a diagram with 2 spine leaf DCs, (2 spines, 2 leafs, and 2 border leafs) border leafs connected to the SDWAN hubs and then 18 spoke SDWAN sites connected to the SDWAN hubs.';
    for (const [uid, script, steps] of [
      ['2072', '4 SDWAN hubs in total. #wan', 2],
      ['2073', '4 SDWAN hubs in total. #wanWrong', 2],
    ] as const) {
      const me = await Person.create(uid);
      const { record } = await me.turn(`${ask} ${script}`);
      expect(record.proposal, script).toBeUndefined();
      expect(record, script).toMatchObject({
        change: { revision: 1 },
        usage: { steps },
      });
      expect(record.reply, script).toMatch(
        /^Built .*\n\nWorth checking: each data center has 2 SD-WAN hubs; every spoke connects to every hub; there are no direct links/,
      );
      const { document } = await me.workspace<{
        document: { pages: { nodes: unknown[]; links: { type: string }[] }[] };
      }>();
      // Page 1 has a switch, so it is on a page of its own.
      expect(document.pages[0]!.nodes).toHaveLength(1);
      const { nodes, links } = document.pages.at(-1)!;
      expect(nodes).toHaveLength(34);
      expect(links.filter((l) => l.type === 'tunnel')).toHaveLength(72);
    }
  });

  it('links one more spoke as the others are, or as the person says', async () => {
    const me = await Person.create('2075');
    await me.turn(
      'Build 2 DCs with 2 spines, 2 leaves and 2 border leaves each, 2 hubs per DC and 18 spokes #wan',
    );
    const links = async () => {
      const { document } = await me.workspace<{
        document: {
          pages: {
            id: string;
            links: { type: string; layer?: string; to: string; from: string }[];
          }[];
        };
      }>();
      const { id, links } = document.pages.at(-1)!;
      return {
        id,
        own: links.filter((l) => [l.from, l.to].includes('spoke-19')),
      };
    };
    const { id } = await links();
    const { record } = await me.turn(
      'Add one more spoke connected to all the hubs #spoke',
      undefined,
      id,
    );
    expect(record.change).toBeDefined();
    const { own } = await links();
    expect(own.map((l) => [l.type, l.layer]).sort()).toEqual(
      ['dc1-hub-1', 'dc1-hub-2', 'dc2-hub-1', 'dc2-hub-2'].map((hub) => [
        'tunnel',
        `wan-${hub}`,
      ]),
    );
    await me.turn(
      'Cable the spoke to all the hubs with plain lines too #spoke',
      undefined,
      id,
    );
    expect((await links()).own.map((l) => l.type).sort()).toEqual([
      ...Array<string>(4).fill('line'),
      ...Array<string>(4).fill('tunnel'),
    ]);
  });

  it('is told once of a new device without links, and may leave it so', async () => {
    const me = await Person.create('2076');
    const { record } = await me.turn('Add two switches connected to a #lonely');
    expect(record.reply).toContain('c (c) is new and has no links');
    expect(record.change).toBeDefined();
    expect(record.proposal).toBeUndefined();
  });

  it('says how it was built, but not what the person had settled', async () => {
    const me = await Person.create('2074');
    const { record } = await me.turn(
      'Build 2 DCs with 2 spines, 2 leaves and 2 border leaves each, 2 hubs per DC and 18 spokes, every spoke connected to all hubs #wan',
    );
    expect(record.change).toBeDefined();
    expect(record.reply).toMatch(
      /Worth checking: there are no direct links between hubs or between data centers\.$/,
    );
  });

  it('is applied only with all that was asked for', async () => {
    const me = await Person.create('2071');
    const ask = 'Build a fabric with 2 spines and 4 leaves';
    for (const script of ['#half', '#endless']) {
      const { record } = await me.turn(`${ask} ${script}`);
      expect(record.change, script).toBeUndefined();
      expect(record, script).toMatchObject({
        status: 'done',
        reply: '',
        proposal: {
          missing: ['4 access leaves were asked for and 2 are there'],
        },
      });
      expect(record.notice?.code, script).toBe(
        script === '#endless' ? 'steps' : undefined,
      );
    }
    expect(await me.revision()).toBe(0);
    expect(await me.workspace<{ status: string }[]>('/proposals')).toHaveLength(
      2,
    );

    // Told what is missing, it can still put it right.
    const { record } = await me.turn(`${ask} #whole`);
    expect(record.proposal).toBeUndefined();
    expect(record).toMatchObject({
      reply: 'Built it all.',
      change: { revision: 1 },
    });
  });

  it('may rename a page that was faulty before', async () => {
    const me = await Person.create('210');
    await me.workspace('/operations', {
      method: 'POST',
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        baseRevision: 0,
        operations: [
          {
            type: 'element.add',
            pageId: 'p1',
            kind: 'links',
            element: { id: 'old', type: 'line', from: 'a', to: 'gone' },
          },
        ],
      }),
    });
    const { record } = await me.turn('#rename');
    expect(record).toMatchObject({
      reply: 'Renamed.',
      change: { revision: 2, operations: 1 },
    });
  });

  it('is proposed when what it builds on was removed meanwhile', async () => {
    const me = await Person.create('208');
    const res = await me.chat('#lateLink');
    await me.workspace('/operations', {
      method: 'POST',
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        baseRevision: 0,
        operations: [
          {
            type: 'element.remove',
            pageId: 'p1',
            kind: 'nodes',
            elementId: 'a',
          },
        ],
      }),
    });
    await handle.fetch('/__release');
    const { turn } = (await readEvents(res)).at(-1) as { turn: TurnRecord };
    expect(turn.change).toBeUndefined();
    expect(turn.proposal).toMatchObject({ operations: 2 });
    expect(await me.revision()).toBe(1);
  });

  it('is told all that is selected', async () => {
    const me = await Person.create('209');
    await modelCalls();
    const res = await me.post('chat', {
      turnId: crypto.randomUUID(),
      message: '#question',
      pageId: 'p1',
      selection: { nodes: ['a'], links: [] },
    });
    await readEvents(res);
    const [call] = await modelCalls();
    expect(call!.input.messages.at(-1)!.content).toContain(
      '"selected":{"nodes":["a"]}',
    );
  });

  it('says why the model could not answer', async () => {
    const me = await Person.create('206');
    await modelCalls();
    const busy = await me.turn('#busy');
    expect(busy.record).toMatchObject({
      status: 'failed',
      notice: { code: 'unavailable' },
    });
    // Out of capacity is worth one more try; an empty budget is not.
    expect(await modelCalls()).toHaveLength(2);
    const budget = await me.turn('#budget');
    expect(budget.record.notice).toMatchObject({ code: 'budget' });
    expect(await modelCalls()).toHaveLength(1);
  });
});

describe('the open canvas', () => {
  it('is told of a turn through the workspace socket', async () => {
    const me = await Person.create('117');
    const res = await handle.fetch(
      `/api/workspaces/${me.workspaceId}/socket?pageId=p1`,
      { headers: { cookie: me.cookie, upgrade: 'websocket' } },
    );
    expect(res.status).toBe(101);
    const socket = res.webSocket!;
    const revisions: number[] = [];
    socket.addEventListener('message', ({ data }) => {
      const notice = JSON.parse(String(data)) as { revision?: number };
      if (notice.revision !== undefined) revisions.push(notice.revision);
    });
    socket.accept();
    const { record } = await me.turn('#label');
    await expect.poll(() => revisions.at(-1)).toBe(record.change!.revision);
    socket.close();
  });
});

describe('while one runs', () => {
  it('it can be stopped, and then changed nothing', async () => {
    const me = await Person.create('300');
    const turnId = crypto.randomUUID();
    const res = await me.chat('#hang', turnId);
    // Stopped any earlier, it would have changed nothing for want of a change.
    const rest = await readUntil(res as unknown as Response, 'staged');

    const second = await me.chat('#question');
    expect(second.status).toBe(409);
    expect(((await second.json()) as AgentRefusal).error).toBe('busy');
    expect((await me.history()).turns[0]).toMatchObject({ status: 'running' });

    const stop = await me.post('stop', { turnId });
    expect(await stop.json()).toEqual({ stopped: true });
    const events = await rest();
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      turn: {
        status: 'stopped',
        notice: { code: 'stopped' },
        // What was used up to then is still counted.
        usage: { steps: 1, inputTokens: 1_200 },
      },
    });
    expect((await me.workspace<{ revision: number }>()).revision).toBe(0);
    // And the next message goes through.
    expect((await me.turn('#question')).record.status).toBe('done');
    expect(await (await me.post('stop', { turnId })).json()).toEqual({
      stopped: false,
    });
  });

  it('it goes on without the tab that started it', async () => {
    const me = await Person.create('301');
    const res = await me.chat('#late');
    await res.body!.cancel();
    await handle.fetch('/__release');
    await expect
      .poll(async () => (await me.history()).turns[0]!.status)
      .toBe('done');
    expect(await me.label('a')).toBe('Assistant');
  });

  it('it can be stopped before it has started', async () => {
    const me = await Person.create('303');
    // The Stop overtakes the message it is about, or arrives along with it.
    const early = crypto.randomUUID();
    expect(await (await me.post('stop', { turnId: early })).json()).toEqual({
      stopped: true,
    });
    const { record } = await me.turn('#label', early);
    expect(record).toMatchObject({
      status: 'stopped',
      notice: { code: 'stopped' },
    });
    const turnId = crypto.randomUUID();
    const [sent, stop] = await Promise.all([
      me.chat('#hang', turnId),
      me.post('stop', { turnId }),
    ]);
    expect(await stop.json()).toEqual({ stopped: true });
    expect((await readEvents(sent)).at(-1)).toMatchObject({
      turn: { status: 'stopped' },
    });
    expect(await me.revision()).toBe(0);
    // It was about those messages, not the next one.
    expect((await me.turn('#label')).record.status).toBe('done');
  });

  it('a commit whose answer is lost is still one change', async () => {
    const me = await Person.create('304');
    const proposals = () => me.workspace<unknown[]>('/proposals');
    // Asking again under the same id gets the answer.
    await me.arrange({ lost: { applyChatTurn: 1 } });
    const { record } = await me.turn('#label');
    expect(record).toMatchObject({ status: 'done', change: { revision: 1 } });
    // Lost twice: the coordinator is asked what became of it.
    await me.arrange({ lost: { applyChatTurn: 2 } });
    const { record: second } = await me.turn('#fabric');
    expect(second.change).toEqual({
      revision: 2,
      operations: 3,
      pages: [
        { id: 'p1', name: 'Core' },
        { id: 'p2', name: 'WAN' },
      ],
      checkpointId: `cp_chat_${second.id}`,
    });
    expect(await proposals()).toEqual([]);
    expect(await me.revision()).toBe(2);
  });

  it('nothing is claimed about a commit until it is known', async () => {
    const me = await Person.create('305');
    await me.arrange({ lost: { applyChatTurn: 2, closeOperation: 2 } });
    const { record } = await me.turn('#label');
    expect(record.status).toBe('running');
    expect(record.notice).toBeUndefined();
    // Still out of reach, and then not.
    expect((await me.history()).turns[0]!.status).toBe('running');
    expect((await me.history()).turns[0]).toMatchObject({
      status: 'done',
      reply: 'Renamed.',
      change: { revision: 1 },
    });
    expect(await me.workspace<unknown[]>('/proposals')).toEqual([]);
  });

  it('a proposal whose answer is lost is saved once', async () => {
    const me = await Person.create('306');
    const res = await me.chat('#late');
    await me.edit(0, 'Mine');
    await me.arrange({ lost: { propose: 1 } });
    await handle.fetch('/__release');
    const events = await readEvents(res);
    const { turn } = events.at(-1) as { turn: TurnRecord };
    expect(await me.workspace('/proposals')).toEqual([
      expect.objectContaining({ id: turn.proposal!.id }),
    ]);
  });

  it('a restart lets go of the turn, and is not forgotten about', async () => {
    const me = await Person.create('307');
    const res = await me.chat('#hang');
    const name = encodeURIComponent(me.chatName);
    // Kept 30 days even if it never ends.
    const alarm = await handle.fetch(`/__chat?name=${name}`);
    expect(await alarm.json()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    await handle.fetch(`/__chat?name=${name}&crash`);
    await res.text().catch(() => '');
    // Straight on, without looking at the history first.
    expect((await me.turn('#question')).record.status).toBe('done');
    expect((await me.history()).turns[0]).toMatchObject({
      status: 'failed',
      notice: { code: 'interrupted' },
    });
  });

  it('a restart after the commit is found under many revisions', async () => {
    const me = await Person.create('308');
    for (let revision = 0; revision < 60; revision++)
      await me.edit(revision, `Mine ${revision}`);
    const { record } = await me.turn('#label');
    expect(record.change!.revision).toBe(61);
    await handle.fetch('/__abandon', {
      method: 'POST',
      body: JSON.stringify({
        name: me.chatName,
        record: { ...record, change: undefined, status: 'running' },
      }),
    });
    expect((await me.history()).turns[0]).toEqual(record);
  });

  it('a restart is reported as what really happened', async () => {
    const me = await Person.create('302');
    const { record } = await me.turn('#label');
    const abandon = (extra: object) =>
      handle.fetch('/__abandon', {
        method: 'POST',
        body: JSON.stringify({
          name: me.chatName,
          record: {
            ...record,
            change: undefined,
            reply: '',
            status: 'running',
            ...extra,
          },
        }),
      });
    // Lost after its commit, and lost before.
    await abandon({});
    await abandon({ id: 'lost-turn', at: '2999-01-01T00:00:00.000Z' });
    const { turns } = await me.history();
    expect(turns[0]).toMatchObject({ status: 'done', change: record.change });
    expect(turns[1]).toMatchObject({
      status: 'failed',
      notice: { code: 'interrupted' },
    });
  });
});

describe('afterwards', () => {
  it('a turn can be taken back, unless later edits would go with it', async () => {
    const me = await Person.create('400');
    const { record } = await me.turn('#label');
    const undo = (body: object = {}) =>
      me.post('undo', { turnId: record.id, ...body });

    expect((await undo()).status).toBe(200);
    expect(await me.label('a')).toBe('a');

    const again = await me.turn('Once more #label');
    await me.edit(again.record.change!.revision, 'Mine');
    const refusedUndo = await me.post('undo', { turnId: again.record.id });
    expect(refusedUndo.status).toBe(409);
    expect(await refusedUndo.json()).toMatchObject({
      error: 'later_changes',
      laterRevisions: 1,
    });
    expect(await me.label('a')).toBe('Mine');
    const forced = await me.post('undo', {
      turnId: again.record.id,
      laterRevisions: 1,
    });
    expect(forced.status).toBe(200);
    expect(await me.label('a')).toBe('a');
  });

  it('an edit that arrives during the undo is asked about too', async () => {
    const me = await Person.create('410');
    const { record } = await me.turn('#label');
    await me.edit(1, 'Mine');
    await me.arrange({ between: { baseRevision: 2, label: 'Theirs' } });
    const undo = await me.post('undo', {
      turnId: record.id,
      laterRevisions: 1,
    });
    expect(undo.status).toBe(409);
    expect(await undo.json()).toMatchObject({
      error: 'later_changes',
      laterRevisions: 2,
    });
    expect(await me.label('a')).toBe('Theirs');
    const bad = await me.post('undo', {
      turnId: record.id,
      laterRevisions: 'all',
    });
    expect(bad.status).toBe(400);
  });

  it('there is nothing to take back where nothing was changed', async () => {
    const me = await Person.create('401');
    const { record } = await me.turn('#question');
    const res = await me.post('undo', { turnId: record.id });
    expect(res.status).toBe(404);
  });

  it('the conversation can be forgotten', async () => {
    const me = await Person.create('402');
    await me.turn('#label');
    const res = await handle.fetch(
      `/api/agent/history?workspaceId=${me.workspaceId}`,
      { method: 'DELETE', headers: { cookie: me.cookie, origin: ORIGIN } },
    );
    expect(res.status).toBe(200);
    expect((await me.history()).turns).toEqual([]);
    expect(await me.label('a')).toBe('Assistant');
  });

  it('too many messages are refused with a time to wait', async () => {
    const me = await Person.create('403');
    for (let i = 0; i < 6; i++) await me.turn('#question');
    const res = await me.chat('#question');
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await res.json()).toMatchObject({ error: 'quota' });
  });

  it('the admin sees which tools ran, and nothing that was said', async () => {
    const me = await Person.create('404');
    await me.turn('Secret plan #fabric');
    const token = await signSession({ uid: '1', login: 'admin' }, SECRET);
    const admin = async <T>(path: string) =>
      (await (
        await handle.fetch(`/api/admin/${path}`, {
          headers: { cookie: `tdg_session=${token}` },
        })
      ).json()) as T;
    const find = async () =>
      (
        await admin<{
          sessions: { ownerId: string; sessionId: string; surface?: string }[];
        }>('sessions')
      ).sessions.find((s) => s.ownerId === '404');
    await expect.poll(find).toMatchObject({ surface: 'assistant' });
    const detail = await admin<{ events: { toolName: string }[] }>(
      `sessions/${(await find())!.sessionId}`,
    );
    expect(detail.events.map((e) => e.toolName)).toEqual([
      'get_workspace_elements',
      'apply_workspace_changes',
      'apply_workspace_changes',
    ]);
    expect(JSON.stringify(detail)).not.toContain('Secret');
  });
});
