/**
 * The built-in visual vocabulary — the node and link types the vendored engine
 * draws out of the box. This is the shared SASE diagram language; custom types
 * (Node Designer) extend it. Kept DOM-free so validation/builder can run
 * anywhere (browser, Node, an MCP server).
 */

export const BUILTIN_NODE_TYPES = [
  'ec',
  'switch',
  'switchEnterprise',
  'cloud',
  'host',
  'connector',
  'apps',
  'saas',
  'server',
  'router',
  'firewall',
  'database',
  'idcard',
  'ap',
  'overlayCloud',
  'text',
  'image',
  'callout',
  'shape:arrow',
  'shape:square',
  'shape:rectangle',
  'shape:triangle',
  'shape:circle',
  'shape:ellipse',
  'shape:diamond',
  'shape:pentagon',
  'shape:hexagon',
  'shape:star',
  'shape:cross',
] as const;

export const LINK_TYPES = [
  'line',
  'tunnel',
  'wireguard',
  'flow',
  'packet',
  'blocked',
  'wifi',
  'poe',
  'optical',
] as const;

/** Built-in types whose name is an acronym, as people write them. */
const ACRONYM_LABELS: Readonly<Record<string, string>> = {
  ec: 'EC',
  ap: 'AP',
  saas: 'SaaS',
  idcard: 'ID Card',
};

/** A built-in type's name as shown to people: "Overlay Cloud", "SaaS". */
export function builtinNodeLabel(type: string): string {
  return (
    ACRONYM_LABELS[type] ??
    type
      .replace(/^shape:/, '')
      .replace(/([A-Z])/g, ' $1')
      .replace(/^./, (c) => c.toUpperCase())
  );
}

export type BuiltinNodeType = (typeof BUILTIN_NODE_TYPES)[number];
export type LinkType = (typeof LINK_TYPES)[number];

const NODE_SET = new Set<string>(BUILTIN_NODE_TYPES);
const LINK_SET = new Set<string>(LINK_TYPES);

export function isBuiltinNodeType(t: string): boolean {
  return NODE_SET.has(t);
}
export function isLinkType(t: string): boolean {
  return LINK_SET.has(t);
}
