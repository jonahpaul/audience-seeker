// Self-test for agent-guard.mjs. Run: node --test scripts/agent-guard.selftest.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), 'agent-guard.mjs');
// Git variables from an outer process (a hook sets GIT_INDEX_FILE, for one)
// must not reach the throwaway repository below.
const outer = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')),
);
const gitEnv = { ...outer, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

// Every temporary folder is registered when it is made and removed on exit.
const temps = [];
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

// A throwaway project: a git repository in which tests/unit/tracked.tmp is
// tracked, tests/unit/renamed.tmp is tracked under the name Renamed.tmp (a
// rename that changed only the case), and every other file is not tracked.
const root = tempDir('agent-guard-');
for (const d of ['tests/unit', 'docs', 'config', 'src/domain', 'unit'])
  mkdirSync(join(root, d), { recursive: true });
for (const f of [
  'src/domain/score.ts',
  'private-notes.md',
  'scratch.tmp',
  'tests/unit/scratch.tmp',
  'tests/unit/second.tmp',
  'tests/unit/tracked.tmp',
  'tests/unit/Renamed.tmp',
  'unit/scratch.tmp', // what tests/link-to-src/../unit/scratch.tmp opens
])
  writeFileSync(join(root, f), 'x\n');
symlinkSync(join(root, 'src'), join(root, 'tests/link-to-src'));
symlinkSync(join(root, 'private-notes.md'), join(root, 'tests/unit/link-to-notes.tmp'));
symlinkSync(join(root, 'tests/unit/scratch.tmp'), join(root, 'tests/unit/link-to-scratch.tmp'));
for (const args of [
  ['init', '-q'],
  ['add', 'tests/unit/tracked.tmp', 'tests/unit/Renamed.tmp'],
])
  execFileSync('git', args, { cwd: root, env: gitEnv, stdio: 'pipe' });
renameSync(join(root, 'tests/unit/Renamed.tmp'), join(root, 'tests/unit/renamed.tmp'));

// A second project with the same untracked file but no git repository.
const noRepo = tempDir('agent-guard-norepo-');
mkdirSync(join(noRepo, 'tests/unit'), { recursive: true });
writeFileSync(join(noRepo, 'tests/unit/scratch.tmp'), 'x\n');
// Another spelling of the project folder.
const rootLink = join(noRepo, 'link-to-root');
symlinkSync(root, rootLink);

// Asynchronous, so that the cases below can run side by side and the
// self-test stays fast inside the gate.
async function hook(raw, { dir = root, env = {} } = {}) {
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir, ...env },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  child.stdin.end(raw);
  const [status] = await once(child, 'close');
  return { status, stdout, stderr };
}

// A decision taken on purpose: exit 0, and a deny on stdout or nothing.
async function decide(tool_name, tool_input, raw, { dir = root, cwd = dir, env = {} } = {}) {
  const input = raw ?? JSON.stringify({ tool_name, tool_input, cwd });
  const { status, stdout, stderr } = await hook(input, { dir, env });
  assert.equal(status, 0, stderr);
  return stdout.includes('"permissionDecision":"deny"')
    ? 'deny'
    : stdout === ''
      ? 'allow'
      : `unexpected: ${stdout}`;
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
  ['deny', 'Bash', {}],
  ['allow', 'Bash', { command: 'vp check\n' }],
  ['allow', 'Bash', { command: '  vp test run tests/unit/a.test.ts  ' }],
  ['deny', 'Bash', { command: 'vp check\r' }],
  ['deny', 'Bash', { command: 'vp test run tests/unit/a.test.ts\u00a0' }],
  ['deny', 'Bash', { command: 'vp run check:types\v' }],
  ['deny', 'Bash', { command: '\u2028vp check' }],
  ['deny', 'Bash', { command: 'vp check\n\n' }],
  ['deny', 'WebFetch', { url: 'https://host.invalid/' }],
];

