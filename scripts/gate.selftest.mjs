// Self-test for the core gate: scripts/verify.mjs, the .vite-hooks/ scripts and
// the staged checks in vite.config.ts (first four rows of spec §10).
// Run: node --test scripts/gate.selftest.mjs   (needs vp and betterleaks on PATH)
// Not part of the gate: it installs into a temporary copy and runs the gate several times.
// It works only in that copy and never touches this working tree or its git config.
// Every fake credential and the invented private term are assembled at run time,
// so the copy's own gate finds nothing in this file. All names are invented.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const rnd = 'q7Zk2mW9xB4vN8pL1cR6tY3hJ5dF0gSa'; // 32 mixed characters, not a credential
const pat = `gh${'p'}_${rnd}${rnd.slice(0, 4)}`;
// The invented private term. It must differ from every invented name the
// project itself uses (fixtures, examples, notes), or the copy already holds
// it; before() checks that.
const pieces = ['Tovrik', 'Ambersall'];
const term = (sep) => pieces.join(sep);
const termRule = pieces.map((p) => p.toLowerCase()).join('[\\s_-]*'); // as in the private rule
const hasTerm = new RegExp(`\\b(?:${termRule})\\b`, 'i');
const noTerm = new RegExp(pieces.join('|'), 'i');
const passed = '"status":"passed"';
// The record scripts/verify.mjs prints after a step, with a zero or nonzero status.
const step = (label, status) => {
  const name = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\{"step":"${name}","elapsedMs":\\d+,"status":${status}\\}`);
};
const stepPassed = (label) => step(label, '0');
const stepFailed = (label) => step(label, '[1-9]\\d*');
const temps = [];
let work = '';
let baseline = '';

function tempDir(prefix) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

// A clean environment: no inherited git redirection or hook switch, no
// private folder, no global or system git config. NODE_TEST_* variables are
// kept on purpose: node --test sets them in this process, so every gate run
// here takes the real path of a gate started from inside a test runner, and
// scripts/verify.mjs must remove them itself (case 11).
function envFor(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_') || key === 'VP_GIT_HOOKS' || key === 'CI') delete env[key];
  }
  delete env.CIVIC_PRIVATE_DIR;
  return {
    ...env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: dirname(work),
    ...extra,
  };
}

// A timeout, a signal or a program that could not start is not an exit status.
// run() throws on those, so a hung or missing gate cannot pass for a failure.
function run(cmd, args, { cwd = work, env = {}, timeout = 300_000 } = {}) {
  const r = spawnSync(cmd, args, { cwd, env: envFor(env), encoding: 'utf8', timeout });
  const what = `${cmd} ${args.join(' ')}`;
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.error) throw new Error(`${what}: did not run to completion (${r.error.code})\n${out}`);
  if (r.signal) throw new Error(`${what}: stopped by ${r.signal}\n${out}`);
  return { status: r.status, out };
}

function ok(cmd, args, opts) {
  const r = run(cmd, args, opts);
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')}\n${r.out}`);
  return r.out.trim();
}

const git = (...args) => run('git', args);
const gate = () => run('vp', ['run', 'verify']);
const head = () => ok('git', ['rev-parse', 'HEAD']);

function write(name, content) {
  mkdirSync(dirname(join(work, name)), { recursive: true });
  writeFileSync(join(work, name), content);
}

// A private folder whose term file holds the invented term.
function privateTerms() {
  const dir = tempDir('gate-selftest-private-');
  mkdirSync(join(dir, 'config'));
  writeFileSync(
    join(dir, 'config/private-terms.toml'),
    [
      'title = "private terms"',
      '[[rules]]',
      'id = "private-term"',
      `regex = '''(?i)\\b(?:${termRule})\\b'''`,
      '',
    ].join('\n'),
  );
  return dir;
}

// Put the copy back to the baseline commit; ignored files (node_modules) stay.
function restore() {
  ok('git', ['reset', '-q', '--hard', baseline]);
  ok('git', ['clean', '-fdq']);
}

