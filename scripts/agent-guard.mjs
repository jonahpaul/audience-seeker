#!/usr/bin/env node
// PreToolUse guard for the test-author subagent (.claude/agents/test-author.md).
//
// The test author works from the specification and its brief, not from the
// code under test, and changes nothing outside tests/. A prompt line can be
// ignored; this hook cannot.
//
//   Read, Grep, Glob   only inside READ_DIRS and READ_FILES
//   Write, Edit        only inside WRITE_DIRS
//   Bash               only the commands in BASH_ALLOWED
//
// Anything else, and any input this script cannot understand, is denied.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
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

function place(root, target) {
  if (typeof target !== 'string' || target === '') return null;
  const rel = relative(real(root), real(resolve(root, target)));
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;
  return rel.split(sep);
}

let input;
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  deny('could not read the hook input');
}
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd;
const tool = input.tool_name;
const args = input.tool_input ?? {};
if (typeof root !== 'string' || root === '') deny('no project folder');

if (tool === 'Read' || tool === 'Grep' || tool === 'Glob') {
  const parts = place(root, tool === 'Read' ? args.file_path : args.path);
  const ok =
    parts &&
    (READ_DIRS.includes(parts[0]) || (parts.length === 1 && READ_FILES.includes(parts[0])));
  if (!ok) {
    deny(
      `you may read only ${READ_DIRS.map((d) => `${d}/`).join(', ')} and ${READ_FILES.join(', ')}; searches need an explicit path inside one of those folders. If the brief left out something you need from the code, say so in your report.`,
    );
  }
  // Glob's pattern and Grep's glob choose files; Grep's pattern is a regex and may contain anything.
  const filePattern = tool === 'Glob' ? args.pattern : tool === 'Grep' ? args.glob : undefined;
  if (
    typeof filePattern === 'string' &&
    (filePattern.includes('..') || filePattern.startsWith('/'))
  ) {
    deny('file patterns may not leave the folder');
  }
} else if (tool === 'Write' || tool === 'Edit') {
  const parts = place(root, args.file_path);
  if (!parts || !WRITE_DIRS.includes(parts[0])) deny('you may write only under tests/');
} else if (tool === 'Bash') {
  const command = typeof args.command === 'string' ? args.command.trim() : '';
  if (command.includes('..') || !BASH_ALLOWED.some((p) => p.test(command))) {
    deny('you may run only: vp test run [tests/...], vp run check:types, vp check');
  }
} else {
  deny(`tool ${String(tool)} is not available to the test author`);
}
