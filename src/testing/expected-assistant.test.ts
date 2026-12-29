/** `scripts/expected-assistant.mjs`: what a deploy tells its smoke to expect
 * must be what the Worker does with the same flags. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseWranglerJsonc } from '../../scripts/check-wrangler-env.mjs';
import { expectedAssistant } from '../../scripts/expected-assistant.mjs';
import { buildWorkerBundle, type WorkerBundle } from './worker-harness.js';

const FLAGS = [undefined, 'true', 'false', 'TRUE'];

describe('expectedAssistant', () => {
  let bundle: WorkerBundle;
  let assistantEnabled: (env: Record<string, string>) => boolean;

  beforeAll(async () => {
    bundle = await buildWorkerBundle(
      `export { assistantEnabled } from './worker/env.ts';`,
    );
    ({ assistantEnabled } = await import(
      /* @vite-ignore */ pathToFileURL(bundle.path).href
    ));
  });
  afterAll(() => bundle?.dispose());

  it('agrees with the Worker for every setting, from the config or an override', () => {
    for (const agent of FLAGS)
      for (const workspace of FLAGS) {
        const vars: Record<string, string> = {
          ...(agent === undefined ? {} : { IN_UI_AGENT_ENABLED: agent }),
          ...(workspace === undefined ? {} : { WORKSPACE_ENABLED: workspace }),
        };
        const worker = assistantEnabled(vars) ? 'on' : 'off';
        const overrides = Object.entries(vars)
          .map(([key, value]) => `${key}:${value}`)
          .join(' ');
        expect(expectedAssistant({ vars }), overrides).toBe(worker);
        expect(
          expectedAssistant({ env: { staging: {} } }, 'staging', overrides),
          overrides,
        ).toBe(worker);
      }
  });

  it('lets an override win over the config, for the named environment only', () => {
    const config = {
      vars: { IN_UI_AGENT_ENABLED: 'false' },
      env: { staging: { vars: { IN_UI_AGENT_ENABLED: 'true' } } },
    };
    expect(expectedAssistant(config)).toBe('off');
    expect(expectedAssistant(config, 'staging')).toBe('on');
    const off = 'PROFILES_ENABLED:true IN_UI_AGENT_ENABLED:false';
    expect(expectedAssistant(config, 'staging', off)).toBe('off');
    expect(() => expectedAssistant(config, 'preview')).toThrow('preview');
  });

  it('reads the real wrangler.jsonc', () => {
    const config = parseWranglerJsonc(
      readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8'),
    );
    expect(['on', 'off']).toContain(expectedAssistant(config));
    expect(
      expectedAssistant(config, 'staging', 'WORKSPACE_ENABLED:false'),
    ).toBe('off');
  });
});
