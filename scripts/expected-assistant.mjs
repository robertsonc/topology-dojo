/**
 * Whether the in-app assistant should be on once this commit is deployed:
 * prints "on" or "off" for the smoke's `--expect-assistant`.
 *
 * Reads the flags of the wrangler environment WRANGLER_ENV (empty: production)
 * from wrangler.jsonc, then the deploy's own overrides from EXTRA_VARS
 * (space-separated KEY:VALUE), as `wrangler deploy --var` applies them. The rule
 * is `assistantEnabled` in worker/env.ts; the test holds the two together.
 */
/* global console, process, URL */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWranglerJsonc } from './check-wrangler-env.mjs';

export function expectedAssistant(config, wranglerEnv = '', extraVars = '') {
  const section = wranglerEnv ? config.env?.[wranglerEnv] : config;
  if (!section) throw new Error(`wrangler.jsonc has no env "${wranglerEnv}"`);
  const vars = { ...section.vars };
  for (const token of extraVars.split(/\s+/).filter(Boolean)) {
    const colon = token.indexOf(':');
    vars[token.slice(0, colon)] = token.slice(colon + 1);
  }
  return vars.IN_UI_AGENT_ENABLED === 'true' &&
    vars.WORKSPACE_ENABLED !== 'false'
    ? 'on'
    : 'off';
}

const isMain =
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const file = new URL('../wrangler.jsonc', import.meta.url);
  console.log(
    expectedAssistant(
      parseWranglerJsonc(readFileSync(file, 'utf8')),
      process.env.WRANGLER_ENV,
      process.env.EXTRA_VARS,
    ),
  );
}
