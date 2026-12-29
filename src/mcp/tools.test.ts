import {
  expandFields,
  type FieldRef,
  type FieldTable,
} from './capabilities.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TopologyStore } from './store.js';
import { createTools, type ToolDef, type ToolDeps } from './tools.js';
import { parseToolArgs } from './register.js';
import { renderDocumentToSVG } from '../server/render.js';
import { MockProvider } from '../connect/mock.js';
import { nodeCatalogLoader } from '../server/catalog.js';
import { linkCatalog, nodeCatalog } from '../api/catalog.js';
import type { TopologyDocument } from '../pages/model.js';
import { TEXT_LIMITS } from '../api/text.js';
import { listTemplates } from '../api/templates.js';
import { DOCUMENT_FIELDS, PAGE_FIELDS } from '../workspace/operations.js';

describe('MCP tools', () => {
  let store: TopologyStore;
  let tools: ToolDef[];
  const call = (name: string, args: Record<string, unknown> = {}): unknown =>
    tools.find((t) => t.name === name)!.handler(args);

  beforeEach(() => {
    store = new TopologyStore();
    tools = createTools(store, { renderDocument: renderDocumentToSVG });
  });

  it('exposes the full authoring + render + discovery surface', () => {
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        'add_anchor',
        'add_flow_path',
        'analyze_path',
        'add_link',
        'add_node',
        'add_page',
        'add_policy_marker',
        'add_zone',
        'auto_place_labels',
        'balance_topology',
        'create_from_template',
        'create_topology',
        'define_bundle',
        'define_layer',
        'define_link_style',
        'define_node_type',
        'define_tier',
        'delete_topology',
        'describe_capabilities',
        'describe_operations',
        'edit_topology',
        'export_flipbook',
        'export_topology',
        'generate_sdwan_topology',
        'get_topology',
        'import_topology',
        'inspect_render',
        'layout_guidelines',
        'layout_topology',
        'list_templates',
        'list_topologies',
        'render_svg',
        'set_document_title',
        'set_legend',
        'set_palette',
        'set_sheet',
        'remove_element',
        'set_node_metadata',
        'set_page_properties',
        'set_port_table',
        'tidy_topology',
        'update_element',
        'upsert_by_source',
        'validate_topology',
        'view_topology',
      ].sort(),
    );
  });

  it('documents every tool in the MCP README (keeps docs in sync)', () => {
    const readme = readFileSync(
      fileURLToPath(new URL('./README.md', import.meta.url)),
      'utf8',
    );
    const undocumented = createTools(new TopologyStore(), {
      renderDocument: renderDocumentToSVG,
      catalog: nodeCatalogLoader(),
    })
      .map((t) => t.name)
      .filter((n) => !readme.includes(`\`${n}\``));
    expect(undocumented).toEqual([]);
  });

  it('documents every template parameter in the MCP README', () => {
    const readme = readFileSync(
      fileURLToPath(new URL('./README.md', import.meta.url)),
      'utf8',
    );
    for (const t of listTemplates()) {
      expect(readme, t.id).toContain(`\`${t.id}\``);
      for (const p of t.params)
        expect(readme, `${t.id}.${p.name}`).toContain(
          p.type === 'integer'
            ? `\`${p.name}\` ${p.min}–${p.max} (${p.default})`
            : `\`${p.name}\` true / false (${p.default})`,
        );
    }
  });

  it('exposes layout guidelines and folds layout checks into validation', () => {
    const g = call('layout_guidelines') as {
      rules: { minNodeGap: number };
      guidance: string[];
    };
    expect(g.rules.minNodeGap).toBeGreaterThan(0);
    expect(g.guidance.length).toBeGreaterThan(0);

    const { id } = call('create_topology', {}) as { id: string };
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 200,
      y: 200,
      nodeId: 'a',
    });
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 203,
      y: 201,
      nodeId: 'b',
    });
    const v = call('validate_topology', { topologyId: id }) as {
      valid: boolean;
      layoutClean: boolean;
      problems: { message: string }[];
    };
    expect(v.valid).toBe(true); // overlaps are warnings, not errors
    expect(v.layoutClean).toBe(false);
    expect(v.problems.some((p) => /overlap/.test(p.message))).toBe(true);
  });

  it('balances a topology (tidy + align/centre) in place', () => {
    const { id } = call('create_topology', {}) as { id: string };
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 137,
      y: 211,
      nodeId: 'a',
    });
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 642,
      y: 218,
      nodeId: 'b',
    });
    const r = call('balance_topology', { topologyId: id }) as {
      movedNodes: number;
      before: number;
      after: number;
    };
    expect(r.movedNodes).toBeGreaterThan(0);
    const doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    // Balance lands the two nodes on a shared row (equal y after alignment).
    expect(doc.pages[0]!.nodes[0]!.y).toBe(doc.pages[0]!.nodes[1]!.y);
  });

  it('render_svg returns the clean build by default and the animated one on request', () => {
    const { id } = call('create_from_template', {
      template: 'sdwan-branch',
    }) as { id: string };
    const clean = call('render_svg', { topologyId: id }) as string;
    const full = call('render_svg', {
      topologyId: id,
      profile: 'full',
    }) as string;
    expect(clean).toMatch(/^<svg/);
    expect(clean).not.toMatch(/<animate/);
    expect(full).toMatch(/<animate/);
    // The animated build is what render_svg used to return.
    expect(full).toBe(renderDocumentToSVG(store.get(id), 0));
    expect(clean.length).toBeLessThan(full.length / 2);
    expect(call('render_svg', { topologyId: id, profile: 'clean' })).toBe(
      clean,
    );
  });

  it('sets the legend + brand palette, and render_svg applies both', () => {
    const { id } = call('create_topology', {}) as { id: string };
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 200,
      y: 200,
      nodeId: 'a',
    });
    call('set_legend', { topologyId: id, show: true, position: 'br' });
    call('set_palette', { topologyId: id, accent: '#FF8800' });
    const doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc.legend).toEqual({ show: true, position: 'br' });
    expect(doc.palette!.accent).toBe('#ff8800'); // lower-cased

    const svg = call('render_svg', { topologyId: id }) as string;
    expect(svg).toContain('#ff8800'); // palette recoloured the canvas
    expect(svg).not.toContain('#01a982'); // engine green remapped away
    expect(svg).toContain('tds-legend'); // legend drawn into the output

    // Clearing restores defaults.
    call('set_palette', { topologyId: id, clear: true });
    expect(
      (call('get_topology', { topologyId: id }) as TopologyDocument).palette,
    ).toBeUndefined();
  });

  it('define_layer accepts plane opacity', () => {
    const { id } = call('create_topology', {}) as { id: string };
    call('define_layer', {
      topologyId: id,
      layerId: 'overlay',
      name: 'Overlay',
      opacity: 0.5,
    });
    const doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc.layers!.find((l) => l.id === 'overlay')!.opacity).toBe(0.5);
  });

  it('edits document title and page properties (name / viewBox)', () => {
    const { id } = call('create_topology', { title: 'Old' }) as { id: string };
    const t = call('set_document_title', { topologyId: id, title: 'New' }) as {
      title: string;
    };
    expect(t.title).toBe('New');

    call('add_page', { topologyId: id, name: 'Page 2' });
    const p = call('set_page_properties', {
      topologyId: id,
      pageIndex: 1,
      name: 'Renamed',
      viewBox: '0 0 1600 900',
    }) as { name: string; viewBox: string };
    expect(p.name).toBe('Renamed');
    expect(p.viewBox).toBe('0 0 1600 900');

    // The edits persist on the stored document (the contract surface).
    const doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc.title).toBe('New');
    expect(doc.pages[1]!.name).toBe('Renamed');
    expect(doc.pages[1]!.viewBox).toBe('0 0 1600 900');
  });

  it('set_page_properties sets, round-trips and clears the experimental linkAttach', () => {
    const { id } = call('create_topology', {}) as { id: string };
    const on = call('set_page_properties', {
      topologyId: id,
      linkAttach: { pad: 8, distribute: true },
    }) as { linkAttach?: { pad?: number; distribute?: boolean } };
    expect(on.linkAttach).toEqual({ pad: 8, distribute: true });
    let doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc.pages[0]!.linkAttach).toEqual({ pad: 8, distribute: true });
    // `{}` is "on with defaults" (the renderer pads by 6), not "off".
    const bare = call('set_page_properties', {
      topologyId: id,
      linkAttach: {},
    }) as { linkAttach?: unknown };
    expect(bare.linkAttach).toEqual({});
    // Link port offsets and node overrides ride the generic element paths.
    call('add_node', {
      topologyId: id,
      nodeId: 'a',
      type: 'ec',
      x: 100,
      y: 100,
    });
    call('add_node', {
      topologyId: id,
      nodeId: 'b',
      type: 'ec',
      x: 400,
      y: 100,
    });
    call('add_link', {
      topologyId: id,
      linkId: 'ab',
      type: 'line',
      from: 'a',
      to: 'b',
    });
    call('update_element', {
      topologyId: id,
      elementId: 'ab',
      set: { fromPort: 'e', fromPortOffset: 0.5, toPortOffset: -0.25 },
    });
    call('update_element', {
      topologyId: id,
      elementId: 'b',
      set: { linkAttach: { pad: 2, distribute: false } },
    });
    doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc.pages[0]!.links[0]!.fromPortOffset).toBe(0.5);
    expect(doc.pages[0]!.links[0]!.toPortOffset).toBe(-0.25);
    expect(doc.pages[0]!.nodes[1]!.linkAttach).toEqual({
      pad: 2,
      distribute: false,
    });
    const v = call('validate_topology', { topologyId: id }) as {
      valid: boolean;
      problems: { message: string }[];
    };
    expect(v.valid).toBe(true);
    expect(
      v.problems.filter((p) => /linkAttach|PortOffset/.test(p.message)),
    ).toEqual([]);
    // "none" clears the page setting.
    const off = call('set_page_properties', {
      topologyId: id,
      linkAttach: 'none',
    }) as { linkAttach?: unknown };
    expect(off.linkAttach).toBeUndefined();
    doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc.pages[0]!.linkAttach).toBeUndefined();
  });

  it('node common fields include opacity + label controls (catalog-driven)', () => {
    const { id } = call('create_topology', {}) as { id: string };
    const node = call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 100,
      y: 100,
      nodeId: 'a',
      extra: { opacity: 0.5, labelColor: '#fc6161', labelOffset: 30 },
    }) as { opacity?: number; labelColor?: string; labelOffset?: number };
    expect(node.opacity).toBe(0.5);
    expect(node.labelColor).toBe('#fc6161');
    expect(node.labelOffset).toBe(30);
  });

  it('add_link accepts a first-class labelScale that persists on the link', () => {
    const { id } = call('create_topology', {}) as { id: string };
    call('add_node', { topologyId: id, type: 'ec', x: 0, y: 0, nodeId: 'a' });
    call('add_node', { topologyId: id, type: 'ec', x: 200, y: 0, nodeId: 'b' });
    const link = call('add_link', {
      topologyId: id,
      type: 'line',
      from: 'a',
      to: 'b',
      linkId: 'l',
      labelScale: 1.5,
    }) as { labelScale?: number };
    expect(link.labelScale).toBe(1.5);
  });

  it('tidy_topology resolves overlaps the layout checker flagged', () => {
    const { id } = call('create_topology', {}) as { id: string };
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 200,
      y: 200,
      nodeId: 'a',
    });
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 206,
      y: 202,
      nodeId: 'b',
    });
    const res = call('tidy_topology', { topologyId: id }) as {
      movedNodes: number;
      before: number;
      after: number;
    };
    expect(res.before).toBeGreaterThan(0);
    expect(res.after).toBe(0);
    expect(res.movedNodes).toBeGreaterThan(0);
    // the mutation persisted on the stored doc
    const v = call('validate_topology', { topologyId: id }) as {
      layoutClean: boolean;
    };
    expect(v.layoutClean).toBe(true);
  });

  it('layout_topology arranges piled-up nodes into a clean layout', () => {
    const { id } = call('create_topology', {}) as { id: string };
    for (const nid of ['a', 'b', 'c', 'd', 'e', 'f'])
      call('add_node', {
        topologyId: id,
        type: 'ec',
        x: 200,
        y: 200,
        nodeId: nid,
      });
    const res = call('layout_topology', {
      topologyId: id,
      algorithm: 'grid',
    }) as { movedNodes: number };
    expect(res.movedNodes).toBeGreaterThan(0);
    const v = call('validate_topology', { topologyId: id }) as {
      layoutClean: boolean;
    };
    expect(v.layoutClean).toBe(true);
  });

  it('create_from_template instantiates a valid, clean template', () => {
    const list = (call('list_templates') as { templates: { id: string }[] })
      .templates;
    expect(list.length).toBeGreaterThanOrEqual(5);
    const out = call('create_from_template', {
      template: list[0]!.id,
      title: 'My net',
    }) as { id: string; title: string; pages: number };
    // The result keeps the fields it always had.
    expect(out).toMatchObject({ title: 'My net', pages: 1 });
    const v = call('validate_topology', { topologyId: out.id }) as {
      valid: boolean;
      layoutClean: boolean;
    };
    expect(v.valid).toBe(true);
    expect(v.layoutClean).toBe(true);
  });

  it('list_templates carries each parameter schema and points to the generators', () => {
    const out = call('list_templates') as {
      templates: {
        id: string;
        params: {
          name: string;
          label: string;
          type: string;
          min?: number;
          max?: number;
          default: number | boolean;
          description: string;
        }[];
      }[];
      generators: { tool: string; description: string }[];
    };
    const spineLeaf = out.templates.find((t) => t.id === 'spine-leaf')!;
    expect(spineLeaf.params).toEqual([
      {
        name: 'spines',
        label: 'Spines',
        type: 'integer',
        min: 1,
        max: 4,
        default: 2,
        description: expect.any(String),
      },
      {
        name: 'leaves',
        label: 'Leaves',
        type: 'integer',
        min: 2,
        max: 16,
        default: 4,
        description: expect.any(String),
      },
    ]);
    expect(
      out.templates.find((t) => t.id === 'firewall-dmz')!.params[1],
    ).toEqual({
      name: 'internalFirewall',
      label: 'Internal firewall',
      type: 'boolean',
      default: false,
      description: expect.any(String),
    });
    expect(out.templates.find((t) => t.id === 'ztna')!.params).toEqual([]);
    // SD-WAN fabrics are a generator, not a template: the listing says so
    // and names a tool that exists.
    expect(out.generators.map((g) => g.tool)).toEqual([
      'generate_sdwan_topology',
    ]);
    expect(out.generators[0]!.description).toMatch(/SD-WAN/);
    for (const g of out.generators)
      expect(tools.some((t) => t.name === g.tool)).toBe(true);
    // The whole listing stays a small reply.
    expect(JSON.stringify(out).length).toBeLessThan(3_000);
  });

  it('create_from_template takes parameters and reports what it built', () => {
    const tool = tools.find((t) => t.name === 'create_from_template')!;
    const create = (args: Record<string, unknown>): unknown =>
      tool.handler(parseToolArgs(tool, args));
    const out = create({
      template: 'spine-leaf',
      params: { spines: 4, leaves: 12 },
    }) as { id: string; params: unknown; stats: unknown };
    expect(out.params).toEqual({ spines: 4, leaves: 12 });
    expect(out.stats).toEqual({ nodes: 16, links: 48 });
    const doc = call('get_topology', {
      topologyId: out.id,
    }) as TopologyDocument;
    expect(doc.pages[0]!.nodes).toHaveLength(16);
    expect(doc.pages[0]!.links).toHaveLength(48);
    const v = call('validate_topology', { topologyId: out.id }) as {
      valid: boolean;
      layoutClean: boolean;
      problems: unknown[];
    };
    expect(v).toMatchObject({ valid: true, layoutClean: true, problems: [] });
    expect(
      (
        call('inspect_render', { topologyId: out.id }) as {
          clean: boolean;
        }
      ).clean,
    ).toBe(true);

    // Defaults fill in what is not given; a fixed template reports none.
    expect(
      create({ template: 'hub-spoke', params: { hubs: 2 } }),
    ).toMatchObject({
      params: { hubs: 2, sites: 6 },
      stats: { nodes: 8, links: 13 },
    });
    expect(create({ template: 'ztna' })).toMatchObject({
      params: {},
      stats: { nodes: 5, links: 4 },
    });

    // A bad value or name is refused with the field named, and nothing is
    // stored.
    const before = (call('list_topologies') as unknown[]).length;
    expect(() =>
      create({ template: 'spine-leaf', params: { leaves: 40 } }),
    ).toThrow(/leaves must be an integer from 2 to 16 \(got 40\)/);
    expect(() =>
      create({ template: 'spine-leaf', params: { leaves: '12' } }),
    ).toThrow(/leaves must be an integer/);
    expect(() =>
      create({ template: 'spine-leaf', params: { leafs: 4 } }),
    ).toThrow(/"leafs" is not a parameter of template "spine-leaf"/);
    expect(() => create({ template: 'ztna', params: { apps: 2 } })).toThrow(
      /takes no parameters/,
    );
    expect(() => create({ template: 'spine-leaf', params: [4, 12] })).toThrow(
      /invalid arguments for create_from_template — params/,
    );
    expect((call('list_topologies') as unknown[]).length).toBe(before);
  });

  it('generate_sdwan_topology creates a valid, clean, vendor-aware fabric', () => {
    const out = call('generate_sdwan_topology', {
      vendor: 'juniper',
      regions: 2,
      branchesPerRegion: [2, 3],
      transports: ['inet', 'mpls'],
      branchHa: true,
    }) as { id: string; stats: { overlayTunnels: number; devices: number } };
    // node0 × 2 hubs × 2 paths per branch (5) + C(4,2) hub pairs × 2 paths.
    expect(out.stats.overlayTunnels).toBe(5 * 4 + 6 * 2);
    const v = call('validate_topology', { topologyId: out.id }) as {
      valid: boolean;
      layoutClean: boolean;
    };
    expect(v.valid).toBe(true);
    expect(v.layoutClean).toBe(true);
    expect(() =>
      call('generate_sdwan_topology', {
        vendor: 'juniper',
        regions: 2,
        branchesPerRegion: [1, 1, 1],
      }),
    ).toThrow(/branchesPerRegion has 3 entries/);
  });

  it('create_topology starts the page with the link anchor box on', () => {
    const { id } = call('create_topology', {}) as { id: string };
    const page = () =>
      (call('get_topology', { topologyId: id }) as TopologyDocument).pages[0]!;
    expect(page().linkAttach).toEqual({ distribute: true });
    // A page added later starts the same way.
    call('add_page', { topologyId: id, name: 'Second' });
    const doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc.pages[1]!.linkAttach).toEqual({ distribute: true });
    // "none" opts a page out.
    call('set_page_properties', {
      topologyId: id,
      pageIndex: 0,
      linkAttach: 'none',
    });
    expect(page()).not.toHaveProperty('linkAttach');
  });

  it('auto_place_labels lifts a hub label off the links fanning below it', () => {
    const { id } = call('create_topology', {}) as { id: string };
    // The classic attachment draws the fan through the hub label; the default
    // anchor box would already clear it and leave nothing to lift.
    call('set_page_properties', { topologyId: id, linkAttach: 'none' });
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 500,
      y: 120,
      nodeId: 'hub',
      label: 'Hub',
    });
    for (const [i, x] of [200, 400, 600, 800].entries()) {
      call('add_node', {
        topologyId: id,
        type: 'ec',
        x,
        y: 450,
        nodeId: `b${i}`,
        label: `Branch ${i}`,
      });
      call('add_link', { topologyId: id, from: 'hub', to: `b${i}` });
    }
    const out = call('auto_place_labels', { topologyId: id }) as {
      changed: number;
    };
    expect(out.changed).toBe(1);
    const doc = call('get_topology', { topologyId: id }) as {
      pages: { nodes: { id: string; labelPlacement?: string }[] }[];
    };
    const byId = new Map(doc.pages[0]!.nodes.map((n) => [n.id, n]));
    expect(byId.get('hub')?.labelPlacement).toBe('n');
    expect(byId.get('b0')?.labelPlacement).toBeUndefined();
  });

  it('sets node metadata (replace + merge) reachable via the document', () => {
    const { id } = call('create_topology', {}) as { id: string };
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 0,
      y: 0,
      nodeId: 'n',
      meta: { serial: 'SN1' },
    });
    call('set_node_metadata', {
      topologyId: id,
      nodeId: 'n',
      meta: { hostname: 'edge-01', version: '2.3' },
      merge: true,
    });
    const doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc.pages[0]!.nodes[0]!.meta).toMatchObject({
      serial: 'SN1',
      hostname: 'edge-01',
      version: '2.3',
    });
    // replace (no merge) drops prior keys
    call('set_node_metadata', {
      topologyId: id,
      nodeId: 'n',
      meta: { site: 'HQ' },
    });
    const doc2 = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc2.pages[0]!.nodes[0]!.meta).toEqual({ site: 'HQ' });
    expect(() =>
      call('set_node_metadata', { topologyId: id, nodeId: 'ghost', meta: {} }),
    ).toThrow(/unknown node/);
  });

  it('inspect_render returns a compact, bounded visual-quality report', () => {
    const { id } = call('create_topology', {}) as { id: string };
    // Visual defects validate_topology cannot describe: an off-page node, two
    // long labels colliding across narrow columns, and crossing links.
    call('edit_topology', {
      topologyId: id,
      operations: [
        { op: 'add_node', type: 'ec', x: 1200, y: 350, nodeId: 'off' },
        {
          op: 'add_node',
          type: 'ec',
          x: 320,
          y: 200,
          nodeId: 'a',
          label: 'core-aggregation-router-1',
        },
        {
          op: 'add_node',
          type: 'ec',
          x: 440,
          y: 200,
          nodeId: 'b',
          label: 'core-aggregation-router-2',
        },
        { op: 'add_node', type: 'ec', x: 320, y: 400, nodeId: 'c' },
        { op: 'add_node', type: 'ec', x: 440, y: 400, nodeId: 'd' },
        { op: 'add_link', type: 'line', from: 'a', to: 'd', linkId: 'x1' },
        { op: 'add_link', type: 'line', from: 'b', to: 'c', linkId: 'x2' },
      ],
    });
    const r = call('inspect_render', { topologyId: id }) as {
      pageIndex: number;
      pageName: string;
      clean: boolean;
      counts: Record<string, { problems: number; notes: number }>;
      findings: { severity: string; category: string; message: string }[];
      contentBounds: object;
      margins: object;
    };
    expect(r.pageIndex).toBe(0);
    expect(r.clean).toBe(false);
    expect(r.counts.crop!.problems).toBeGreaterThan(0);
    expect(r.counts.text!.problems).toBeGreaterThan(0);
    expect(r.counts.routing!.problems).toBeGreaterThan(0);
    const text = r.findings.map((f) => f.message).join('\n');
    expect(text).toMatch(/node "off".*past the right page edge/);
    expect(text).toMatch(/collide/);
    expect(text).toMatch(/links "x1" and "x2" cross/);
    // Compact: a few KB even for a defective page (vs 20–300KB of SVG).
    expect(JSON.stringify(r).length).toBeLessThan(4096);

    // The findings cap bounds output; true totals survive in counts.
    const capped = call('inspect_render', {
      topologyId: id,
      maxFindingsPerCategory: 1,
    }) as typeof r & { omitted: number };
    for (const cat of ['crop', 'text', 'routing', 'density'])
      expect(
        capped.findings.filter((f) => f.category === cat).length,
      ).toBeLessThanOrEqual(1);
    expect(capped.counts).toEqual(r.counts);

    expect(() =>
      call('inspect_render', { topologyId: id, pageIndex: 9 }),
    ).toThrow(/out of range/);
  });

  it('builds, validates, and renders a topology end to end', () => {
    const { id } = call('create_topology', { title: 'Net' }) as { id: string };
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 200,
      y: 200,
      nodeId: 'ec',
      label: 'EC',
    });
    call('add_node', {
      topologyId: id,
      type: 'cloud',
      x: 600,
      y: 200,
      nodeId: 'inet',
      label: 'Internet',
    });
    call('add_link', {
      topologyId: id,
      type: 'tunnel',
      from: 'ec',
      to: 'inet',
    });

    const v = call('validate_topology', { topologyId: id }) as {
      valid: boolean;
    };
    expect(v.valid).toBe(true);

    const svg = call('render_svg', { topologyId: id }) as string;
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('Internet');
  });

  it('round-trips through get_topology → import_topology', () => {
    const { id } = call('create_topology', {}) as { id: string };
    call('add_node', { topologyId: id, type: 'host', x: 1, y: 2, nodeId: 'h' });
    const doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    const back = call('import_topology', { json: doc }) as { id: string };
    expect(back.id).not.toBe(id);
    const doc2 = call('get_topology', {
      topologyId: back.id,
    }) as TopologyDocument;
    expect(doc2.pages[0]!.nodes[0]!.id).toBe('h');
  });

  it('import_topology says what of a native document was left out', () => {
    const { id } = call('create_topology', {}) as { id: string };
    const doc = call('get_topology', { topologyId: id }) as object;
    for (const format of ['auto', 'topology-dojo']) {
      expect(call('import_topology', { json: doc, format })).not.toHaveProperty(
        'warnings',
      );
      expect(
        call('import_topology', { json: { ...doc, theme: 'x' }, format }),
      ).toMatchObject({
        warnings: [
          '"theme" is not a field Topology Dojo knows, so it was left out',
        ],
      });
    }
  });

  describe('import_topology legacy Topology Studio support', () => {
    const loadFixture = (name: string): unknown =>
      JSON.parse(
        readFileSync(
          fileURLToPath(
            new URL(`../../fixtures/legacy/${name}`, import.meta.url),
          ),
          'utf8',
        ),
      );

    it('format "auto" detects and converts a legacy fixture, returning warnings', () => {
      const legacy = loadFixture('sdwan-branch.json');
      const result = call('import_topology', { json: legacy }) as {
        id: string;
        pages: number;
        format?: string;
        warnings?: string[];
      };
      expect(result.format).toBe('legacy-studio');
      expect(result.pages).toBe(3);
      expect(result.warnings).toBeDefined();
      expect(result.warnings!.length).toBeGreaterThan(0);

      const doc = call('get_topology', {
        topologyId: result.id,
      }) as TopologyDocument;
      expect(doc.pages.length).toBe(3);
    });

    it('format "topology-dojo" rejects a legacy document (no pages array for parseDoc)', () => {
      const legacy = loadFixture('sdwan-branch.json');
      expect(() =>
        call('import_topology', { json: legacy, format: 'topology-dojo' }),
      ).toThrow(/invalid topology document JSON/);
    });

    it('format "legacy-studio" on a native document yields a typed conversion failure', () => {
      const { id } = call('create_topology', {}) as { id: string };
      call('add_node', {
        topologyId: id,
        type: 'host',
        x: 1,
        y: 2,
        nodeId: 'h',
      });
      const nativeDoc = call('get_topology', {
        topologyId: id,
      }) as TopologyDocument;
      expect(() =>
        call('import_topology', { json: nativeDoc, format: 'legacy-studio' }),
      ).toThrow(/legacy Topology Studio conversion failed/);
    });

    it('format "topology-dojo" is unaffected for a native document (unchanged behavior)', () => {
      const { id } = call('create_topology', {}) as { id: string };
      call('add_node', {
        topologyId: id,
        type: 'host',
        x: 1,
        y: 2,
        nodeId: 'h',
      });
      const doc = call('get_topology', { topologyId: id }) as TopologyDocument;
      const back = call('import_topology', {
        json: doc,
        format: 'topology-dojo',
      }) as { id: string; format?: string };
      expect(back.id).not.toBe(id);
      expect(back.format).toBeUndefined();
    });
  });

  describe('import_topology Mermaid + CSV support', () => {
    it('format "auto" sniffs a Mermaid flowchart string and converts it', () => {
      const result = call('import_topology', {
        json: 'flowchart LR\n  a[User] -->|https| b[(DB)]',
      }) as {
        id: string;
        pages: number;
        converted?: { from: string; warnings: string[] };
      };
      expect(result.converted?.from).toBe('mermaid');
      const doc = call('get_topology', {
        topologyId: result.id,
      }) as TopologyDocument;
      expect(doc.pages[0]!.nodes).toHaveLength(2);
      expect(doc.pages[0]!.links[0]).toMatchObject({ label: 'https' });
      expect(doc.pages[0]!.nodes.find((n) => n.id === 'b')!.type).toBe(
        'database',
      );
    });

    it('format "auto" sniffs CSV and converts it', () => {
      const result = call('import_topology', {
        json: '[nodes]\nid,type\ncore,router\n[links]\nfrom,to\ncore,edge',
      }) as { id: string; converted?: { from: string } };
      expect(result.converted?.from).toBe('csv');
      const doc = call('get_topology', {
        topologyId: result.id,
      }) as TopologyDocument;
      expect(doc.pages[0]!.nodes).toHaveLength(2);
    });

    it('forced "mermaid" on non-mermaid input fails with a typed error', () => {
      expect(() =>
        call('import_topology', { json: 'from,to\na,b', format: 'mermaid' }),
      ).toThrow(/mermaid import failed/);
    });

    it('forced "csv" on an object input fails clearly', () => {
      expect(() =>
        call('import_topology', { json: { pages: [] }, format: 'csv' }),
      ).toThrow(/needs a string input/);
    });
  });

  it('renders the full annotation layer via tools', () => {
    const { id } = call('create_topology', {}) as { id: string };
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 200,
      y: 200,
      nodeId: 'a',
    });
    call('add_node', {
      topologyId: id,
      type: 'cloud',
      x: 600,
      y: 200,
      nodeId: 'b',
    });
    call('add_zone', {
      topologyId: id,
      nodes: ['a', 'b'],
      label: 'Edge',
      zoneId: 'z',
    });
    call('add_flow_path', {
      topologyId: id,
      waypoints: ['a', 'b'],
      flowPathId: 'f',
    });
    call('add_policy_marker', {
      topologyId: id,
      nodeId: 'a',
      type: 'inspect',
      markerId: 'm',
    });
    const svg = call('render_svg', { topologyId: id }) as string;
    expect(svg).toContain('data-zone-id="z"');
    expect(svg).toContain('data-tds-flowpath="f"');
    expect(svg).toContain('data-tds-marker="m"');
  });

  it('defines a custom node type and renders it', () => {
    const { id } = call('create_topology', {}) as { id: string };
    call('define_node_type', {
      topologyId: id,
      spec: { typeName: 'sensor', colorStroke: '#65aef9' },
    });
    call('add_node', {
      topologyId: id,
      type: 'sensor',
      x: 100,
      y: 100,
      nodeId: 's',
    });
    expect(call('validate_topology', { topologyId: id })).toMatchObject({
      valid: true,
    });
    const svg = call('render_svg', { topologyId: id }) as string;
    expect(svg).toContain('#65aef9');
    // custom type is discoverable through the capability surface
    const caps = call('describe_capabilities', { topologyId: id }) as {
      nodeTypes: { type: string; custom: boolean }[];
    };
    expect(caps.nodeTypes.some((n) => n.type === 'sensor' && n.custom)).toBe(
      true,
    );
  });

  it('describe_capabilities defaults to a compact index (no fields)', () => {
    const caps = call('describe_capabilities', {}) as {
      nodeTypes: { type: string; fields?: unknown }[];
      linkTypes: unknown[];
      annotationKinds: string[];
      layerKinds: string[];
    };
    expect(caps.nodeTypes.length).toBeGreaterThan(5);
    expect(caps.linkTypes.length).toBeGreaterThan(3);
    expect(caps.nodeTypes.every((n) => n.fields === undefined)).toBe(true);
    expect(caps.annotationKinds.sort()).toEqual([
      'flowPath',
      'policyMarker',
      'zone',
    ]);
    expect(caps.layerKinds).toContain('underlay');
    expect(caps.layerKinds).toContain('overlay');
    // The index is still several times smaller than the full catalog, even
    // now that the full catalog defines each field once.
    const index = JSON.stringify(caps).length;
    const full = JSON.stringify(
      call('describe_capabilities', { detail: 'full' }),
    ).length;
    expect(index).toBeLessThan(full / 3);
  });

  it('describe_capabilities detail:"full" defines each field once and lists keys per type', () => {
    const caps = call('describe_capabilities', { detail: 'full' }) as {
      nodeFields: FieldTable;
      linkFields: FieldTable;
      nodeTypes: { type: string; fields: FieldRef[] }[];
      linkTypes: { type: string; fields: FieldRef[] }[];
      annotations: { kind: string }[];
      layers: { kinds: string[] };
      note: string;
    };
    expect(caps.annotations.map((a) => a.kind).sort()).toEqual([
      'flowPath',
      'policyMarker',
      'zone',
    ]);
    expect(caps.layers.kinds).toContain('underlay');
    expect(caps.note).toMatch(/nodeFields\.common/);
    // Every node type has position and a label; those are named once.
    expect(caps.nodeFields.common).toEqual(
      expect.arrayContaining(['x', 'y', 'label']),
    );
    expect(caps.nodeFields.defs.x).toMatchObject({ kind: 'number' });
    // No definition carries its own key or a GUI-only hint.
    for (const d of Object.values(caps.nodeFields.defs)) {
      expect(d).not.toHaveProperty('key');
      expect(d).not.toHaveProperty('widget');
    }

    // Nothing is lost: each type expands back to the raw catalog's fields.
    const strip = (f: object): object => {
      const { widget: _w, ...rest } = f as { widget?: unknown };
      return rest;
    };
    for (const info of nodeCatalog()) {
      const compact = caps.nodeTypes.find((n) => n.type === info.type)!;
      const byKey = (list: { key: string }[]) =>
        [...list].sort((x, y) => x.key.localeCompare(y.key));
      expect(byKey(expandFields(caps.nodeFields, compact.fields))).toEqual(
        byKey(info.fields.map(strip) as { key: string }[]),
      );
    }
    for (const info of linkCatalog()) {
      const compact = caps.linkTypes.find((l) => l.type === info.type)!;
      expect(
        expandFields(caps.linkFields, compact.fields)
          .map((f) => f.key)
          .sort(),
      ).toEqual(info.fields.map((f) => f.key).sort());
    }

    // The point of the shape: a fraction of the raw catalog's size.
    const raw = JSON.stringify({
      nodeTypes: nodeCatalog(),
      linkTypes: linkCatalog(),
    }).length;
    const compactSize = JSON.stringify({
      nodeFields: caps.nodeFields,
      linkFields: caps.linkFields,
      nodeTypes: caps.nodeTypes,
      linkTypes: caps.linkTypes,
    }).length;
    expect(compactSize).toBeLessThan(raw / 5);
  });

  it('describe_capabilities narrows to full fields via types / query', () => {
    const byType = call('describe_capabilities', {
      types: ['ec', 'tunnel'],
    }) as {
      nodeFields: FieldTable;
      linkFields: FieldTable;
      nodeTypes: { type: string; fields: FieldRef[] }[];
      linkTypes: { type: string; fields: FieldRef[] }[];
    };
    expect(byType.nodeTypes.map((n) => n.type)).toEqual(['ec']);
    expect(byType.linkTypes.map((l) => l.type)).toEqual(['tunnel']);
    // One type listed: nothing is "common", the type lists all its keys, and
    // only those keys are defined.
    expect(byType.nodeFields.common).toEqual([]);
    expect(byType.nodeTypes[0]!.fields).toEqual(
      expect.arrayContaining(['x', 'y', 'label']),
    );
    expect(Object.keys(byType.nodeFields.defs).sort()).toEqual(
      expandFields(byType.nodeFields, byType.nodeTypes[0]!.fields)
        .map((f) => f.key)
        .sort(),
    );
    expect(byType.linkTypes[0]!.fields.length).toBeGreaterThan(0);

    const byQuery = call('describe_capabilities', { query: 'firewall' }) as {
      nodeFields: FieldTable;
      nodeTypes: { type: string; fields: FieldRef[] }[];
    };
    expect(byQuery.nodeTypes.some((n) => n.type === 'firewall')).toBe(true);
    const first = byQuery.nodeTypes[0]!;
    expect(
      expandFields(byQuery.nodeFields, first.fields).length,
    ).toBeGreaterThan(0);
  });

  it('get_topology sources:true lists only source-carrying elements (proposal 0006)', () => {
    const { id } = call('create_topology', { title: 'Sync' }) as { id: string };
    call('edit_topology', {
      topologyId: id,
      pageIndex: 0,
      operations: [
        { op: 'add_node', type: 'ec', x: 10, y: 10, nodeId: 'plain' },
        {
          op: 'upsert_by_source',
          kind: 'node',
          source: { system: 'netbox', kind: 'device', id: 'core1' },
          set: { type: 'router', x: 100, y: 100, label: 'core1' },
        },
        {
          op: 'upsert_by_source',
          kind: 'node',
          source: { system: 'cml', kind: 'node', id: 'n7' },
          set: { type: 'switch', x: 200, y: 100, label: 'n7' },
        },
      ],
    });
    const listing = call('get_topology', { topologyId: id, sources: true }) as {
      title: string;
      pageCount: number;
      pages: {
        index: number;
        elements: {
          id: string;
          kind: string;
          source: { system: string };
          label?: string;
        }[];
      }[];
    };
    expect(listing.title).toBe('Sync');
    expect(listing.pageCount).toBe(1);
    const elements = listing.pages[0]!.elements;
    expect(elements.map((e) => e.source.system).sort()).toEqual([
      'cml',
      'netbox',
    ]);
    expect(elements.every((e) => e.kind === 'nodes')).toBe(true);
    expect(elements.some((e) => e.id === 'plain')).toBe(false);
    expect(elements.find((e) => e.source.system === 'netbox')?.label).toBe(
      'core1',
    );
    expect(JSON.stringify(listing)).not.toContain('"x":');

    const filtered = call('get_topology', {
      topologyId: id,
      sources: true,
      system: 'netbox',
    }) as { pages: { elements: unknown[] }[] };
    expect(filtered.pages[0]!.elements).toHaveLength(1);
    expect(() =>
      call('get_topology', { topologyId: id, sources: true, pageIndex: 4 }),
    ).toThrow(/out of range/);
  });

  it('upsert_by_source rejects an empty source component, alone and in a batch', () => {
    const { id } = call('create_topology', { title: 'Empty source' }) as {
      id: string;
    };
    expect(() =>
      call('upsert_by_source', {
        topologyId: id,
        pageIndex: 0,
        kind: 'node',
        source: { system: 'netbox', kind: 'device', id: '' },
        set: { type: 'router', x: 1, y: 1 },
      }),
    ).toThrow(/non-empty system, kind and id/);
    expect(() =>
      call('edit_topology', {
        topologyId: id,
        pageIndex: 0,
        operations: [
          {
            op: 'upsert_by_source',
            kind: 'node',
            source: { system: '', kind: 'device', id: 'x' },
            set: { type: 'router', x: 1, y: 1 },
          },
        ],
      }),
    ).toThrow(/operations\[0\] \(upsert_by_source\): source\.system/);
  });

  it('edit_topology reports created:true|false for upsert_by_source ops', () => {
    const { id } = call('create_topology', { title: 'Counts' }) as {
      id: string;
    };
    const upsert = {
      op: 'upsert_by_source',
      kind: 'node',
      source: { system: 'netbox', kind: 'device', id: 'edge1' },
      set: { type: 'router', x: 50, y: 50, label: 'edge1' },
    };
    const first = call('edit_topology', {
      topologyId: id,
      pageIndex: 0,
      operations: [
        upsert,
        { op: 'add_node', type: 'ec', x: 1, y: 1, nodeId: 'z' },
      ],
    }) as { results: { op: string; created?: boolean }[] };
    expect(first.results[0]).toMatchObject({
      op: 'upsert_by_source',
      created: true,
    });
    expect(first.results[1]!.created).toBeUndefined();
    const second = call('edit_topology', {
      topologyId: id,
      pageIndex: 0,
      operations: [upsert],
    }) as { results: { created?: boolean; changed?: boolean }[] };
    expect(second.results[0]).toMatchObject({ created: false, changed: false });
    expect(first.results[0]).toMatchObject({ changed: true });
    // A real content change on a match: created:false, changed:true.
    const third = call('edit_topology', {
      topologyId: id,
      pageIndex: 0,
      operations: [{ ...upsert, set: { ...upsert.set, label: 'edge1 (r2)' } }],
    }) as { results: { created?: boolean; changed?: boolean }[] };
    expect(third.results[0]).toMatchObject({ created: false, changed: true });
    // Only the refresh timestamp moving is not a change.
    const fourth = call('edit_topology', {
      topologyId: id,
      pageIndex: 0,
      operations: [
        {
          ...upsert,
          source: { ...upsert.source, fetchedAt: '2026-09-21T00:00:00Z' },
          set: { ...upsert.set, label: 'edge1 (r2)' },
        },
      ],
    }) as { results: { created?: boolean; changed?: boolean }[] };
    expect(fourth.results[0]).toMatchObject({ created: false, changed: false });
  });

  it('get_topology summary + pageIndex return bounded slices', () => {
    const { id } = call('create_topology', { title: 'Big' }) as { id: string };
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 100,
      y: 100,
      nodeId: 'a',
    });
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 300,
      y: 100,
      nodeId: 'b',
    });
    call('add_link', { topologyId: id, type: 'line', from: 'a', to: 'b' });

    const summary = call('get_topology', { topologyId: id, summary: true }) as {
      title: string;
      pages: { nodes: number; links: number }[];
    };
    expect(summary.title).toBe('Big');
    expect(summary.pages[0]).toMatchObject({ nodes: 2, links: 1 });

    const page = call('get_topology', { topologyId: id, pageIndex: 0 }) as {
      pageCount: number;
      page: { nodes: unknown[] };
    };
    expect(page.pageCount).toBe(1);
    expect(page.page.nodes.length).toBe(2);
    expect(() =>
      call('get_topology', { topologyId: id, pageIndex: 9 }),
    ).toThrow(/out of range/);
  });

  it('edit_topology applies a batch of operations in one call', () => {
    const { id } = call('create_topology', { title: 'Batch' }) as {
      id: string;
    };
    const result = call('edit_topology', {
      topologyId: id,
      operations: [
        { op: 'add_node', type: 'ec', x: 120, y: 80, nodeId: 'a', label: 'A' },
        { op: 'add_node', type: 'cloud', x: 420, y: 80, nodeId: 'b' },
        { op: 'add_link', type: 'tunnel', from: 'a', to: 'b', linkId: 'l1' },
        { op: 'add_zone', nodes: ['a'], label: 'Site', zoneId: 'z1' },
        { op: 'update_element', elementId: 'a', set: { label: 'A2' } },
      ],
    }) as { applied: number; results: { op: string; id?: string }[] };
    expect(result.applied).toBe(5);
    expect(result.results[0]).toMatchObject({ op: 'add_node', id: 'a' });
    const doc = store.get(id);
    expect(doc.pages[0]!.nodes.map((n) => n.id).sort()).toEqual(['a', 'b']);
    expect(doc.pages[0]!.nodes.find((n) => n.id === 'a')!.label).toBe('A2');
    expect(doc.pages[0]!.links.length).toBe(1);
    expect(doc.pages[0]!.zones?.length).toBe(1);
  });

  it('edit_topology is atomic: a failing op rolls the document back', () => {
    const { id } = call('create_topology', { title: 'Atomic' }) as {
      id: string;
    };
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 50,
      y: 50,
      nodeId: 'keep',
    });
    expect(() =>
      call('edit_topology', {
        topologyId: id,
        operations: [
          { op: 'add_node', type: 'ec', x: 200, y: 200, nodeId: 'n1' },
          { op: 'not_a_real_op' },
        ],
      }),
    ).toThrow(/operations\[1\]: unknown op/);
    // The first (successful) op must have been rolled back too.
    expect(store.get(id).pages[0]!.nodes.map((n) => n.id)).toEqual(['keep']);
  });

  it('updates, removes (with cascade), and upserts by source via tools', () => {
    const { id } = call('create_topology', { title: 'Live' }) as { id: string };
    const src = { system: 'edgeconnect', kind: 'appliance', id: 'nePk:7.NE' };

    // First import run: creates.
    const first = call('upsert_by_source', {
      topologyId: id,
      kind: 'node',
      source: { ...src, fetchedAt: '2026-06-11T00:00:00Z' },
      set: { type: 'ec', x: 200, y: 200, label: 'EC-7' },
    }) as { created: boolean; element: { id: string } };
    expect(first.created).toBe(true);

    // Second run: converges (no duplicate), refreshes the source ref.
    const second = call('upsert_by_source', {
      topologyId: id,
      kind: 'node',
      source: { ...src, fetchedAt: '2026-06-11T01:00:00Z' },
      set: { label: 'EC-7 (up)' },
    }) as { created: boolean; element: { id: string } };
    expect(second.created).toBe(false);
    expect(second.element.id).toBe(first.element.id);
    let doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc.pages[0]!.nodes).toHaveLength(1);
    expect(doc.pages[0]!.nodes[0]!.label).toBe('EC-7 (up)');
    expect(doc.pages[0]!.nodes[0]!.source?.fetchedAt).toBe(
      '2026-06-11T01:00:00Z',
    );

    // update_element patches in place; null clears.
    call('add_node', { topologyId: id, type: 'host', x: 0, y: 0, nodeId: 'h' });
    call('add_link', {
      topologyId: id,
      type: 'line',
      from: 'h',
      to: first.element.id,
      linkId: 'lan',
    });
    call('update_element', {
      topologyId: id,
      elementId: 'lan',
      set: { label: 'LAN', color: '#65aef9' },
    });
    call('update_element', {
      topologyId: id,
      elementId: 'lan',
      set: { color: null },
    });
    doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    const lan = doc.pages[0]!.links.find((l) => l.id === 'lan')!;
    expect(lan.label).toBe('LAN');
    expect(lan.color).toBeUndefined();

    // remove_element cascades: removing the host takes its link along.
    const removed = call('remove_element', {
      topologyId: id,
      elementId: 'h',
    }) as { removed: string; cascaded: { links: number } };
    expect(removed.removed).toBe('node');
    expect(removed.cascaded.links).toBe(1);
    doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc.pages[0]!.links).toHaveLength(0);
    expect(call('validate_topology', { topologyId: id })).toMatchObject({
      valid: true,
    });

    expect(() =>
      call('update_element', { topologyId: id, elementId: 'ghost', set: {} }),
    ).toThrow(/unknown element/);
  });

  it('build_flow_topology compiles the live fabric into a rendered, layered doc', async () => {
    const live = createTools(store, {
      renderDocument: renderDocumentToSVG,
      provider: new MockProvider(),
    });
    const callLive = (name: string, args: Record<string, unknown> = {}) =>
      live.find((t) => t.name === name)!.handler(args);

    const res = (await callLive('build_flow_topology', {
      title: 'Fabric flows',
      includeEnded: true,
    })) as {
      topologyId: string;
      valid: boolean;
      appliances: number;
      tunnels: number;
      flowsCompiled: number;
    };
    expect(res.valid).toBe(true);
    expect(res.appliances).toBe(3);
    expect(res.tunnels).toBe(5);
    expect(res.flowsCompiled).toBe(2);

    // The stored document is the full layered contract…
    const doc = callLive('get_topology', {
      topologyId: res.topologyId,
    }) as TopologyDocument;
    expect(doc.layers?.map((l) => l.id)).toEqual([
      'underlay',
      'overlay',
      'policy',
    ]);
    expect(doc.pages[0]!.flowPaths.length).toBe(2);
    expect(doc.pages[0]!.flowPaths[0]!.hops?.length).toBeGreaterThan(0);
    // …and renders with layer filtering.
    const svg = callLive('render_svg', {
      topologyId: res.topologyId,
      visibleLayers: ['overlay', 'policy'],
    }) as string;
    expect(svg).toContain('data-tds-flowpath=');
    expect(svg).not.toContain('data-tds-link="lk_ut_77_inet"'); // underlay hidden
  });

  // Packet E2: the tool reads the whole fabric before it compiles, and every
  // run stores a new topology, so no fetch — empty or failing — can reach a
  // document an earlier run produced.
  it('build_flow_topology leaves an earlier build untouched when a later fetch is empty or fails', async () => {
    const build = (provider: MockProvider) =>
      createTools(store, { renderDocument: renderDocumentToSVG, provider })
        .find((t) => t.name === 'build_flow_topology')!
        .handler({ includeEnded: true });

    const first = (await build(new MockProvider())) as { topologyId: string };
    const before = structuredClone(store.get(first.topologyId));
    expect(before.pages[0]!.nodes).toHaveLength(7);
    expect(before.pages[0]!.flowPaths).toHaveLength(2);

    // The fabric answers with nothing at all: that is a new, empty topology
    // under a new id — never a refresh that empties the first one.
    class Silent extends MockProvider {
      override getAppliances() {
        return Promise.resolve([]);
      }
      override getTunnels() {
        return Promise.resolve([]);
      }
      override getOverlayPolicies() {
        return Promise.resolve([]);
      }
      override getFlows() {
        return Promise.resolve([]);
      }
    }
    const empty = (await build(new Silent())) as {
      topologyId: string;
      appliances: number;
      tunnels: number;
      flowsCompiled: number;
    };
    expect(empty).toMatchObject({
      appliances: 0,
      tunnels: 0,
      flowsCompiled: 0,
    });
    expect(empty.topologyId).not.toBe(first.topologyId);
    expect(store.get(first.topologyId)).toEqual(before);

    // A call throws partway — appliances and underlay answered, overlay did
    // not: the tool rejects, stores nothing, and the first build is intact.
    class NoOverlay extends MockProvider {
      override getTunnels(scope: 'underlay' | 'overlay') {
        return scope === 'overlay'
          ? Promise.reject(new Error('overlay tunnels: HTTP 503'))
          : super.getTunnels(scope);
      }
    }
    const stored = store.list().length;
    await expect(build(new NoOverlay())).rejects.toThrow(/HTTP 503/);
    expect(store.list()).toHaveLength(stored);
    expect(store.get(first.topologyId)).toEqual(before);

    // The flow tables fail after the whole fabric was read: same outcome.
    class NoFlows extends MockProvider {
      override getFlows(): Promise<never> {
        return Promise.reject(new Error('flow tables: timeout'));
      }
    }
    await expect(build(new NoFlows())).rejects.toThrow(/timeout/);
    expect(store.list()).toHaveLength(stored);
    expect(store.get(first.topologyId)).toEqual(before);
  });

  it('declares layers, tags elements, and renders a filtered layer view', () => {
    const { id } = call('create_topology', { title: 'Fabric' }) as {
      id: string;
    };
    call('define_layer', {
      topologyId: id,
      layerId: 'under',
      kind: 'underlay',
    });
    call('define_layer', { topologyId: id, layerId: 'over', kind: 'overlay' });
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 150,
      y: 200,
      nodeId: 'a',
    });
    call('add_node', {
      topologyId: id,
      type: 'ec',
      x: 650,
      y: 200,
      nodeId: 'b',
    });
    call('add_link', {
      topologyId: id,
      type: 'line',
      from: 'a',
      to: 'b',
      linkId: 'wan',
      layer: 'under',
    });
    call('add_link', {
      topologyId: id,
      type: 'tunnel',
      from: 'a',
      to: 'b',
      linkId: 'tun',
      layer: 'over',
    });

    // Layers + tags land on the document contract.
    const doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc.layers?.map((l) => l.id)).toEqual(['under', 'over']);
    expect(doc.pages[0]!.links.find((l) => l.id === 'tun')?.layer).toBe('over');

    // A tagged document still validates clean…
    expect(call('validate_topology', { topologyId: id })).toMatchObject({
      valid: true,
    });
    // …an undeclared layer reference is flagged.
    call('add_node', {
      topologyId: id,
      type: 'host',
      x: 400,
      y: 400,
      nodeId: 'ghosted',
      layer: 'ghost',
    });
    const v = call('validate_topology', { topologyId: id }) as {
      problems: { message: string }[];
    };
    expect(v.problems.some((p) => /not declared/.test(p.message))).toBe(true);

    // render_svg can isolate a plane.
    const underOnly = call('render_svg', {
      topologyId: id,
      visibleLayers: ['under'],
    }) as string;
    expect(underOnly).toContain('data-tds-link="wan"');
    expect(underOnly).not.toContain('data-tds-link="tun"');

    // define_layer updates in place by id (no duplicate).
    call('define_layer', {
      topologyId: id,
      layerId: 'over',
      name: 'Overlay tunnels',
    });
    const doc2 = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc2.layers?.length).toBe(2);
    expect(doc2.layers?.[1]?.name).toBe('Overlay tunnels');
  });

  it('surfaces errors as thrown Errors (adapter turns these into isError)', () => {
    expect(() => call('get_topology', { topologyId: 'nope' })).toThrow(
      /unknown topology/,
    );
    const { id } = call('create_topology', {}) as { id: string };
    expect(() =>
      call('add_node', {
        topologyId: id,
        pageIndex: 9,
        type: 'ec',
        x: 0,
        y: 0,
      }),
    ).toThrow(/out of range/);
    expect(() =>
      call('define_node_type', { topologyId: id, spec: { size: 30 } }),
    ).toThrow(/typeName is required/);
  });

  it('omits share_topology unless a publish dep is provided', () => {
    expect(tools.some((t) => t.name === 'share_topology')).toBe(false);
    expect(tools.some((t) => t.name === 'unpublish_topology')).toBe(false);
  });

  it('validates tool arguments at runtime (parseToolArgs)', () => {
    const addNode = tools.find((t) => t.name === 'add_node')!;
    // Malformed input is rejected with a readable message — NaN can't slip in.
    expect(() =>
      parseToolArgs(addNode, { topologyId: 't', type: 'ec', x: 'abc', y: 0 }),
    ).toThrow(/invalid arguments for add_node — x:/);
    expect(() => parseToolArgs(addNode, { type: 'ec', x: 0, y: 0 })).toThrow(
      /topologyId/,
    );
    // Valid input passes through.
    const parsed = parseToolArgs(addNode, {
      topologyId: 't',
      type: 'ec',
      x: 1,
      y: 2,
    });
    expect(parsed.x).toBe(1);
    // An argument the tool does not take is refused by name, never dropped
    // (see args.test.ts).
    expect(() =>
      parseToolArgs(addNode, {
        topologyId: 't',
        type: 'ec',
        x: 1,
        y: 2,
        bogus: true,
      }),
    ).toThrow(/invalid arguments for add_node — unknown argument "bogus"/);
    // Enum-checked tools reject out-of-vocabulary values.
    const upsert = tools.find((t) => t.name === 'upsert_by_source')!;
    expect(() =>
      parseToolArgs(upsert, {
        topologyId: 't',
        kind: 'gizmo',
        source: { system: 's', kind: 'k', id: '1' },
      }),
    ).toThrow(/kind/);
  });

  it('rejects overlong free-text at the Zod boundary and normalizes controls', () => {
    const addNode = tools.find((t) => t.name === 'add_node')!;
    expect(() =>
      parseToolArgs(addNode, {
        topologyId: 't',
        type: 'ec',
        x: 0,
        y: 0,
        label: 'L'.repeat(TEXT_LIMITS.label + 1),
      }),
    ).toThrow(/label.*<=200|label.*at most|label.*exceeds/i);
    const addZone = tools.find((t) => t.name === 'add_zone')!;
    expect(() =>
      parseToolArgs(addZone, {
        topologyId: 't',
        nodes: ['n'],
        description: 'D'.repeat(TEXT_LIMITS.description + 1),
      }),
    ).toThrow(/description/);
    const setMeta = tools.find((t) => t.name === 'set_node_metadata')!;
    expect(() =>
      parseToolArgs(setMeta, {
        topologyId: 't',
        nodeId: 'n',
        meta: { serial: 'M'.repeat(TEXT_LIMITS.metaValue + 1) },
      }),
    ).toThrow(/serial|Too big|at most/i);
    const update = tools.find((t) => t.name === 'update_element')!;
    expect(() =>
      parseToolArgs(update, {
        topologyId: 't',
        elementId: 'n',
        set: { label: 'x'.repeat(TEXT_LIMITS.label + 1) },
      }),
    ).toThrow(/exceeds/);
    const parsed = parseToolArgs(addNode, {
      topologyId: 't',
      type: 'ec',
      x: 0,
      y: 0,
      label: '  Branch\u0000  A  ',
    });
    expect(parsed.label).toBe('Branch A');
  });

  it('accepts a long-form callout/text body via extra, capped at TEXT_LIMITS.body with newlines kept (#259)', () => {
    const { id } = call('create_topology', {}) as { id: string };
    const addNode = tools.find((t) => t.name === 'add_node')!;
    const long = 'b'.repeat(1500);
    const stored = addNode.handler(
      parseToolArgs(addNode, {
        topologyId: id,
        type: 'callout',
        x: 100,
        y: 100,
        nodeId: 'note',
        label: 'Note',
        extra: { body: long },
      }),
    ) as { body?: string };
    expect(stored.body).toBe(long);
    // One past the cap is rejected at the Zod boundary (same path as every
    // other DISPLAY_FIELD_LIMITS string that rides in `extra`).
    expect(() =>
      parseToolArgs(addNode, {
        topologyId: id,
        type: 'text',
        x: 0,
        y: 0,
        extra: { body: 'b'.repeat(TEXT_LIMITS.body + 1) },
      }),
    ).toThrow(/body.*exceeds 2000|exceeds 2000/);
    // Multiline normalisation: CRLF → LF, runs of blank lines collapse to
    // one, controls stripped, inline whitespace collapsed, newlines kept.
    const update = tools.find((t) => t.name === 'update_element')!;
    update.handler(
      parseToolArgs(update, {
        topologyId: id,
        elementId: 'note',
        set: { body: 'First line\r\nSecond  line\n\n\n\nThird\u0000 line' },
      }),
    );
    const node = store.page(id).nodes.find((n) => n.id === 'note') as {
      body?: string;
    };
    expect(node.body).toBe('First line\nSecond line\n\nThird line');
    expect(() =>
      parseToolArgs(update, {
        topologyId: id,
        elementId: 'note',
        set: { body: 'b'.repeat(TEXT_LIMITS.body + 1) },
      }),
    ).toThrow(/exceeds/);
  });

  it('omits the live-data tools unless a provider is wired in', () => {
    const liveNames = [
      'describe_data_source',
      'list_appliances',
      'list_tunnels',
      'get_overlay_policies',
      'list_flows',
      'get_flow_details',
      'build_flow_topology',
    ];
    for (const n of liveNames)
      expect(tools.some((t) => t.name === n)).toBe(false);
    const withProvider = createTools(store, {
      renderDocument: renderDocumentToSVG,
      provider: new MockProvider(),
    });
    for (const n of liveNames)
      expect(withProvider.some((t) => t.name === n)).toBe(true);
  });

  it('get_workspace_document returns the full document at its revision (issue #276)', async () => {
    const unavailable = async (): Promise<never> => {
      throw new Error('not called');
    };
    const document: TopologyDocument = {
      title: 'Shared campus',
      customNodes: [],
      layers: [{ id: 'underlay', name: 'Underlay', kind: 'underlay' }],
      legend: { show: true, position: 'br' },
      pages: [
        {
          id: 'p1',
          name: 'Frame 1',
          viewBox: '0 0 1050 700',
          nodes: [{ id: 'n1', type: 'router', label: 'R1', x: 100, y: 100 }],
          links: [],
          anchors: [],
          zones: [],
          flowPaths: [],
          policyMarkers: [],
        },
        {
          id: 'p2',
          name: 'Frame 2',
          viewBox: '0 0 1050 700',
          nodes: [],
          links: [],
          anchors: [],
          zones: [],
          flowPaths: [],
          policyMarkers: [],
        },
      ],
    };
    const asked: string[] = [];
    const workspace: NonNullable<ToolDeps['workspace']> = {
      createEmpty: unavailable,
      list: async () => [],
      manifest: unavailable,
      snapshot: async (id) => {
        asked.push(id);
        return { id, revision: 11, document: structuredClone(document) };
      },
      changes: unavailable,
      elements: unavailable,
      propose: unavailable,
      applyAgent: unavailable,
      createCheckpoint: unavailable,
      listCheckpoints: async () => [],
    };
    const withWorkspace = createTools(store, {
      renderDocument: renderDocumentToSVG,
      workspace,
    });
    const tool = withWorkspace.find(
      (t) => t.name === 'get_workspace_document',
    )!;
    expect(tool.description).toContain('get_workspace_manifest');
    expect(tool.description).toContain('summary:true');

    const full = (await tool.handler(
      parseToolArgs(tool, { workspaceId: 'w1' }),
    )) as { id: string; revision: number; document: TopologyDocument };
    expect(asked).toEqual(['w1']);
    expect(full.id).toBe('w1');
    expect(full.revision).toBe(11);
    // Document-level state round-trips — the fields get_workspace_elements
    // never returns.
    expect(full.document.title).toBe('Shared campus');
    expect(full.document.layers).toEqual(document.layers);
    expect(full.document.legend).toEqual(document.legend);
    expect(full.document.customNodes).toEqual(document.customNodes);
    expect(full.document.pages.map((p) => p.id)).toEqual(['p1', 'p2']);
    // The workspace snapshot is never loaded into the legacy store.
    expect(store.list()).toEqual([]);

    const summary = (await tool.handler(
      parseToolArgs(tool, { workspaceId: 'w1', summary: true }),
    )) as {
      revision: number;
      summary: { title: string; pages: { nodes: number }[]; layers: string[] };
      document?: unknown;
    };
    expect(summary.revision).toBe(11);
    expect(summary.document).toBeUndefined();
    expect(summary.summary.title).toBe('Shared campus');
    expect(summary.summary.pages.map((p) => p.nodes)).toEqual([1, 0]);
    expect(summary.summary.layers).toEqual(['underlay']);

    const page = (await tool.handler(
      parseToolArgs(tool, { workspaceId: 'w1', pageIndex: 1 }),
    )) as {
      revision: number;
      pageIndex: number;
      pageCount: number;
      page: { id: string };
    };
    expect(page.revision).toBe(11);
    expect(page.pageIndex).toBe(1);
    expect(page.pageCount).toBe(2);
    expect(page.page.id).toBe('p2');

    await expect(
      tool.handler(parseToolArgs(tool, { workspaceId: 'w1', pageIndex: 5 })),
    ).rejects.toThrow(/page index 5 out of range/);
  });

  it('registers the bounded shared-workspace tools only when wired', async () => {
    const unavailable = async (): Promise<never> => {
      throw new Error('not called');
    };
    const workspace: NonNullable<ToolDeps['workspace']> = {
      createEmpty: unavailable,
      list: async () => [],
      manifest: unavailable,
      snapshot: unavailable,
      changes: unavailable,
      elements: unavailable,
      propose: unavailable,
      applyAgent: unavailable,
      createCheckpoint: unavailable,
      listCheckpoints: async () => [],
    };
    const withWorkspace = createTools(store, {
      renderDocument: renderDocumentToSVG,
      workspace,
    });
    const names = [
      'create_workspace',
      'list_workspaces',
      'get_workspace_manifest',
      'get_workspace_document',
      'describe_workspace_operations',
      'get_workspace_changes',
      'get_workspace_elements',
      'propose_workspace_changes',
      'apply_workspace_changes',
      'create_checkpoint',
      'list_checkpoints',
    ];
    for (const name of names)
      expect(withWorkspace.some((tool) => tool.name === name)).toBe(true);
    for (const name of names)
      expect(tools.some((tool) => tool.name === name)).toBe(false);

    const readme = readFileSync(
      fileURLToPath(new URL('./README.md', import.meta.url)),
      'utf8',
    );
    for (const name of names) expect(readme).toContain(`\`${name}\``);

    const propose = withWorkspace.find(
      (tool) => tool.name === 'propose_workspace_changes',
    )!;
    const parsed = parseToolArgs(propose, {
      workspaceId: 'w1',
      baseRevision: 1,
      operationId: 'op1',
      title: 'Compact operation',
      operations: [{ type: 'element.remove', pageId: 'p1', elementId: 'n1' }],
    });
    expect(parsed.operations).toHaveLength(1);
    expect(() =>
      parseToolArgs(propose, {
        workspaceId: 'w1',
        baseRevision: 1,
        operationId: 'op1',
        title: 'T'.repeat(TEXT_LIMITS.title + 1),
        operations: [{ type: 'element.remove', pageId: 'p1', elementId: 'n1' }],
      }),
    ).toThrow(/title/);
    const checkpoint = withWorkspace.find(
      (tool) => tool.name === 'create_checkpoint',
    )!;
    expect(() =>
      parseToolArgs(checkpoint, {
        workspaceId: 'w1',
        name: 'N'.repeat(TEXT_LIMITS.checkpointName + 1),
      }),
    ).toThrow(/name/);

    const describe = withWorkspace.find(
      (tool) => tool.name === 'describe_workspace_operations',
    )!;
    expect(describe.handler({})).toMatchObject({
      operationSchemaRevision: 2,
      limits: { maxOperations: 250 },
    });
    // Proposal 0006: the input vocabulary documents element.upsert.
    const described = describe.handler({}) as {
      operations: Record<string, string>;
      upsertExample: { type: string };
    };
    expect(described.operations['element.upsert']).toContain('source');
    expect(described.upsertExample.type).toBe('element.upsert');
    // Issue #269: the attributed conflict result and supersede are documented.
    const conflictDoc = (
      describe.handler({}) as { conflicts: Record<string, string> }
    ).conflicts;
    expect(conflictDoc.result).toContain(
      'conflicts: [{ target, revision, operationId, proposalId?, author?',
    );
    expect(conflictDoc.supersede).toContain('supersede:true');
    // …and both write tools accept the flag and forward it on the request.
    const requests: unknown[] = [];
    const recording = createTools(store, {
      renderDocument: renderDocumentToSVG,
      workspace: {
        ...workspace,
        propose: async (_id, request) => {
          requests.push(request);
          throw new Error('stop');
        },
        applyAgent: async (_id, request) => {
          requests.push(request);
          throw new Error('stop');
        },
      },
    });
    const removeOp = { type: 'element.remove', pageId: 'p1', elementId: 'n1' };
    for (const [name, extra] of [
      ['propose_workspace_changes', { title: 'Supersede' }],
      ['apply_workspace_changes', {}],
    ] as const) {
      const tool = recording.find((candidate) => candidate.name === name)!;
      for (const supersede of [true, undefined]) {
        await expect(
          Promise.resolve(
            tool.handler(
              parseToolArgs(tool, {
                workspaceId: 'w1',
                baseRevision: 1,
                operationId: 'op1',
                operations: [removeOp],
                ...extra,
                ...(supersede ? { supersede } : {}),
              }),
            ),
          ),
        ).rejects.toThrow('stop');
      }
    }
    expect(
      requests.map((r) => (r as { supersede?: boolean }).supersede),
    ).toEqual([true, undefined, true, undefined]);

    // get_workspace_elements forwards sourcedOnly to the service.
    let seen: unknown[] = [];
    const spyWorkspace: NonNullable<ToolDeps['workspace']> = {
      ...workspace,
      elements: async (...args: unknown[]) => {
        seen = args;
        return {
          workspaceId: 'w1',
          revision: 1,
          page: { id: 'p1', name: 'p1', viewBox: '0 0 1 1' },
          elements: [],
          nextCursor: null,
        };
      },
    };
    const withSpy = createTools(store, {
      renderDocument: renderDocumentToSVG,
      workspace: spyWorkspace,
    });
    const elementsTool = withSpy.find(
      (tool) => tool.name === 'get_workspace_elements',
    )!;
    elementsTool.handler(
      parseToolArgs(elementsTool, {
        workspaceId: 'w1',
        pageId: 'p1',
        sourcedOnly: true,
      }),
    );
    expect(seen[6]).toBe(true);
  });

  it('registers the read-only authoring-profile tools only when wired — and no confirm surface', () => {
    const unavailable = async (): Promise<never> => {
      throw new Error('not called');
    };
    const profile: NonNullable<ToolDeps['profile']> = {
      guidance: async () => ({
        profileRevision: 0,
        guidanceRevision: 1,
        rules: [],
        tokenEstimate: 0,
      }),
      list: async () => [],
      explain: unavailable,
    };
    const withProfile = createTools(store, {
      renderDocument: renderDocumentToSVG,
      profile,
    });
    const names = [
      'get_authoring_guidance',
      'list_authoring_preferences',
      'explain_authoring_preference',
    ];
    for (const name of names)
      expect(withProfile.some((tool) => tool.name === name)).toBe(true);
    for (const name of names)
      expect(tools.some((tool) => tool.name === name)).toBe(false);

    const readme = readFileSync(
      fileURLToPath(new URL('./README.md', import.meta.url)),
      'utf8',
    );
    for (const name of names) expect(readme).toContain(`\`${name}\``);

    // Authority boundary (proposal 0003 guardrail #5 / acceptance criterion
    // 7): wiring the profile dep must add ONLY the three read-only tools —
    // nothing named like a confirm/edit/forget surface can exist over MCP.
    const added = withProfile
      .map((tool) => tool.name)
      .filter((name) => !tools.some((tool) => tool.name === name));
    expect(added.sort()).toEqual([...names].sort());
    for (const name of added)
      expect(name).not.toMatch(/confirm|reject|pause|resume|forget|delete/);

    // Argument bounds: the budget escape hatch is capped at the 800 absolute
    // ceiling, so not even a malformed call can request an unbounded reply.
    const guidance = withProfile.find(
      (tool) => tool.name === 'get_authoring_guidance',
    )!;
    expect(() => parseToolArgs(guidance, { maxTokens: 100_000 })).toThrow(
      /maxTokens/,
    );
    const parsed = parseToolArgs(guidance, {
      archetype: 'multi-region-hub-spoke',
      lastProfileRevision: 3,
      lastGuidanceRevision: 1,
    });
    expect(parsed.archetype).toBe('multi-region-hub-spoke');

    const explain = withProfile.find(
      (tool) => tool.name === 'explain_authoring_preference',
    )!;
    expect(() => parseToolArgs(explain, {})).toThrow(/preferenceId/);
  });

  it('queries the fabric and authors a sourced topology end to end', async () => {
    const live = createTools(store, {
      renderDocument: renderDocumentToSVG,
      provider: new MockProvider(),
    });
    const callLive = (name: string, args: Record<string, unknown> = {}) =>
      live.find((t) => t.name === name)!.handler(args);

    const src = (await callLive('describe_data_source')) as {
      system: string;
    };
    expect(src.system).toBe('mock');

    const appliances = (await callLive('list_appliances')) as {
      id: string;
      role?: string;
    }[];
    expect(appliances.length).toBeGreaterThanOrEqual(3);

    const overlay = (await callLive('list_tunnels', {
      scope: 'overlay',
    })) as { id: string; overlay?: string }[];
    expect(overlay.every((t) => t.overlay)).toBe(true);

    const flows = (await callLive('list_flows', {
      application: 'voip',
    })) as { id: string; applianceId: string }[];
    expect(flows.length).toBeGreaterThan(0);

    const detail = (await callLive('get_flow_details', {
      applianceId: flows[0]!.applianceId,
      flowId: flows[0]!.id,
    })) as { flow: { overlay?: string } };
    expect(detail.flow.overlay).toBe('RealTime');

    // The loop closes: fabric records become sourced document elements.
    const { id } = callLive('create_topology', { title: 'Live fabric' }) as {
      id: string;
    };
    for (const a of appliances)
      callLive('upsert_by_source', {
        topologyId: id,
        kind: 'node',
        source: { system: src.system, kind: 'appliance', id: a.id },
        set: { type: 'ec', x: 100, y: 100, label: a.id },
      });
    const doc = callLive('get_topology', {
      topologyId: id,
    }) as TopologyDocument;
    expect(doc.pages[0]!.nodes).toHaveLength(appliances.length);
    expect(doc.pages[0]!.nodes[0]!.source?.system).toBe('mock');
  });

  it('share_topology publishes the stored doc and returns the link', async () => {
    let published: TopologyDocument | undefined;
    const withShare = createTools(store, {
      renderDocument: renderDocumentToSVG,
      publishTopology: async (doc) => {
        published = doc;
        return { id: 'abc123', url: 'https://example.com/v/abc123' };
      },
    });
    const share = withShare.find((t) => t.name === 'share_topology')!;
    expect(share.description).toMatch(/this link is public/i);
    expect(share.description).toMatch(/anyone with the URL/i);
    const { id } = call('create_topology', { title: 'Shared' }) as {
      id: string;
    };
    call('add_node', { topologyId: id, type: 'ec', x: 10, y: 10, nodeId: 'a' });

    const res = (await share.handler({ topologyId: id })) as {
      id: string;
      url: string;
    };
    expect(res.url).toBe('https://example.com/v/abc123');
    // It snapshots the live stored document (with the node just added).
    expect(published?.title).toBe('Shared');
    expect(published?.pages[0]!.nodes[0]!.id).toBe('a');
  });

  it('unpublish_topology revokes a share id through the unpublish dep', async () => {
    const revoked: string[] = [];
    const withShare = createTools(store, {
      renderDocument: renderDocumentToSVG,
      publishTopology: async () => ({
        id: 'abc123',
        url: 'https://example.com/v/abc123',
      }),
      unpublishTopology: async (shareId) => {
        revoked.push(shareId);
        return { revoked: true };
      },
    });
    const unpublish = withShare.find((t) => t.name === 'unpublish_topology')!;
    expect(unpublish.description).toMatch(/this link is public/i);
    expect(unpublish.description).toMatch(/only the publisher/i);
    const readme = readFileSync(
      fileURLToPath(new URL('./README.md', import.meta.url)),
      'utf8',
    );
    expect(readme).toContain('`unpublish_topology`');
    expect(readme).toMatch(/this link is public/i);
    const res = (await unpublish.handler({ shareId: 'abc123' })) as {
      revoked: true;
    };
    expect(res).toEqual({ revoked: true });
    expect(revoked).toEqual(['abc123']);
  });

  it('sets playback timing and exports a self-playing flipbook', () => {
    const { id } = call('create_topology', { title: 'Story' }) as {
      id: string;
    };
    call('add_node', { topologyId: id, type: 'ec', x: 200, y: 200 });
    call('set_page_properties', {
      topologyId: id,
      pageIndex: 0,
      name: 'Setup',
      duration: 800,
    });
    call('add_page', {
      topologyId: id,
      name: 'Steady',
      duration: 1500,
      transition: 'fade',
    });
    call('add_node', { topologyId: id, type: 'ec', x: 200, y: 200 });

    // Timing lands on the document contract.
    const doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc.pages[0]!.duration).toBe(800);
    expect(doc.pages[1]!).toMatchObject({
      duration: 1500,
      transition: 'fade',
    });

    const html = call('export_flipbook', { topologyId: id }) as string;
    expect(html.startsWith('<!doctype html>')).toBe(true);
    // Each frame carries only the definitions it uses (the unused part of the
    // engine's table is ~14 KB per page), and is still the animated build.
    expect(html).not.toContain('id="tds-glow-strong"');
    expect(html).toContain('id="tds-grid"');
    expect(html).toContain('data-name="Setup"');
    expect(html).toContain('"duration":1500');
    expect(html).toContain('"transition":"fade"');
  });

  it('rejects an SVG export over the 2 MiB cap', () => {
    const { id } = call('create_topology', {}) as { id: string };
    const oversized = createTools(store, {
      renderDocument: () => 'x'.repeat(2 * 1024 * 1024 + 1),
    });
    expect(() =>
      oversized
        .find((t) => t.name === 'render_svg')!
        .handler({
          topologyId: id,
        }),
    ).toThrow(/SVG export exceeds the 2 MiB limit/);
  });

  it('rejects a flipbook export over the 6 MiB cap', () => {
    const { id } = call('create_topology', {}) as { id: string };
    const oversized = createTools(store, {
      renderDocument: () => 'y'.repeat(6 * 1024 * 1024 + 1),
    });
    expect(() =>
      oversized
        .find((t) => t.name === 'export_flipbook')!
        .handler({
          topologyId: id,
        }),
    ).toThrow(/HTML export exceeds the 6 MiB limit/);
  });

  describe('render theme (#264)', () => {
    function themed(): string {
      const { id } = call('create_topology', {}) as { id: string };
      call('add_node', {
        topologyId: id,
        type: 'ec',
        x: 200,
        y: 200,
        nodeId: 'a',
      });
      call('add_node', {
        topologyId: id,
        type: 'cloud',
        x: 600,
        y: 200,
        nodeId: 'b',
      });
      call('add_link', {
        topologyId: id,
        from: 'a',
        to: 'b',
        type: 'tunnel',
        label: 'ipsec',
      });
      call('add_page', { topologyId: id, name: 'Frame 2' });
      return id;
    }

    it('render_svg: theme "light" differs from the default and is light', () => {
      const id = themed();
      const dark = call('render_svg', { topologyId: id }) as string;
      const explicitDark = call('render_svg', {
        topologyId: id,
        theme: 'dark',
      }) as string;
      const light = call('render_svg', {
        topologyId: id,
        theme: 'light',
      }) as string;
      expect(explicitDark).toBe(dark);
      expect(light).not.toBe(dark);
      expect(dark).toContain('fill="#0e1613"');
      expect(light).toContain('fill="#ffffff"');
      expect(light).not.toContain('#e6e8e9'); // no light-on-light label text
      expect(light).toContain('ipsec'); // content intact
    });

    it('export_flipbook: theme "light" themes every frame and the chrome', () => {
      const id = themed();
      const dark = call('export_flipbook', { topologyId: id }) as string;
      const light = call('export_flipbook', {
        topologyId: id,
        theme: 'light',
      }) as string;
      expect(light).not.toBe(dark);
      expect(
        light.match(
          /<rect x="0" y="0" width="\d+" height="\d+" fill="#ffffff"\/>/g,
        )?.length,
      ).toBe(2); // both frames
      expect(light).toContain('background: #f0f1f3'); // player chrome
      expect(light).not.toContain('#e6e8e9');
      expect(dark).not.toContain('#f0f1f3');
    });

    it('rejects an unknown theme on both tools', () => {
      const id = themed();
      for (const name of ['render_svg', 'export_flipbook']) {
        const tool = tools.find((t) => t.name === name)!;
        expect(() =>
          parseToolArgs(tool, { topologyId: id, theme: 'sepia' }),
        ).toThrow(/theme/);
        expect(() => parseToolArgs(tool, { topologyId: id })).not.toThrow();
      }
    });
  });

  it('add_page targets the new page by default; pageIndex overrides', () => {
    const { id } = call('create_topology', {}) as { id: string };
    call('add_page', { topologyId: id, name: 'Frame 2' });
    // default → last page (index 1)
    call('add_node', {
      topologyId: id,
      type: 'host',
      x: 0,
      y: 0,
      nodeId: 'n2',
    });
    // explicit → first page
    call('add_node', {
      topologyId: id,
      pageIndex: 0,
      type: 'host',
      x: 0,
      y: 0,
      nodeId: 'n1',
    });
    const doc = call('get_topology', { topologyId: id }) as TopologyDocument;
    expect(doc.pages[1]!.nodes.map((n) => n.id)).toEqual(['n2']);
    expect(doc.pages[0]!.nodes.map((n) => n.id)).toEqual(['n1']);
  });
});