// rm: plain paths to untracked regular files under tests/, optionally after -f.
const rmAllow = [
  'rm tests/unit/scratch.tmp',
  'rm -f tests/unit/scratch.tmp',
  'rm tests/unit/scratch.tmp tests/unit/second.tmp',
  'rm -f tests/unit/scratch.tmp tests/unit/second.tmp',
  `rm ${join(root, 'tests/unit/scratch.tmp')}`,
  '  rm tests/unit/scratch.tmp\n',
  '\nrm tests/unit/scratch.tmp \n ',
  `rm${' tests/unit/scratch.tmp'.repeat(20)}`, // the most paths at a time
];
const rmDeny = [
  // a path that fails one check
  'rm tests/unit/tracked.tmp', // tracked by git
  'rm tests/unit/renamed.tmp', // tracked under another case
  'rm tests/unit/Renamed.tmp',
  `rm${' tests/unit/scratch.tmp'.repeat(21)}`, // too many paths
  'rm tests/unit/scratch.tmp tests/unit/tracked.tmp', // one of two tracked
  'rm -f tests/unit/tracked.tmp',
  'rm scratch.tmp', // outside tests/
  `rm ${join(root, 'scratch.tmp')}`,
  'rm src/domain/score.ts',
  'rm tests/../scratch.tmp',
  'rm tests/unit/../../scratch.tmp',
  // lexically tests/unit/scratch.tmp; the kernel follows the link first
  'rm tests/link-to-src/../unit/scratch.tmp',
  'rm tests/link-to-src/domain/score.ts', // a symlinked folder leads out
  'rm tests/unit/scratch.tmp tests/link-to-src/domain/score.ts',
  'rm tests/unit/link-to-notes.tmp', // a symlink to a file outside tests/
  'rm tests/unit/link-to-scratch.tmp', // a symlink, even to a file inside
  'rm tests/link-to-src', // a symlink to a folder
  'rm tests/unit', // a folder
  'rm tests',
  'rm tests/unit/missing.tmp', // does not exist
  'rm -f tests/unit/missing.tmp',
  'rm tests/unit/TRACKED.tmp', // another case of a tracked name (one file on macOS)
  'rm TESTS/unit/scratch.tmp',
  'rm tests/unit/scratch.tmp/',
  // flags and missing paths
  'rm',
  'rm -f',
  'rm -r tests/unit/scratch.tmp',
  'rm -R tests/unit/scratch.tmp',
  'rm -rf tests/unit/scratch.tmp',
  'rm -fr tests/unit/scratch.tmp',
  'rm -d tests/unit/scratch.tmp',
  'rm -i tests/unit/scratch.tmp',
  'rm -v tests/unit/scratch.tmp',
  'rm --recursive tests/unit/scratch.tmp',
  'rm --force tests/unit/scratch.tmp',
  'rm -- tests/unit/scratch.tmp',
  'rm -f -r tests/unit/scratch.tmp',
  'rm -f -f tests/unit/scratch.tmp',
  'rm tests/unit/scratch.tmp -r',
  'rm tests/unit/scratch.tmp -rf tests',
  // tokens that are not plain
  "rm 'tests/unit/scratch.tmp'",
  'rm "tests/unit/scratch.tmp"',
  'rm tests/unit/scratch\\.tmp',
  'rm tests/unit/*.tmp',
  'rm tests/unit/scratch.tm?',
  'rm tests/unit/[s]cratch.tmp',
  'rm tests/unit/{scratch,second}.tmp',
  'rm ~/scratch.tmp',
  'rm $HOME/scratch.tmp',
  'rm tests/unit/$X',
  'rm tests/unit/scratch.tmp\ttests/unit/second.tmp',
  'rm  tests/unit/scratch.tmp',
  // whitespace the shell keeps as part of a word, at the ends or inside
  'rm tests/unit/scratch.tmp\r',
  '\rrm tests/unit/scratch.tmp',
  'rm tests/unit/scratch.tmp\v',
  'rm tests/unit/scratch.tmp\f',
  'rm tests/unit/scratch.tmp\t',
  'rm tests/unit/scratch.tmp\u00a0',
  '\u00a0rm tests/unit/scratch.tmp',
  'rm tests/unit/scratch.tmp\u2028',
  'rm tests/unit/scratch.tmp\u2029',
  'rm tests/unit/scratch.tmp\ufeff',
  'rm tests/unit/scratch.tmp\u3000',
  'rm tests/unit/scratch.tmp\n\n',
  'rm\u00a0tests/unit/scratch.tmp',
  // chaining, redirection, substitution
  'rm tests/unit/scratch.tmp; rm tests/unit/tracked.tmp',
  'rm tests/unit/scratch.tmp;rm src/domain/score.ts',
  'rm tests/unit/scratch.tmp && cat src/domain/score.ts',
  'rm tests/unit/scratch.tmp & cat src/domain/score.ts',
  'rm tests/unit/scratch.tmp | cat',
  'rm tests/unit/scratch.tmp > tests/unit/out.txt',
  'rm tests/unit/scratch.tmp < src/domain/score.ts',
  'rm `echo tests/unit/tracked.tmp`',
  'rm $(echo tests/unit/tracked.tmp)',
  'rm tests/unit/scratch.tmp\nrm tests/unit/tracked.tmp',
  'rm tests/unit/scratch.tmp\ncat src/domain/score.ts',
  // rm through another program, and other removal commands
  'sudo rm tests/unit/scratch.tmp',
  'env rm tests/unit/scratch.tmp',
  'command rm tests/unit/scratch.tmp',
  'xargs rm tests/unit/scratch.tmp',
  'echo tests/unit/scratch.tmp | xargs rm',
  'find tests/unit -name scratch.tmp -delete',
  '/bin/rm tests/unit/scratch.tmp',
  '\\rm tests/unit/scratch.tmp',
  'unlink tests/unit/scratch.tmp',
  'rmdir tests/unit',
  'git rm tests/unit/tracked.tmp',
  'git rm --cached tests/unit/tracked.tmp',
  'git clean -f',
  'mv tests/unit/scratch.tmp scratch2.tmp',
];
for (const command of rmAllow) cases.push(['allow', 'Bash', { command }]);
for (const command of rmDeny) cases.push(['deny', 'Bash', { command }]);

