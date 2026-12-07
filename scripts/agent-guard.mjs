#!/usr/bin/env node
// PreToolUse guard for the test-author subagent (.claude/agents/test-author.md).
//
// The test author works from the specification and its brief, not from the
// code under test, and changes nothing outside tests/. A prompt line can be
// ignored; this hook cannot.
//
//   Read, Grep, Glob   only inside READ_DIRS and READ_FILES
//   Write, Edit        only inside WRITE_DIRS
//   Bash               only the commands in BASH_ALLOWED, and BASH_RM for a
//                      file that removable() accepts
//
// Anything else, and any input this script cannot understand, is denied.
//
// Every rule is judged against one root folder. A session whose folder is, or
// lies inside, a worktree at <project>/.claude/worktrees/<name> has that
// worktree as its root; every other session has the project folder. Nothing
// outside the root is readable, writable or removable.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const READ_DIRS = ['tests', 'docs', 'config'];
const READ_FILES = [
  'CLAUDE.md',
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  '.node-version',
];
const WRITE_DIRS = ['tests'];
const BASH_ALLOWED = [/^vp test run(?: tests\/[\w./-]+)*$/, /^vp run check:types$/, /^vp check$/];
// rm, optionally -f, then plain paths: no quotes, escapes, globs, expansions,
// whitespace or operators, and none that starts with '-'.
const BASH_RM = /^rm(?: -f)?((?: [\w./][\w./-]*)+)$/;

function deny(reason) {
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `test-author guard: ${reason}`,
      },
    }),
  );
  process.exit(0);
}

// Resolve symlinks for the part of the path that exists, so a link cannot
// lead out of an allowed folder.
function real(path) {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(real(parent), basename(path));
}

const WORKTREES = ['.claude', 'worktrees'];

// Whether path is the folder dir or lies beneath it.
function within(dir, path) {
  const rel = relative(dir, path);
  return rel === '' || !(rel.startsWith('..') || isAbsolute(rel));
}

// The worktree folder that holds the session folder cwd, or null for a session
// in the project folder. Both paths are resolved first, so a link cannot make
// a folder elsewhere look like a worktree. The worktree name is the one path
// segment below WORKTREES. A session folder under WORKTREES, as written or
// after resolving, from which no worktree can be resolved (the folder itself,
// a name that is missing, a link that leads elsewhere, an error) denies every
// tool. A plain folder there (not a git worktree) is still its own root: it
// confines the session to itself, and rm is refused in it because git does
// not answer for it (see removable()). A cwd that is not a string is judged
// as a session in the project folder, as before worktrees were known.
function worktreeOf(project, cwd) {
  if (typeof cwd !== 'string' || cwd === '') return null;
  const bases = [join(resolve(project), ...WORKTREES)];
  const spellings = [resolve(cwd)];
  let worktree = null;
  try {
    const base = join(realpathSync.native(project), ...WORKTREES);
    bases.push(base);
    spellings.push(real(resolve(cwd)));
    const rel = relative(base, realpathSync.native(cwd));
    if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) {
      worktree = join(base, rel.split(sep)[0]);
    }
  } catch {
    worktree = null;
  }
  if (!worktree && bases.some((b) => spellings.some((s) => within(b, s)))) {
    deny('the session folder is not a usable worktree');
  }
  return worktree;
}

function place(root, target) {
  if (typeof target !== 'string' || target === '') return null;
  const rel = relative(real(root), real(resolve(root, target)));
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;
  return rel.split(sep);
}

// rm takes at most RM_MAX_PATHS paths and RM_BUDGET_MS in total, so the hook
// ends well inside its own time limit.
const RM_MAX_PATHS = 20;
const RM_BUDGET_MS = 15_000;

// Letter case and Unicode form do not tell two names apart for this check: a
// disk that ignores case opens either, and macOS may return a decomposed name.
const fold = (name) => name.normalize('NFKC').toLowerCase().normalize('NFKC');

