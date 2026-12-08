// The nightly extended run, `.github/workflows/extended.yml`: docs/decisions/
// 0023-nightly-extended-run.md, rules 1 to 10 and acceptance criteria 1 to 8; spec §9, "Extended
// and operational workflows".
//
// The note leaves the names open, so this file settles a small contract the workflow must follow:
//   - The manual start has exactly two inputs, `seed` and `runs`, each `type: string`, not
//     required (no `required:`, or `required: false`) and with no default other than empty.
//   - One step is named exactly `Check the seed and the runs`, somewhere before the test step. Its
//     own `env:` holds exactly `INPUT_SEED: ${{ inputs.seed }}` and
//     `INPUT_RUNS: ${{ inputs.runs }}`; its other keys are `name`, `run` (a one-line value or a
//     literal `|` block) and `shell: sh`, which is required ("Added after the review"). Those two
//     env lines are the only `${{` in the file, and no line outside the step's script names
//     `GITHUB_ENV`, `PBT_SEED` or `PBT_RUNS`.
//   - Its script is POSIX shell: it is run here with `sh -e`, which is dash on the Linux runner.
//     An empty seed becomes the UTC date as `YYYYMMDD`, an empty runs 1000. Leading zeros are
//     dropped (`0042` is 42, `000` is 0). When both are whole numbers in range (seed 0 to
//     2147483647, runs 1 to 1000) it appends the two lines `PBT_SEED=<n>` and `PBT_RUNS=<n>`
//     (either order) to the file named by `GITHUB_ENV` and prints exactly one line on standard
//     output, `extended: seed=<n> runs=<n>`: rule 5's report. Otherwise it exits non-zero, writes
//     nothing to that file, prints no report line, and repeats the refused input on neither
//     output (checked for inputs of three characters or more).
//   - The install (`vp install --frozen-lockfile`) and the tests (`vp test run`, and nothing else
//     but an optional `set -eu` line) are separate steps, as in CI, after the setup actions.
//     `TZ: UTC` is set in the workflow's, the job's or the test step's `env:`; `PBT_SEED` and
//     `PBT_RUNS` reach the tests only through `GITHUB_ENV`. No `if:` and no `continue-on-error`
//     anywhere (rule 9).
//
// Criterion 7: tests/tooling/workflows.test.ts applies every general rule of
// tests/support/workflow-rules.ts to every `.yml` file it finds in the folder, so it covers
// extended.yml as soon as the file exists; so do the folder-wide rules of
// workflows.sandbox.test.ts (no `sudo`) and workflows.source-keys.test.ts (no source key). The
// general rules are applied here as well, so that this file shows criterion 7 on its own.
//
// Every rule is applied to the real files, read at run time, and to a small invented set of
// workflows, compliant and then broken. The check script is taken out of the workflow's text and
// run in a shell (criterion 8): the script of the real file, and an invented script, correct and
// then broken. All names below are invented.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@effect/vitest';

import {
  chainOf,
  environmentRule,
  GENERAL_RULES,
  isRunText,
  keyOf,
  type Line,
  parse,
  permissionsRule,
  pinnedRule,
  readWorkflow,
  stepsOf,
  valueOf,
  withoutComment,
  WORKFLOWS,
} from '../support/workflow-rules.js';

type Lines = ReadonlyArray<Line>;
type Step = ReadonlyArray<number>;
type Problems = ReadonlyArray<string>;
type Files = ReadonlyMap<string, string>;
type FilesRule = (files: Files) => Problems;

const EXTENDED = 'extended.yml';
const CI = 'ci.yml';
const CHECK_NAME = 'Check the seed and the runs';
const SEED_ENTRY = 'INPUT_SEED: ${{ inputs.seed }}';
const RUNS_ENTRY = 'INPUT_RUNS: ${{ inputs.runs }}';
const FROZEN = 'vp install --frozen-lockfile';
const TEST_COMMAND = 'vp test run';
const REPORT_START = 'extended: seed=';

// ---------------------------------------------------------------------------------------------
// Structure helpers on top of the shared line parser.

/** The value of a node line, empty when the key has none (a trailing comment is no value). */
const plainValue = (line: Line | undefined): string => {
  if (line === undefined) return '';
  const value = valueOf(line);
  return value.startsWith('#') ? '' : value;
};

/** The node lines directly below node `index`: the first deeper column, until the block ends. */
const childrenOf = (lines: Lines, index: number): ReadonlyArray<number> => {
  const parent = lines[index];
  if (parent === undefined) return [];
  const out: Array<number> = [];
  let column = -1;
  for (let j = index + 1; j < lines.length; j++) {
    const line = lines[j];
    if (line === undefined || line.kind !== 'node') continue;
    if (line.indent <= parent.indent) break;
    if (column === -1) column = line.indent;
    if (line.indent === column) out.push(j);
  }
  return out;
};

const topLevel = (lines: Lines, key: string): ReadonlyArray<number> => {
  const out: Array<number> = [];
  for (const [index, line] of lines.entries()) {
    if (line.kind === 'node' && line.indent === 0 && keyOf(line) === key) out.push(index);
  }
  return out;
};

const childKeyed = (
  lines: Lines,
  index: number | undefined,
  key: string,
): ReadonlyArray<number> => {
  if (index === undefined) return [];
  return childrenOf(lines, index).filter((child) => keyOf(lines[child]) === key);
};

/** The jobs of the workflow, as the indices of their key lines. */
const jobsOf = (lines: Lines): ReadonlyArray<number> => {
  return topLevel(lines, 'jobs').flatMap((jobs) => childrenOf(lines, jobs));
};

/** The text of a line as the workflow means it: a node without its trailing YAML comment. */
const codeText = (line: Line): string => (line.kind === 'node' ? withoutComment(line) : line.text);

const isCode = (line: Line | undefined): line is Line => {
  return line !== undefined && line.kind !== 'comment' && line.kind !== 'blank';
};

/** The name of the job a step belongs to (`jobs:` > `<job>:` > `steps:` > `- `). */
const jobOf = (lines: Lines, step: Step): string => {
  const chain = chainOf(lines, step[0] ?? -1);
  if (chain[0] !== '4:steps:' || chain[2] !== '0:jobs:') return '';
  return /^2:([A-Za-z0-9_.-]+):$/.exec(chain[1] ?? '')?.[1] ?? '';
};

/** The key lines of a step: its `- ` item line and its node lines at column 8. */
const keyLines = (lines: Lines, step: Step): Step => {
  return step.filter((index) => {
    const line = lines[index];
    if (line?.kind !== 'node') return false;
    return line.indent === 8 || (line.indent === 6 && line.text.startsWith('- '));
  });
};

const stepKeyed = (lines: Lines, step: Step, key: string): Step => {
  return keyLines(lines, step).filter((index) => keyOf(lines[index]) === key);
};

const nameOf = (lines: Lines, step: Step): string => {
  const names = stepKeyed(lines, step, 'name');
  return names.length === 1 ? plainValue(lines[names[0] ?? -1]) : '';
};

const usesOf = (lines: Lines, step: Step): ReadonlyArray<string> => {
  return stepKeyed(lines, step, 'uses').map((index) => plainValue(lines[index]));
};

/** The entries of a step's `with:` or `env:` block, as [name, value]. */
const blockOf = (
  lines: Lines,
  step: Step,
  key: string,
): ReadonlyArray<readonly [string, string]> => {
  return stepKeyed(lines, step, key)
    .flatMap((index) => childrenOf(lines, index))
    .map((index) => [keyOf(lines[index]), plainValue(lines[index])] as const);
};

/** The entries of a step's `env:` block as written, without trailing comments, sorted. */
const envTextOf = (lines: Lines, step: Step): ReadonlyArray<string> => {
  return stepKeyed(lines, step, 'env')
    .flatMap((index) => childrenOf(lines, index))
    .map((index) => withoutComment(lines[index]))
    .sort();
};

