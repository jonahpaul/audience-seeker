// The line-based workflow rules shared by the workflow rule tests (tests/tooling/workflows*.ts).
// Moved here from tests/tooling/workflows.test.ts unchanged, so that the rules can be applied to
// more than one workflow file without registering that file's tests twice.
//
// There is no YAML parser: the rules are line-based and rely on the two-space indentation the
// formatter enforces (top-level keys at column 0, jobs at 2, a job's keys at 4, steps as
// `      - ` at 6, a step's keys at 8, a step's `env:` entries at 10).
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const WORKFLOWS = fileURLToPath(new URL('../../.github/workflows/', import.meta.url));

export interface Line {
  readonly number: number; // 1-based
  readonly indent: number;
  readonly text: string; // trimmed
  readonly kind: 'blank' | 'comment' | 'node' | 'content';
  readonly owner: number; // content: the index of the key whose value it continues; else -1
}

export const KEY_LINE = /^(- )?([A-Za-z0-9_.-]+):(?:\s+(.*))?$/;

/**
 * Splits a workflow into lines. A key with a value on its line (`run: |`, `name: x`) owns the
 * deeper lines that follow it: they are its content (a block scalar or a continued value), not
 * structure. A key without a value owns nothing; its deeper lines are its children.
 */
export const parse = (source: string): ReadonlyArray<Line> => {
  const out: Array<Line> = [];
  let column = -1;
  let owner = -1;
  for (const [index, raw] of source.split('\n').entries()) {
    const line = raw.replace(/\r$/, '');
    const text = line.trim();
    const indent = line.length - line.trimStart().length;
    const number = index + 1;
    if (owner >= 0 && (text === '' || indent > column)) {
      out.push({ number, indent, text, kind: 'content', owner });
      continue;
    }
    owner = -1;
    if (text === '' || text.startsWith('#')) {
      out.push({ number, indent, text, kind: text === '' ? 'blank' : 'comment', owner });
      continue;
    }
    out.push({ number, indent, text, kind: 'node', owner });
    const match = KEY_LINE.exec(text);
    const value = match?.[3];
    if (match !== null && value !== undefined && !value.startsWith('#')) {
      column = indent + (match[1] === undefined ? 0 : 2);
      owner = index;
    }
  }
  return out;
};

export const keyOf = (line: Line | undefined): string => KEY_LINE.exec(line?.text ?? '')?.[2] ?? '';

