// Self-test for the publishing script, scripts/collect-publish.sh, and the refusals and the
// agent shutdown of the key wrapper, scripts/collect-ssh.sh (docs/decisions/0007, "Publishing script", acceptance
// criterion 5).
// Run: node --test scripts/collect-publish.selftest.mjs   (part of the gate)
//
// The remote is a local bare repository reached through a stand-in `ssh` placed first on the
// PATH, which runs the git command it is given on this machine. So the script clones and pushes
// over its real transport (ssh only), and a planted `core.sshCommand` would run if the script
// ever read the configuration it was planted in. Every planted hook, command and template
// writes a file into a markers folder when it runs; each case checks that the folder stays
// empty. No request leaves the machine: the wrapper cases stop before any connection.
//
// All names are invented. Every temporary folder is registered when it is made and removed in
// the one after() hook.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLISH = join(repoRoot, 'scripts/collect-publish.sh');
const WRAPPER = join(repoRoot, 'scripts/collect-ssh.sh');

const temps = [];
function tempDir(prefix, base = tmpdir()) {
  const dir = realpathSync(mkdtempSync(join(base, prefix)));
  temps.push(dir);
  return dir;
}
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

// The base of every child environment in this file: this environment without GIT_*,
// NODE_TEST*, CIVIC_*, SSH_*, GITHUB_* or RUNNER_* variables. On an Actions runner GITHUB_OUTPUT,
// GITHUB_ENV and the like point at real files; a case that needs one sets its own.
function baseEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(GIT_|NODE_TEST|CIVIC_|SSH_|GITHUB_|RUNNER_)/.test(key)) continue;
    env[key] = value;
  }
  return env;
}

