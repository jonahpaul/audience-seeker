// Self-test for agent-guard.mjs. Run: node --test scripts/agent-guard.selftest.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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

// Worktrees of the project, where the harness puts them. The project gets a
// first commit, then two real git worktrees, each with its own index:
//   one    tests/unit/tracked.tmp is tracked (from the commit), wt-tracked.tmp
//          is tracked in its index only, main-only.tmp and scratch.tmp are not
//          tracked here (main-only.tmp is tracked in the project's index only)
//          and Renamed.tmp is tracked under that name but renamed on disk to
//          renamed.tmp (a rename that changed only the case)
//   two    another worktree, which a session in one may not touch
//   gone   a worktree whose folder was removed
//   plain  a folder that is not a git worktree
//   escape a link under the worktrees folder to a folder outside the project
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd,
    env: gitEnv,
    stdio: 'pipe',
  });
git(root, 'commit', '-q', '--no-gpg-sign', '-m', 'first');
const worktrees = join(root, '.claude/worktrees');
mkdirSync(worktrees, { recursive: true });
const one = join(worktrees, 'one');
const two = join(worktrees, 'two');
const plain = join(worktrees, 'plain');
const gone = join(worktrees, 'gone');
for (const wt of [one, two, gone]) git(root, 'worktree', 'add', '-q', '--detach', wt);
rmSync(gone, { recursive: true, force: true });
const readFiles = ['CLAUDE.md', 'package.json', 'tsconfig.json', 'vite.config.ts', '.node-version'];
for (const top of [one, two, plain]) {
  for (const d of ['tests/unit', 'docs', 'config', 'src/domain'])
    mkdirSync(join(top, d), { recursive: true });
  for (const f of [
    ...readFiles,
    'private-notes.md',
    'docs/spec.md',
    'config/sources.json',
    'src/domain/score.ts',
    'tests/unit/a.test.ts',
    'tests/unit/scratch.tmp',
    'tests/unit/wt-tracked.tmp',
    'tests/unit/main-only.tmp',
  ])
    writeFileSync(join(top, f), 'x\n');
}
git(one, 'add', 'tests/unit/wt-tracked.tmp');
renameSync(join(one, 'tests/unit/Renamed.tmp'), join(one, 'tests/unit/renamed.tmp'));
writeFileSync(join(root, 'tests/unit/main-only.tmp'), 'x\n');
git(root, 'add', 'tests/unit/main-only.tmp');
symlinkSync(join(root, 'src'), join(one, 'tests/link-to-main-src'));
symlinkSync(join(root, 'src/domain/score.ts'), join(one, 'tests/unit/link-to-main-score.tmp'));
symlinkSync(join(two, 'tests'), join(one, 'tests/link-to-two'));
symlinkSync(noRepo, join(worktrees, 'escape'));
const oneLink = join(noRepo, 'link-to-one');
symlinkSync(one, oneLink);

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

// '..' after a symlinked folder: by text tests/src/..., but the kernel follows
// tests/link-to-src to src/ first and then goes up to the project folder.
const viaLink = (top, link) => `${top}/tests/${link}/../src`;
/** @type {Array<[expected: string, tool: string, input: Record<string, unknown>, cwd: unknown]>} */
const sessionDotDot = [];
for (const [top, link, cwd] of [
  [root, 'link-to-src', root],
  [one, 'link-to-main-src', one],
]) {
  const file = `${viaLink(top, link)}/domain/score.ts`;
  sessionDotDot.push(
    ['deny', 'Read', { file_path: file }, cwd],
    ['deny', 'Read', { file_path: `tests/${link}/../src/domain/score.ts` }, cwd],
    ['deny', 'Write', { file_path: file, content: '' }, cwd],
    ['deny', 'Edit', { file_path: file }, cwd],
    ['deny', 'Grep', { pattern: 'score', path: viaLink(top, link) }, cwd],
    ['deny', 'Glob', { pattern: '**/*.ts', path: viaLink(top, link) }, cwd],
  );
}

