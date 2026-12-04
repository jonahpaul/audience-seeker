// Self-test for the secret scan: scripts/secret-scan.sh plus .betterleaks.toml.
// Run: node --test scripts/secret-scan.selftest.mjs   (needs betterleaks on PATH)
// Every fake credential is assembled at run time, so this file holds nothing
// that looks like one. All names are invented.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const rnd = 'q7Zk2mW9xB4vN8pL1cR6tY3hJ5dF0gSa'; // 32 mixed characters, not a credential
const gitEnv = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

// A throwaway project folder holding a copy of the scan setup.
function project(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'secret-scan-selftest-'));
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

function scan(dir, args = ['all'], env = {}) {
  const full = { ...process.env, ...gitEnv, GIT_CEILING_DIRECTORIES: dirname(dir), ...env };
  if (!('CIVIC_PRIVATE_DIR' in env)) delete full.CIVIC_PRIVATE_DIR;
  const r = spawnSync('sh', [join(dir, 'scripts/secret-scan.sh'), ...args], {
    cwd: dir,
    env: full,
    encoding: 'utf8',
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

function git(dir, ...args) {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd: dir,
    env: { ...process.env, ...gitEnv },
    stdio: 'pipe',
  });
}

function privateDir(terms = true) {
  const dir = mkdtempSync(join(tmpdir(), 'secret-scan-private-'));
  if (terms) {
    write(dir, {
      'config/private-terms.toml': [
        'title = "private terms"',
        '[[rules]]',
        'id = "private-term"',
        "regex = '''(?i)\\b(?:mara[\\s_-]*quill|harbor[\\s_-]*vale[\\s_-]*club)\\b'''",
        '[[rules]]',
        'id = "private-term-path"',
        "path = '''(?i)(?:mara[\\s_-]*quill|harbor[\\s_-]*vale[\\s_-]*club)'''",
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
  rmSync(dir, { recursive: true });
});

for (const [name, text] of Object.entries(fakes)) {
  test(`${name}: found, and the value is not printed`, () => {
    const dir = project({ 'config/thing.txt': `first line\n${text}\n` });
    const r = scan(dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FOUND config\/thing\.txt:\d+ {2}\S+/);
    assert.ok(!r.out.includes(rnd.slice(0, 12)), 'output must not contain the value');
    rmSync(dir, { recursive: true });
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
  rmSync(dir, { recursive: true });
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
    rmSync(dir, { recursive: true });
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
  rmSync(dir, { recursive: true });
});

test('an ignore file is refused, in every mode', () => {
  for (const name of ['.betterleaksignore', '.gitleaksignore']) {
    const dir = project({
      'a.txt': `x\n${pat}\n`,
      MSG: 'fix: thing\n',
      [name]: `a.txt:github-pat:2\n${name}:forbidden-file:0\n`,
    });
    for (const args of [['all'], ['staged'], ['message', 'MSG'], ['branch']]) {
      const r = scan(dir, args);
      assert.equal(r.status, 1, `${name} ${args[0]}: ${r.out}`);
      assert.match(r.out, /is not allowed in this repository/);
    }
    rmSync(dir, { recursive: true });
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
  rmSync(dir, { recursive: true });
});

test('a staged forbidden file fails even when .gitignore was bypassed', () => {
  const dir = project({ '.gitignore': '.env\n', '.env': 'HARMLESS=1\n' });
  git(dir, 'init', '-q', '-b', 'work');
  git(dir, 'add', '-f', '.env');
  const r = scan(dir, ['staged']);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FOUND \.env:\d+ {2}forbidden-file/);
  rmSync(dir, { recursive: true });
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
  rmSync(dir, { recursive: true });
});

test('private terms are found in content, file names, commit messages and branch names', () => {
  const priv = privateDir();
  const env = { CIVIC_PRIVATE_DIR: priv };
  const dir = project({
    'a.md': 'Fixture for mara_quill here.\n',
    'b.md': 'Unrelated quilting.\n',
  });
  const content = scan(dir, ['all'], env);
  assert.equal(content.status, 1, content.out);
  assert.match(content.out, /FOUND a\.md:1 {2}private-term/);
  assert.ok(!/b\.md/.test(content.out));
  assert.ok(!/mara|quill/i.test(content.out), 'output must not contain the term');
  assert.equal(scan(dir).status, 0, 'without the private folder the same tree passes');
  rmSync(join(dir, 'a.md'));
  assert.match(scan(dir, ['all'], env).out, /credentials and private terms/);

  write(dir, { 'harborvaleclub.json': '{}\n' });
  assert.match(scan(dir, ['all'], env).out, /private-term-path/);
  rmSync(join(dir, 'harborvaleclub.json'));

  write(dir, {
    MSG: 'fix: matcher for Mara Quill items\n',
    OK: 'fix: matcher\n# Mara Quill in a comment line\n',
  });
  assert.equal(scan(dir, ['message', 'MSG'], env).status, 1);
  assert.equal(scan(dir, ['message', 'OK'], env).status, 0);

  git(dir, 'init', '-q', '-b', 'feat/mara-quill-feed');
  assert.equal(scan(dir, ['branch'], env).status, 1);
  git(dir, 'checkout', '-q', '-b', 'feat/feed-adapter');
  assert.equal(scan(dir, ['branch'], env).status, 0);
  rmSync(dir, { recursive: true });
  rmSync(priv, { recursive: true });
});

test('a commit message holding a credential fails', () => {
  const dir = project({ MSG: `chore: rotate ${pat}\n` });
  const r = scan(dir, ['message', 'MSG']);
  assert.equal(r.status, 1, r.out);
  assert.ok(!r.out.includes(rnd.slice(0, 12)));
  rmSync(dir, { recursive: true });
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
  rmSync(dir, { recursive: true });
  rmSync(noTerms, { recursive: true });
});