/**
 * The script of a step's one `run:` key, as the shell receives it: a one-line value, or a literal
 * block (`|`, `|-`, `|+`) with its common indentation removed. Null when there is no single
 * `run:`, or when it is folded (`>`) or a plain value continued on more lines.
 */
const scriptOf = (source: string, lines: Lines, step: Step): string | null => {
  const runs = stepKeyed(lines, step, 'run');
  const index = runs[0];
  const line = lines[index ?? -1];
  if (runs.length !== 1 || index === undefined || line === undefined) return null;
  const value = plainValue(line);
  const content = lines.filter((other) => other.kind === 'content' && other.owner === index);
  if (!/^[|>]/.test(value)) {
    return content.every((other) => other.text === '') ? `${value}\n` : null;
  }
  if (!/^\|[-+]?$/.test(value)) return null;
  const raw = source.split('\n');
  const texts = content.map((other) => (raw[other.number - 1] ?? '').replace(/\r$/, ''));
  const indents = texts
    .filter((text) => text.trim() !== '')
    .map((text) => text.length - text.trimStart().length);
  const cut = indents.length === 0 ? 0 : Math.min(...indents);
  const body = texts
    .map((text) => text.slice(cut))
    .join('\n')
    .replace(/\n+$/, '');
  return `${body}\n`;
};

/** The command lines of a step's script, trimmed, without blank and comment lines. */
const commandsOf = (source: string, lines: Lines, step: Step): ReadonlyArray<string> => {
  return (scriptOf(source, lines, step) ?? '')
    .split('\n')
    .map((text) => text.trim())
    .filter((text) => text !== '' && !text.startsWith('#'));
};

interface Shape {
  readonly lines: Lines;
  readonly steps: ReadonlyArray<Step>;
  readonly check: ReadonlyArray<number>; // steps named CHECK_NAME
  readonly installs: ReadonlyArray<number>; // steps that run an install
  readonly tests: ReadonlyArray<number>; // steps that run vp test run
}

const INSTALL_COMMAND = /\b(?:vp|pnpm|npm|yarn|corepack)\s+(?:install|i|ci|add)\b/;
const TEST_RUN = /\bvp\s+test\s+run\b/;

const shapeOf = (source: string): Shape => {
  const lines = parse(source);
  const steps = stepsOf(lines);
  const indices = steps.map((_, index) => index);
  const commands = (i: number): ReadonlyArray<string> => {
    return commandsOf(source, lines, steps[i] ?? []);
  };
  return {
    lines,
    steps,
    check: indices.filter((i) => nameOf(lines, steps[i] ?? []) === CHECK_NAME),
    installs: indices.filter((i) => commands(i).some((text) => INSTALL_COMMAND.test(text))),
    tests: indices.filter((i) => commands(i).some((text) => TEST_RUN.test(text))),
  };
};

/** The index of the one step of a kind, or -1 when there is not exactly one. */
const only = (indices: ReadonlyArray<number>): number => {
  return indices.length === 1 ? (indices[0] ?? -1) : -1;
};

/** The indices of the lines of a step, as a set. */
const lineSet = (shape: Shape, step: number): ReadonlySet<number> => {
  return new Set(shape.steps[step] ?? []);
};

interface Concurrency {
  readonly group: string;
  readonly cancel: string | null;
}

/** Every `concurrency` setting, at the top level or on a job. */
const concurrencyOf = (source: string): ReadonlyArray<Concurrency> => {
  const lines = parse(source);
  const places = [
    ...topLevel(lines, 'concurrency'),
    ...jobsOf(lines).flatMap((job) => childKeyed(lines, job, 'concurrency')),
  ];
  return places.map((index) => {
    const shorthand = plainValue(lines[index]);
    if (shorthand !== '') return { group: shorthand, cancel: null };
    const group = childKeyed(lines, index, 'group')[0];
    const cancel = childKeyed(lines, index, 'cancel-in-progress')[0];
    return {
      group: group === undefined ? '' : plainValue(lines[group]),
      cancel: cancel === undefined ? null : plainValue(lines[cancel]),
    };
  });
};

/** The `runs-on` value of the `verify` job of ci.yml, or empty. */
const ciRunner = (ci: string): string => {
  const lines = parse(ci);
  const verify = jobsOf(lines).filter((job) => keyOf(lines[job]) === 'verify');
  const runner = childKeyed(lines, verify[0], 'runs-on');
  return verify.length === 1 && runner.length === 1 ? plainValue(lines[runner[0] ?? -1]) : '';
};

// ---------------------------------------------------------------------------------------------
// The rules. Each reads extended.yml from the set, and ci.yml or the others where it compares.

const onExtended = (check: (source: string, files: Files) => Problems): FilesRule => {
  return (files) => {
    const source = files.get(EXTENDED);
    return source === undefined ? [`${EXTENDED} is missing`] : check(source, files);
  };
};

/** Every day at one minute: five fields, a single minute and hour, the rest `*`. */
const isNightly = (expression: string): boolean => {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minute = '', hour = '', ...days] = fields;
  if (days.some((field) => field !== '*')) return false;
  const inRange = (field: string, max: number): boolean => {
    return /^\d{1,2}$/.test(field) && Number(field) <= max;
  };
  return inRange(minute, 59) && inRange(hour, 23);
};

/** Criterion 1, rule 1: a nightly schedule and a manual start with two optional inputs. */
const triggerRule = onExtended((source) => {
  const lines = parse(source);
  const problems: Array<string> = [];
  const on = topLevel(lines, 'on');
  const onIndex = on[0];
  if (on.length !== 1 || onIndex === undefined) return ['not exactly one on: block'];
  if (plainValue(lines[onIndex]) !== '') return ['the triggers are not written as a block'];
  const names = childrenOf(lines, onIndex)
    .map((index) => keyOf(lines[index]))
    .sort();
  if (names.join(' ') !== 'schedule workflow_dispatch') {
    problems.push(`the triggers are ${JSON.stringify(names)}, not schedule and workflow_dispatch`);
  }

  const schedule = childKeyed(lines, onIndex, 'schedule')[0];
  const entries = schedule === undefined ? [] : childrenOf(lines, schedule);
  const entry = lines[entries[0] ?? -1];
  if (entries.length !== 1 || entry === undefined) {
    problems.push('the schedule is not exactly one cron entry');
  } else if (!entry.text.startsWith('- ') || keyOf(entry) !== 'cron') {
    problems.push('the schedule entry is not a cron line');
  } else if (!isNightly(plainValue(entry))) {
    problems.push(`the cron entry ${JSON.stringify(plainValue(entry))} is not once every day`);
  }

  const dispatch = childKeyed(lines, onIndex, 'workflow_dispatch')[0];
  const inputs = childKeyed(lines, dispatch, 'inputs');
  const inputNames = inputs
    .flatMap((index) => childrenOf(lines, index))
    .map((index) => keyOf(lines[index]))
    .sort();
  if (inputs.length !== 1 || inputNames.join(' ') !== 'runs seed') {
    problems.push(`the manual inputs are ${JSON.stringify(inputNames)}, not seed and runs`);
  }
  for (const name of ['seed', 'runs']) {
    const input = childKeyed(lines, inputs[0], name)[0];
    const settings = new Map<string, string>();
    for (const index of input === undefined ? [] : childrenOf(lines, input)) {
      settings.set(keyOf(lines[index]), plainValue(lines[index]));
    }
    if (settings.get('type') !== 'string') problems.push(`${name} is not of type string`);
    const required = settings.get('required');
    if (required !== undefined && required !== 'false') problems.push(`${name} is required`);
    const fallback = settings.get('default');
    if (fallback !== undefined && fallback !== '') problems.push(`${name} has a default`);
  }
  return problems;
});

