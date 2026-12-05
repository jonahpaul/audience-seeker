import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const vp = process.platform === 'win32' ? 'vp.cmd' : 'vp';
// No NODE_TEST_* variables: a `node --test` step that inherits NODE_TEST_CONTEXT
// reports to a parent test runner and exits 0 even when its tests fail.
const inherited = Object.entries(process.env).filter(([key]) => !key.startsWith('NODE_TEST'));
const env = {
  ...Object.fromEntries(inherited),
  TZ: 'UTC',
  CI: 'true',
  PBT_SEED: '424242',
  PBT_RUNS: '100',
};
const node = process.execPath;
const steps = [
  ['sh', 'scripts/secret-scan.sh', 'all'],
  [node, '--test', 'scripts/secret-scan.selftest.mjs'],
  [node, '--test', 'scripts/agent-guard.selftest.mjs'],
  [node, '--test', 'scripts/collect-publish.selftest.mjs'],
  [vp, 'check'],
  [vp, 'run', 'check:types'],
  [vp, 'test', 'run'],
];
const started = performance.now();
for (const [cmd, ...args] of steps) {
  const start = performance.now();
  const label = `${cmd === vp ? 'vp' : cmd === node ? 'node' : cmd} ${args.join(' ')}`;
  console.log(`VERIFY ${label}`);
  const result = spawnSync(cmd, args, {
    cwd: root,
    env,
    stdio: 'inherit',
    timeout: 120_000,
    // On Windows, .cmd files require shell execution; args here are fixed constants.
    shell: cmd === vp && process.platform === 'win32',
  });
  const elapsedMs = Math.round(performance.now() - start);
  const status = result.status ?? 1;
  console.log(JSON.stringify({ step: label, elapsedMs, status }));
  if (result.error || result.signal || status !== 0) {
    console.error(result.error?.message ?? result.signal ?? `Exit ${status}`);
    process.exit(status || 1);
  }
}
console.log(
  JSON.stringify({
    gate: 'verify',
    status: 'passed',
    elapsedMs: Math.round(performance.now() - started),
  }),
);
