// Only env.staging uses this entry point. The normal Worker and all its
// Durable Object bindings stay intact, with QA lifecycle RPCs on staging.
import app from './index.js';
import type { WorkerEnv } from './env.js';
import { handleQa } from './staging-qa.js';

export * from './index.js';
export { QaRegistry as TopologyRegistry } from './staging-qa.js';

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext) {
    return (await handleQa(request, env)) ?? app.fetch(request, env, ctx);
  },
};