describe('agent guard', { concurrency: availableParallelism() }, () => {
  for (const [expected, tool, input] of cases) {
    const shown = JSON.stringify(input).replaceAll(root, '<root>').slice(0, 70);
    test(`${expected}: ${tool} ${shown}`, async () => {
      assert.equal(await decide(tool, input), expected);
    });
  }

  for (const raw of ['not json', '', 'null', '42', '"Bash"', '[]']) {
    test(`deny: hook input ${JSON.stringify(raw)}`, async () => {
      assert.equal(await decide(null, null, raw), 'deny');
    });
  }

  test('deny: input that throws past the type check, with exit 2 and a reason on stderr', async () => {
    const r = await hook(JSON.stringify({ tool_name: { toString: 1 }, cwd: root }));
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /test-author guard: unexpected TypeError/);
    assert.match(r.stdout, /"permissionDecision":"deny"/);
  });

  const scratch = { command: 'rm tests/unit/scratch.tmp' };
  for (const [what, cwd] of [
    ['a folder under the project', join(root, 'tests')],
    ['another folder', noRepo],
    ['missing', null],
  ]) {
    test(`deny: rm when the session folder is ${what}`, async () => {
      assert.equal(await decide('Bash', scratch, undefined, { cwd }), 'deny');
    });
  }
  test('allow: rm when the session folder is the project folder spelled another way', async () => {
    assert.equal(await decide('Bash', scratch, undefined, { cwd: rootLink }), 'allow');
    assert.equal(
      await decide('Bash', scratch, undefined, { cwd: join(root, 'tests/..') }),
      'allow',
    );
  });

  test('deny: rm when git cannot be run', async () => {
    const rm = { command: 'rm tests/unit/scratch.tmp' };
    assert.equal(await decide('Bash', rm, undefined, { env: { PATH: '' } }), 'deny');
  });

  test('deny: rm when the project is not a git repository', async () => {
    const rm = { command: 'rm tests/unit/scratch.tmp' };
    assert.equal(await decide('Bash', rm, undefined, { dir: noRepo }), 'deny');
  });

  test('rm asks the project repository, whatever GIT_ variables the hook inherits', async () => {
    // An empty index elsewhere would make the tracked file look untracked.
    const index = { env: { GIT_INDEX_FILE: join(noRepo, 'empty-index') } };
    const tracked = { command: 'rm tests/unit/tracked.tmp' };
    assert.equal(await decide('Bash', tracked, undefined, index), 'deny');
    // A missing repository elsewhere would make git fail on every file.
    const gitDir = { env: { GIT_DIR: join(noRepo, '.git') } };
    const scratch = { command: 'rm tests/unit/scratch.tmp' };
    assert.equal(await decide('Bash', scratch, undefined, gitDir), 'allow');
  });
});
