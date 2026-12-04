// Self-test for the secret scan: scripts/secret-scan.sh plus .betterleaks.toml.
// Run: node --test scripts/secret-scan.selftest.mjs   (needs betterleaks on PATH)
// Every fake credential and the invented private term are assembled at run
// time, so this file holds nothing that a scan of it would find. All names are
// invented.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const rnd = 'q7Zk2mW9xB4vN8pL1cR6tY3hJ5dF0gSa'; // 32 mixed characters, not a credential
const gitEnv = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const term = (sep) => ['Tovrik', 'Ambersall'].join(sep); // the invented private term
const club = ['harbor', 'vale', 'club'].join(''); // a second one, for file names
const noTerm = /tovrik|ambersall/i;

// Every temporary folder is registered when it is made and removed by the one
// after() hook below, so a failed assertion cannot leave one behind.
const temps = [];
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

// A throwaway project folder holding a copy of the scan setup.
function project(files = {}) {
  const dir = tempDir('secret-scan-selftest-');
  mkdirSync(join(dir, 'scripts'));
  for (const f of ['scripts/secret-scan.sh', '.betterleaks.toml', '.betterleaks-report.tmpl']) {
    copyFileSync(join(repoRoot, f), join(dir, f));
  }
  chmodSync(join(dir, 'scripts/secret-scan.sh'), 0o755);
  write(dir, files);
  return dir;
}

function write(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
}

// input is what the wrapper reads on stdin; without it stdin is empty.
function scan(dir, args = ['all'], env = {}, input = '') {
  const full = { ...process.env, ...gitEnv, GIT_CEILING_DIRECTORIES: dirname(dir), ...env };
  if (!('CIVIC_PRIVATE_DIR' in env)) delete full.CIVIC_PRIVATE_DIR;
  const r = spawnSync('sh', [join(dir, 'scripts/secret-scan.sh'), ...args], {
    cwd: dir,
    env: full,
    encoding: 'utf8',
    input,
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

// One line of what git gives a pre-push hook: local ref, local sha, remote ref, remote sha.
const sha = (c) => c.repeat(40);
const pushLine = (local, remote) => `${local} ${sha('a')} ${remote} ${sha('0')}\n`;

function git(dir, ...args) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd: dir,
    env: { ...process.env, ...gitEnv },
    stdio: 'pipe',
    encoding: 'utf8',
  });
}

function privateDir(terms = true) {
  const dir = tempDir('secret-scan-private-');
  if (terms) {
    write(dir, {
      'config/private-terms.toml': [
        'title = "private terms"',
        '[[rules]]',
        'id = "private-term"',
        "regex = '''(?i)\\b(?:tovrik[\\s_-]*ambersall|harbor[\\s_-]*vale[\\s_-]*club)\\b'''",
        '[[rules]]',
        'id = "private-term-path"',
        "path = '''(?i)(?:tovrik[\\s_-]*ambersall|harbor[\\s_-]*vale[\\s_-]*club)'''",
        '',
      ].join('\n'),
    });
  }
  return dir;
}

const pat = `gh${'p'}_${rnd}${rnd.slice(0, 4)}`;
const fakes = {
  'private key': [
    '-----BEGIN OPENSSH ',
    `PRIVATE KEY-----\n${rnd}${rnd}${rnd}\n-----END OPENSSH `,
    'PRIVATE KEY-----',
  ].join(''),
  'GitHub token': pat,
  'GitHub fine-grained token': `github_${'pat'}_11ABCDEFG0${rnd.slice(0, 12)}_${rnd}${rnd.slice(0, 27)}`,
  'Claude API key': `sk-${'ant'}-api03-${(rnd + rnd + rnd).slice(0, 93)}AA`,
  'Google API key': `AI${'za'}${rnd}abc`,
  'Slack token': `xo${'xb'}-123456789012-1234567890123-${rnd.slice(0, 24)}`,
  'npm token': `np${'m'}_${rnd}${rnd.slice(0, 4)}`,
  'Cloudflare token': `CLOUDFLARE_API_TOKEN=${rnd}${rnd.slice(0, 8)}`,
  'password in a URL': `https://collector:${rnd}@host.invalid/feed`,
  'bearer token': `Authorization: Bearer ${rnd}`,
  'assigned secret': `notifier_api_key = "${rnd}"`,
  'registry auth token': `//registry.invalid/:_authToken=${rnd}`,
};