// Git for the test's own setup: no global or system configuration.
function git(cwd, ...args) {
  return execFileSync(
    'git',
    ['-c', 'user.name=setup', '-c', 'user.email=setup@host.invalid', ...args],
    {
      cwd,
      env: { ...baseEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      encoding: 'utf8',
      stdio: 'pipe',
    },
  ).trim();
}

function write(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
}

function executable(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

const INITIAL = {
  'README.md': '# Dashboard\n\nNothing yet.\n',
  'state/evidence.json': '[]\n',
  'state/health.json': '{"sources":[]}\n',
  'digest/2026-03-13.md': '# Digest 2026-03-13\n',
  'digest/2026-03-14.md': '# Digest 2026-03-14\n',
  'config/sources.json': '{"tick_minutes":30,"time_zone":"Etc/UTC","sources":[]}\n',
  'notes/kept.md': 'Kept by hand.\n',
};

// Names that must never appear in the script's output.
const NAMES = [
  'README',
  'evidence',
  'health',
  'digest',
  'state/',
  'config',
  'sources',
  'kept',
  'outside',
  'linked',
  'quillmere',
];

// The stand-in for ssh. Git runs `ssh [options] HOST COMMAND`; the command is
// `git-upload-pack '/path'` or `git-receive-pack '/path'`. A file `advance-before-push` in the
// bare repository makes the next push find the remote moved: a commit by someone else lands on
// main just before the push is received.
const FAKE_SSH = `#!/bin/sh
for last; do :; done
eval "set -- $last"
command=$1
repo=$2
case $command in
  git-upload-pack | git-receive-pack) ;;
  *) exit 97 ;;
esac
if [ "$command" = git-receive-pack ] && [ -e "$repo/advance-before-push" ]; then
  rm "$repo/advance-before-push"
  head=$(git --git-dir="$repo" rev-parse refs/heads/main)
  tree=$(git --git-dir="$repo" rev-parse "$head^{tree}")
  moved=$(git --git-dir="$repo" -c user.name=other -c user.email=other@host.invalid commit-tree "$tree" -p "$head" -m moved)
  git --git-dir="$repo" update-ref refs/heads/main "$moved"
fi
exec git "\${command#git-}" "$repo"
`;

/**
 * A remote with the initial files, a run folder cloned from it as the workflow's step 2 does,
 * a PATH with the stand-in ssh first, and a markers folder with hostile hooks, commands, a
 * template and a global configuration that write into it when they run.
 */
function setup() {
  const dir = tempDir('collect-publish-');
  const bare = join(dir, 'remote.git');
  const seed = join(dir, 'seed');
  const run = join(dir, 'run');
  const markers = join(dir, 'markers');
  const bin = join(dir, 'bin');
  mkdirSync(markers);
  executable(join(bin, 'ssh'), FAKE_SSH);
  const remote = `ssh://quillmere.invalid${bare}`;

  git(dir, 'init', '-q', '--bare', '-b', 'main', bare);
  mkdirSync(seed);
  git(seed, 'init', '-q', '-b', 'main');
  write(seed, INITIAL);
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'initial');
  git(seed, 'push', '-q', bare, 'main');
  git(dir, 'clone', '-q', bare, run);
  git(run, 'remote', 'set-url', 'origin', remote);
  // The commit the run started from, as the workflow's clone step hands it on.
  const expected = git(dir, '--git-dir', bare, 'rev-parse', 'refs/heads/main');

  // One script writes a marker named after what ran it.
  const mark = join(markers, 'mark.sh');
  executable(mark, `#!/bin/sh\n: > "${markers}/ran-$1"\nexit 0\n`);
  const hooks = (folder, label) => {
    for (const hook of [
      'pre-commit',
      'prepare-commit-msg',
      'commit-msg',
      'post-commit',
      'pre-push',
      'post-checkout',
      'reference-transaction',
      'pre-auto-gc',
    ]) {
      executable(join(folder, hook), `#!/bin/sh\nsh "${mark}" ${label}-${hook}\nexit 0\n`);
    }
  };
  // Planted in the run folder's .git, as dependency code could.
  hooks(join(run, '.git/hooks'), 'run-hook');
  git(run, 'config', 'core.sshCommand', `sh ${mark} run-ssh-command`);
  git(run, 'config', 'core.fsmonitor', `sh ${mark} run-fsmonitor`);
  // A hostile global configuration and template, as a hostile home folder could hold.
  const template = join(dir, 'template');
  hooks(join(template, 'hooks'), 'template-hook');
  writeFileSync(join(template, 'config'), `[core]\n\tfsmonitor = sh ${mark} template-fsmonitor\n`);
  const globalHooks = join(dir, 'global-hooks');
  hooks(globalHooks, 'global-hook');
  const globalConfig = join(dir, 'global.gitconfig');
  writeFileSync(
    globalConfig,
    [
      '[core]',
      `\tsshCommand = sh ${mark} global-ssh-command`,
      `\tfsmonitor = sh ${mark} global-fsmonitor`,
      `\thooksPath = ${globalHooks}`,
      '[init]',
      `\ttemplateDir = ${template}`,
      '',
    ].join('\n'),
  );
  const env = {
    ...baseEnv(),
    PATH: `${bin}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_TEMPLATE_DIR: template,
    EXPECTED_HEAD: expected,
  };
  return { dir, bare, seed, run, markers, remote, mark, env, expected };
}

function publish(ctx, args = [ctx.run, ctx.remote], env = ctx.env) {
  const r = spawnSync('sh', [PUBLISH, ...args], {
    cwd: ctx.dir,
    env,
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (r.error) throw r.error;
  if (r.signal) throw new Error(`stopped by ${r.signal}`);
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, out: `${r.stdout}${r.stderr}` };
}

const head = (ctx) => git(ctx.dir, '--git-dir', ctx.bare, 'rev-parse', 'refs/heads/main');
const show = (ctx, path) => git(ctx.dir, '--git-dir', ctx.bare, 'show', `main:${path}`);
const files = (ctx) =>
  git(ctx.dir, '--git-dir', ctx.bare, 'ls-tree', '-r', '--name-only', 'main').split('\n');
const ran = (ctx) => readdirSync(ctx.markers).filter((name) => name.startsWith('ran-'));

// The output holds fixed words and counts only.
function assertQuiet(ctx, out) {
  for (const word of [ctx.dir, ctx.bare, ctx.remote, 'quillmere', ...NAMES]) {
    assert.ok(!out.toLowerCase().includes(word.toLowerCase()), `output holds ${word}:\n${out}`);
  }
  assert.match(out, /^(collect-publish: [a-z0-9 ,:.-]+\n)+$/, out);
}

test('the stand-in ssh and the planted hooks work, so the cases below can see them run', () => {
  const ctx = setup();
  // Git with the hostile configuration, run in the run folder, runs the planted code.
  write(ctx.run, { 'state/health.json': '{"sources":[1]}\n' });
  const env = { ...ctx.env };
  spawnSync('git', ['-C', ctx.run, 'add', '-A'], { env, encoding: 'utf8' });
  spawnSync(
    'git',
    ['-C', ctx.run, '-c', 'user.name=x', '-c', 'user.email=x@host.invalid', 'commit', '-qm', 'x'],
    { env },
  );
  spawnSync('git', ['-C', ctx.run, 'push', '-q', 'origin', 'HEAD:refs/heads/probe'], {
    env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  const seen = ran(ctx);
  for (const label of ['run-fsmonitor', 'run-ssh-command', 'global-hook-pre-commit']) {
    assert.ok(seen.includes(`ran-${label}`), `precondition: ${label} did not run (${seen})`);
  }
  // A clone through the stand-in ssh, as the script makes it.
  const probe = join(ctx.dir, 'probe');
  const clone = spawnSync('git', ['clone', '-q', ctx.remote, probe], {
    env: { ...ctx.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_TEMPLATE_DIR: '' },
    encoding: 'utf8',
  });
  assert.equal(clone.status, 0, clone.stderr);
  assert.ok(existsSync(join(probe, 'state/health.json')));
});

test('a changed state file is pushed, and nothing outside the three paths is', () => {
  const ctx = setup();
  const before = head(ctx);
  write(ctx.run, {
    'README.md': '# Dashboard\n\nOne item.\n',
    'state/health.json': '{"sources":["src-a"]}\n',
    'state/markers.json': '{"sources":[]}\n',
    'digest/2026-03-15.md': '# Digest 2026-03-15\n',
    'config/sources.json': '{"changed":true}\n',
    'notes/kept.md': 'Changed by the run.\n',
    'outside.txt': 'not data\n',
  });
  rmSync(join(ctx.run, 'notes'), { recursive: true });
  const r = publish(ctx);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.stdout, 'collect-publish: 4 files changed, pushed\n');
  assert.equal(r.stderr, '');
  assertQuiet(ctx, r.out);
  // The data paths are copied over the top; nothing is deleted.
  assert.equal(show(ctx, 'state/health.json'), '{"sources":["src-a"]}');
  assert.equal(show(ctx, 'state/markers.json'), '{"sources":[]}');
  assert.equal(show(ctx, 'README.md'), '# Dashboard\n\nOne item.');
  assert.deepEqual(files(ctx).sort(), [
    'README.md',
    'config/sources.json',
    'digest/2026-03-13.md',
    'digest/2026-03-14.md',
    'digest/2026-03-15.md',
    'notes/kept.md',
    'state/evidence.json',
    'state/health.json',
    'state/markers.json',
  ]);
  // Outside them, nothing changed, and a folder removed from the run folder stays.
  assert.equal(show(ctx, 'config/sources.json'), INITIAL['config/sources.json'].trim());
  assert.equal(show(ctx, 'notes/kept.md'), INITIAL['notes/kept.md'].trim());
  // One commit on top of the one cloned, with the fixed author, committer and message.
  const log = git(
    ctx.dir,
    '--git-dir',
    ctx.bare,
    'log',
    '--format=%P|%an <%ae>|%cn <%ce>|%B',
    '-1',
    'main',
  );
  assert.equal(
    log,
    `${before}|collector <collector@invalid>|collector <collector@invalid>|collect: update`,
  );
  assert.deepEqual(ran(ctx), []);
});

test('no change makes no commit, even with changes outside the data paths', () => {
  const ctx = setup();
  const before = head(ctx);
  write(ctx.run, { 'config/sources.json': '{"changed":true}\n', 'outside.txt': 'x\n' });
  const r = publish(ctx);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.stdout, 'collect-publish: no change\n');
  assert.equal(r.stderr, '');
  assert.equal(head(ctx), before);
  assert.deepEqual(ran(ctx), []);
});

test('hooks, commands and templates planted in the run folder or the git configuration do not run', () => {
  const ctx = setup();
  write(ctx.run, { 'state/health.json': '{"sources":["src-b"]}\n' });
  const r = publish(ctx);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(ran(ctx), []);
  assert.equal(show(ctx, 'state/health.json'), '{"sources":["src-b"]}');
});

// Each layout fails the script before anything is pushed.
const refused = {
  'a symbolic link under state/': (run) => {
    symlinkSync('../config/sources.json', join(run, 'state/linked.json'));
  },
  'a symbolic link to a folder outside': (run, ctx) => {
    write(ctx.dir, { 'secret-outside/outside.txt': 'outside\n' });
    symlinkSync(join(ctx.dir, 'secret-outside'), join(run, 'digest/linked'));
  },
  'a dangling symbolic link under digest/': (run) => {
    symlinkSync('missing.md', join(run, 'digest/linked.md'));
  },
  'state/ itself a symbolic link': (run) => {
    rmSync(join(run, 'state'), { recursive: true });
    symlinkSync('config', join(run, 'state'));
  },
  'digest/ itself a symbolic link': (run) => {
    rmSync(join(run, 'digest'), { recursive: true });
    symlinkSync('config', join(run, 'digest'));
  },
  'README.md a symbolic link': (run) => {
    unlinkSync(join(run, 'README.md'));
    symlinkSync('config/sources.json', join(run, 'README.md'));
  },
  'a named pipe under digest/': (run) => {
    execFileSync('mkfifo', [join(run, 'digest/linked.md')], { env: baseEnv() });
  },
  'a hidden file under state/': (run) => {
    write(run, { 'state/.gitattributes': '* filter=x\n' });
  },
  'a .git folder under state/': (run) => {
    write(run, { 'state/sub/.git/config': '[core]\n' });
  },
  'README.md missing': (run) => {
    unlinkSync(join(run, 'README.md'));
  },
  'state/ missing': (run) => {
    rmSync(join(run, 'state'), { recursive: true });
  },
  'state/ empty': (run) => {
    rmSync(join(run, 'state'), { recursive: true });
    mkdirSync(join(run, 'state'));
  },
  'digest/ missing while the remote has digests': (run) => {
    rmSync(join(run, 'digest'), { recursive: true });
  },
  'one stored digest missing': (run) => {
    unlinkSync(join(run, 'digest/2026-03-13.md'));
  },
  'a stored state file replaced by a folder': (run) => {
    unlinkSync(join(run, 'state/evidence.json'));
    write(run, { 'state/evidence.json/inner.json': '[]\n' });
  },
  'README.md a folder': (run) => {
    unlinkSync(join(run, 'README.md'));
    write(run, { 'README.md/inner.md': 'x\n' });
  },
};

for (const [label, plant] of Object.entries(refused)) {
  test(`${label}: the script fails and nothing is pushed`, () => {
    const ctx = setup();
    const before = head(ctx);
    write(ctx.run, { 'state/health.json': '{"sources":["src-c"]}\n' });
    plant(ctx.run, ctx);
    const r = publish(ctx);
    assert.notEqual(r.status, 0, r.out);
    assert.equal(r.stdout, '');
    assertQuiet(ctx, r.out);
    assert.match(r.stderr, /^collect-publish: failed: /);
    assert.equal(head(ctx), before, 'nothing may be pushed');
    assert.deepEqual(ran(ctx), []);
  });
}

test('a push the remote rejects because it moved is a failure', () => {
  const ctx = setup();
  write(ctx.run, { 'state/health.json': '{"sources":["src-d"]}\n' });
  writeFileSync(join(ctx.bare, 'advance-before-push'), '');
  const r = publish(ctx);
  assert.notEqual(r.status, 0, r.out);
  assert.equal(r.stderr, 'collect-publish: failed: the push did not succeed\n');
  assertQuiet(ctx, r.out);
  assert.ok(!existsSync(join(ctx.bare, 'advance-before-push')), 'precondition: the remote moved');
  assert.equal(git(ctx.dir, '--git-dir', ctx.bare, 'log', '-1', '--format=%s', 'main'), 'moved');
  assert.equal(show(ctx, 'state/health.json'), INITIAL['state/health.json'].trim());
});

test('a commit pushed after the run started makes publish fail, and that commit stays', () => {
  const ctx = setup();
  // Someone else pushes between the run's clone and the publish.
  write(ctx.seed, { 'state/health.json': '{"sources":["by-hand"]}\n' });
  git(ctx.seed, 'commit', '-q', '-am', 'by hand');
  git(ctx.seed, 'push', '-q', ctx.bare, 'main');
  const other = head(ctx);
  assert.notEqual(other, ctx.expected, 'precondition: the remote moved');
  write(ctx.run, { 'state/health.json': '{"sources":["src-f"]}\n' });
  const r = publish(ctx);
  assert.notEqual(r.status, 0, r.out);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'collect-publish: failed: the remote moved since the run started\n');
  assertQuiet(ctx, r.out);
  assert.equal(head(ctx), other, 'nothing may be pushed');
  assert.equal(show(ctx, 'state/health.json'), '{"sources":["by-hand"]}');
  assert.deepEqual(ran(ctx), []);
});

test('a missing or malformed expected commit is refused before anything is pushed', () => {
  const ctx = setup();
  const before = head(ctx);
  write(ctx.run, { 'state/health.json': '{"sources":["src-g"]}\n' });
  const { EXPECTED_HEAD: _unused, ...without } = ctx.env;
  const values = [
    '',
    ctx.expected.slice(0, 39),
    `${ctx.expected}0`,
    ctx.expected.toUpperCase(),
    `${ctx.expected.slice(0, 39)}g`,
    'HEAD',
    'A'.repeat(40), // in some locales a-f also takes the capitals
  ];
  const envs = [without, ...values.map((value) => ({ ...without, EXPECTED_HEAD: value }))];
  for (const env of envs) {
    const r = publish(ctx, [ctx.run, ctx.remote], env);
    assert.notEqual(r.status, 0, r.out);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, 'collect-publish: failed: the expected commit is not usable\n');
    assert.equal(head(ctx), before);
  }
});

test('an unreadable file under state/ fails, and the output holds no path or name', (t) => {
  if (process.getuid?.() === 0) {
    t.skip('a root user can read a file of mode 000');
    return;
  }
  const ctx = setup();
  const before = head(ctx);
  const unreadable = join(ctx.run, 'state/health.json');
  writeFileSync(unreadable, '{"sources":["src-h"]}\n');
  chmodSync(unreadable, 0o000);
  try {
    const r = publish(ctx);
    assert.notEqual(r.status, 0, r.out);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, 'collect-publish: failed: the copy did not succeed\n');
    assertQuiet(ctx, r.out);
    assert.ok(!/denied|permission|\//i.test(r.out), r.out);
    assert.equal(head(ctx), before);
  } finally {
    chmodSync(unreadable, 0o600);
  }
});

test('an unreadable folder under state/ fails, and the output holds no path or name', (t) => {
  if (process.getuid?.() === 0) {
    t.skip('a root user can read a folder of mode 000');
    return;
  }
  const ctx = setup();
  const before = head(ctx);
  write(ctx.run, { 'state/linked/inner.json': '{}\n' });
  const unreadable = join(ctx.run, 'state/linked');
  chmodSync(unreadable, 0o000);
  try {
    const r = publish(ctx);
    assert.notEqual(r.status, 0, r.out);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, 'collect-publish: failed: a data path could not be read\n');
    assertQuiet(ctx, r.out);
    assert.ok(!/denied|permission|\//i.test(r.out), r.out);
    assert.equal(head(ctx), before);
  } finally {
    chmodSync(unreadable, 0o700);
  }
});

test('a remote that cannot be cloned is a failure that names nothing', () => {
  const ctx = setup();
  const missing = `ssh://quillmere.invalid${ctx.dir}/absent.git`;
  const r = publish(ctx, [ctx.run, missing]);
  assert.notEqual(r.status, 0, r.out);
  assert.equal(r.stderr, 'collect-publish: failed: the clone did not succeed\n');
  assert.ok(!r.out.includes('absent'));
});

test('a remote other than ssh is refused', () => {
  const ctx = setup();
  const before = head(ctx);
  write(ctx.run, { 'state/health.json': '{"sources":["src-e"]}\n' });
  const r = publish(ctx, [ctx.run, ctx.bare]);
  assert.notEqual(r.status, 0, r.out);
  assert.equal(r.stderr, 'collect-publish: failed: the clone did not succeed\n');
  assert.equal(head(ctx), before);
});

test('wrong arguments are refused with fixed words', () => {
  const ctx = setup();
  for (const args of [[], [ctx.run], [ctx.run, ctx.remote, 'extra'], ['run', ctx.remote]]) {
    const r = publish(ctx, args);
    assert.notEqual(r.status, 0, r.out);
    assert.equal(r.stdout, '');
    assertQuiet(ctx, r.out);
  }
});

// ---------------------------------------------------------------------------------------
// The key wrapper: only its refusals, which come before any connection.
// ---------------------------------------------------------------------------------------

// A short home folder: newer OpenSSH puts the agent's socket under ~/.ssh/agent, and a socket
// path has a length limit.
const which = (name) =>
  execFileSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8', env: baseEnv() }).trim();

/**
 * The environment for a wrapper run. `ssh-agent` and `ssh-add` on the PATH are stand-ins that
 * log their first argument to `calls` and run the real programs; with `failKill`, the agent's
 * `-k` logs the agent's process id and fails without stopping it.
 */
function wrapperEnv(extra, { failKill = false, output = true } = {}) {
  const base = existsSync('/tmp') ? '/tmp' : tmpdir();
  const home = tempDir('cs-', base);
  const tmp = tempDir('cs-', base);
  const markers = tempDir('collect-ssh-markers-');
  const bin = join(markers, 'bin');
  const calls = join(markers, 'calls');
  const pidFile = join(markers, 'agent-pid');
  writeFileSync(calls, '');
  // Neither git nor ssh may be reached in these cases.
  executable(join(bin, 'git'), `#!/bin/sh\n: > "${markers}/ran-git"\nexit 1\n`);
  executable(join(bin, 'ssh'), `#!/bin/sh\n: > "${markers}/ran-ssh"\nexit 1\n`);
  const kill = failKill
    ? `if [ "$1" = -k ]; then echo "$SSH_AGENT_PID" > "${pidFile}"; exit 1; fi\n`
    : '';
  executable(
    join(bin, 'ssh-agent'),
    `#!/bin/sh\necho "agent $1" >> "${calls}"\n${kill}exec "${which('ssh-agent')}" "$@"\n`,
  );
  executable(
    join(bin, 'ssh-add'),
    `#!/bin/sh\necho "add $1" >> "${calls}"\nexec "${which('ssh-add')}" "$@"\n`,
  );
  const stepOutput = join(markers, 'step-output');
  writeFileSync(stepOutput, '');
  const env = {
    ...baseEnv(),
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    TMPDIR: tmp,
    ...(output ? { GITHUB_OUTPUT: stepOutput } : {}),
    ...extra,
  };
  return { env, home, tmp, markers, calls, pidFile, stepOutput };
}

function wrapper(args, extra, options) {
  const ctx = wrapperEnv(extra, options);
  const r = spawnSync('sh', [WRAPPER, ...args], {
    env: ctx.env,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (r.error) throw r.error;
  return { ...ctx, status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const sockets = (dir) =>
  execFileSync('find', [dir, '-type', 's'], { encoding: 'utf8', env: baseEnv() })
    .split('\n')
    .filter(Boolean);

const KEY_TEXT = ['not', 'a', 'key', 'Quillmere', 'Thornbury'].join('-');
const REPO = 'quillmere-owner/thornbury-data';

test('the wrapper refuses a missing key, a bad repository name and a key the agent rejects', () => {
  const notUsable = 'the repository name is not usable';
  const cases = [
    { extra: { PRIVATE_REPO: REPO }, reason: 'the deploy key is not set' },
    { extra: { PRIVATE_DEPLOY_KEY: KEY_TEXT }, reason: notUsable },
    { extra: { PRIVATE_DEPLOY_KEY: KEY_TEXT, PRIVATE_REPO: 'quillmere' }, reason: notUsable },
    { extra: { PRIVATE_DEPLOY_KEY: KEY_TEXT, PRIVATE_REPO: 'a/b/c' }, reason: notUsable },
    { extra: { PRIVATE_DEPLOY_KEY: KEY_TEXT, PRIVATE_REPO: 'a/b c' }, reason: notUsable },
    {
      extra: { PRIVATE_DEPLOY_KEY: KEY_TEXT, PRIVATE_REPO: REPO },
      reason: 'the deploy key was not accepted',
    },
  ];
  for (const { extra, reason } of cases) {
    for (const mode of ['clone', 'publish']) {
      const folder = join(tmpdir(), 'collect-ssh-absent');
      const r = wrapper([mode, folder], extra);
      assert.notEqual(r.status, 0, `${mode} ${reason}`);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, `collect-ssh: failed: ${reason}\n`);
      for (const word of ['quillmere', 'thornbury', 'collect-ssh-absent']) {
        assert.ok(!r.stderr.toLowerCase().includes(word), `output holds ${word}`);
      }
      assert.deepEqual(
        readdirSync(r.markers).filter((n) => n.startsWith('ran-')),
        [],
      );
      assert.equal(readFileSync(r.stepOutput, 'utf8'), '', 'nothing is written as a step output');
      // The agent, when one was started, is gone: its socket was removed when it was killed.
      assert.deepEqual(sockets(r.home), [], 'an agent socket is left under the home folder');
      assert.deepEqual(sockets(r.tmp), [], 'an agent socket is left under the temporary folder');
      assert.deepEqual(
        readdirSync(r.tmp).filter((n) => n.startsWith('tmp.')),
        [],
      );
    }
  }
});

test('the wrapper refuses a relative folder and an unknown mode', () => {
  const env = { PRIVATE_DEPLOY_KEY: KEY_TEXT, PRIVATE_REPO: REPO };
  for (const args of [['clone', 'private'], ['push', '/tmp/x'], ['clone'], []]) {
    const r = wrapper(args, env);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^collect-ssh: failed: [a-z ,:./-]+\n$/);
  }
});

test('the wrapper refuses to clone when there is no step output file, before any agent', () => {
  const env = { PRIVATE_DEPLOY_KEY: KEY_TEXT, PRIVATE_REPO: REPO };
  const r = wrapper(['clone', join(tmpdir(), 'collect-ssh-absent')], env, { output: false });
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'collect-ssh: failed: there is no step output file\n');
  assert.equal(readFileSync(r.calls, 'utf8'), '', 'no agent was started');
});

test('the wrapper removes the agent keys, then stops the agent', () => {
  const env = { PRIVATE_DEPLOY_KEY: KEY_TEXT, PRIVATE_REPO: REPO };
  const r = wrapper(['publish', join(tmpdir(), 'collect-ssh-absent')], env);
  assert.equal(r.stderr, 'collect-ssh: failed: the deploy key was not accepted\n');
  assert.deepEqual(readFileSync(r.calls, 'utf8').trim().split('\n'), [
    'agent -s',
    'add -',
    'add -D',
    'agent -k',
  ]);
  assert.deepEqual(sockets(r.home), []);
  assert.deepEqual(sockets(r.tmp), []);
});

test('an agent that cannot be stopped fails the wrapper with fixed words', () => {
  const env = { PRIVATE_DEPLOY_KEY: KEY_TEXT, PRIVATE_REPO: REPO };
  const r = wrapper(['publish', join(tmpdir(), 'collect-ssh-absent')], env, { failKill: true });
  const pid = existsSync(r.pidFile) ? Number(readFileSync(r.pidFile, 'utf8').trim()) : 0;
  try {
    assert.ok(pid > 0, 'precondition: the stand-in was asked to stop the agent');
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, '');
    assert.equal(
      r.stderr,
      [
        'collect-ssh: failed: the deploy key was not accepted',
        'collect-ssh: failed: the SSH agent was not stopped',
        '',
      ].join('\n'),
    );
  } finally {
    if (pid > 0) process.kill(pid, 'SIGTERM');
  }
});