before(() => {
  work = tempDir('gate-selftest-');
  const listed = run('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: repoRoot });
  assert.equal(listed.status, 0, listed.out);
  const copied = [];
  for (const name of listed.out.split('\0').filter(Boolean)) {
    const from = join(repoRoot, name);
    if (!existsSync(from)) continue; // tracked but deleted in the working tree
    mkdirSync(dirname(join(work, name)), { recursive: true });
    copyFileSync(from, join(work, name));
    chmodSync(join(work, name), statSync(from).mode & 0o777);
    copied.push(name);
  }
  // Precondition: the cases below expect a clean copy to pass with the term
  // configured. If the project starts using the same name, say so here rather
  // than as a failing push or commit case.
  const clashes = copied.filter(
    (name) => hasTerm.test(name) || hasTerm.test(readFileSync(join(work, name), 'utf8')),
  );
  assert.deepEqual(
    clashes,
    [],
    `precondition: the invented private term of this self-test already occurs in the copied tree, in ${clashes.join(', ')}. Choose another invented term in scripts/gate.selftest.mjs.`,
  );
  ok('git', ['init', '-q', '-b', 'main']);
  assert.equal(ok('git', ['rev-parse', '--show-toplevel']), work, 'git must act on the copy');
  ok('git', ['config', 'user.name', 'probe']);
  ok('git', ['config', 'user.email', 'probe@host.invalid']);
  ok('vp', ['install', '--frozen-lockfile']);
  ok('vp', ['hooks', 'enable']);
});

after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

test('run() reports a program that cannot start or is stopped by a signal', () => {
  assert.throws(
    () => run('gate-selftest-no-such-program', []),
    /did not run to completion \(ENOENT\)/,
  );
  assert.throws(() => run('sh', ['-c', 'kill -TERM $$']), /stopped by SIGTERM/);
  assert.equal(run('sh', ['-c', 'exit 3']).status, 3);
});

test('baseline: hooks let a clean commit through, the gate passes and leaves no diff', () => {
  ok('git', ['add', '-A']);
  const commit = git('commit', '-m', 'chore: baseline');
  assert.equal(commit.status, 0, commit.out);
  assert.match(commit.out, /secret-scan: staged clean/, 'pre-commit hook must have run');
  assert.match(commit.out, /secret-scan: message clean/, 'commit-msg hook must have run');
  baseline = head();
  const r = gate();
  assert.equal(r.status, 0, r.out);
  assert.ok(r.out.includes(passed), r.out);
  assert.equal(ok('git', ['status', '--porcelain']), '', 'the gate must leave no diff');
});

test('1. a strict type error fails the gate and the authoritative type check', (t) => {
  assert.ok(baseline, 'baseline commit missing');
  t.after(restore);
  write('tests/support/zz-type.ts', "export const n: number = 'not a number';\n");
  const r = gate();
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /TS2322/);
  assert.match(r.out, stepFailed('vp check'), 'the gate stops at vp check, which type-checks too');
  assert.ok(!r.out.includes(passed), 'gate must not claim success');
  // The gate never reaches its own tsc step here, so show that step on its own.
  const types = run('vp', ['run', 'check:types']);
  assert.notEqual(types.status, 0, types.out);
  assert.match(types.out, /zz-type\.ts.*TS2322|TS2322[\s\S]*zz-type\.ts/);
});

test('2. a badly formatted staged file fails pre-commit and is not modified', (t) => {
  assert.ok(baseline, 'baseline commit missing');
  t.after(restore);
  const name = 'tests/support/zz-format.ts';
  write(name, 'export   const a = "x";\n');
  const bytes = readFileSync(join(work, name));
  ok('git', ['add', name]);
  const r = git('commit', '-m', 'test: format probe');
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /✖ vp fmt --check/);
  assert.deepEqual(readFileSync(join(work, name)), bytes, 'file must not be modified');
  assert.equal(head(), baseline, 'no commit must be made');
});

test('3. a lint violation in a formatted file fails pre-commit and the gate', (t) => {
  assert.ok(baseline, 'baseline commit missing');
  t.after(restore);
  const name = 'tests/support/zz-lint.ts';
  write(name, 'export const probe = (v: unknown): unknown => {\n  debugger;\n  return v;\n};\n');
  ok('vp', ['fmt', '--check', name]); // precondition: only lint can object
  const bytes = readFileSync(join(work, name));
  ok('git', ['add', name]);
  const commit = git('commit', '-m', 'test: lint probe');
  assert.notEqual(commit.status, 0, commit.out);
  assert.match(commit.out, /no-debugger/);
  assert.deepEqual(readFileSync(join(work, name)), bytes, 'file must not be modified');
  assert.equal(head(), baseline, 'no commit must be made');
  const r = gate();
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /no-debugger/);
  assert.ok(!r.out.includes(passed), 'gate must not claim success');
});