/**
 * Parity guard: every page field a shared-workspace `page.patch` can write
 * (the GUI's page inspector writes the same set) is settable through the
 * direct `set_page_properties` tool, and every document field has a direct
 * tool — so the stdio / private-draft MCP surface cannot silently fall
 * behind the GUI again.
 */
describe('MCP ⇄ document-contract parity', () => {
  const tools = createTools(new TopologyStore(), {
    renderDocument: renderDocumentToSVG,
    catalog: nodeCatalogLoader(),
  });
  const tool = (n: string) => tools.find((t) => t.name === n)!;

  it('set_page_properties covers every page field', () => {
    const shape = Object.keys(tool('set_page_properties').inputShape);
    expect(PAGE_FIELDS.filter((f) => !shape.includes(f))).toEqual([]);
  });

  it('every document field has a direct tool (stencils are a GUI palette convenience)', () => {
    const DIRECT: Record<string, string> = {
      title: 'set_document_title',
      customNodes: 'define_node_type',
      layers: 'define_layer',
      legend: 'set_legend',
      palette: 'set_palette',
      linkStyles: 'define_link_style',
      sheet: 'set_sheet',
      tiers: 'define_tier',
      bundles: 'define_bundle',
      catalogVersion: 'bind_hardware',
    };
    const KNOWN_GAPS = ['stencils'];
    for (const f of DOCUMENT_FIELDS) {
      if (KNOWN_GAPS.includes(f)) continue;
      expect(
        DIRECT[f],
        `document field ${f} has no direct MCP tool`,
      ).toBeDefined();
      expect(
        tools.some((t) => t.name === DIRECT[f]),
        DIRECT[f],
      ).toBe(true);
    }
  });

  it('sets and clears caption + emphasis, rejecting unknown ids', () => {
    const store = new TopologyStore();
    const t = createTools(store, { renderDocument: renderDocumentToSVG });
    const call = (n: string, a: Record<string, unknown>) =>
      t
        .find((x) => x.name === n)!
        .handler(parseToolArgs(t.find((x) => x.name === n)!, a));
    const { id } = call('create_from_template', { template: 'three-tier' }) as {
      id: string;
    };
    const page = store.get(id).pages[0]!;
    const nodeId = page.nodes[0]!.id;
    call('set_page_properties', {
      topologyId: id,
      pageIndex: 0,
      caption: 'Steady state',
      emphasis: [nodeId, nodeId],
    });
    expect(store.get(id).pages[0]).toMatchObject({
      caption: 'Steady state',
      emphasis: [nodeId],
    });
    expect(() =>
      call('set_page_properties', {
        topologyId: id,
        pageIndex: 0,
        emphasis: ['nope'],
      }),
    ).toThrow(/not nodes or links/);
    call('set_page_properties', {
      topologyId: id,
      pageIndex: 0,
      caption: '',
      emphasis: [],
    });
    const p = store.get(id).pages[0]!;
    expect(p.caption).toBeUndefined();
    expect(p.emphasis).toBeUndefined();
  });
});