const CREDENTIAL = /\bsecrets\b|\bgithub\.token\b|\bGITHUB_TOKEN\b|SOURCE_KEY_/i;
const PRIVATE_REPOSITORY = /\bssh\b|collect-ssh|collect-publish|CIVIC_|git\s+clone|\bprivate\b/i;
const COLLECTOR = /\bvp\s+run\s+collect\b|src\/main\.ts|\bvpx\b/;
const CHECKOUT_ELSEWHERE: ReadonlyArray<string> = ['repository', 'ssh-key', 'token'];

/** Criterion 2, rule 7: no rights, secrets, environment, sudo, cache, private repository, collector. */
const rightsRule = onExtended((source) => {
  const lines = parse(source);
  const problems: Array<string> = [
    ...permissionsRule(source),
    ...environmentRule(source, EXTENDED),
  ];
  for (const [index, line] of lines.entries()) {
    if (!isCode(line)) continue;
    const text = codeText(line);
    const where = `line ${line.number}`;
    if (CREDENTIAL.test(text)) problems.push(`${where}: a secret or a credential`);
    if (/\bsudo\b/.test(text)) problems.push(`${where}: sudo`);
    if (PRIVATE_REPOSITORY.test(text)) problems.push(`${where}: the private repository`);
    if (COLLECTOR.test(text)) problems.push(`${where}: the collector`);
    if (line.kind !== 'node' || isRunText(lines, index)) continue;
    const key = keyOf(line);
    if (CHECKOUT_ELSEWHERE.includes(key)) problems.push(`${where}: ${key}`);
    if (key === 'cache' && plainValue(line) !== 'false') problems.push(`${where}: a cache`);
    if (key === 'uses' && plainValue(line).startsWith('actions/cache')) {
      problems.push(`${where}: a cache action`);
    }
  }
  const shape = shapeOf(source);
  const checkouts = shape.steps.filter((step) => {
    return usesOf(shape.lines, step).some((uses) => uses.startsWith('actions/checkout@'));
  });
  if (checkouts.length !== 1) problems.push(`${checkouts.length} checkouts, not 1`);
  return problems;
});

/** CI's `with:` entries that the nightly run need not copy: no cache, no full history. */
const NOT_COPIED: ReadonlySet<string> = new Set(['cache', 'fetch-depth']);

/** Criterion 3, rule 4: CI's setup actions at CI's commits, a frozen install, then the tests. */
const toolchainRule = onExtended((source, files) => {
  const ci = files.get(CI);
  if (ci === undefined) return [`${CI} is missing`];
  const problems: Array<string> = [...pinnedRule(source)];
  const ciLines = parse(ci);
  const ciSteps = stepsOf(ciLines).filter((step) => jobOf(ciLines, step) === 'verify');
  const ciInstall = ciSteps.findIndex((step) => commandsOf(ci, ciLines, step).includes(FROZEN));
  if (ciInstall === -1) return [...problems, 'the verify job of ci.yml has no frozen install'];
  const ciSetup = ciSteps.slice(0, ciInstall).filter((step) => usesOf(ciLines, step).length > 0);
  const theirs = ciSetup.map((step) => usesOf(ciLines, step).join(' '));

  const shape = shapeOf(source);
  const hasUses = (step: Step): boolean => usesOf(shape.lines, step).length > 0;
  const using = shape.steps.flatMap((step, i) => (hasUses(step) ? [i] : []));
  const mine = using.map((i) => usesOf(shape.lines, shape.steps[i] ?? []).join(' '));
  if (JSON.stringify(mine) !== JSON.stringify(theirs)) {
    problems.push(`the actions are ${JSON.stringify(mine)}, not CI's ${JSON.stringify(theirs)}`);
  }
  for (const [n, ciStep] of ciSetup.entries()) {
    const ours = new Map(blockOf(shape.lines, shape.steps[using[n] ?? -1] ?? [], 'with'));
    for (const [name, value] of blockOf(ciLines, ciStep, 'with')) {
      if (NOT_COPIED.has(name) || ours.get(name) === value) continue;
      problems.push(`${theirs[n] ?? '?'}: with ${name} is not ${JSON.stringify(value)} as in CI`);
    }
  }

  const installs = shape.steps
    .flatMap((step) => commandsOf(source, shape.lines, step))
    .filter((text) => INSTALL_COMMAND.test(text));
  if (installs.length !== 1 || installs[0] !== FROZEN) {
    problems.push(`the installs are ${JSON.stringify(installs)}, not one ${FROZEN}`);
  }
  const install = only(shape.installs);
  const test = only(shape.tests);
  const lastAction = Math.max(-1, ...using);
  if (!(install !== -1 && lastAction < install && install < test)) {
    problems.push('the order is not: the setup actions, the install step, the test step');
  }
  return problems;
});

