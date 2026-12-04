// Self-test for agent-guard.mjs. Run: node --test scripts/agent-guard.selftest.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), 'agent-guard.mjs');
const root = mkdtempSync(join(tmpdir(), 'agent-guard-'));
for (const d of ['tests/unit', 'docs', 'config', 'src/domain'])
  mkdirSync(join(root, d), { recursive: true });
writeFileSync(join(root, 'src/domain/score.ts'), 'export {};\n');
writeFileSync(join(root, 'private-notes.md'), 'x\n');
symlinkSync(join(root, 'src'), join(root, 'tests/link-to-src'));
process.on('exit', () => rmSync(root, { recursive: true, force: true }));

function decide(tool_name, tool_input, raw) {
  const r = spawnSync(process.execPath, [script], {
    input: raw ?? JSON.stringify({ tool_name, tool_input, cwd: root }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.includes('"permissionDecision":"deny"')
    ? 'deny'
    : r.stdout === ''
      ? 'allow'
      : `unexpected: ${r.stdout}`;
}

/** @type {Array<[expected: string, tool: string, input: Record<string, unknown>]>} */
const cases = [
  ['allow', 'Read', { file_path: join(root, 'docs/engineering-spec.md') }],
  ['allow', 'Read', { file_path: 'tests/unit/a.test.ts' }],
  ['allow', 'Read', { file_path: join(root, 'CLAUDE.md') }],
  ['deny', 'Read', { file_path: join(root, 'src/domain/score.ts') }],
  ['deny', 'Read', { file_path: join(root, 'tests/../src/domain/score.ts') }],
  ['deny', 'Read', { file_path: join(root, 'tests/link-to-src/domain/score.ts') }],
  ['deny', 'Read', { file_path: join(root, 'private-notes.md') }],
  ['deny', 'Read', { file_path: '/etc/hosts' }],
  ['deny', 'Read', {}],
  ['allow', 'Grep', { pattern: 'expect', path: join(root, 'tests') }],
  ['deny', 'Grep', { pattern: 'score' }],
  ['deny', 'Grep', { pattern: 'score', path: root }],
  ['deny', 'Grep', { pattern: 'score', path: join(root, 'src') }],
  ['deny', 'Grep', { pattern: 'score', path: join(root, 'tests'), glob: '../src/**' }],
  ['allow', 'Glob', { pattern: '**/*.test.ts', path: join(root, 'tests') }],
  ['deny', 'Glob', { pattern: 'src/**/*.ts' }],
  ['deny', 'Glob', { pattern: '../src/**', path: join(root, 'tests') }],
  ['allow', 'Write', { file_path: join(root, 'tests/unit/new.test.ts'), content: '' }],
  ['allow', 'Edit', { file_path: join(root, 'tests/fixtures/deep/new.json') }],
  ['deny', 'Write', { file_path: join(root, 'src/domain/score.ts'), content: '' }],
  ['deny', 'Write', { file_path: join(root, 'docs/status.json'), content: '' }],
  ['deny', 'Edit', { file_path: join(root, 'vite.config.ts') }],
  ['deny', 'Write', { file_path: join(root, 'tests/link-to-src/domain/x.ts'), content: '' }],
  ['allow', 'Bash', { command: 'vp test run tests/unit/a.test.ts' }],
  ['allow', 'Bash', { command: 'vp test run' }],
  ['allow', 'Bash', { command: 'vp run check:types' }],
  ['deny', 'Bash', { command: 'cat src/domain/score.ts' }],
  ['deny', 'Bash', { command: 'vp test run tests/a.test.ts; cat src/domain/score.ts' }],
  ['deny', 'Bash', { command: 'vp test run tests/../src' }],
  ['deny', 'Bash', { command: 'vp test run $(cat src/domain/score.ts)' }],
  ['deny', 'Bash', { command: 'git commit -m x' }],
  ['deny', 'WebFetch', { url: 'https://host.invalid/' }],
];

for (const [expected, tool, input] of cases) {
  test(`${expected}: ${tool} ${JSON.stringify(input).replaceAll(root, '<root>').slice(0, 70)}`, () => {
    assert.equal(decide(tool, input), expected);
  });
}

test('deny: input that is not JSON', () => {
  assert.equal(decide(null, null, 'not json'), 'deny');
});