test('4. a failing assertion fails the gate at the test step and pre-push rejects the push', (t) => {
  assert.ok(baseline, 'baseline commit missing');
  t.after(restore);
  const remote = tempDir('gate-selftest-remote-');
  ok('git', ['init', '-q', '--bare', remote]);
  ok('git', ['remote', 'add', 'origin', remote]);
  t.after(() => ok('git', ['remote', 'remove', 'origin']));
  const refs = () => ok('git', ['for-each-ref'], { cwd: remote });
  write(
    'tests/tooling/zz-fail.test.ts',
    "import { expect, it } from '@effect/vitest';\n\nit('fails', () => {\n  expect(1).toBe(2);\n});\n",
  );
  const r = gate();
  assert.notEqual(r.status, 0, r.out);
  for (const label of ['sh scripts/secret-scan.sh all', 'vp check', 'vp run check:types']) {
    assert.match(r.out, stepPassed(label), `${label} must pass before the test step`);
  }
  assert.match(r.out, stepFailed('vp test run'), 'the failing step must be the test step');
  assert.match(r.out, /zz-fail\.test\.ts/);
  assert.match(r.out, /expected 1 to be 2/);
  assert.ok(!r.out.includes(passed), 'gate must not claim success');
  ok('git', ['add', '-A']);
  const commit = git('commit', '-m', 'test: failing probe'); // pre-commit does not run tests
  assert.equal(commit.status, 0, commit.out);
  const push = git('push', 'origin', 'main');
  assert.notEqual(push.status, 0, push.out);
  assert.match(push.out, /pre-push script failed/);
  assert.match(push.out, stepFailed('vp test run'), 'pre-push must fail at the test step');
  assert.equal(refs(), '', 'the remote must have no branch');
  // Control: the clean baseline pushes to the same remote.
  restore();
  const clean = git('push', 'origin', 'main');
  assert.equal(clean.status, 0, clean.out);
  assert.match(refs(), /refs\/heads\/main/);
});

test('5. a staged fake credential fails pre-commit without printing the value', (t) => {
  assert.ok(baseline, 'baseline commit missing');
  t.after(restore);
  const name = 'tests/support/zz-cred.ts';
  write(name, `export const probe = '${pat}';\n`);
  ok('git', ['add', name]);
  const r = git('commit', '-m', 'test: credential probe');
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /FOUND tests\/support\/zz-cred\.ts:1/);
  assert.ok(!r.out.includes(rnd.slice(0, 12)), 'output must not contain the value');
  assert.equal(head(), baseline, 'no commit must be made');
});

test('6. a commit message with a private term fails commit-msg without printing it', (t) => {
  assert.ok(baseline, 'baseline commit missing');
  t.after(restore);
  const env = { CIVIC_PRIVATE_DIR: privateTerms() };
  write('tests/support/zz-ok.ts', 'export const harmless = 1;\n');
  ok('git', ['add', 'tests/support/zz-ok.ts']);
  const bad = run('git', ['commit', '-m', `fix: matcher for ${term(' ')} items`], { env });
  assert.notEqual(bad.status, 0, bad.out);
  assert.match(bad.out, /commit-msg script failed/);
  assert.match(bad.out, /FOUND .+ {2}private-term/);
  assert.ok(!noTerm.test(bad.out), 'output must not contain the term');
  assert.equal(head(), baseline, 'no commit must be made');
  const good = run('git', ['commit', '-m', 'fix: matcher'], { env });
  assert.equal(good.status, 0, good.out);
  assert.notEqual(head(), baseline);
});

test('7. a fake credential in the history fails the gate at the scan step without printing it', (t) => {
  assert.ok(baseline, 'baseline commit missing');
  t.after(restore);
  // Fixture setup in this throwaway copy only: git plumbing writes commits
  // without running hooks, which is how a credential would reach history if
  // the hooks were off. Never do this in the real repository.
  const scratch = tempDir('gate-selftest-plumbing-');
  const env = { GIT_INDEX_FILE: join(scratch, 'index') };
  writeFileSync(join(scratch, 'leak.txt'), `token = ${pat}\n`);
  const blob = ok('git', ['hash-object', '-w', join(scratch, 'leak.txt')]);
  ok('git', ['read-tree', baseline], { env });
  ok('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},tests/support/zz-leak.txt`], {
    env,
  });
  const leakTree = ok('git', ['write-tree'], { env });
  const tree = ok('git', ['rev-parse', `${baseline}^{tree}`]);
  const added = ok('git', ['commit-tree', leakTree, '-p', baseline, '-m', 'test: add probe']);
  const removed = ok('git', ['commit-tree', tree, '-p', added, '-m', 'test: remove probe']);
  const message = ok('git', ['commit-tree', tree, '-p', removed, '-m', `chore: rotate ${pat}`]);
  ok('git', ['update-ref', 'refs/heads/main', message]);
  assert.equal(ok('git', ['status', '--porcelain']), '', 'the working tree matches the baseline');
  const r = gate();
  assert.notEqual(r.status, 0, r.out);
  assert.match(
    r.out,
    stepFailed('sh scripts/secret-scan.sh all'),
    'the failing step must be the scan',
  );
  assert.match(r.out, new RegExp(`FOUND tests/support/zz-leak\\.txt:1 {2}\\S+ {2}commit ${added}`));
  assert.match(r.out, /FOUND input line \d+ {2}\S+/, 'the credential in the commit message');
  assert.match(r.out, /secret-scan: the scan of the commit messages .* failed/);
  assert.ok(!r.out.includes(rnd.slice(0, 12)), 'output must not contain the value');
  assert.ok(!r.out.includes(passed), 'gate must not claim success');
});