const INPUT_EXPRESSION = /\$\{\{[^}]*\binputs\b|\bgithub\.event\.inputs\b/;
const PASSED_ON = /\bGITHUB_ENV\b|\bPBT_(?:SEED|RUNS)\b/;

/** Criterion 4, rules 2, 3 and 6: the check step, its two inputs, and where they may appear. */
const seedRule = onExtended((source) => {
  const shape = shapeOf(source);
  const { lines } = shape;
  if (shape.check.length !== 1) return [`${shape.check.length} steps named ${CHECK_NAME}, not 1`];
  const check = shape.check[0] ?? -1;
  const step = shape.steps[check] ?? [];
  const problems: Array<string> = [];

  const env = envTextOf(lines, step);
  if (JSON.stringify(env) !== JSON.stringify([RUNS_ENTRY, SEED_ENTRY])) {
    problems.push(`the check step's env is ${JSON.stringify(env)}`);
  }
  for (const index of keyLines(lines, step)) {
    const key = keyOf(lines[index]);
    if (!['name', 'env', 'run', 'shell'].includes(key)) problems.push(`the check step has ${key}`);
  }
  const shells = stepKeyed(lines, step, 'shell').map((index) => plainValue(lines[index]));
  if (shells.join(' ') !== 'sh') problems.push("the check step's shell is not sh alone");
  if (scriptOf(source, lines, step) === null) problems.push('the check step has no plain script');

  const inStep = lineSet(shape, check);
  for (const [index, line] of lines.entries()) {
    if (!isCode(line)) continue;
    const text = codeText(line);
    const where = `line ${line.number}`;
    const entry = inStep.has(index) && (text === SEED_ENTRY || text === RUNS_ENTRY);
    if (INPUT_EXPRESSION.test(text) && !entry) problems.push(`${where}: an input read here`);
    const inScript = inStep.has(index) && isRunText(lines, index);
    if (PASSED_ON.test(text) && !inScript) {
      problems.push(`${where}: GITHUB_ENV, PBT_SEED or PBT_RUNS outside the check script`);
    }
  }
  if (!(check < only(shape.tests))) problems.push('the check step is not before the test step');
  return problems;
});

/** A `TZ:` line that applies to the test step: in the workflow's, the job's or its own env. */
const tzApplies = (shape: Shape, index: number, test: number): boolean => {
  const chain = chainOf(shape.lines, index);
  if (chain[0] === '0:env:') return true;
  if (chain[0] === '4:env:' && chain[1]?.startsWith('2:') === true && chain[2] === '0:jobs:') {
    return true;
  }
  return lineSet(shape, test).has(index) && chain[0] === '8:env:';
};

const SET_LINE = /^set\s+-[a-z]+$/;

/** Criterion 5, rule 4: one step runs `vp test run` alone, under TZ=UTC, PBT values unset. */
const testStepRule = onExtended((source) => {
  const shape = shapeOf(source);
  const { lines } = shape;
  const problems: Array<string> = [];
  if (shape.tests.length !== 1) return [`${shape.tests.length} steps run vp test run, not 1`];
  const test = shape.tests[0] ?? -1;
  const script = commandsOf(source, lines, shape.steps[test] ?? []);
  const commands = script.filter((text) => !SET_LINE.test(text));
  if (JSON.stringify(commands) !== JSON.stringify([TEST_COMMAND])) {
    problems.push(`the test step runs ${JSON.stringify(commands)}, not ${TEST_COMMAND} alone`);
  }
  const all = shape.steps.flatMap((step) => commandsOf(source, lines, step));
  if (all.some((text) => /\bvp\s+run\s+(?:verify|test)\b/.test(text))) {
    problems.push('a step runs the gate or a test task instead of vp test run');
  }

  let applied = false;
  for (const [index, line] of lines.entries()) {
    if (line.kind !== 'node' || isRunText(lines, index)) continue;
    const key = keyOf(line);
    if (key === 'TZ') {
      if (plainValue(line) !== 'UTC') problems.push(`line ${line.number}: TZ is not UTC`);
      if (tzApplies(shape, index, test)) applied = true;
    }
    if (key === 'PBT_SEED' || key === 'PBT_RUNS') {
      problems.push(`line ${line.number}: ${key} is set by the workflow, not by the check`);
    }
  }
  if (!applied) problems.push('TZ: UTC does not reach the test step');
  return problems;
});

/** Criterion 6, rule 5: the check step, which prints the report line, comes before the tests. */
const reportRule = onExtended((source) => {
  const shape = shapeOf(source);
  const check = only(shape.check);
  const test = only(shape.tests);
  if (check === -1 || test === -1) return ['not exactly one check step and one test step'];
  const script = scriptOf(source, shape.lines, shape.steps[check] ?? []) ?? '';
  const problems: Array<string> = [];
  if (!script.includes(REPORT_START)) problems.push('the check script prints no report');
  if (!(check < test)) problems.push('the report comes after the tests');
  return problems;
});

/** Rule 6: no template expression at all inside any `run:` script. */
const runTemplateRule = onExtended((source) => {
  const lines = parse(source);
  return lines.flatMap((line, index) => {
    const found = isRunText(lines, index) && line.text.includes('${{');
    return found ? [`line ${line.number}: a template expression inside a run script`] : [];
  });
});

/**
 * "Added after the review": the inputs are read in two lines only. Outside comment lines, the
 * file holds no `${{` but the two env lines of the check step, so no other step can read an
 * input indirectly (`github.event.inputs`, `toJSON(github.event)`).
 */
const twoLinesRule = onExtended((source) => {
  const shape = shapeOf(source);
  const inStep = lineSet(shape, only(shape.check));
  return shape.lines.flatMap((line, index) => {
    if (!isCode(line) || !line.text.includes('${{')) return [];
    const text = codeText(line);
    const allowed = inStep.has(index) && (text === SEED_ENTRY || text === RUNS_ENTRY);
    return allowed ? [] : [`line ${line.number}: a template expression`];
  });
});

/** Rule 8: one job, `extended`, on CI's runner, 20 minutes, its own queue that waits. */
const jobRule = onExtended((source, files) => {
  const lines = parse(source);
  const problems: Array<string> = [];
  const jobs = jobsOf(lines);
  const job = jobs[0];
  if (jobs.length !== 1 || keyOf(lines[job ?? -1]) !== 'extended') {
    problems.push('the jobs are not exactly one job, extended');
  }
  const runner = childKeyed(lines, job, 'runs-on').map((index) => plainValue(lines[index]));
  const theirs = ciRunner(files.get(CI) ?? '');
  if (runner.length !== 1 || theirs === '' || runner[0] !== theirs) {
    problems.push(`the runner is ${JSON.stringify(runner)}, not CI's ${JSON.stringify(theirs)}`);
  }
  const timeout = childKeyed(lines, job, 'timeout-minutes').map((i) => plainValue(lines[i]));
  if (timeout.join(' ') !== '20') problems.push('timeout-minutes is not 20');

  const ours = concurrencyOf(source);
  if (ours.length !== 1) problems.push(`${ours.length} concurrency settings, not 1`);
  const group = ours[0]?.group ?? '';
  if (group === '') problems.push('no concurrency group');
  for (const [file, other] of files) {
    if (file === EXTENDED) continue;
    const shared = concurrencyOf(other).some((setting) => setting.group === group);
    if (shared) problems.push(`the concurrency group is the group of ${file}`);
  }
  if (ours[0]?.cancel !== 'false') problems.push('cancel-in-progress is not false');
  return problems;
});

/** Rule 9: nothing is conditional or allowed to fail. */
const failureRule = onExtended((source) => {
  const lines = parse(source);
  const problems: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    if (line.kind !== 'node' || isRunText(lines, index)) continue;
    const key = keyOf(line);
    if (key === 'if' || key === 'continue-on-error') problems.push(`line ${line.number}: ${key}`);
  }
  return problems;
});

/** Criterion 7, rule 10: every general rule, told the file's name. */
const generalRule = onExtended((source) => {
  return GENERAL_RULES.flatMap(([name, rule]) => {
    return rule(source, EXTENDED).map((problem) => `${name}: ${problem}`);
  });
});

const RULES: ReadonlyArray<readonly [name: string, rule: FilesRule]> = [
  ['criterion 1: a nightly schedule and a manual start with seed and runs', triggerRule],
  ['criterion 2: no rights, secret, environment, sudo, cache or private repository', rightsRule],
  ["criterion 3: CI's actions at CI's commits, then a frozen install", toolchainRule],
  ['criterion 4: the check step reads the two inputs only through its env', seedRule],
  ['criterion 5: one step runs vp test run under TZ=UTC with the checked values', testStepRule],
  ['criterion 6: the report comes before the tests', reportRule],
  ['criterion 7: every general workflow rule', generalRule],
  ['rule 6: no template expression inside a run script', runTemplateRule],
  ['review: no template expression but the two input lines', twoLinesRule],
  ["rule 8: one job, CI's runner, 20 minutes, its own waiting queue", jobRule],
  ['rule 9: nothing conditional and nothing allowed to fail', failureRule],
];

// ---------------------------------------------------------------------------------------------
// Criterion 8: the check script, run in a shell.

interface Outcome {
  readonly ran: boolean; // the shell started and was not stopped by a signal or the time limit
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly written: string; // the GITHUB_ENV file after the run
  readonly injected: boolean; // the file the injection cases try to create exists afterwards
}

const PATH = process.env['PATH'] ?? '/usr/bin:/bin';

