/**
 * The IP address field of the Data section. The address is stored as plain
 * node metadata, under the key a document already uses for it or else `ip`.
 */
import { isBuiltinNodeType } from '../../api/builtins.js';

/** Built-in types that annotate a diagram rather than stand for a device. */
const NOT_DEVICES = new Set(['text', 'image', 'callout', 'overlayCloud']);

/** Whether a node of this type can be expected to have an address. */
export function isDeviceType(type: string): boolean {
  if (type.startsWith('shape:')) return false;
  return !isBuiltinNodeType(type) || !NOT_DEVICES.has(type);
}

/** The metadata key holding the address: "ip", "IP", "ip_address", … */
export function ipMetaKey(meta: Record<string, unknown> | undefined): string {
  return (
    Object.keys(meta ?? {}).find((k) => /^ip([ _-]?addr(ess)?)?$/i.test(k)) ??
    'ip'
  );
}
