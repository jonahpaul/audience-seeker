// The line-based workflow rules shared by the workflow rule tests (tests/tooling/workflows*.ts).
// Moved here from tests/tooling/workflows.test.ts unchanged, so that the rules can be applied to
// more than one workflow file without registering that file's tests twice.
//
// There is no YAML parser: the rules are line-based and rely on the two-space indentation the
// formatter enforces (top-level keys at column 0, jobs at 2, a job's keys at 4, steps as
// `      - ` at 6, a step's keys at 8, a step's `env:` entries at 10).
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { SOURCE_KEY_NAMES } from './source-keys.js';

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

/**
 * A rule over one workflow's text. `file` is the file's name in .github/workflows/; only the
 * exception of 0015, part B, looks at it, and a rule called without it applies no exception.
 */
export type Rule = (source: string, file?: string) => ReadonlyArray<string>;

// 0015, part B: the one workflow file whose collect step may hold the source keys.
export const SOURCE_KEY_FILE = 'collect.yml';

const SOURCE_KEY_ENTRY = /^([A-Za-z0-9_]+):\s+\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}$/;

/**
 * 0015, part B: line `index` is `SOURCE_KEY_n: ${{ secrets.SOURCE_KEY_n }}`, one of the four
 * names under its own name, the whole value of an entry of a step's own `env:` block, and not
 * continued on deeper lines. Nothing around the expression, no other name on either side.
 */
export const isSourceKeyEntry = (lines: ReadonlyArray<Line>, index: number): boolean => {
  const line = lines[index];
  if (line?.kind !== 'node' || line.indent !== 10) return false;
  const match = SOURCE_KEY_ENTRY.exec(withoutComment(line));
  const name = match?.[1] ?? '';
  const names: ReadonlyArray<string> = SOURCE_KEY_NAMES;
  if (match === null || match[2] !== name || !names.includes(name)) return false;
  const continued = lines.some((other) => other.owner === index && other.text !== '');
  if (continued) return false;
  const chain = chainOf(lines, index);
  return (
    chain[0] === '8:env:' &&
    chain[1]?.startsWith('6:- ') === true &&
    chain[2] === '4:steps:' &&
    chain[3]?.startsWith('2:') === true &&
    chain[4] === '0:jobs:'
  );
};

/** 0015, part B, review: `secrets` as a word, in any letter case. */
const SECRET_WORD = /\bsecrets\b/i;

/**
 * 0015, part B, review: the line refers to a secret. Outside YAML comment lines, any `secrets`
 * word does (`secrets.X`, `secrets['X']`, `toJSON(secrets)`, `secrets: inherit`); a comment line
 * still counts when it names `secrets.`, as before the review.
 */
export const isSecretLine = (line: Line | undefined): boolean => {
  if (line === undefined || line.kind === 'blank') return false;
  if (line.kind === 'comment') return line.text.includes('secrets.');
  return SECRET_WORD.test(line.text);
};

/** The steps of the file whose script runs (or names) `vp run collect`. */
const collectorsOf = (
  lines: ReadonlyArray<Line>,
  steps: ReadonlyArray<ReadonlyArray<number>>,
): ReadonlyArray<ReadonlyArray<number>> => {
  return steps.filter((step) => runText(lines, step).includes('vp run collect'));
};

/**
 * 0015, part B: in collect.yml only, the source-key entries of the step that collects. 0015, part
 * B, review: only when exactly one step of the file runs the collector, so that a second step
 * that merely names `vp run collect` gets no exemption, whatever other rules count.
 */
const sourceKeyExemption = (
  lines: ReadonlyArray<Line>,
  step: ReadonlyArray<number>,
  file: string | undefined,
  collectors: ReadonlyArray<ReadonlyArray<number>>,
): ReadonlySet<number> => {
  const sole = collectors.length === 1 && collectors[0] === step;
  if (file !== SOURCE_KEY_FILE || !sole) return new Set();
  return new Set(step.filter((index) => isSourceKeyEntry(lines, index)));
};

