/** Type declarations for `expected-assistant.mjs`, kept in sync by hand (the
 * same pattern as `check-wrangler-env.d.mts`). */
import type { WranglerConfig } from './check-wrangler-env.mjs';

export function expectedAssistant(
  config: WranglerConfig,
  wranglerEnv?: string,
  extraVars?: string,
): 'on' | 'off';