/** The value after `key:` on a node line, without a trailing comment or quotes. */
export const valueOf = (line: Line): string => {
  const value = KEY_LINE.exec(line.text)?.[3] ?? '';
  return value.replace(/\s+#.*$/, '').replace(/^(['"])(.*)\1$/, '$2');
};

export const withoutComment = (line: Line | undefined): string => {
  return (line?.text ?? '').replace(/\s+#.*$/, '');
};

/** The line itself for a node, or the key that owns it for content. */
export const contextOf = (lines: ReadonlyArray<Line>, index: number): number => {
  const owner = lines[index]?.owner ?? -1;
  return owner >= 0 ? owner : index;
};

/** The enclosing node lines of line `index`, nearest first, as `indent:text`. */
export const chainOf = (lines: ReadonlyArray<Line>, index: number): ReadonlyArray<string> => {
  const out: Array<string> = [];
  let column = lines[index]?.indent ?? 0;
  for (let j = index - 1; j >= 0 && column > 0; j--) {
    const line = lines[j];
    if (line === undefined || line.kind !== 'node' || line.indent >= column) continue;
    out.push(`${line.indent}:${line.text}`);
    column = line.indent;
  }
  return out;
};

/** Each step as the indices of its lines: a `- ` item at column 6 under a job's `steps:`. */
export const stepsOf = (lines: ReadonlyArray<Line>): ReadonlyArray<ReadonlyArray<number>> => {
  const steps: Array<Array<number>> = [];
  let current: Array<number> = [];
  for (const [index, line] of lines.entries()) {
    if (line.kind === 'node' && line.indent <= 6) current = [];
    const isItem = line.kind === 'node' && line.indent === 6 && line.text.startsWith('- ');
    if (isItem && chainOf(lines, index)[0] === '4:steps:') steps.push(current);
    current.push(index);
  }
  return steps;
};

export const isRunText = (lines: ReadonlyArray<Line>, index: number): boolean => {
  return keyOf(lines[contextOf(lines, index)]) === 'run';
};

export const stepText = (lines: ReadonlyArray<Line>, step: ReadonlyArray<number>): string => {
  return step.map((index) => lines[index]?.text ?? '').join('\n');
};

export const runText = (lines: ReadonlyArray<Line>, step: ReadonlyArray<number>): string => {
  const inRun = step.filter((index) => isRunText(lines, index));
  return inRun.map((index) => lines[index]?.text ?? '').join('\n');
};

export const at = (lines: ReadonlyArray<Line>, index: number | undefined): string => {
  return `line ${lines[index ?? -1]?.number ?? '?'}`;
};

export type Rule = (source: string) => ReadonlyArray<string>;

/** Top-level `permissions:` is exactly `contents: read`; no job sets its own. */
export const permissionsRule: Rule = (source) => {
  const lines = parse(source);
  const found: Array<string> = [];
  const entries: Array<string> = [];
  let top = false;
  let inBlock = false;
  for (const [index, line] of lines.entries()) {
    if (line.kind !== 'node') continue;
    if (line.indent === 0) inBlock = line.text === 'permissions:';
    if (line.indent === 0 && keyOf(line) === 'permissions') top = true;
    if (line.indent > 0 && keyOf(line) === 'permissions') found.push(`${at(lines, index)}: nested`);
    if (inBlock && line.indent > 0) entries.push(withoutComment(line));
  }
  if (!top) found.push('no top-level permissions');
  if (entries.join(' ') !== 'contents: read') found.push('not exactly contents: read');
  return found;
};

/** Every `secrets.` reference is inside a step's `env:` block, never at workflow or job level. */
export const secretsRule: Rule = (source) => {
  const lines = parse(source);
  const found: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    if (line.kind === 'comment' || !line.text.includes('secrets.')) continue;
    const context = contextOf(lines, index);
    const chain = chainOf(lines, context);
    const inStepEnv =
      lines[context]?.indent === 10 &&
      chain[0] === '8:env:' &&
      chain[1]?.startsWith('6:- ') === true &&
      chain[2] === '4:steps:' &&
      chain[3]?.startsWith('2:') === true &&
      chain[4] === '0:jobs:';
    if (!inStepEnv) found.push(`${at(lines, index)}: a secret outside a step env block`);
  }
  return found;
};

export const PINNED = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-f]{40}$/;

/** Every `uses:` is pinned to a full 40-character commit SHA. */
export const pinnedRule: Rule = (source) => {
  const lines = parse(source);
  const found: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    const unpinned = line.kind === 'node' && keyOf(line) === 'uses' && !PINNED.test(valueOf(line));
    if (unpinned) found.push(`${at(lines, index)}: an action not pinned to a commit SHA`);
  }
  return found;
};

/** No `pull_request_target` and no `workflow_run`, anywhere outside comments. */
export const triggersRule: Rule = (source) => {
  const lines = parse(source);
  const found: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    const forbidden = /\b(pull_request_target|workflow_run)\b/.test(line.text);
    if (line.kind !== 'comment' && forbidden) found.push(`${at(lines, index)}: a trigger`);
  }
  return found;
};

const UNSAFE_EXPRESSION = /\$\{\{[^}]*\b(github\.event|inputs\.)/;

/** No event data or workflow input inside a `run:` script; `env:` and `if:` may hold them. */
export const interpolationRule: Rule = (source) => {
  const lines = parse(source);
  const found: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    const unsafe = isRunText(lines, index) && UNSAFE_EXPRESSION.test(line.text);
    if (unsafe) found.push(`${at(lines, index)}: event data or an input inside a run script`);
  }
  return found;
};