// 0026, part B: the one workflow file, and the one command, of the step that sends alerts. Since
// the review ("Added after the review (part B)"), the command starts Node in an empty environment
// holding a fixed PATH and the step's two variables only.
export const NOTIFIER_FILE = 'collect.yml';
export const NOTIFIER_COMMAND = [
  '/usr/bin/env -i PATH=/usr/local/bin:/usr/bin:/bin',
  'NOTIFIER_TOKEN="$NOTIFIER_TOKEN" PRIVATE_REPO="$PRIVATE_REPO"',
  'node scripts/notify-issues.mjs "$RUNNER_TEMP/private"',
].join(' ');

/** The `run:` key lines of a step: on its `- ` item line or at a step's key column. */
const runKeysOf = (lines: ReadonlyArray<Line>, step: ReadonlyArray<number>): Array<number> => {
  return step.filter((index) => {
    const line = lines[index];
    if (line?.kind !== 'node' || keyOf(line) !== 'run') return false;
    return line.indent === 8 || (line.indent === 6 && line.text.startsWith('- '));
  });
};

/**
 * 0026, part B: the step runs exactly NOTIFIER_COMMAND, as the one-line value of its one `run:`,
 * not continued on deeper lines.
 */
export const isNotifierStep = (
  lines: ReadonlyArray<Line>,
  step: ReadonlyArray<number>,
): boolean => {
  const runs = runKeysOf(lines, step);
  const run = runs[0];
  const line = lines[run ?? -1];
  if (runs.length !== 1 || run === undefined || line === undefined) return false;
  if (valueOf(line) !== NOTIFIER_COMMAND) return false;
  return !lines.some((other) => other.owner === run && other.text !== '');
};

const NOTIFIER_ENTRY = /^(NOTIFIER_TOKEN|PRIVATE_REPO):\s+\$\{\{\s*secrets\.(\w+)\s*\}\}$/;

/**
 * 0026, part B: line `index` is `NOTIFIER_TOKEN: ${{ secrets.NOTIFIER_TOKEN }}` or
 * `PRIVATE_REPO: ${{ secrets.PRIVATE_REPO }}`, the whole value of an entry of a step's own `env:`
 * block, under its own name, and not continued on deeper lines.
 */
export const isNotifierEntry = (lines: ReadonlyArray<Line>, index: number): boolean => {
  const line = lines[index];
  if (line?.kind !== 'node' || line.indent !== 10) return false;
  const match = NOTIFIER_ENTRY.exec(withoutComment(line));
  if (match === null || match[2] !== match[1]) return false;
  if (lines.some((other) => other.owner === index && other.text !== '')) return false;
  const chain = chainOf(lines, index);
  return (
    chain[0] === '8:env:' &&
    chain[1]?.startsWith('6:- ') === true &&
    chain[2] === '4:steps:' &&
    chain[3]?.startsWith('2:') === true &&
    chain[4] === '0:jobs:'
  );
};

/**
 * 0026, part B: in collect.yml only, the two entries of the step that sends alerts, when exactly
 * one step of the file runs the notifier.
 */
const notifierExemption = (
  lines: ReadonlyArray<Line>,
  step: ReadonlyArray<number>,
  file: string | undefined,
): ReadonlySet<number> => {
  if (file !== NOTIFIER_FILE || !isNotifierStep(lines, step)) return new Set();
  const notifiers = stepsOf(lines).filter((other) => isNotifierStep(lines, other));
  if (notifiers.length !== 1) return new Set();
  return new Set(step.filter((index) => isNotifierEntry(lines, index)));
};