test('8. a partly staged file fails pre-commit when the staged version is badly formatted', (t) => {
  assert.ok(baseline, 'baseline commit missing');
  t.after(restore);
  const name = 'tests/support/zz-partial.ts';
  write(name, 'export   const a = "x";\n');
  ok('git', ['add', name]);
  const staged = ok('git', ['rev-parse', `:${name}`]);
  write(name, "export const a = 'x';\n");
  ok('vp', ['fmt', '--check', name]); // precondition: the working-tree version is formatted
  const bytes = readFileSync(join(work, name));
  const r = git('commit', '-m', 'test: partly staged probe');
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /✖ vp fmt --check/);
  assert.equal(head(), baseline, 'no commit must be made');
  assert.deepEqual(readFileSync(join(work, name)), bytes, 'working-tree version must not change');
  assert.equal(ok('git', ['rev-parse', `:${name}`]), staged, 'staged version must not change');
});

test('9. pre-push rejects a pushed branch name holding a private term without printing it', (t) => {
  assert.ok(baseline, 'baseline commit missing');
  t.after(restore);
  const env = { CIVIC_PRIVATE_DIR: privateTerms() };
  const remote = tempDir('gate-selftest-remote-');
  ok('git', ['init', '-q', '--bare', remote]);
  ok('git', ['remote', 'add', 'origin', remote]);
  t.after(() => ok('git', ['remote', 'remove', 'origin']));
  const refs = () => ok('git', ['for-each-ref', '--format=%(refname)'], { cwd: remote });
  assert.equal(ok('git', ['branch', '--show-current']), 'main', 'pushing from a neutral branch');
  const named = `HEAD:refs/heads/feat/${term('-').toLowerCase()}-feed`;
  const bad = run('git', ['push', 'origin', named], { env });
  assert.notEqual(bad.status, 0, bad.out);
  assert.match(bad.out, /pre-push script failed/);
  assert.match(bad.out, /FOUND input line \d+ {2}private-term/);
  assert.ok(!noTerm.test(bad.out), 'output must not contain the term');
  assert.equal(refs(), '', 'the remote must have no branch');
  // Control: the same push to a neutral name passes the scan and the full gate.
  const good = run('git', ['push', 'origin', 'HEAD:refs/heads/feat/feed-adapter'], { env });
  assert.equal(good.status, 0, good.out);
  assert.match(good.out, /secret-scan: refs clean \(credentials and private terms\)/);
  assert.match(good.out, /secret-scan: all clean \(credentials and private terms\)/);
  assert.ok(good.out.includes(passed), good.out);
  assert.equal(refs(), 'refs/heads/feat/feed-adapter');
});

test('10. a commit message with a private term on a line starting with # fails commit-msg', (t) => {
  assert.ok(baseline, 'baseline commit missing');
  t.after(restore);
  const env = { CIVIC_PRIVATE_DIR: privateTerms() };
  write('tests/support/zz-ok.ts', 'export const harmless = 1;\n');
  ok('git', ['add', 'tests/support/zz-ok.ts']);
  for (const args of [
    ['-m', `#12 matcher for ${term(' ')} items`],
    ['-m', 'fix: matcher', '-m', `# ${term(' ')} notes`],
  ]) {
    const bad = run('git', ['commit', ...args], { env });
    assert.notEqual(bad.status, 0, bad.out);
    assert.match(bad.out, /commit-msg script failed/);
    assert.match(bad.out, /FOUND input line \d+ {2}private-term/);
    assert.ok(!noTerm.test(bad.out), 'output must not contain the term');
    assert.equal(head(), baseline, 'no commit must be made');
  }
});

test('11. a failing self-test step fails the gate, even when started from inside a test runner', (t) => {
  assert.ok(baseline, 'baseline commit missing');
  t.after(restore);
  const name = 'scripts/agent-guard.selftest.mjs';
  write(
    name,
    `${readFileSync(join(work, name), 'utf8')}\ntest('zz probe', () => {\n  assert.equal(1, 2);\n});\n`,
  );
  // Set explicitly, so the case does not depend on how this file is run.
  const env = { NODE_TEST_CONTEXT: 'child-v8' };
  // Precondition: with this variable, the step on its own exits 0 despite the
  // failing test. If a Node upgrade changes that, this line says so.
  const alone = run(process.execPath, ['--test', name], { env });
  assert.equal(alone.status, 0, 'NODE_TEST_CONTEXT no longer hides a failure; revisit case 11');
  const r = run('vp', ['run', 'verify'], { env });
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, stepFailed(`node --test ${name}`), 'the failing step must be that self-test');
  assert.ok(!r.out.includes(passed), 'gate must not claim success');
});