/** Every step that uses actions/checkout sets `persist-credentials: false` under `with:`. */
export const checkoutRule: Rule = (source) => {
  const lines = parse(source);
  const found: Array<string> = [];
  for (const step of stepsOf(lines)) {
    let checkout = false;
    let dropped = false;
    for (const index of step) {
      const line = lines[index];
      if (line?.kind !== 'node') continue;
      if (keyOf(line) === 'uses' && valueOf(line).startsWith('actions/checkout@')) checkout = true;
      const setting = line.indent === 10 && withoutComment(line) === 'persist-credentials: false';
      if (setting && chainOf(lines, index)[0] === '8:with:') dropped = true;
    }
    if (checkout && !dropped) found.push(`${at(lines, step[0])}: a checkout keeps credentials`);
  }
  return found;
};

const TRACING = /\bset\s+(-[A-Za-z]*x|-o\s+xtrace)|ACTIONS_(STEP|RUNNER)_DEBUG/;

/** No shell tracing and no debug logging. */
export const debugRule: Rule = (source) => {
  const lines = parse(source);
  const found: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    const traced = line.kind !== 'comment' && TRACING.test(line.text);
    if (traced) found.push(`${at(lines, index)}: tracing or debug logging`);
  }
  return found;
};

export const DEPENDENCY_CODE = /\b(vp|pnpm|npm|npx|node|corepack)\b/;

/** A step whose script runs dependency code holds no secret. */
export const dependencyStepRule: Rule = (source) => {
  const lines = parse(source);
  const found: Array<string> = [];
  for (const step of stepsOf(lines)) {
    const runsCode = DEPENDENCY_CODE.test(runText(lines, step));
    const holdsSecret = stepText(lines, step).includes('secrets.');
    if (runsCode && holdsSecret) found.push(`${at(lines, step[0])}: dependency code with a secret`);
  }
  return found;
};

/** collect.yml: one job, `collect`, which names the `collect` environment. */
export const collectJobRule: Rule = (source) => {
  const lines = parse(source);
  const jobs: Array<string> = [];
  let named = false;
  for (const [index, line] of lines.entries()) {
    if (line.kind !== 'node') continue;
    const chain = chainOf(lines, index).join(' | ');
    if (line.indent === 2 && chain === '0:jobs:') jobs.push(line.text);
    const direct = line.text === 'environment: collect' && chain === '2:collect: | 0:jobs:';
    const under = '4:environment: | 2:collect: | 0:jobs:';
    const nested = line.text === 'name: collect' && chain === under;
    if (direct || nested) named = true;
  }
  const found: Array<string> = [];
  if (jobs.join(' ') !== 'collect:') found.push('the jobs are not exactly one job, collect');
  if (!named) found.push('the collect job does not name the collect environment');
  return found;
};

/** collect.yml: a step runs `vp run collect`, and no such step holds a secret. */
export const collectStepRule: Rule = (source) => {
  const lines = parse(source);
  const found: Array<string> = [];
  let collects = false;
  for (const step of stepsOf(lines)) {
    if (!runText(lines, step).includes('vp run collect')) continue;
    collects = true;
    const holdsSecret = stepText(lines, step).includes('secrets.');
    if (holdsSecret) found.push(`${at(lines, step[0])}: the collect step holds a secret`);
  }
  if (!collects) found.push('no step runs vp run collect');
  return found;
};

export const GENERAL_RULES: ReadonlyArray<readonly [name: string, rule: Rule]> = [
  ['top-level permissions are contents: read', permissionsRule],
  ['secrets appear only in a step env block', secretsRule],
  ['every action is pinned to a commit SHA', pinnedRule],
  ['no pull_request_target or workflow_run', triggersRule],
  ['no event data or input inside a run script', interpolationRule],
  ['every checkout has persist-credentials: false', checkoutRule],
  ['no set -x and no debug logging', debugRule],
  ['no secret in a step that runs dependency code', dependencyStepRule],
];

/** The text of `.github/workflows/<name>`, or null when the file does not exist. */
export const readWorkflow = (name: string): string | null => {
  const path = `${WORKFLOWS}${name}`;
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
};
