import { describe, expect, it } from 'vitest';
import { ipMetaKey, isDeviceType } from './ip-field.js';

describe('the IP address field', () => {
  it('writes the key a node already uses, else "ip"', () => {
    expect(ipMetaKey(undefined)).toBe('ip');
    expect(ipMetaKey({ serial: 'X', ship: 'y' })).toBe('ip');
    for (const k of ['ip', 'IP', 'ipAddress', 'ip_address', 'IP address'])
      expect(ipMetaKey({ serial: 'X', [k]: '10.0.0.1' })).toBe(k);
  });

  it('is offered on devices, not on annotations', () => {
    for (const t of ['router', 'ec', 'cloud', 'l3switch', 'my-custom-type'])
      expect(isDeviceType(t)).toBe(true);
    for (const t of ['text', 'callout', 'image', 'overlayCloud', 'shape:star'])
      expect(isDeviceType(t)).toBe(false);
  });
});