test('a clean folder passes and says private terms were not checked', () => {
  const dir = project({
    'notes.md': 'Nothing to see.\n',
    'src/a.ts': 'export const tokenCount = 3;\n',
  });
  const r = scan(dir);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /private terms were not checked/);
});

for (const [name, text] of Object.entries(fakes)) {
  test(`${name}: found, and the value is not printed`, () => {
    const dir = project({ 'config/thing.txt': `first line\n${text}\n` });
    const r = scan(dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FOUND config\/thing\.txt:\d+ {2}\S+/);
    assert.ok(!r.out.includes(rnd.slice(0, 12)), 'output must not contain the value');
  });
}

test('placeholders and references pass', () => {
  const dir = project({
    'doc.md': [
      'api_key = "<your-api-key>"',
      'token: ${{ secrets.DEPLOY_KEY }}',
      'secretName: process.env.SOME_LONG_VARIABLE_NAME',
      'https://user:${PASSWORD}@host.invalid/',
      '',
    ].join('\n'),
  });
  const r = scan(dir);
  assert.equal(r.status, 0, r.out);
});

test('a forbidden file name fails whatever it contains', () => {
  for (const name of [
    '.env',
    '.env.local',
    '.dev.vars',
    'deploy.pem',
    'id_ed25519',
    '.claude/settings.local.json',
    'secrets/a.txt',
  ]) {
    const dir = project({ [name]: 'harmless\n' });
    const r = scan(dir);
    assert.equal(r.status, 1, `${name}: ${r.out}`);
    assert.match(r.out, /forbidden-file/);
  }
});

test('an inline allow comment does not silence a finding', () => {
  const dir = project({
    'a.txt': `x\n${pat} # betterleaks:allow\n`,
    'b.txt': `x\n${pat} # gitleaks:allow\n`,
  });
  const r = scan(dir);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FOUND a\.txt:2/);
  assert.match(r.out, /FOUND b\.txt:2/);
});

test('an ignore file is refused, in every mode', () => {
  for (const name of ['.betterleaksignore', '.gitleaksignore']) {
    const dir = project({
      'a.txt': `x\n${pat}\n`,
      MSG: 'fix: thing\n',
      [name]: `a.txt:github-pat:2\n${name}:forbidden-file:0\n`,
    });
    for (const args of [['all'], ['staged'], ['message', 'MSG'], ['branch'], ['refs']]) {
      const r = scan(dir, args, {}, pushLine('refs/heads/work', 'refs/heads/work'));
      assert.equal(r.status, 1, `${name} ${args[0]}: ${r.out}`);
      assert.match(r.out, /is not allowed in this repository/);
    }
  }
});

test('staged mode reads the index, not the working tree', () => {
  const dir = project({ 'a.txt': `${pat}\n`, 'b.txt': 'clean\n' });
  git(dir, 'init', '-q', '-b', 'work');
  git(dir, 'add', 'a.txt', 'b.txt');
  writeFileSync(join(dir, 'a.txt'), 'clean now\n'); // working copy clean, index still dirty
  const dirty = scan(dir, ['staged']);
  assert.equal(dirty.status, 1, dirty.out);
  assert.match(dirty.out, /FOUND a\.txt:1/);
  git(dir, 'add', 'a.txt');
  writeFileSync(join(dir, 'b.txt'), `${pat}\n`); // working copy dirty, index clean
  assert.equal(scan(dir, ['staged']).status, 0);
});

test('a staged forbidden file fails even when .gitignore was bypassed', () => {
  const dir = project({ '.gitignore': '.env\n', '.env': 'HARMLESS=1\n' });
  git(dir, 'init', '-q', '-b', 'work');
  git(dir, 'add', '-f', '.env');
  const r = scan(dir, ['staged']);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FOUND \.env:\d+ {2}forbidden-file/);
});

test('history mode finds a credential that a later commit removed', () => {
  const dir = project({ 'ok.md': 'fine\n' });
  git(dir, 'init', '-q', '-b', 'work');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'first');
  assert.equal(scan(dir).status, 0);
  write(dir, { 'c.txt': `${pat}\n` });
  git(dir, 'add', 'c.txt');
  git(dir, 'commit', '-q', '-m', 'add');
  git(dir, 'rm', '-q', 'c.txt');
  git(dir, 'commit', '-q', '-m', 'remove');
  const r = scan(dir);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FOUND c\.txt:1 {2}\S+ {2}commit [0-9a-f]{40}/);
});