/** Runs `script` with `sh -e` in a fresh temporary folder, which is removed afterwards. */
const runCheck = (script: string, seed: string, runs: string, zone: string): Outcome => {
  const dir = mkdtempSync(join(tmpdir(), 'extended-check-'));
  try {
    const file = join(dir, 'check.sh');
    const githubEnv = join(dir, 'github-env');
    writeFileSync(file, script);
    writeFileSync(githubEnv, '');
    const result = spawnSync('sh', ['-e', file], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        PATH,
        HOME: dir,
        TZ: zone,
        INPUT_SEED: seed,
        INPUT_RUNS: runs,
        GITHUB_ENV: githubEnv,
      },
    });
    return {
      ran: result.error === undefined && result.signal === null,
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      written: readFileSync(githubEnv, 'utf8'),
      injected: existsSync(join(dir, 'injected')),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** The UTC date of now as `YYYYMMDD`. */
const utcDay = (): string => new Date().toISOString().slice(0, 10).replaceAll('-', '');

interface Accepted {
  readonly seed: string | null; // null: the UTC date of the run
  readonly runs: string;
}

interface ShellCase {
  readonly seed: string;
  readonly runs: string;
  readonly expected: Accepted | 'refused';
}

// Two zones far from UTC on either side, in POSIX form (no zone database needed): a script that
// takes the local date instead of the UTC date gives another day in one of them at any hour.
const AHEAD = 'ZZZ-14';
const BEHIND = 'ZZZ+12';

const accepted = (seed: string, runs: string, value: string | null, total: string): ShellCase => {
  return { seed, runs, expected: { seed: value, runs: total } };
};

const refused = (seed: string, runs: string): ShellCase => ({ seed, runs, expected: 'refused' });

const SHELL_CASES: ReadonlyArray<ShellCase> = [
  // The seed, with the runs left empty.
  accepted('', '', null, '1000'),
  accepted('0', '', '0', '1000'),
  accepted('2147483647', '', '2147483647', '1000'),
  accepted('424242', '', '424242', '1000'),
  refused('-1', ''),
  refused('2147483648', ''),
  refused('99999999999999999999', ''),
  refused('1e3', ''),
  refused('12 34', ''),
  refused(' 42', ''),
  refused('+1', ''),
  refused('0x10', ''),
  refused('abc', ''),
  refused('$(id)', ''),
  refused('$(touch injected)', ''),
  refused('12\n34', ''),
  refused('424242\n', ''),
  // Leading zeros are dropped before the range check ("Added after the review").
  accepted('0042', '', '42', '1000'),
  accepted('000', '', '0', '1000'),
  accepted('00000000000000000001', '', '1', '1000'),
  refused('002147483648', ''),
  // The runs, with a valid seed: a refused runs value writes no seed either. Rule 3: 1 to 1000.
  accepted('424242', '1', '424242', '1'),
  accepted('424242', '1000', '424242', '1000'),
  accepted('424242', '007', '424242', '7'),
  accepted('424242', '00000000000000000001', '424242', '1'),
  refused('424242', '0'),
  refused('424242', '000'),
  refused('424242', '1001'),
  refused('424242', '100000'),
  refused('424242', '99999999999999999999'),
  refused('424242', '-5'),
  refused('424242', '1.5'),
  refused('424242', '1e3'),
  refused('424242', '$(id)'),
  refused('424242', '`touch injected`'),
  refused('424242', '5\n6'),
];

const caseLabel = (shellCase: ShellCase): string => {
  const verdict = shellCase.expected === 'refused' ? 'refused' : 'accepted';
  const seed = JSON.stringify(shellCase.seed);
  return `seed ${seed}, runs ${JSON.stringify(shellCase.runs)}: ${verdict}`;
};

const sortedLines = (text: string): string => JSON.stringify(text.split('\n').sort());

/** What is wrong with an accepted case's outcome; empty when it is right. */
const acceptedProblems = (outcome: Outcome, expected: Accepted, days: Problems): Problems => {
  if (outcome.status !== 0) return [`refused, exit ${String(outcome.status)}`];
  const seeds = expected.seed === null ? days : [expected.seed];
  const right = seeds.some((seed) => {
    const env = `PBT_SEED=${seed}\nPBT_RUNS=${expected.runs}\n`;
    const report = `${REPORT_START}${seed} runs=${expected.runs}\n`;
    const ended = outcome.written.endsWith('\n');
    const written = ended && sortedLines(outcome.written) === sortedLines(env);
    return written && outcome.stdout === report;
  });
  if (right) return [];
  const got = `${JSON.stringify(outcome.written)}, printed ${JSON.stringify(outcome.stdout)}`;
  return [`wrote ${got}; expected the seed ${seeds.join(' or ')} and runs ${expected.runs}`];
};

// A refusal never repeats the input. Inputs shorter than this are not looked for: `-1`, `+1`,
// `-5` and `0` could appear in any message by chance.
const ECHO_MIN = 3;

/** The input a refused case refuses: the runs when the seed is the valid 424242, else the seed. */
const refusedInput = (shellCase: ShellCase): string => {
  return shellCase.runs === '' ? shellCase.seed : shellCase.runs;
};

/** What is wrong with a refused case's outcome; empty when it is right. */
const refusedProblems = (outcome: Outcome, input: string): Problems => {
  const problems: Array<string> = [];
  if (outcome.status === 0) problems.push('accepted, exit 0');
  if (outcome.written !== '') problems.push(`wrote ${JSON.stringify(outcome.written)}`);
  if (outcome.stdout.includes(REPORT_START)) problems.push('printed a report');
  const echoed = [outcome.stdout, outcome.stderr].some((text) => text.includes(input));
  if (input.length >= ECHO_MIN && echoed) problems.push('repeated the input');
  return problems;
};

/** What is wrong with the script's answer to one case; empty when it is right. */
const caseProblems = (script: string, shellCase: ShellCase): Problems => {
  const { expected } = shellCase;
  const dated = expected !== 'refused' && expected.seed === null;
  const problems: Array<string> = [];
  for (const zone of dated ? [AHEAD, BEHIND] : [BEHIND]) {
    const before = utcDay();
    const outcome = runCheck(script, shellCase.seed, shellCase.runs, zone);
    const after = utcDay();
    const found: Array<string> = [];
    if (!outcome.ran) found.push('the shell did not run to the end');
    if (outcome.injected) found.push('the input was run as a command');
    if (outcome.ran && expected === 'refused') {
      found.push(...refusedProblems(outcome, refusedInput(shellCase)));
    }
    if (outcome.ran && expected !== 'refused') {
      found.push(...acceptedProblems(outcome, expected, [before, after]));
    }
    problems.push(...found.map((problem) => `TZ=${zone}: ${problem}`));
  }
  return problems;
};

/** The script of the one step named CHECK_NAME. */
const checkScriptOf = (source: string): string => {
  const shape = shapeOf(source);
  expect(shape.check.length, `one step is named ${CHECK_NAME}`).toBe(1);
  const script = scriptOf(source, shape.lines, shape.steps[shape.check[0] ?? -1] ?? []);
  expect(script, 'the check step has a plain run script').not.toBeNull();
  return script ?? '';
};

// ---------------------------------------------------------------------------------------------
// The real files.

const NAMES = existsSync(WORKFLOWS) ? readdirSync(WORKFLOWS).sort() : [];
const YAML_NAMES = NAMES.filter((name) => /\.ya?ml$/.test(name));
const REAL: Files = new Map(YAML_NAMES.map((name) => [name, readWorkflow(name) ?? ''] as const));
const EXISTS = `the workflow exists: .github/workflows/${EXTENDED}`;
const INPUT_SEED = '${{ inputs.seed }}';

type Copy = readonly [label: string, rule: FilesRule, from: RegExp, to: string];

const realExtended = (): string => {
  const source = readWorkflow(EXTENDED);
  expect(source, EXISTS).not.toBeNull();
  return source ?? '';
};

describe(`0023: the real ${EXTENDED}`, () => {
  it('the workflow exists', () => {
    expect(YAML_NAMES, EXISTS).toContain(EXTENDED);
    expect(YAML_NAMES, 'ci.yml is there to compare with').toContain(CI);
  });

  for (const [name, rule] of RULES) {
    it(name, () => {
      realExtended();
      expect(rule(REAL)).toEqual([]);
    });
  }

  // A copy of the real file with one thing broken fails.
  const copies: ReadonlyArray<Copy> = [
    ['a push trigger', triggerRule, /^on:\n/m, 'on:\n  push:\n'],
    ['an input in a script', runTemplateRule, /vp test run/, `echo ${INPUT_SEED}; vp test run`],
    ['a longer time limit', jobRule, /timeout-minutes:.*$/m, 'timeout-minutes: 30'],
    ['an unfrozen install', toolchainRule, /vp install --frozen-lockfile/, 'vp install'],
  ];
  for (const [label, rule, from, to] of copies) {
    it(`a copy of ${EXTENDED} with ${label} fails`, () => {
      const source = realExtended();
      const broken = source.replace(from, to);
      expect(broken, `${EXTENDED} has nothing to break`).not.toBe(source);
      expect(rule(new Map([...REAL, [EXTENDED, broken]]))).not.toEqual([]);
    });
  }
});

describe(`0023 criterion 8: the check script of the real ${EXTENDED}, run in a shell`, () => {
  for (const shellCase of SHELL_CASES) {
    it(caseLabel(shellCase), () => {
      const script = checkScriptOf(realExtended());
      expect(caseProblems(script, shellCase)).toEqual([]);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// The rules proven on an invented set of workflows.

const SHA_A = '0123456789abcdef'.repeat(3).slice(0, 40);
const SHA_B = 'fedcba9876543210'.repeat(3).slice(0, 40);
const SHA_C = '00112233445566778899'.repeat(2);

const SAMPLE_CI = `name: sample ci
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
concurrency:
  group: ci-\${{ github.workflow }}-\${{ github.ref }}
  cancel-in-progress: true
jobs:
  verify:
    name: verify
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    env:
      TZ: UTC
    steps:
      - uses: actions/checkout@${SHA_A} # v9
        with:
          persist-credentials: false
          fetch-depth: 0 # the scan reads the history
      - name: Install a sample tool
        run: sh scripts/sample-tool.sh
      - uses: example-org/setup-tool@${SHA_B} # v2
        with:
          node-version-file: .node-version
          run-install: false
          cache: true
      - run: vp install --frozen-lockfile
      - run: vp run verify
      - uses: example-org/upload@${SHA_C} # v3
`;

const SAMPLE_COLLECT = `name: sample collect
on:
  workflow_dispatch:
permissions:
  contents: read
concurrency:
  group: sample-group
  cancel-in-progress: false
jobs:
  collect:
    runs-on: ubuntu-24.04
    steps:
      - run: echo sample
`;

/** A correct check script, POSIX shell. */
const SCRIPT: ReadonlyArray<string> = [
  'seed="$INPUT_SEED"',
  'runs="$INPUT_RUNS"',
  '[ -n "$seed" ] || seed="$(date -u +%Y%m%d)"',
  '[ -n "$runs" ] || runs=1000',
  'case "$seed" in',
  "  '' | *[!0-9]*) echo 'extended: the seed is not a whole number' >&2; exit 1 ;;",
  'esac',
  'case "$runs" in',
  "  '' | *[!0-9]*) echo 'extended: the runs are not a whole number' >&2; exit 1 ;;",
  'esac',
  'zeros="${seed%%[!0]*}"',
  'seed="${seed#$zeros}"',
  '[ -n "$seed" ] || seed=0',
  'zeros="${runs%%[!0]*}"',
  'runs="${runs#$zeros}"',
  '[ -n "$runs" ] || runs=0',
  'if [ "${#seed}" -gt 10 ] || [ "$seed" -gt 2147483647 ]; then',
  "  echo 'extended: the seed is out of range' >&2",
  '  exit 1',
  'fi',
  'if [ "${#runs}" -gt 4 ] || [ "$runs" -lt 1 ] || [ "$runs" -gt 1000 ]; then',
  "  echo 'extended: the runs are out of range' >&2",
  '  exit 1',
  'fi',
  'printf \'PBT_SEED=%s\\nPBT_RUNS=%s\\n\' "$seed" "$runs" >> "$GITHUB_ENV"',
  'printf \'extended: seed=%s runs=%s\\n\' "$seed" "$runs"',
];

const checkStep = (script: ReadonlyArray<string>): string => `      - name: ${CHECK_NAME}
        env:
          ${SEED_ENTRY}
          ${RUNS_ENTRY}
        shell: sh
        run: |
${script.map((line) => `          ${line}`).join('\n')}
`;

const CHECKOUT = `      - uses: actions/checkout@${SHA_A} # v9
        with:
          persist-credentials: false
`;
const SETUP = `      - uses: example-org/setup-tool@${SHA_B} # v2
        with:
          node-version-file: .node-version
          run-install: false
`;
const INSTALL = '      - run: vp install --frozen-lockfile\n';
const TEST_NAME = '      - name: Run the default suite\n';
const TEST_RUN_LINE = '        run: vp test run\n';
const TESTS = `${TEST_NAME}${TEST_RUN_LINE}`;

const sampleExtended = (script: ReadonlyArray<string>): string => `name: sample extended
on:
  schedule:
    - cron: '17 3 * * *'
  workflow_dispatch:
    inputs:
      seed:
        description: A whole number from 0 to 2147483647, or empty for the UTC date
        type: string
        required: false
      runs:
        description: A whole number from 1 to 1000, or empty for 1000
        type: string
        required: false
permissions:
  contents: read
concurrency:
  group: sample-extended
  cancel-in-progress: false
jobs:
  extended:
    runs-on: ubuntu-24.04
    timeout-minutes: 20
    env:
      TZ: UTC
    steps:
${checkStep(script)}${CHECKOUT}${SETUP}${INSTALL}${TESTS}`;

const SAMPLE = sampleExtended(SCRIPT);

const SAMPLES: Files = new Map([
  [CI, SAMPLE_CI],
  ['collect.yml', SAMPLE_COLLECT],
  [EXTENDED, SAMPLE],
]);

type Edit = (source: string) => string;

/** Replaces the first `from` with `to`. */
const swap = (from: string, to: string): Edit => {
  return (source) => source.replace(from, to);
};

/** Puts `extra` just before `anchor`. */
const before = (anchor: string, extra: string): Edit => swap(anchor, `${extra}${anchor}`);

/** Puts `extra` just after `anchor`. */
const after = (anchor: string, extra: string): Edit => swap(anchor, `${anchor}${extra}`);

/** Moves `block` to just before `anchor`. */
const move = (block: string, anchor: string): Edit => {
  return (source) => before(anchor, block)(source.replace(block, ''));
};

/** Moves `block` to the end of the file, after the last step. */
const toEnd = (block: string): Edit => {
  return (source) => `${source.replace(block, '')}${block}`;
};

/** Applies `first`, then `second`. */
const both = (first: Edit, second: Edit): Edit => {
  return (source) => second(first(source));
};

const CHECK_BLOCK = checkStep(SCRIPT);
const CHECK_HEAD = `      - name: ${CHECK_NAME}\n`;
const DISPATCH = '  workflow_dispatch:\n';
const CRON = "    - cron: '17 3 * * *'\n";
const SEED_SETTINGS = '        type: string\n        required: false\n      runs:';
const REQUIRED = '        required: false\n';
const JOB_ENV = '    env:\n      TZ: UTC\n';
const TIMEOUT = '    timeout-minutes: 20\n';
const RUN_INSTALL = '          run-install: false\n';
const CONCURRENCY = 'concurrency:\n  group: sample-extended\n  cancel-in-progress: false\n';
const STORED = '${{ secrets.SAMPLE_VALUE }}';
const LAST_LINE = `          ${SCRIPT[SCRIPT.length - 1] ?? ''}\n`;

const CHECK_RUNS = `          ${RUNS_ENTRY}\n`;
const SHELL_SH = '        shell: sh\n';
const EVENT_SEED = 'SAMPLE_SEED: ${{ github.event.inputs.seed }}';
const WHOLE_EVENT = 'EVENT: ${{ toJSON(github.event) }}';
const GROUP = 'group: sample-extended';
const EXPRESSION_NAME = '      - name: Run the suite of ${{ github.workflow }}\n';
const BLOCK_RUN = '        run: |\n';
const SET_EU_TESTS = `${BLOCK_RUN}          set -eu\n          ${TEST_COMMAND}\n`;
const FIRST = `          ${SCRIPT[0] ?? ''}\n`;

/** Gives the test step another script. */
const testRun = (script: string): Edit => swap(TEST_RUN_LINE, `        run: ${script}\n`);

/** Gives the test step an `env:` with one entry. */
const testEnv = (entry: string): Edit => after(TEST_NAME, `        env:\n          ${entry}\n`);

/** Adds a line at the end of the check script. */
const inScript = (line: string): Edit => after(LAST_LINE, `          ${line}\n`);

/** Adds a step just before the install step. */
const stepBeforeInstall = (step: string): Edit => before(INSTALL, step);

const OTHER_CHECKOUT = `      - uses: actions/checkout@${SHA_A}
        with:
          repository: example-org/other
          persist-credentials: false
`;

// One break per case: the invented set passes the rule, and a copy with extended.yml edited fails.
const BREAKS: ReadonlyArray<readonly [label: string, rule: FilesRule, edit: Edit]> = [
  // Criterion 1.
  ['a push trigger', triggerRule, before(DISPATCH, '  push:\n')],
  ['a pull_request trigger', triggerRule, before(DISPATCH, '  pull_request:\n')],
  ['a workflow_call trigger', triggerRule, before(DISPATCH, '  workflow_call:\n')],
  ['the triggers as a list', triggerRule, swap('on:\n', 'on: [schedule]\nx:\n')],
  ['no schedule', triggerRule, swap(`  schedule:\n${CRON}`, '')],
  ['two cron entries', triggerRule, after(CRON, "    - cron: '17 15 * * *'\n")],
  ['an hourly cron', triggerRule, swap("'17 3 * * *'", "'17 * * * *'")],
  ['a weekday cron', triggerRule, swap("'17 3 * * *'", "'17 3 * * 1-5'")],
  ['no manual start', triggerRule, swap(DISPATCH, '  workflow_call:\n')],
  ['a third input', triggerRule, after('    inputs:\n', '      extra:\n        type: string\n')],
  ['the runs input renamed', triggerRule, swap('      runs:\n', '      count:\n')],
  ['the seed required', triggerRule, swap(SEED_SETTINGS, SEED_SETTINGS.replace('false', 'true'))],
  ['the seed a number', triggerRule, swap('        type: string\n', '        type: number\n')],
  ['the seed with a default', triggerRule, after(REQUIRED, "        default: '1'\n")],
  // Criterion 2.
  ['permissions widened', rightsRule, swap('  contents: read', '  contents: write')],
  ['a secret in the test step', rightsRule, testEnv(`SAMPLE_VALUE: ${STORED}`)],
  ['the workflow token', rightsRule, testEnv('GH_VALUE: ${{ github.token }}')],
  ['an environment on the job', rightsRule, after(TIMEOUT, '    environment: collect\n')],
  ['sudo', rightsRule, stepBeforeInstall('      - run: sudo true\n')],
  ['a checkout of another repository', rightsRule, stepBeforeInstall(OTHER_CHECKOUT)],
  ['the collector', rightsRule, stepBeforeInstall('      - run: vp run collect\n')],
  ['the private folder', rightsRule, testEnv('CIVIC_PRIVATE_DIR: /tmp/sample')],
  ['an SSH agent', rightsRule, inScript('eval "$(ssh-agent -s)"')],
  ['a cache on the setup', rightsRule, after(RUN_INSTALL, '          cache: true\n')],
  ['a cache action', rightsRule, stepBeforeInstall(`      - uses: actions/cache@${SHA_C}\n`)],
  // Criterion 3.
  ['an action on a tag', toolchainRule, swap(`setup-tool@${SHA_B}`, 'setup-tool@v2')],
  ['checkout at another commit', toolchainRule, swap(`checkout@${SHA_A}`, `checkout@${SHA_B}`)],
  ['setup at another commit', toolchainRule, swap(`setup-tool@${SHA_B}`, `setup-tool@${SHA_A}`)],
  ['the setup left out', toolchainRule, swap(SETUP, '')],
  [
    'an action CI uses only after its install',
    toolchainRule,
    after(TESTS, `      - uses: example-org/upload@${SHA_C}\n`),
  ],
  ['another Node file', toolchainRule, swap(': .node-version', ': .nvmrc')],
  ['no Node file', toolchainRule, swap('          node-version-file: .node-version\n', '')],
  ['the setup installing', toolchainRule, swap('run-install: false', 'run-install: true')],
  ['an unfrozen install', toolchainRule, swap(FROZEN, 'vp install')],
  ['a second install', toolchainRule, after(INSTALL, '      - run: pnpm install\n')],
  ['the install after the tests', toolchainRule, toEnd(INSTALL)],
  ['the install before the setup', toolchainRule, move(INSTALL, CHECKOUT)],
  ['no install', toolchainRule, swap(INSTALL, '')],
  // Criterion 4.
  ['the check step renamed', seedRule, swap(CHECK_HEAD, '      - name: Check the inputs\n')],
  ['no check step', seedRule, swap(CHECK_BLOCK, '')],
  ['the check step after the tests', seedRule, toEnd(CHECK_BLOCK)],
  ['the inputs cross-wired', seedRule, swap(RUNS_ENTRY, 'INPUT_RUNS: ${{ inputs.seed }}')],
  [
    'the seed from the event',
    seedRule,
    swap(SEED_ENTRY, 'INPUT_SEED: ${{ github.event.inputs.seed }}'),
  ],
  ['an input inside the check script', seedRule, inScript('echo "${{ inputs.seed }}"')],
  ['an extra entry in the check env', seedRule, after(CHECK_RUNS, '          EXTRA: on\n')],
  ['an input given to the test step', seedRule, testEnv('SAMPLE_RUNS: ${{ inputs.runs }}')],
  ['the inputs as JSON', seedRule, testEnv('ALL: ${{ toJSON(inputs) }}')],
  ['a condition on the check', seedRule, after(CHECK_HEAD, '        if: always()\n')],
  ['the check allowed to fail', seedRule, after(CHECK_HEAD, '        continue-on-error: true\n')],
  ['the check in PowerShell', seedRule, swap(SHELL_SH, '        shell: pwsh\n')],
  ['the check in bash', seedRule, swap(SHELL_SH, '        shell: bash\n')],
  ['the check in the default shell', seedRule, swap(SHELL_SH, '')],
  ['a second shell on the check', seedRule, after(SHELL_SH, '        shell: bash\n')],
  [
    'GITHUB_ENV written by another step',
    seedRule,
    stepBeforeInstall('      - run: echo "PBT_RUNS=5" >> "$GITHUB_ENV"\n'),
  ],
  ['a folded check script', seedRule, swap(`${BLOCK_RUN}${FIRST}`, `        run: >\n${FIRST}`)],
  // Criterion 5.
  ['the gate instead of the tests', testStepRule, testRun('vp run verify')],
  ['a path after vp test run', testStepRule, testRun('vp test run tests/unit')],
  ['the tests allowed to fail', testStepRule, testRun('vp test run || true')],
  ['the tests run twice', testStepRule, after(TESTS, '      - run: vp test run\n')],
  ['PBT_RUNS fixed on the test step', testStepRule, testEnv('PBT_RUNS: 1000')],
  ['PBT_SEED on the job', testStepRule, after(JOB_ENV, '      PBT_SEED: 1\n')],
  ['no TZ', testStepRule, swap(JOB_ENV, '')],
  ['TZ not UTC', testStepRule, swap('      TZ: UTC\n', '      TZ: Etc/GMT+5\n')],
  [
    'TZ only on the install step',
    testStepRule,
    both(swap(JOB_ENV, ''), after(INSTALL, '        env:\n          TZ: UTC\n')),
  ],
  // Criterion 6.
  ['the check after the tests', reportRule, toEnd(CHECK_BLOCK)],
  ['no report line', reportRule, swap(LAST_LINE, '')],
  // Rule 6.
  ['an input inside a script', runTemplateRule, inScript('echo "${{ inputs.seed }}"')],
  [
    'the workflow name inside a script',
    runTemplateRule,
    testRun('echo ${{ github.workflow }} && vp test run'),
  ],
  ['an env expression inside a script', runTemplateRule, inScript('echo "${{ env.TZ }}"')],
  // The two input lines ("Added after the review").
  ['the event inputs in another step', twoLinesRule, testEnv(EVENT_SEED)],
  ['the whole event in another step', twoLinesRule, testEnv(WHOLE_EVENT)],
  ['an expression in the group', twoLinesRule, swap(GROUP, `${GROUP}-\${{ github.ref }}`)],
  ['an expression in a step name', twoLinesRule, swap(TEST_NAME, EXPRESSION_NAME)],
  // Rule 8.
  ['a second job', jobRule, swap('jobs:\n', 'jobs:\n  other:\n    runs-on: ubuntu-24.04\n')],
  ['the job renamed', jobRule, swap('  extended:\n', '  nightly:\n')],
  ['another runner', jobRule, swap(`ubuntu-24.04\n${TIMEOUT}`, `ubuntu-22.04\n${TIMEOUT}`)],
  ['a longer time limit', jobRule, swap(TIMEOUT, '    timeout-minutes: 30\n')],
  ['no time limit', jobRule, swap(TIMEOUT, '')],
  ["the collection's queue", jobRule, swap('group: sample-extended', 'group: sample-group')],
  ['a second start cancels the first', jobRule, swap('progress: false', 'progress: true')],
  ['no concurrency', jobRule, swap(CONCURRENCY, '')],
  // Rule 9.
  ['a condition on the job', failureRule, after(TIMEOUT, "    if: github.ref_name == 'main'\n")],
  ['the job allowed to fail', failureRule, after(TIMEOUT, '    continue-on-error: true\n')],
  ['a condition on the tests', failureRule, after(TEST_NAME, '        if: success()\n')],
  // Criterion 7.
  [
    'a checkout that keeps credentials',
    generalRule,
    swap('persist-credentials: false', 'persist-credentials: true'),
  ],
  ['an anchor', generalRule, swap('    env:\n      TZ: UTC', '    env: &e\n      TZ: UTC')],
];

describe('0023: each rule fails when it is broken', () => {
  it('the invented set passes every rule', () => {
    for (const [name, rule] of RULES) expect(rule(SAMPLES), name).toEqual([]);
  });

  for (const [label, rule, edit] of BREAKS) {
    it(`${label}: caught`, () => {
      expect(rule(SAMPLES)).toEqual([]);
      const broken = edit(SAMPLE);
      expect(broken, 'the edit changes the sample').not.toBe(SAMPLE);
      expect(rule(new Map([...SAMPLES, [EXTENDED, broken]]))).not.toEqual([]);
    });
  }

  it('without ci.yml the toolchain and the runner cannot be compared', () => {
    const without = new Map([...SAMPLES].filter(([file]) => file !== CI));
    expect(toolchainRule(without)).not.toEqual([]);
    expect(jobRule(without)).not.toEqual([]);
  });

  it('without extended.yml every rule fails', () => {
    const without = new Map([...SAMPLES].filter(([file]) => file !== EXTENDED));
    for (const [name, rule] of RULES) expect(rule(without), name).not.toEqual([]);
  });

  // Other ways of writing the same workflow are accepted by every rule.
  const variants: ReadonlyArray<readonly [label: string, edit: Edit]> = [
    ['the check after the install', move(CHECK_BLOCK, TESTS)],
    ['TZ on the test step only', both(swap(JOB_ENV, ''), testEnv('TZ: UTC'))],
    ['TZ at the workflow level', both(swap(JOB_ENV, ''), before('jobs:\n', 'env:\n  TZ: UTC\n'))],
    ['the seed without required:', swap(REQUIRED, '')],
    ['an empty default', after(REQUIRED, "        default: ''\n")],
    ['set -eu before the tests', swap(TEST_RUN_LINE, SET_EU_TESTS)],
    ['the cache turned off', after(RUN_INSTALL, '          cache: false\n')],
    ['a comment that names secrets and sudo', before(INSTALL, '      # no secrets, no sudo\n')],
  ];
  for (const [label, edit] of variants) {
    it(`${label}: accepted`, () => {
      const variant = edit(SAMPLE);
      expect(variant).not.toBe(SAMPLE);
      const files = new Map([...SAMPLES, [EXTENDED, variant]]);
      for (const [name, rule] of RULES) expect(rule(files), name).toEqual([]);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Criterion 8, proven: the shell cases pass the invented script and catch broken ones.

/** The script with the line `from` replaced by the lines `to`. */
const editScript = (
  script: ReadonlyArray<string>,
  from: string,
  to: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const at = script.indexOf(from);
  if (at === -1) throw new Error(`the script does not hold ${JSON.stringify(from)}`);
  return [...script.slice(0, at), ...to, ...script.slice(at + 1)];
};

const DEFAULT_SEED = SCRIPT[2] ?? '';
const SEED_PATTERN = SCRIPT[5] ?? '';
const STRIP_SEED = SCRIPT[11] ?? '';
const SEED_RANGE = SCRIPT[16] ?? '';
const SEED_RANGE_END = SCRIPT[19] ?? '';
const RUNS_RANGE = SCRIPT[20] ?? '';
const RUNS_MESSAGE = SCRIPT[21] ?? '';
const WRITE = SCRIPT[24] ?? '';
const REPORT = SCRIPT[25] ?? '';

const RUNS_LOW = ' [ "$runs" -lt 1 ] ||';
const RUNS_UP_TO_100000 = 'if [ "$runs" -lt 1 ] || [ "$runs" -gt 100000 ]; then';
const ECHO_RUNS = '  echo "extended: the runs $INPUT_RUNS are out of range" >&2';
const BY_LINE = "  *) printf '%s\\n' \"$seed\" | grep -Eq '^[0-9]+$' || exit 1 ;;";
const WRITE_SEED = 'printf \'PBT_SEED=%s\\n\' "$seed" >> "$GITHUB_ENV"';
const WRITE_RUNS = 'printf \'PBT_RUNS=%s\\n\' "$runs" >> "$GITHUB_ENV"';

const BROKEN_SCRIPTS: ReadonlyArray<readonly [label: string, script: ReadonlyArray<string>]> = [
  ['the local date', editScript(SCRIPT, DEFAULT_SEED, [DEFAULT_SEED.replace('date -u', 'date')])],
  ['a digit check line by line', editScript(SCRIPT, SEED_PATTERN, [BY_LINE])],
  ['no upper bound on the seed', editScript(SCRIPT, SEED_RANGE, ['if false; then'])],
  ['runs of 0 allowed', editScript(SCRIPT, RUNS_RANGE, [RUNS_RANGE.replace(RUNS_LOW, '')])],
  [
    'the seed written before the runs are checked',
    editScript(editScript(SCRIPT, WRITE, [WRITE_RUNS]), SEED_RANGE_END, ['fi', WRITE_SEED]),
  ],
  ['no report', editScript(SCRIPT, REPORT, [])],
  ['no default runs', editScript(SCRIPT, SCRIPT[3] ?? '', [])],
  ['leading zeros kept', editScript(SCRIPT, STRIP_SEED, [])],
  ['runs up to 100000', editScript(SCRIPT, RUNS_RANGE, [RUNS_UP_TO_100000])],
  ['the input repeated', editScript(SCRIPT, RUNS_MESSAGE, [ECHO_RUNS])],
  ['the input run as a command', editScript(SCRIPT, SCRIPT[0] ?? '', ['eval "seed=$INPUT_SEED"'])],
];

describe('0023 criterion 8: the shell cases, proven on an invented script', () => {
  it('the invented script passes every case, taken from the workflow text', () => {
    const script = checkScriptOf(SAMPLE);
    expect(script).toBe(`${SCRIPT.join('\n')}\n`);
    for (const shellCase of SHELL_CASES) {
      expect(caseProblems(script, shellCase), caseLabel(shellCase)).toEqual([]);
    }
  });

  for (const [label, lines] of BROKEN_SCRIPTS) {
    it(`a script with ${label} fails a case`, () => {
      expect(lines).not.toEqual(SCRIPT);
      const script = checkScriptOf(sampleExtended(lines));
      const caught = SHELL_CASES.some((shellCase) => caseProblems(script, shellCase).length > 0);
      expect(caught, `${label}: no case failed`).toBe(true);
    });
  }

  it('a script that does nothing, or does not parse, is not taken for a right answer', () => {
    const plain = accepted('424242', '', '424242', '1000');
    expect(caseProblems('exit 0\n', plain)).not.toEqual([]);
    expect(caseProblems('exit 0\n', refused('-1', ''))).not.toEqual([]);
    expect(caseProblems('if then\n', plain)).not.toEqual([]);
  });
});
