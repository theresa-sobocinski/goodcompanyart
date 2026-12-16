import { setTimeout as pause } from 'node:timers/promises';
import { validationEnvironment } from './validate-artelo.mjs';
const env = await validationEnvironment();
Object.assign(process.env, env);
const { db } = await import('../gallery.mjs');
const { runSandboxFulfillmentOnce } = await import('../sandbox-fulfillment.mjs');
const { sandboxArteloEnabled } = await import('../sandbox-policy.mjs');
if (!sandboxArteloEnabled(env) || !env.ARTELO_API_KEY) throw new Error('Explicit local sandbox Artelo mode and credentials required.');
console.log('Sandbox Artelo worker ready: signed test payments only; live fulfillment disabled.');
let running = true;
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { running = false; });
while (running) {
  try {
    const result = await runSandboxFulfillmentOnce({ client: db, env });
    if (!result.idle && !result.disabled) console.log(JSON.stringify(result));
  } catch { console.error('Sandbox worker unavailable; private details suppressed.'); }
  await pause(2000);
}