test('private terms are found in content, file names, commit messages and branch names', () => {
  const priv = privateDir();
  const env = { CIVIC_PRIVATE_DIR: priv };
  const dir = project({
    'a.md': `Fixture for ${term('_').toLowerCase()} here.\n`,
    'b.md': 'Unrelated quilting.\n',
  });
  const content = scan(dir, ['all'], env);
  assert.equal(content.status, 1, content.out);
  assert.match(content.out, /FOUND a\.md:1 {2}private-term/);
  assert.ok(!/b\.md/.test(content.out));
  assert.ok(!noTerm.test(content.out), 'output must not contain the term');
  assert.equal(scan(dir).status, 0, 'without the private folder the same tree passes');
  rmSync(join(dir, 'a.md'));
  assert.match(scan(dir, ['all'], env).out, /credentials and private terms/);

  write(dir, { [`${club}.json`]: '{}\n' });
  assert.match(scan(dir, ['all'], env).out, /private-term-path/);
  rmSync(join(dir, `${club}.json`));

  write(dir, { MSG: `fix: matcher for ${term(' ')} items\n` });
  assert.equal(scan(dir, ['message', 'MSG'], env).status, 1);

  git(dir, 'init', '-q', '-b', `feat/${term('-').toLowerCase()}-feed`);
  assert.equal(scan(dir, ['branch'], env).status, 1);
  git(dir, 'checkout', '-q', '-b', 'feat/feed-adapter');
  assert.equal(scan(dir, ['branch'], env).status, 0);
});

// Git strips lines starting with # only when it opens an editor. With
// `git commit -m` or `-F` they are kept, so the scan must read every line.
test('message mode reads every line, including lines that start with #', () => {
  const priv = privateDir();
  const env = { CIVIC_PRIVATE_DIR: priv };
  const dir = project({
    TERM: `fix: matcher\n# ${term(' ')} in a line that starts with #\n`,
    TITLE: `#12 matcher for ${term(' ')} items\n`,
    CRED: `chore: rotate\n# ${pat}\n`,
    OK: 'fix: matcher\n# a line that starts with #\n',
  });
  for (const name of ['TERM', 'TITLE']) {
    const r = scan(dir, ['message', name], env);
    assert.equal(r.status, 1, `${name}: ${r.out}`);
    assert.match(r.out, /FOUND input line \d+ {2}private-term/);
    assert.ok(!noTerm.test(r.out), 'output must not contain the term');
    assert.ok(!/ clean/.test(r.out), 'no clean line');
  }
  const cred = scan(dir, ['message', 'CRED']);
  assert.equal(cred.status, 1, cred.out);
  assert.match(cred.out, /FOUND input line 2 {2}\S+/);
  assert.ok(!cred.out.includes(rnd.slice(0, 12)), 'output must not contain the value');
  const ok = scan(dir, ['message', 'OK'], env);
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /message clean/);
});

test('message mode fails, and says nothing is clean, when the file cannot be read', () => {
  const dir = project({ 'msgdir/x': 'x\n', LOCKED: 'fix: thing\n' });
  const cases = [['MISSING'], ['msgdir']];
  if (process.getuid?.() !== 0) {
    chmodSync(join(dir, 'LOCKED'), 0o000); // root could still read it
    cases.push(['LOCKED']);
  }
  for (const [name] of cases) {
    const r = scan(dir, ['message', name]);
    assert.notEqual(r.status, 0, `${name}: ${r.out}`);
    assert.ok(!/ clean/.test(r.out), `${name}: no clean line: ${r.out}`);
  }
});

test('branch mode fails, and says nothing is clean, when git cannot name the branch', () => {
  const dir = project(); // not a git repository
  const r = scan(dir, ['branch']);
  assert.notEqual(r.status, 0, r.out);
  assert.ok(!/ clean/.test(r.out), r.out);
});

test('refs mode scans the local and remote ref names that git gives pre-push', () => {
  const priv = privateDir();
  const env = { CIVIC_PRIVATE_DIR: priv };
  const dir = project();
  const named = `refs/heads/feat/${term('-').toLowerCase()}-feed`;
  const bad = {
    'remote branch name': pushLine('HEAD', named),
    'local branch name': pushLine(named, 'refs/heads/feat/feed-adapter'),
    'tag name': pushLine(`refs/tags/${term('-')}-v1`, `refs/tags/${term('-')}-v1`),
    'second of several lines': [
      pushLine('refs/heads/main', 'refs/heads/main'),
      pushLine('refs/heads/x', named),
    ].join(''),
  };
  for (const [what, input] of Object.entries(bad)) {
    const r = scan(dir, ['refs'], env, input);
    assert.equal(r.status, 1, `${what}: ${r.out}`);
    assert.match(r.out, /FOUND input line \d+ {2}private-term/, what);
    assert.ok(!noTerm.test(r.out), `${what}: output must not contain the term`);
    assert.ok(!/ clean/.test(r.out), `${what}: no clean line`);
  }
  const neutral = pushLine('HEAD', 'refs/heads/feat/feed-adapter');
  const ok = scan(dir, ['refs'], env, neutral);
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /refs clean \(credentials and private terms\)/);
  const del = scan(dir, ['refs'], env, `(delete) ${sha('0')} refs/heads/old ${sha('b')}\n`);
  assert.equal(del.status, 0, del.out);
});