// File patterns that could start an absolute path inside an alternative.
cases.push(
  ['allow', 'Glob', { pattern: '{unit,property}/**/*.test.ts', path: join(root, 'tests') }],
  ['allow', 'Grep', { pattern: 'x', path: join(root, 'tests'), glob: '**/{a,b}/*.ts' }],
  ...[
    `{${join(root, 'src')}/**,x}`,
    `{x,${join(root, 'src')}/**}`,
    '{x, /etc/**}',
    '{x,{y,/etc/**}}',
    '{\\/etc/**,x}',
    '{x,\\ /etc/**}',
    '@(/etc/**)',
    '+(x|/etc/**)',
    ' /etc/**',
  ].flatMap((pattern) => [
    ['deny', 'Glob', { pattern, path: join(root, 'tests') }],
    ['deny', 'Grep', { pattern: 'x', path: join(root, 'tests'), glob: pattern }],
  ]),
);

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

// Sessions whose folder is not the project folder, in groups. Each case names
// the session folder cwd; the project folder is root throughout.
/** @type {Record<string, Array<[expected: string, tool: string, input: Record<string, unknown>, cwd: unknown]>>} */
const sessions = {
  // The worktree is the root, and every rule applies inside it.
  'inside a worktree': [
    ...['tests/unit/a.test.ts', 'docs/spec.md', 'config/sources.json', ...readFiles].map((f) => [
      'allow',
      'Read',
      { file_path: join(one, f) },
      one,
    ]),
    ['allow', 'Read', { file_path: 'tests/unit/a.test.ts' }, one],
    ['allow', 'Grep', { pattern: 'expect', path: join(one, 'tests') }, one],
    ['allow', 'Glob', { pattern: '**/*.test.ts', path: join(one, 'tests') }, one],
    ['deny', 'Read', { file_path: join(one, 'src/domain/score.ts') }, one],
    ['deny', 'Read', { file_path: 'src/domain/score.ts' }, one],
    ['deny', 'Read', { file_path: join(one, 'private-notes.md') }, one],
    ['deny', 'Grep', { pattern: 'score', path: one }, one],
    ['deny', 'Glob', { pattern: '../src/**', path: join(one, 'tests') }, one],
    ['allow', 'Write', { file_path: join(one, 'tests/unit/new.test.ts'), content: '' }, one],
    ['allow', 'Write', { file_path: 'tests/unit/new.test.ts', content: '' }, one],
    ['allow', 'Edit', { file_path: join(one, 'tests/fixtures/deep/new.json') }, one],
    ['deny', 'Write', { file_path: join(one, 'src/domain/score.ts'), content: '' }, one],
    ['deny', 'Write', { file_path: join(one, 'docs/spec.md'), content: '' }, one],
    ['deny', 'Edit', { file_path: join(one, 'vite.config.ts') }, one],
    ['deny', 'Write', { file_path: join(one, 'CLAUDE.md'), content: '' }, one],
    ['allow', 'Bash', { command: 'vp test run tests/unit/a.test.ts' }, one],
    ['allow', 'Bash', { command: 'vp run check:types' }, one],
    ['allow', 'Bash', { command: 'vp check' }, one],
    ['deny', 'Bash', { command: 'cat src/domain/score.ts' }, one],
    // from a folder inside the worktree, the root is still the worktree
    ['allow', 'Read', { file_path: join(one, 'tests/unit/a.test.ts') }, join(one, 'docs')],
    ['deny', 'Read', { file_path: join(root, 'tests/unit/a.test.ts') }, join(one, 'docs')],
  ],
  // Neither the project folder nor another worktree is inside the root.
  'outside its worktree': [
    ['deny', 'Read', { file_path: join(root, 'tests/unit/scratch.tmp') }, one],
    ['deny', 'Read', { file_path: join(root, 'docs') }, one],
    ['deny', 'Read', { file_path: join(root, 'CLAUDE.md') }, one],
    ['deny', 'Read', { file_path: join(root, 'src/domain/score.ts') }, one],
    ['deny', 'Grep', { pattern: 'expect', path: join(root, 'tests') }, one],
    ['deny', 'Glob', { pattern: '**', path: join(root, 'tests') }, one],
    ['deny', 'Write', { file_path: join(root, 'tests/unit/new.test.ts'), content: '' }, one],
    ['deny', 'Write', { file_path: join(root, 'src/domain/score.ts'), content: '' }, one],
    ['deny', 'Read', { file_path: join(two, 'tests/unit/a.test.ts') }, one],
    ['deny', 'Write', { file_path: join(two, 'tests/unit/new.test.ts'), content: '' }, one],
    ['deny', 'Read', { file_path: join(one, 'tests/../../two/tests/unit/a.test.ts') }, one],
    // links inside the worktree that lead out of it
    ['deny', 'Read', { file_path: join(one, 'tests/link-to-main-src/domain/score.ts') }, one],
    ['deny', 'Write', { file_path: join(one, 'tests/link-to-main-src/domain/x.ts') }, one],
    ['deny', 'Read', { file_path: join(one, 'tests/link-to-two/unit/a.test.ts') }, one],
    ['deny', 'Bash', { command: `rm ${join(root, 'tests/unit/scratch.tmp')}` }, one],
    ['deny', 'Bash', { command: `rm ${join(two, 'tests/unit/scratch.tmp')}` }, one],
    ['deny', 'Bash', { command: 'rm tests/link-to-main-src/domain/score.ts' }, one],
    ['deny', 'Bash', { command: 'rm tests/link-to-two/unit/scratch.tmp' }, one],
    ['deny', 'Bash', { command: 'rm tests/unit/link-to-main-score.tmp' }, one],
    // a session in the project folder may not touch a worktree
    ['deny', 'Read', { file_path: join(one, 'tests/unit/a.test.ts') }, root],
    ['deny', 'Write', { file_path: join(one, 'tests/unit/new.test.ts'), content: '' }, root],
    ['deny', 'Bash', { command: 'rm .claude/worktrees/one/tests/unit/scratch.tmp' }, root],
  ],
  // rm: the session folder must be the worktree root, and its own index decides.
  'rm in a worktree': [
    ['allow', 'Bash', { command: 'rm tests/unit/scratch.tmp' }, one],
    ['allow', 'Bash', { command: `rm -f ${join(one, 'tests/unit/scratch.tmp')}` }, one],
    ['allow', 'Bash', { command: 'rm tests/unit/main-only.tmp' }, one], // tracked only in the project
    ['deny', 'Bash', { command: 'rm tests/unit/tracked.tmp' }, one], // tracked in both
    ['deny', 'Bash', { command: 'rm tests/unit/wt-tracked.tmp' }, one], // tracked only here
    ['deny', 'Bash', { command: 'rm tests/unit/renamed.tmp' }, one], // tracked under another case
    ['deny', 'Bash', { command: 'rm tests/unit/Renamed.tmp' }, one],
    ['deny', 'Bash', { command: 'rm tests/unit/scratch.tmp' }, join(one, 'tests')],
    ['deny', 'Bash', { command: 'rm tests/unit/scratch.tmp' }, join(one, 'docs')],
  ],
  // The session folder is resolved before it is judged.
  'a worktree spelled another way': [
    ['allow', 'Read', { file_path: join(one, 'tests/unit/a.test.ts') }, oneLink],
    ['allow', 'Read', { file_path: 'tests/unit/a.test.ts' }, oneLink],
    ['deny', 'Read', { file_path: join(root, 'tests/unit/a.test.ts') }, oneLink],
    ['allow', 'Bash', { command: 'rm tests/unit/scratch.tmp' }, oneLink],
    ['allow', 'Bash', { command: 'rm tests/unit/scratch.tmp' }, join(one, 'docs/..')],
    ['deny', 'Bash', { command: 'rm tests/unit/wt-tracked.tmp' }, oneLink],
  ],
  // None of these is a worktree root: the session is judged as one in the
  // project folder, so nothing under .claude/ is reachable, and rm is refused
  // because the session folder is not the project folder.
  // Under the worktrees folder, as written or after resolving, but no worktree
  // root can be resolved from it: every tool is denied, even the main tests/.
  'a session folder under the worktrees folder that is no worktree': [
    worktrees,
    join(worktrees, 'ghost'), // missing
    join(realpathSync(root), '.claude/worktrees/ghost'), // missing, the resolved spelling
    join(rootLink, '.claude/worktrees/ghost'), // missing, through a link to the project
    gone, // a worktree whose folder was removed
    join(worktrees, 'escape'), // a link that leads out of the project
    join(one, 'tests/link-to-main-src'), // a link inside a worktree that leads out
  ].flatMap((cwd) => [
    ['deny', 'Read', { file_path: join(root, 'tests/unit/a.test.ts') }, cwd],
    ['deny', 'Write', { file_path: join(root, 'tests/unit/new.test.ts'), content: '' }, cwd],
    ['deny', 'Read', { file_path: join(one, 'tests/unit/a.test.ts') }, cwd],
    ['deny', 'Read', { file_path: join(noRepo, 'tests/unit/scratch.tmp') }, cwd],
    ['deny', 'Read', { file_path: 'tests/unit/scratch.tmp' }, cwd],
    ['deny', 'Bash', { command: 'vp check' }, cwd],
    ['deny', 'Bash', { command: 'rm tests/unit/scratch.tmp' }, cwd],
  ]),
  // A session folder that is not a string is judged as one in the project
  // folder, as before worktrees were known; rm needs it, so rm is refused.
  'a session folder that is not a string': [42, {}, null].flatMap((cwd) => [
    ['allow', 'Read', { file_path: join(root, 'tests/unit/a.test.ts') }, cwd],
    ['deny', 'Read', { file_path: join(one, 'tests/unit/a.test.ts') }, cwd],
    ['deny', 'Write', { file_path: join(one, 'tests/unit/new.test.ts'), content: '' }, cwd],
    ['deny', 'Bash', { command: 'rm tests/unit/scratch.tmp' }, cwd],
  ]),
  // '..' after a symlinked folder, in a worktree and in the project folder.
  "a path with '..'": sessionDotDot,
  // A plain folder under the worktrees folder confines the session to itself
  // like a worktree, but git does not answer for it, so rm is refused there.
  'a plain folder under the worktrees folder': [
    ['allow', 'Read', { file_path: join(plain, 'tests/unit/a.test.ts') }, plain],
    ['allow', 'Write', { file_path: join(plain, 'tests/unit/new.test.ts'), content: '' }, plain],
    ['deny', 'Read', { file_path: join(plain, 'src/domain/score.ts') }, plain],
    ['deny', 'Read', { file_path: join(root, 'tests/unit/a.test.ts') }, plain],
    ['deny', 'Read', { file_path: join(one, 'tests/unit/a.test.ts') }, plain],
    ['deny', 'Bash', { command: 'rm tests/unit/scratch.tmp' }, plain],
  ],
};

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

  // Longer paths first: every worktree path begins with the project's.
  const short = (value) =>
    String(JSON.stringify(value))
      .replaceAll(oneLink, '<link-to-one>')
      .replaceAll(worktrees, '<wt>')
      .replaceAll(noRepo, '<norepo>')
      .replaceAll(root, '<root>');
  for (const [group, list] of Object.entries(sessions)) {
    for (const [expected, tool, input, cwd] of list) {
      test(`${group}: ${expected}: ${tool} ${short(input).slice(0, 60)} from ${short(cwd)}`, async () => {
        assert.equal(await decide(tool, input, undefined, { cwd }), expected);
      });
    }
  }

  test('rm in a worktree asks its own index, whatever GIT_ variables the hook inherits', async () => {
    // The project's repository would call main-only.tmp tracked, wt-tracked.tmp not.
    const env = { GIT_DIR: join(root, '.git'), GIT_WORK_TREE: root };
    const mainOnly = { command: 'rm tests/unit/main-only.tmp' };
    assert.equal(await decide('Bash', mainOnly, undefined, { cwd: one, env }), 'allow');
    const wtTracked = { command: 'rm tests/unit/wt-tracked.tmp' };
    assert.equal(await decide('Bash', wtTracked, undefined, { cwd: one, env }), 'deny');
  });

  test('a session folder under the worktrees folder that is no worktree is named in the denial', async () => {
    const input = { tool_name: 'Bash', tool_input: { command: 'vp check' } };
    const r = await hook(JSON.stringify({ ...input, cwd: join(worktrees, 'ghost') }));
    assert.match(r.stdout, /the session folder is not a usable worktree/);
  });

  test('a denial for a path outside the worktree names the root', async () => {
    for (const [tool, file_path] of [
      ['Read', join(root, 'tests/unit/a.test.ts')],
      ['Write', join(root, 'tests/unit/new.test.ts')],
    ]) {
      const r = await hook(
        JSON.stringify({ tool_name: tool, tool_input: { file_path }, cwd: one }),
      );
      assert.match(r.stdout, /This session's root is \.claude\/worktrees\/one\//);
    }
    const inside = {
      tool_name: 'Read',
      tool_input: { file_path: join(one, 'src/x.ts') },
      cwd: one,
    };
    assert.doesNotMatch((await hook(JSON.stringify(inside))).stdout, /session's root/);
  });
});
