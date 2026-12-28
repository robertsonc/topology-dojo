/**
 * What is on a hidden layer is not there for the pointer, the selection or
 * the eye: no handles left standing, nothing to click, and a jump to it says
 * which layer hides it instead of selecting a blank spot.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { LayerDef } from '../api/layers.js';
import type { Page } from '../pages/model.js';
import {
  blankPage,
  harness,
  installEditorGlobals,
  type Harness,
} from './test-harness.js';

beforeAll(installEditorGlobals);

function scene(): Page {
  const page = blankPage();
  page.nodes.push(
    { id: 'a', type: 'router', x: 200, y: 200, label: 'A' },
    { id: 'b', type: 'router', x: 500, y: 200, label: 'B', layer: 'ov' },
    { id: 'c', type: 'server', x: 800, y: 500, label: 'C' },
  );
  page.links.push(
    { id: 'ab', type: 'line', from: 'a', to: 'b' },
    { id: 'ac', type: 'line', from: 'a', to: 'c' },
  );
  page.zones.push({ id: 'z', label: 'Z', nodes: ['c'], layer: 'ov' });
  return page;
}

function layered(page = scene()): { h: Harness; hide: () => void } {
  const layer: LayerDef = { id: 'ov', name: 'Overlay' };
  const h = harness(page);
  h.editor.setRenderOpts(() => ({ layers: [layer] }));
  return {
    h,
    hide: () => {
      layer.defaultVisible = false;
      h.editor.rerender();
    },
  };
}

describe('hiding a layer', () => {
  it('lets go of the selected node on it, its handles too', () => {
    const { h, hide } = layered();
    h.click(500, 200);
    expect(h.editor.selectedNodeIds()).toEqual(['b']);
    hide();
    expect(h.editor.selectionCount()).toBe(0);
    h.click(500, 200);
    expect(h.editor.selectionCount()).toBe(0);
  });

  it('shows no dots or arrows where a node on it was', () => {
    const { h, hide } = layered();
    const hover = (x: number): string => {
      h.move(x, 200, { buttons: 0 });
      return h.overlay.innerHTML;
    };
    hide();
    const bare = hover(900);
    // From its centre outwards, past its dots and its arrows.
    for (let x = 500; x <= 600; x += 4) expect(hover(x), `${x}`).toBe(bare);
    expect(hover(200)).not.toBe(bare);
  });

  it('keeps the rest of a selection', () => {
    const { h, hide } = layered();
    h.editor.selectAll();
    hide();
    expect(h.editor.selectedNodeIds()).toEqual(['a', 'c']);
    expect(h.editor.selectedLinkIds()).toEqual(['ac']);
  });

  it('lets go of a zone on it, and of a link to a node on it', () => {
    const { h, hide } = layered();
    h.editor.selectZone('z');
    hide();
    expect(h.editor.getSelectedZone()).toBeNull();

    const other = layered();
    other.h.editor.selectElement('link', 'ab');
    other.hide();
    expect(other.h.editor.selectionCount()).toBe(0);
  });

  it('moving a selected node to a hidden layer lets go of it as well', () => {
    const { h, hide } = layered();
    hide();
    h.click(200, 200);
    expect(h.editor.selectedNodeIds()).toEqual(['a']);
    h.editor.updateNode({ layer: 'ov' });
    expect(h.editor.selectionCount()).toBe(0);
    h.editor.undo();
    expect(h.editor.page.nodes[0]!.layer).toBeUndefined();
  });

  it('undo does not bring back a selection nobody can see', () => {
    const { h, hide } = layered();
    h.click(500, 200);
    h.editor.updateNode({ label: 'B2' });
    hide();
    h.editor.undo();
    expect(h.editor.selectionCount()).toBe(0);
  });
});

describe('an anchor', () => {
  const ANCHOR = { x: 300, y: 500 };
  const scenes = (flowLayer?: string): { h: Harness; hide: () => void } => {
    const page = scene();
    page.anchors.push({ id: 'an', ...ANCHOR });
    page.links.push({ id: 'l', type: 'line', from: 'b', to: 'an' });
    page.flowPaths.push({
      id: 'f',
      waypoints: ['a', 'an'],
      ...(flowLayer ? { layer: flowLayer } : {}),
    });
    return layered(page);
  };

  it('stays in reach while a flow that shows passes through it', () => {
    const { h, hide } = scenes();
    hide();
    h.click(ANCHOR.x, ANCHOR.y);
    expect(h.editor.selectionCount()).toBe(1);
  });

  it('goes when its links and its flows are all hidden', () => {
    const { h, hide } = scenes('ov');
    hide();
    h.click(ANCHOR.x, ANCHOR.y);
    expect(h.editor.selectionCount()).toBe(0);
  });
});

describe('a zone with a member on a hidden layer', () => {
  it('is framed round the members that show, and marks no hidden node', () => {
    const page = scene();
    page.zones = [{ id: 'z', label: 'Z', nodes: ['a', 'b'] }];
    // Stands in the middle of the zone without belonging to it.
    page.nodes.push({
      ...{ id: 's', type: 'router', x: 210, y: 210 },
      layer: 'ov',
    });
    const { h, hide } = layered(page);
    h.editor.selectZone('z');
    const width = (): number =>
      Number(
        /data-zone-sel=""[^>]* width="([\d.]+)"/.exec(h.overlay.innerHTML)![1],
      );
    const both = width();
    expect(both).toBeGreaterThan(300);
    expect(h.overlay.innerHTML).toContain('data-zone-stray="s"');
    hide();
    expect(width()).toBeLessThan(200);
    expect(h.overlay.innerHTML).not.toContain('data-zone-stray');
    expect(h.overlay.innerHTML).not.toContain('data-zone-member="b"');
  });
});

describe('a jump to something hidden', () => {
  it('names the layer and selects nothing', () => {
    const { h, hide } = layered();
    const told: string[] = [];
    h.editor.onHiddenTarget = (id, layer) => told.push(`${id}@${layer}`);
    hide();
    h.click(200, 200);
    h.editor.focusNode('b');
    h.editor.focusZone('z');
    // The link is on no layer; the node at its end is what hides it.
    h.editor.focusLink('ab');
    expect(told).toEqual(['b@ov', 'z@ov', 'ab@ov']);
    expect(h.editor.selectionCount()).toBe(0);
    h.editor.focusNode('c');
    expect(h.editor.selectedNodeIds()).toEqual(['c']);
    expect(told).toHaveLength(3);
  });
});