test('refs mode refuses input that is not pre-push lines', () => {
  const dir = project();
  for (const input of ['refs/heads/main\n', `a ${sha('a')} b ${sha('0')} extra\n`]) {
    const r = scan(dir, ['refs'], {}, input);
    assert.notEqual(r.status, 0, `${JSON.stringify(input)}: ${r.out}`);
    assert.ok(!/ clean/.test(r.out), r.out);
  }
});

test('history mode finds a private term or a credential held only in a commit message or a ref name', () => {
  const priv = privateDir();
  const env = { CIVIC_PRIVATE_DIR: priv };
  const dir = project({ 'ok.md': 'fine\n' });
  git(dir, 'init', '-q', '-b', 'work');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'first');
  const clean = scan(dir, ['all'], env);
  assert.equal(clean.status, 0, clean.out);
  const first = git(dir, 'rev-parse', 'HEAD').trim();

  // Each case starts from the clean first commit, changes no file, and is undone after.
  const cases = {
    'term in a commit message': () =>
      git(dir, 'commit', '-q', '--allow-empty', '-m', `fix: matcher for ${term(' ')} items`),
    'term on a # line of a commit message': () =>
      git(dir, 'commit', '-q', '--allow-empty', '-m', 'fix: matcher', '-m', `# ${term(' ')}`),
    'credential in a commit message': () =>
      git(dir, 'commit', '-q', '--allow-empty', '-m', `chore: rotate ${pat}`),
    'term in a branch name': () => git(dir, 'branch', `feat/${term('-').toLowerCase()}-feed`),
    'term in a tag name': () => git(dir, 'tag', `${term('-')}-v1`),
  };
  for (const [what, plant] of Object.entries(cases)) {
    plant();
    const r = scan(dir, ['all'], env);
    assert.equal(r.status, 1, `${what}: ${r.out}`);
    assert.match(r.out, /FOUND input line \d+ {2}\S+/, what);
    assert.ok(!noTerm.test(r.out), `${what}: output must not contain the term`);
    assert.ok(!r.out.includes(rnd.slice(0, 12)), `${what}: output must not contain the value`);
    assert.ok(!/ clean/.test(r.out), `${what}: no clean line`);
    git(dir, 'reset', '-q', '--hard', first);
    for (const ref of git(dir, 'for-each-ref', '--format=%(refname)').split('\n')) {
      if (ref && ref !== 'refs/heads/work') git(dir, 'update-ref', '-d', ref);
    }
    git(dir, 'reflog', 'expire', '--expire=now', '--all');
    const again = scan(dir, ['all'], env);
    assert.equal(again.status, 0, `${what}, after undo: ${again.out}`);
  }
});

test('a commit message holding a credential fails', () => {
  const dir = project({ MSG: `chore: rotate ${pat}\n` });
  const r = scan(dir, ['message', 'MSG']);
  assert.equal(r.status, 1, r.out);
  assert.ok(!r.out.includes(rnd.slice(0, 12)));
});

test('the scan fails closed', () => {
  const dir = project({ 'a.md': 'x\n' });
  const noTerms = privateDir(false);
  assert.notEqual(
    scan(dir, ['all'], { CIVIC_PRIVATE_DIR: noTerms }).status,
    0,
    'private folder without a term file',
  );
  assert.notEqual(scan(dir, ['nonsense']).status, 0, 'unknown mode');
  assert.notEqual(scan(dir, ['message']).status, 0, 'message mode without a file');
  rmSync(join(dir, '.betterleaks.toml'));
  assert.notEqual(scan(dir).status, 0, 'missing configuration');
  assert.equal(
    scan(project(), ['all'], { PATH: '/usr/bin:/bin' }).status,
    2,
    'scanner not installed',
  );
});