/** The step holds a secret on a line other than an exempted source-key or notifier entry. */
const holdsOtherSecret = (
  lines: ReadonlyArray<Line>,
  step: ReadonlyArray<number>,
  file: string | undefined,
  collectors: ReadonlyArray<ReadonlyArray<number>>,
): boolean => {
  const keys = sourceKeyExemption(lines, step, file, collectors);
  const notifier = notifierExemption(lines, step, file);
  const exempt = (index: number): boolean => keys.has(index) || notifier.has(index);
  return step.some((index) => !exempt(index) && isSecretLine(lines[index]));
};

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

/**
 * Every `secrets.` reference is inside a step's `env:` block, never at workflow or job level.
 * 0015, part B, review: any `secrets` word outside a comment line counts as a reference.
 */
export const secretsRule: Rule = (source) => {
  const lines = parse(source);
  const found: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    if (line.kind === 'comment' || !SECRET_WORD.test(line.text)) continue;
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

/**
 * A step whose script runs dependency code holds no secret. 0015, part B: one exception, in
 * collect.yml only (`file`), for the step that runs `vp run collect`: it may hold the source keys,
 * each as `SOURCE_KEY_n: ${{ secrets.SOURCE_KEY_n }}` in its own `env:` (isSourceKeyEntry).
 * 0026, part B: a second, in collect.yml only, for the one step that runs exactly
 * NOTIFIER_COMMAND: it may hold `NOTIFIER_TOKEN` and `PRIVATE_REPO`, each under its own name in
 * its own `env:` (isNotifierEntry), and no other secret.
 */
export const dependencyStepRule: Rule = (source, file) => {
  const lines = parse(source);
  const found: Array<string> = [];
  const steps = stepsOf(lines);
  const collectors = collectorsOf(lines, steps);
  for (const step of steps) {
    const runsCode = DEPENDENCY_CODE.test(runText(lines, step));
    const holdsSecret = holdsOtherSecret(lines, step, file, collectors);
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

/**
 * collect.yml: a step runs `vp run collect`, and no such step holds a secret. 0015, part B: in
 * collect.yml only (`file`), the source keys are the exception, each as
 * `SOURCE_KEY_n: ${{ secrets.SOURCE_KEY_n }}` in the step's own `env:` (isSourceKeyEntry).
 */
export const collectStepRule: Rule = (source, file) => {
  const lines = parse(source);
  const found: Array<string> = [];
  const collectors = collectorsOf(lines, stepsOf(lines));
  for (const step of collectors) {
    const holdsSecret = holdsOtherSecret(lines, step, file, collectors);
    if (holdsSecret) found.push(`${at(lines, step[0])}: the collect step holds a secret`);
  }
  if (collectors.length === 0) found.push('no step runs vp run collect');
  return found;
};

/** The text of a node line without its trailing comment, or a content line as it is. */
const codeText = (line: Line): string => (line.kind === 'node' ? withoutComment(line) : line.text);

/** 0015, part B, review: a key `secrets:` (as in `secrets: inherit`), outside a run script. */
const SECRETS_KEY = /(?:^|[\s{,])secrets\s*:/i;

/**
 * 0015, part B, review: a secret is read only by its name, `secrets.NAME`. No `toJSON(secrets)`,
 * no `secrets['NAME']` and no `secrets:` hand-over, anywhere outside comment lines.
 */
export const secretsByNameRule: Rule = (source) => {
  const lines = parse(source);
  const found: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    if (line.kind === 'comment' || line.kind === 'blank') continue;
    const rest = line.text.replace(/\bsecrets\.[A-Za-z_][A-Za-z0-9_]*/gi, '');
    if (SECRET_WORD.test(rest)) found.push(`${at(lines, index)}: secrets read other than by name`);
  }
  return found;
};

/** 0015, part B, review: no `secrets:` key, so no `secrets: inherit` and no hand-over. */
export const secretsKeyRule: Rule = (source) => {
  const lines = parse(source);
  const found: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    if (line.kind === 'comment' || line.kind === 'blank' || isRunText(lines, index)) continue;
    if (SECRETS_KEY.test(codeText(line))) found.push(`${at(lines, index)}: a secrets: key`);
  }
  return found;
};

/** 0015, part B, review: no job calls a reusable workflow (no `uses:` at a job's level). */
export const jobUsesRule: Rule = (source) => {
  const lines = parse(source);
  const found: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    if (line.kind !== 'node' || line.indent !== 4 || keyOf(line) !== 'uses') continue;
    const chain = chainOf(lines, index);
    const onJob = chain[0]?.startsWith('2:') === true && chain[1] === '0:jobs:';
    if (onJob) found.push(`${at(lines, index)}: a job calls a reusable workflow`);
  }
  return found;
};

// 0015, part B, review: the two collection workflows, whose `collect` job may name an environment.
export const COLLECTION_FILES: ReadonlyArray<string> = ['collect.yml', 'collect-rendered.yml'];

/**
 * 0015, part B, review: `environment:` appears only as the key of the `collect` job of the two
 * collection workflows (`file`), so no other job, and no CI job, gets the environment's secrets.
 * Called without a file name, no environment is allowed.
 */
export const environmentRule: Rule = (source, file) => {
  const lines = parse(source);
  const found: Array<string> = [];
  const collection = file !== undefined && COLLECTION_FILES.includes(file);
  for (const [index, line] of lines.entries()) {
    if (line.kind === 'comment' || line.kind === 'blank' || isRunText(lines, index)) continue;
    if (!/(?:^|[\s{,])environment\s*:/i.test(codeText(line))) continue;
    const chain = chainOf(lines, index);
    const onCollectJob =
      line.kind === 'node' &&
      line.indent === 4 &&
      keyOf(line) === 'environment' &&
      chain[0] === '2:collect:' &&
      chain[1] === '0:jobs:';
    if (!(collection && onCollectJob)) found.push(`${at(lines, index)}: an environment here`);
  }
  return found;
};

const BLOCK_SCALAR = /^[|>][-+0-9]*$/;
const ANCHOR_OR_ALIAS = /(?:^|[\s[{,])[&*][A-Za-z0-9_-]/;

/**
 * 0015, part B, review: no YAML anchor (`&name`), alias (`*name`) or merge key (`<<:`), which
 * could copy the source-key entries to another step with no `secrets` text at the copy. Comment
 * lines, run script text, block scalar text, quoted strings and `${{ }}` expressions are not
 * looked at, so a quoted cron line or a shell glob does not count; the value of `run:` itself
 * may not be an anchor or an alias.
 */
export const anchorRule: Rule = (source) => {
  const lines = parse(source);
  const found: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    if (line.kind === 'comment' || line.kind === 'blank') continue;
    if (line.kind === 'node' && keyOf(line) === 'run') {
      if (/^[&*][A-Za-z0-9_-]/.test(valueOf(line))) found.push(`${at(lines, index)}: an alias`);
      continue;
    }
    if (isRunText(lines, index)) continue;
    const owner = lines[line.owner];
    if (line.kind === 'content' && owner !== undefined && BLOCK_SCALAR.test(valueOf(owner))) {
      continue;
    }
    const text = codeText(line)
      .replace(/\$\{\{.*?\}\}/g, '')
      .replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''");
    if (ANCHOR_OR_ALIAS.test(text) || /<<\s*:/.test(text)) {
      found.push(`${at(lines, index)}: a YAML anchor, alias or merge key`);
    }
  }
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
  // 0015, part B, review.
  ['secrets are read only by name', secretsByNameRule],
  ['no secrets: key and no secrets: inherit', secretsKeyRule],
  ['no job calls a reusable workflow', jobUsesRule],
  ['environment only on the collect job of the two collection workflows', environmentRule],
  ['no YAML anchor, alias or merge key', anchorRule],
];

/** The text of `.github/workflows/<name>`, or null when the file does not exist. */
export const readWorkflow = (name: string): string | null => {
  const path = `${WORKFLOWS}${name}`;
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
};