// Why these paths may not be removed from the session folder cwd, or null when
// they may. The test author may remove only its own scratch files: regular
// files (not folders, not symlinks) under WRITE_DIRS that git does not track
// under any letter case. Removing a tracked file stays the lead's decision.
function removable(root, cwd, paths) {
  const started = Date.now();
  if (paths.length > RM_MAX_PATHS) return `at most ${RM_MAX_PATHS} paths at a time`;
  let top;
  try {
    top = realpathSync.native(root);
    // The shell resolves relative paths against the session's folder, the
    // guard against the project root; they must be the same folder.
    if (typeof cwd !== 'string' || realpathSync.native(cwd) !== top) {
      return 'the session folder is not the project folder';
    }
  } catch {
    return 'the project or session folder cannot be checked';
  }
  const names = [];
  for (const path of paths) {
    const parts = place(root, path);
    if (!parts || !WRITE_DIRS.includes(parts[0])) return `${path} is not under tests/`;
    const target = resolve(root, path);
    try {
      // lstat does not follow a symlink in the last part of the path. resolve()
      // drops a trailing slash, which names a folder, so check for it here.
      if (path.endsWith('/') || !lstatSync(target).isFile()) return `${path} is not a regular file`;
      // Both the path as written and as stored on disk are compared below.
      names.push(parts.join('/'), relative(top, realpathSync.native(target)).split(sep).join('/'));
    } catch {
      return `${path} does not exist or cannot be checked`;
    }
  }
  // One git call lists every path in the root's own index (a worktree has its
  // own). GIT_ variables that could point git elsewhere are dropped (a hook may
  // set GIT_INDEX_FILE), and git may not look above the root for a repository:
  // a folder that is not itself a repository or worktree would otherwise be
  // answered for by an enclosing one, in which none of its files is tracked.
  // Anything but a clean listing, including no git at all, denies.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')),
  );
  env.GIT_CEILING_DIRECTORIES = dirname(top);
  const git = spawnSync('git', ['ls-files', '-z'], {
    cwd: top,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 64 * 1024 * 1024,
    timeout: Math.max(1, RM_BUDGET_MS - (Date.now() - started)),
  });
  if (git.error || git.status !== 0 || typeof git.stdout !== 'string') {
    return 'could not ask git whether it is tracked';
  }
  const tracked = new Set(git.stdout.split('\0').map(fold));
  const hit = names.find((name) => tracked.has(fold(name)));
  if (hit) return `${hit} is tracked by git`;
  if (Date.now() - started > RM_BUDGET_MS) return 'the check took too long';
  return null;
}

// A hook that crashes does not block the tool. Any error denies instead, on
// stdout as a decision and through exit code 2, which blocks on its own.
process.on('uncaughtException', (error) => {
  const reason = `test-author guard: unexpected ${error?.name ?? 'error'}`;
  process.stderr.write(`${reason}\n`);
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    }),
  );
  process.exit(2);
});

let input;
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  deny('could not read the hook input');
}
if (typeof input !== 'object' || input === null) deny('could not read the hook input');
const project = process.env.CLAUDE_PROJECT_DIR || input.cwd;
const tool = input.tool_name;
const args = input.tool_input ?? {};
if (typeof project !== 'string' || project === '') deny('no project folder');
const worktree = worktreeOf(project, input.cwd);
const root = worktree ?? project;
// Said when a worktree session names a path outside its worktree.
const outside = (parts) =>
  worktree && !parts ? ` This session's root is ${join(...WORKTREES, basename(worktree))}/.` : '';

// '..' is refused in every path before resolving: resolve() removes it by text,
// while the kernel first follows a symlinked folder and then goes up from its
// target, so the guard would check one file and the tool open another.
const target = tool === 'Grep' || tool === 'Glob' ? args.path : args.file_path;
if (typeof target === 'string' && target.includes('..')) deny("paths may not contain '..'");

if (tool === 'Read' || tool === 'Grep' || tool === 'Glob') {
  const parts = place(root, tool === 'Read' ? args.file_path : args.path);
  const ok =
    parts &&
    (READ_DIRS.includes(parts[0]) || (parts.length === 1 && READ_FILES.includes(parts[0])));
  if (!ok) {
    deny(
      `you may read only ${READ_DIRS.map((d) => `${d}/`).join(', ')} and ${READ_FILES.join(', ')}; searches need an explicit path inside one of those folders. If the brief left out something you need from the code, say so in your report.${outside(parts)}`,
    );
  }
  // Glob's pattern and Grep's glob choose files; Grep's pattern is a regex and may contain anything.
  // A pattern may not contain '..', nor a '/' that could begin an absolute path:
  // one at the start or after an opening brace, comma, parenthesis or bar (the
  // start of an alternative), with only whitespace or backslashes between.
  const filePattern = tool === 'Glob' ? args.pattern : tool === 'Grep' ? args.glob : undefined;
  if (
    typeof filePattern === 'string' &&
    (filePattern.includes('..') || /(?:^|[{,(|])[\s\\]*\//.test(filePattern))
  ) {
    deny('file patterns may not leave the folder');
  }
} else if (tool === 'Write' || tool === 'Edit') {
  const parts = place(root, args.file_path);
  if (!parts || !WRITE_DIRS.includes(parts[0])) {
    deny(`you may write only under tests/${outside(parts) && `.${outside(parts)}`}`);
  }
} else if (tool === 'Bash') {
  // Only plain spaces and one line feed are dropped from the ends. trim() would
  // also drop characters the shell keeps as part of a word (\r, U+00A0 and
  // more), so the guard would check one path while rm removed another.
  const raw = typeof args.command === 'string' ? args.command : '';
  const command = raw.replace(/^ *\n? */, '').replace(/ *\n? *$/, '');
  // '..' is refused before resolving: resolve() removes it by text, while the
  // kernel first follows a symlinked folder and then goes up from its target.
  const rm = command.includes('..') ? null : BASH_RM.exec(command);
  if (rm) {
    const why = removable(root, input.cwd, rm[1].slice(1).split(' '));
    if (why) deny(`rm only removes untracked files of your own under tests/: ${why}`);
  } else if (command.includes('..') || !BASH_ALLOWED.some((p) => p.test(command))) {
    deny(
      'you may run only: vp test run [tests/...], vp run check:types, vp check, rm [-f] tests/<untracked file>',
    );
  }
} else {
  deny(`tool ${String(tool)} is not available to the test author`);
}
