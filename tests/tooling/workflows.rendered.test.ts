// The second scheduled workflow, `.github/workflows/collect-rendered.yml`: docs/decisions/
// 0013-rendered-page-adapter.md, rule 6, acceptance criterion 6, "Notes for part B from the
// review of part A" and "Second workflow" under "Part B". Its guard rails and the handling of
// the key are compared with the first workflow, `collect.yml` (docs/decisions/0007, "Workflow").
//
// Both files are read at run time. The rules reuse the line-based helpers of
// tests/support/workflow-rules.ts and the publish wiring of tests/support/workflow-wiring.ts.
// Each new rule is also applied to a hand-written pair of workflows, compliant and then broken,
// so the rules are proven without the real files. All names below are invented.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  collectStepRule,
  GENERAL_RULES,
  isNotifierStep,
  keyOf,
  type Line,
  NOTIFIER_COMMAND,
  parse,
  pinnedRule,
  permissionsRule,
  readWorkflow,
  runText,
  stepsOf,
  valueOf,
  withoutComment,
} from '../support/workflow-rules.js';
import { wiringProblems } from '../support/workflow-wiring.js';

const RENDERED_NAME = 'collect-rendered.yml';
const RENDERED = readWorkflow(RENDERED_NAME);
const FEED = readWorkflow('collect.yml');
const WRAPPER = readFileSync(new URL('../../scripts/collect-ssh.sh', import.meta.url), 'utf8');

/** A rule over the rendered workflow, the first workflow and the key wrapper script. */
type PairRule = (rendered: string, feed: string, wrapper: string) => ReadonlyArray<string>;

// ---------------------------------------------------------------------------------------------
// Structure helpers on top of the shared line parser.

/** The value of a node line, empty when the key has none (a trailing comment is no value). */
const plainValue = (line: Line | undefined): string => {
  if (line === undefined) return '';
  const value = valueOf(line);
  return value.startsWith('#') ? '' : value;
};

/** The node lines directly below node `index`: the first deeper column, until the block ends. */
const childrenOf = (lines: ReadonlyArray<Line>, index: number): ReadonlyArray<number> => {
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

const topLevel = (lines: ReadonlyArray<Line>, key: string): ReadonlyArray<number> => {
  const out: Array<number> = [];
  for (const [index, line] of lines.entries()) {
    if (line.kind === 'node' && line.indent === 0 && keyOf(line) === key) out.push(index);
  }
  return out;
};

const childKeyed = (
  lines: ReadonlyArray<Line>,
  index: number | undefined,
  key: string,
): ReadonlyArray<number> => {
  if (index === undefined) return [];
  return childrenOf(lines, index).filter((child) => keyOf(lines[child]) === key);
};

/** The jobs of the workflow, as the indices of their key lines. */
const jobsOf = (lines: ReadonlyArray<Line>): ReadonlyArray<number> => {
  return topLevel(lines, 'jobs').flatMap((jobs) => childrenOf(lines, jobs));
};

/** The values of a job-level key across all jobs; `environment: { name: x }` gives `x`. */
const jobValues = (lines: ReadonlyArray<Line>, key: string): ReadonlyArray<string> => {
  return jobsOf(lines).flatMap((job) =>
    childKeyed(lines, job, key).map((index) => {
      const value = plainValue(lines[index]);
      if (value !== '') return value;
      const name = childKeyed(lines, index, 'name')[0];
      return name === undefined ? '' : plainValue(lines[name]);
    }),
  );
};

// ---------------------------------------------------------------------------------------------
// The schedule.

const expandField = (field: string, min: number, max: number): ReadonlyArray<number> | null => {
  const out = new Set<number>();
  for (const part of field.split(',')) {
    const match = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (match === null) return null;
    const step = match[4] === undefined ? 1 : Number(match[4]);
    const from = match[1] === '*' ? min : Number(match[2]);
    const fallback = match[4] === undefined ? from : max;
    const to = match[1] === '*' ? max : match[3] === undefined ? fallback : Number(match[3]);
    if (step < 1 || from < min || to > max || from > to) return null;
    for (let value = from; value <= to; value += step) out.add(value);
  }
  return [...out];
};

/** The minutes of the day (hour * 60 + minute) a cron entry runs at, if it runs every day. */
const cronRuns = (expression: string): ReadonlySet<number> | null => {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute = '', hour = '', ...days] = fields;
  if (days.some((field) => field !== '*')) return null;
  const minutes = expandField(minute, 0, 59);
  const hours = expandField(hour, 0, 23);
  if (minutes === null || hours === null) return null;
  return new Set(hours.flatMap((h) => minutes.map((m) => h * 60 + m)));
};

/** Every scheduled run of a day, over all cron entries; null when the schedule is unreadable. */
const scheduledRuns = (source: string): ReadonlySet<number> | null => {
  const lines = parse(source);
  const on = topLevel(lines, 'on')[0];
  const schedule = childKeyed(lines, on, 'schedule')[0];
  if (schedule === undefined) return null;
  const entries = childrenOf(lines, schedule);
  if (entries.length === 0) return null;
  const runs = new Set<number>();
  for (const entry of entries) {
    const line = lines[entry];
    if (line === undefined || !line.text.startsWith('- ') || keyOf(line) !== 'cron') return null;
    const each = cronRuns(plainValue(line));
    if (each === null) return null;
    for (const run of each) runs.add(run);
  }
  return runs;
};

/** Criterion 1: four runs a day off the first workflow's minutes; a manual run with dry_run. */
const triggerProblems: PairRule = (rendered, feed) => {
  const problems: Array<string> = [];
  const lines = parse(rendered);
  const on = topLevel(lines, 'on');
  if (on.length !== 1) return ['not exactly one on: block'];
  const triggers = childrenOf(lines, on[0] ?? -1);
  const names = triggers.map((index) => keyOf(lines[index])).sort();
  if (names.join(' ') !== 'schedule workflow_dispatch') {
    problems.push(`the triggers are ${JSON.stringify(names)}, not schedule and workflow_dispatch`);
  }

  const runs = scheduledRuns(rendered);
  if (runs === null) {
    problems.push('the schedule cannot be read as daily cron entries');
  } else {
    if (runs.size !== 4) problems.push(`the schedule gives ${runs.size} runs a day, not 4`);
    const minutes = new Set([...runs].map((run) => run % 60));
    for (const minute of [7, 37]) {
      if (minutes.has(minute)) problems.push(`the schedule runs at minute ${minute}`);
    }
    const feedRuns = scheduledRuns(feed);
    if (feedRuns === null) problems.push('the first schedule cannot be read');
    for (const minute of new Set([...(feedRuns ?? [])].map((run) => run % 60))) {
      if (minutes.has(minute)) problems.push(`the schedule shares minute ${minute}`);
    }
  }

  const dispatch = childKeyed(lines, on[0], 'workflow_dispatch')[0];
  const inputs = childKeyed(lines, dispatch, 'inputs');
  const inputNames = inputs
    .flatMap((index) => childrenOf(lines, index))
    .map((i) => keyOf(lines[i]));
  if (inputs.length !== 1 || inputNames.join(' ') !== 'dry_run') {
    problems.push('workflow_dispatch does not have exactly one input, dry_run');
  }
  const dryRun = childKeyed(lines, inputs[0], 'dry_run')[0];
  const settings = new Map<string, string>();
  for (const index of dryRun === undefined ? [] : childrenOf(lines, dryRun)) {
    settings.set(keyOf(lines[index]), plainValue(lines[index]));
  }
  if (settings.get('type') !== 'boolean') problems.push('dry_run is not a boolean');
  if (settings.get('default') !== 'false') problems.push('dry_run does not default to false');
  return problems;
};

// ---------------------------------------------------------------------------------------------
// The guard rails.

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

/** Criterion 2: the guard rails of the first workflow. */
const guardProblems: PairRule = (rendered, feed) => {
  const problems: Array<string> = [...permissionsRule(rendered)];
  const lines = parse(rendered);
  const feedLines = parse(feed);

  const ours = concurrencyOf(rendered);
  const theirs = concurrencyOf(feed);
  if (ours.length !== 1) problems.push('not exactly one concurrency setting');
  if (theirs.length !== 1) problems.push('the first workflow has not exactly one concurrency');
  const group = ours[0]?.group ?? '';
  if (group === '' || group !== theirs[0]?.group) {
    problems.push("the concurrency group is not the first workflow's");
  }
  if (group.includes('${{')) problems.push('the concurrency group is an expression');
  if (ours[0]?.cancel !== 'false') problems.push('cancel-in-progress is not set to false');

  if (jobsOf(lines).length !== 1) problems.push('not exactly one job');
  for (const key of ['environment', 'runs-on']) {
    const mine = jobValues(lines, key);
    const first = jobValues(feedLines, key);
    const same = mine.length === 1 && first.length === 1 && mine[0] !== '' && mine[0] === first[0];
    if (!same) problems.push(`the job's ${key} is not the first workflow's`);
  }
  const timeouts = jobValues(lines, 'timeout-minutes');
  const minutes =
    timeouts.length === 1 && /^\d+$/.test(timeouts[0] ?? '') ? Number(timeouts[0]) : 0;
  if (minutes < 1 || minutes > 15) problems.push('timeout-minutes is not set between 1 and 15');
  return problems;
};

// ---------------------------------------------------------------------------------------------
// The steps and the key.

const SECRET_EXPRESSION = /\$\{\{[^}]*\bsecrets\b/;

/**
 * A step's lines without comment lines, trimmed. 0026, part B: and without empty lines, so that
 * the last step of a file (which owns the file's final empty line) compares equal to the same step
 * followed by another.
 */
const codeOf = (lines: ReadonlyArray<Line>, step: ReadonlyArray<number>): ReadonlyArray<string> => {
  const code = step.filter((index) => lines[index]?.kind !== 'comment');
  return code.map((i) => lines[i]?.text ?? '').filter((text) => text !== '');
};

const namesSecret = (lines: ReadonlyArray<Line>, step: ReadonlyArray<number>): boolean => {
  return codeOf(lines, step).some((t) => SECRET_EXPRESSION.test(t) || t.includes('secrets.'));
};

/** The `uses:` values of a step. */
const usesOf = (lines: ReadonlyArray<Line>, step: ReadonlyArray<number>): ReadonlyArray<string> => {
  return step
    .filter((index) => keyOf(lines[index]) === 'uses' && lines[index]?.kind === 'node')
    .map((index) => plainValue(lines[index]));
};

interface Shape {
  readonly lines: ReadonlyArray<Line>;
  readonly steps: ReadonlyArray<ReadonlyArray<number>>;
  readonly checkout: ReadonlyArray<number>;
  readonly collect: ReadonlyArray<number>;
  readonly before: ReadonlyArray<number>; // steps naming a secret before the collect step
  readonly after: ReadonlyArray<number>; // steps naming a secret after the collect step
}

const shapeOf = (source: string): Shape => {
  const lines = parse(source);
  const steps = stepsOf(lines);
  const indices = steps.map((_, index) => index);
  const checkout = indices.filter((i) =>
    usesOf(lines, steps[i] ?? []).some((uses) => uses.startsWith('actions/checkout@')),
  );
  const collect = indices.filter((i) => runText(lines, steps[i] ?? []).includes('vp run collect'));
  const secret = indices.filter((i) => namesSecret(lines, steps[i] ?? []));
  const at = collect.length === 1 ? (collect[0] ?? -1) : -1;
  return {
    lines,
    steps,
    checkout,
    collect,
    before: secret.filter((i) => i < at),
    after: secret.filter((i) => i > at),
  };
};

/** The environment names that receive a secret anywhere in the file. */
const secretNames = (lines: ReadonlyArray<Line>): ReadonlyArray<string> => {
  return lines
    .filter((line) => line.kind === 'node' && SECRET_EXPRESSION.test(line.text))
    .map((line) => keyOf(line))
    .filter((key) => key !== '');
};

/** The actions used between the clone step and the collect step (the tool setup). */
const setupOf = (shape: Shape): ReadonlyArray<string> | null => {
  const clone = shape.before[0];
  const collect = shape.collect[0];
  if (clone === undefined || collect === undefined || collect - clone < 2) return null;
  return shape.steps.slice(clone + 1, collect).flatMap((step) => usesOf(shape.lines, step));
};

const stepCode = (shape: Shape, index: number | undefined): string => {
  return codeOf(shape.lines, shape.steps[index ?? -1] ?? []).join('\n');
};

/** Criterion 3: checkout, clone, tool setup, collect, publish; the key only in clone and publish. */
const keyProblems: PairRule = (rendered, feed, wrapper) => {
  const problems: Array<string> = [...pinnedRule(rendered), ...wiringProblems(rendered, wrapper)];
  const ours = shapeOf(rendered);
  const theirs = shapeOf(feed);
  if (ours.checkout.length !== 1 || ours.checkout[0] !== 0) {
    problems.push('the checkout is not the one first step');
  }
  if (ours.collect.length !== 1) return [...problems, 'not exactly one step runs vp run collect'];
  const collect = ours.collect[0] ?? -1;
  if (namesSecret(ours.lines, ours.steps[collect] ?? [])) {
    problems.push('the collect step names a secret');
  }
  const collectCode = stepCode(ours, collect);
  for (const name of secretNames(ours.lines)) {
    if (new RegExp(`\\b${name}\\b`).test(collectCode)) {
      problems.push(`the collect step names ${name}`);
    }
  }
  if (ours.before.length !== 1) problems.push('not exactly one step before collect names a secret');
  if (ours.after.length !== 1) problems.push('not exactly one step after collect names a secret');
  if ((ours.before[0] ?? -1) <= (ours.checkout[0] ?? -1)) {
    problems.push('the clone step is not after the checkout');
  }

  // The clone and publish steps are the first workflow's, line for line. 0026, part B: the first
  // workflow's step that sends alerts is not one of them (workflows.notifier.test.ts).
  const notifier = (i: number): boolean => isNotifierStep(theirs.lines, theirs.steps[i] ?? []);
  const theirsAfter = theirs.after.filter((i) => !notifier(i));
  if (theirs.before.length !== 1 || theirsAfter.length !== 1) {
    problems.push('the first workflow does not have one clone and one publish step');
  }
  if (stepCode(ours, ours.before[0]) !== stepCode(theirs, theirs.before[0])) {
    problems.push("the clone step is not the first workflow's clone step");
  }
  if (stepCode(ours, ours.after[0]) !== stepCode(theirs, theirsAfter[0])) {
    problems.push("the publish step is not the first workflow's publish step");
  }

  // The tool setup: at least one step between clone and collect, with the same actions.
  const setup = setupOf(ours);
  const feedSetup = setupOf(theirs);
  if (setup === null) problems.push('no tool setup step between clone and collect');
  if (setup !== null && JSON.stringify(setup) !== JSON.stringify(feedSetup)) {
    problems.push("the tool setup does not use the first workflow's actions");
  }

  // An action used by both workflows is pinned to the same commit in both.
  const pins = new Map<string, Set<string>>();
  for (const step of theirs.steps) {
    for (const uses of usesOf(theirs.lines, step)) {
      const [action = '', ref = ''] = uses.split('@');
      pins.set(action, (pins.get(action) ?? new Set<string>()).add(ref));
    }
  }
  for (const step of ours.steps) {
    for (const uses of usesOf(ours.lines, step)) {
      const [action = '', ref = ''] = uses.split('@');
      const first = pins.get(action);
      if (first !== undefined && (first.size !== 1 || !first.has(ref))) {
        problems.push(`${action} is not pinned to the first workflow's commit`);
      }
    }
  }
  return problems;
};

// ---------------------------------------------------------------------------------------------
// The collect step.

const DEPENDENCY_OR_BROWSER = /\b(vp|pnpm|npm|npx|node|corepack|playwright)\b/;
const BROWSER_INSTALL = 'playwright install';
const BROWSER_FLAGS = new Set(['--only-shell', 'chromium', '--with-deps']);

/** The `env:` entries of a step, as trimmed lines without comments. */
const envOf = (lines: ReadonlyArray<Line>, step: ReadonlyArray<number>): ReadonlyArray<number> => {
  const env = step.filter(
    (index) => lines[index]?.kind === 'node' && keyOf(lines[index]) === 'env',
  );
  return env.flatMap((index) => childrenOf(lines, index));
};

/** Criterion 4: the literal adapter selection, the dry run, the install, browser and collect. */
const collectProblems: PairRule = (rendered, feed) => {
  const problems: Array<string> = [];
  const ours = shapeOf(rendered);
  const theirs = shapeOf(feed);
  if (ours.collect.length !== 1) return ['not exactly one step runs vp run collect'];
  const step = ours.steps[ours.collect[0] ?? -1] ?? [];
  const env = envOf(ours.lines, step);

  const adapters = env.filter((index) => keyOf(ours.lines[index]) === 'CIVIC_ADAPTERS');
  const adapterLine = ours.lines[adapters[0] ?? -1];
  if (adapters.length !== 1 || adapterLine === undefined) {
    problems.push('the collect step does not set CIVIC_ADAPTERS once');
  } else {
    if (withoutComment(adapterLine).includes('${{'))
      problems.push('CIVIC_ADAPTERS is an expression');
    if (plainValue(adapterLine) !== 'rendered-page') {
      problems.push('CIVIC_ADAPTERS is not the literal rendered-page');
    }
  }
  const mentions = ours.lines.filter(
    (line) => line.kind !== 'comment' && line.text.includes('CIVIC_ADAPTERS'),
  );
  if (mentions.length !== 1) problems.push('CIVIC_ADAPTERS appears outside the collect step env');

  const dryRun = (shape: Shape): ReadonlyArray<string> => {
    const step = shape.steps[shape.collect[0] ?? -1] ?? [];
    return envOf(shape.lines, step)
      .filter((index) => keyOf(shape.lines[index]) === 'CIVIC_DRY_RUN')
      .map((index) => withoutComment(shape.lines[index]));
  };
  const mine = dryRun(ours);
  const first = dryRun(theirs);
  if (mine.length !== 1 || first.length !== 1 || mine[0] !== first[0]) {
    problems.push('CIVIC_DRY_RUN is not set as in the first workflow');
  }

  const script = runText(ours.lines, step);
  const install = script.indexOf('vp install --frozen-lockfile');
  const firstCode = script.search(DEPENDENCY_OR_BROWSER);
  if (install === -1 || firstCode !== install) {
    problems.push('vp install --frozen-lockfile is not the first thing that runs dependency code');
  }
  const browserLines = script.split('\n').filter((line) => line.includes(BROWSER_INSTALL));
  if (browserLines.length !== 1) {
    problems.push('the browser is not installed exactly once');
  } else {
    const line = browserLines[0] ?? '';
    const flags = line.slice(line.indexOf(BROWSER_INSTALL) + BROWSER_INSTALL.length).trim();
    const tokens = flags === '' ? [] : flags.split(/\s+/);
    const known = tokens.every((token) => BROWSER_FLAGS.has(token));
    const unique = new Set(tokens).size === tokens.length;
    const needed = tokens.includes('--only-shell') && tokens.includes('chromium');
    if (!known || !unique || !needed) {
      problems.push('the browser install is not playwright install --only-shell chromium');
    }
  }
  if (script.includes('playwright@')) problems.push('playwright is fetched by version tag');
  const browser = script.indexOf(BROWSER_INSTALL);
  const collect = script.indexOf('vp run collect');
  if (script.split('vp run collect').length !== 2) problems.push('vp run collect is not run once');
  if (!(install < browser && browser < collect)) {
    problems.push('the order is not install, browser, collect');
  }
  return problems;
};

/** Criterion 5: the first workflow stays a feed job. */
const feedProblems = (feed: string): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  const lines = parse(feed);
  const sets = lines.some(
    (line) => line.kind !== 'comment' && line.text.includes('CIVIC_ADAPTERS'),
  );
  if (sets) problems.push('collect.yml sets CIVIC_ADAPTERS');
  if (/playwright/i.test(feed)) problems.push('collect.yml mentions playwright');
  return problems;
};

// ---------------------------------------------------------------------------------------------
// The real files.

const real = (): { readonly rendered: string; readonly feed: string } => {
  expect(RENDERED, `.github/workflows/${RENDERED_NAME} is missing`).not.toBeNull();
  expect(FEED, '.github/workflows/collect.yml is missing').not.toBeNull();
  return { rendered: RENDERED ?? '', feed: FEED ?? '' };
};

const PAIR_RULES: ReadonlyArray<readonly [name: string, rule: PairRule]> = [
  ['triggers: four daily runs off the first minutes, and a manual dry_run', triggerProblems],
  ['guard rails: permissions, concurrency, environment, runner and timeout', guardProblems],
  ['the key: checkout, clone, setup, collect, publish, with the same pins', keyProblems],
  ['the collect step: literal adapters, dry run, install, browser, collect', collectProblems],
];

describe(`0013 criterion 6: ${RENDERED_NAME} follows the first workflow`, () => {
  for (const [name, rule] of PAIR_RULES) {
    it(name, () => {
      const { rendered, feed } = real();
      expect(rule(rendered, feed, WRAPPER)).toEqual([]);
    });
  }

  it('collect.yml stays a feed job: no CIVIC_ADAPTERS and no playwright', () => {
    expect(FEED, '.github/workflows/collect.yml is missing').not.toBeNull();
    expect(feedProblems(FEED ?? '')).toEqual([]);
  });

  // The rules the first workflow's tests apply about dependency code and secrets.
  for (const [name, rule] of [
    ...GENERAL_RULES,
    ['the step that runs vp run collect holds no secret', collectStepRule] as const,
  ]) {
    // Told the file's name (0015, part B, review: the environment rule needs it).
    it(`${RENDERED_NAME}: ${name}`, () => {
      const { rendered } = real();
      expect(rule(rendered, RENDERED_NAME)).toEqual([]);
    });
  }

  it(`${RENDERED_NAME}: the publish wiring of the first workflow`, () => {
    const { rendered } = real();
    expect(wiringProblems(rendered, WRAPPER)).toEqual([]);
  });

  // A copy of the real file with one rule broken fails.
  const copies: ReadonlyArray<readonly [label: string, rule: PairRule, from: RegExp, to: string]> =
    [
      ['CIVIC_ADAPTERS emptied', collectProblems, /CIVIC_ADAPTERS:.*$/m, "CIVIC_ADAPTERS: ''"],
      ['the browser install removed', collectProblems, /playwright install.*$/m, 'true'],
      ['a longer timeout', guardProblems, /timeout-minutes:.*$/m, 'timeout-minutes: 30'],
      [
        'cancel-in-progress on',
        guardProblems,
        /cancel-in-progress:.*$/m,
        'cancel-in-progress: true',
      ],
    ];
  for (const [label, rule, from, to] of copies) {
    it(`a copy of ${RENDERED_NAME} with ${label} fails`, () => {
      const { rendered, feed } = real();
      const broken = rendered.replace(from, to);
      expect(broken, `${RENDERED_NAME} has nothing to break`).not.toBe(rendered);
      expect(rule(broken, feed, WRAPPER)).not.toEqual([]);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// The rules proven on an invented pair of workflows.

const SHA_A = '0123456789abcdef'.repeat(3).slice(0, 40);
const SHA_B = 'fedcba9876543210'.repeat(3).slice(0, 40);
const SAMPLE_WRAPPER = '#!/bin/sh\nprintf \'expected_head=%s\\n\' "$head" >> "$GITHUB_OUTPUT"\n';

const sample = (
  name: string,
  cron: string,
  timeout: number,
  collect: string,
): string => `name: ${name}
on:
  schedule:
    - cron: '${cron}'
  workflow_dispatch:
    inputs:
      dry_run:
        description: Fetch and report without writing
        type: boolean
        default: false
permissions:
  contents: read
concurrency:
  group: sample-group
  cancel-in-progress: false
jobs:
  collect:
    runs-on: ubuntu-24.04
    timeout-minutes: ${timeout}
    environment: sample-env
    steps:
      - uses: actions/checkout@${SHA_A} # v9
        with:
          persist-credentials: false
      - name: Clone
        id: clone
        env:
          SAMPLE_KEY: \${{ secrets.SAMPLE_KEY }}
          SAMPLE_REPO: \${{ secrets.SAMPLE_REPO }}
        run: sh scripts/collect-ssh.sh clone "$RUNNER_TEMP/private"
      - uses: example-org/setup-tool@${SHA_B} # v2
      - name: Collect
        env:
          CIVIC_PRIVATE_DIR: \${{ runner.temp }}/private
          CIVIC_DRY_RUN: \${{ inputs.dry_run && '1' || '0' }}
${collect}
      - name: Publish
        if: \${{ !inputs.dry_run }}
        env:
          SAMPLE_KEY: \${{ secrets.SAMPLE_KEY }}
          SAMPLE_REPO: \${{ secrets.SAMPLE_REPO }}
          EXPECTED_HEAD: \${{ steps.clone.outputs.expected_head }}
        run: sh scripts/collect-ssh.sh publish "$RUNNER_TEMP/private"
`;

const SAMPLE_FEED = sample(
  'sample feed',
  '7,37 * * * *',
  10,
  `        run: |
          set -eu
          vp install --frozen-lockfile
          vp run collect`,
);

const SAMPLE_RENDERED = sample(
  'sample rendered',
  '19 0,6,12,18 * * *',
  15,
  `          CIVIC_ADAPTERS: rendered-page
        run: |
          set -eu
          vp install --frozen-lockfile
          vp exec playwright install --only-shell chromium
          vp run collect`,
);

const ALL_RULES: PairRule = (rendered, feed, wrapper) => [
  ...PAIR_RULES.flatMap(([, rule]) => rule(rendered, feed, wrapper)),
  // The rendered sample stands for collect-rendered.yml (0015, part B, review).
  ...GENERAL_RULES.flatMap(([, rule]) => rule(rendered, RENDERED_NAME)),
  ...collectStepRule(rendered),
  ...feedProblems(feed),
];

const CLONE_STEP = `      - name: Clone
        id: clone`;
const CLONE_BLOCK = `${CLONE_STEP}
        env:
          SAMPLE_KEY: \${{ secrets.SAMPLE_KEY }}
          SAMPLE_REPO: \${{ secrets.SAMPLE_REPO }}
        run: sh scripts/collect-ssh.sh clone "$RUNNER_TEMP/private"`;
const SETUP_STEP = `      - uses: example-org/setup-tool@${SHA_B} # v2`;
const VP_INSTALL = '          vp install --frozen-lockfile\n';
const BROWSER = '          vp exec playwright install --only-shell chromium\n';
// 0026, part B: the step that sends alerts, which only the first workflow has.
const PUBLISH_LINE = '        run: sh scripts/collect-ssh.sh publish "$RUNNER_TEMP/private"\n';
const NOTIFIER_STEP =
  '      - name: Send alerts\n        if: ${{ !inputs.dry_run }}\n        shell: sh\n' +
  '        env:\n          NOTIFIER_TOKEN: ${{ secrets.NOTIFIER_TOKEN }}\n' +
  '          PRIVATE_REPO: ${{ secrets.PRIVATE_REPO }}\n' +
  `        run: ${NOTIFIER_COMMAND}\n`;
const WITH_NOTIFIER = `${PUBLISH_LINE}${NOTIFIER_STEP}`;

// One break per check: the pair passes, and a copy of the rendered sample with `from` replaced
// by `to` fails the rule named.
const BREAKS: ReadonlyArray<readonly [label: string, rule: PairRule, from: string, to: string]> = [
  ['five runs a day', triggerProblems, "'19 0,6,12,18 * * *'", "'19 0,5,6,12,18 * * *'"],
  ['three runs a day', triggerProblems, "'19 0,6,12,18 * * *'", "'19 0,6,12 * * *'"],
  ['runs at minute 7', triggerProblems, "'19 0,6,12,18 * * *'", "'7 0,6,12,18 * * *'"],
  ['runs at minute 37', triggerProblems, "'19 0,6,12,18 * * *'", "'37 0,6,12,18 * * *'"],
  ['weekdays only', triggerProblems, "'19 0,6,12,18 * * *'", "'19 0,6,12,18 * * 1-5'"],
  ['an unreadable cron', triggerProblems, "'19 0,6,12,18 * * *'", "'19 0,6,12,18 * *'"],
  ['a push trigger', triggerProblems, '  workflow_dispatch:\n', '  push:\n  workflow_dispatch:\n'],
  ['no manual trigger', triggerProblems, '  workflow_dispatch:', '  workflow_call:'],
  ['dry_run defaulting to true', triggerProblems, 'default: false', 'default: true'],
  ['dry_run without a default', triggerProblems, '        default: false\n', ''],
  ['dry_run as a string', triggerProblems, 'type: boolean', 'type: string'],
  [
    'a second input',
    triggerProblems,
    '        default: false\n',
    '        default: false\n      extra:\n        type: string\n',
  ],
  ['permissions widened', guardProblems, '  contents: read', '  contents: write'],
  ['another concurrency group', guardProblems, 'group: sample-group', 'group: sample-other'],
  ['cancel-in-progress on', guardProblems, 'cancel-in-progress: false', 'cancel-in-progress: true'],
  ['cancel-in-progress unset', guardProblems, '  cancel-in-progress: false\n', ''],
  ['another environment', guardProblems, 'environment: sample-env', 'environment: sample-other'],
  ['another runner', guardProblems, 'runs-on: ubuntu-24.04', 'runs-on: ubuntu-22.04'],
  ['a timeout over 15', guardProblems, 'timeout-minutes: 15', 'timeout-minutes: 16'],
  ['no timeout', guardProblems, '    timeout-minutes: 15\n', ''],
  ['a second job', guardProblems, 'jobs:\n', 'jobs:\n  other:\n    runs-on: ubuntu-24.04\n'],
  [
    'a secret in the collect step',
    keyProblems,
    '          CIVIC_ADAPTERS:',
    '          SAMPLE_KEY: ${{ secrets.SAMPLE_KEY }}\n          CIVIC_ADAPTERS:',
  ],
  [
    'a secret named in the collect script',
    keyProblems,
    VP_INSTALL,
    `${VP_INSTALL}          echo "$SAMPLE_KEY"\n`,
  ],
  [
    'a secret in the tool setup',
    keyProblems,
    SETUP_STEP,
    `${SETUP_STEP}\n        env:\n          SAMPLE_KEY: \${{ secrets.SAMPLE_KEY }}`,
  ],
  ['no tool setup step', keyProblems, `${SETUP_STEP}\n`, ''],
  ['the tool setup at another commit', keyProblems, `setup-tool@${SHA_B}`, `setup-tool@${SHA_A}`],
  ['the checkout at another commit', keyProblems, `checkout@${SHA_A}`, `checkout@${SHA_B}`],
  ['an action on a tag', keyProblems, `setup-tool@${SHA_B}`, 'setup-tool@v2'],
  [
    'a clone step that differs',
    keyProblems,
    `${CLONE_STEP}\n`,
    `${CLONE_STEP}\n        shell: bash\n`,
  ],
  ['a publish step without its condition', keyProblems, '        if: ${{ !inputs.dry_run }}\n', ''],
  [
    'the tool setup before the clone',
    keyProblems,
    `${CLONE_BLOCK}\n${SETUP_STEP}`,
    `${SETUP_STEP}\n${CLONE_BLOCK}`,
  ],
  [
    'CIVIC_ADAPTERS as an expression',
    collectProblems,
    'ADAPTERS: rendered-page',
    "ADAPTERS: ${{ 'rendered-page' }}",
  ],
  ['CIVIC_ADAPTERS empty', collectProblems, 'ADAPTERS: rendered-page', "ADAPTERS: ''"],
  [
    'CIVIC_ADAPTERS with feeds',
    collectProblems,
    'ADAPTERS: rendered-page',
    'ADAPTERS: rendered-page,feed',
  ],
  ['no CIVIC_ADAPTERS', collectProblems, '          CIVIC_ADAPTERS: rendered-page\n', ''],
  [
    'CIVIC_ADAPTERS on the job as well',
    collectProblems,
    '    environment: sample-env\n',
    '    environment: sample-env\n    env:\n      CIVIC_ADAPTERS: rendered-page\n',
  ],
  [
    'another dry-run expression',
    collectProblems,
    "${{ inputs.dry_run && '1' || '0' }}\n          CIVIC_ADAPTERS",
    "${{ inputs.dry_run == true && '1' || '0' }}\n          CIVIC_ADAPTERS",
  ],
  [
    'the browser before the install',
    collectProblems,
    `${VP_INSTALL}${BROWSER}`,
    `${BROWSER}${VP_INSTALL}`,
  ],
  [
    'node before the install',
    collectProblems,
    VP_INSTALL,
    `          node --version\n${VP_INSTALL}`,
  ],
  ['no frozen lockfile', collectProblems, 'vp install --frozen-lockfile', 'vp install'],
  [
    'the browser after collect',
    collectProblems,
    `${BROWSER}          vp run collect`,
    `          vp run collect\n${BROWSER}`,
  ],
  ['no --only-shell', collectProblems, 'install --only-shell chromium', 'install chromium'],
  [
    'another browser',
    collectProblems,
    'install --only-shell chromium',
    'install --only-shell firefox',
  ],
  ['an extra flag', collectProblems, '--only-shell chromium', '--only-shell chromium --force'],
  [
    'a versioned playwright',
    collectProblems,
    'vp exec playwright install',
    'npx playwright@latest install',
  ],
  ['no browser install', collectProblems, BROWSER, ''],
  ['the notifier step after publish', keyProblems, PUBLISH_LINE, WITH_NOTIFIER],
];

describe('0013 criterion 6: each rule fails when it is broken', () => {
  it('the invented pair passes every rule', () => {
    expect(ALL_RULES(SAMPLE_RENDERED, SAMPLE_FEED, SAMPLE_WRAPPER)).toEqual([]);
  });

  for (const [label, rule, from, to] of BREAKS) {
    it(`${label}: caught`, () => {
      expect(rule(SAMPLE_RENDERED, SAMPLE_FEED, SAMPLE_WRAPPER)).toEqual([]);
      expect(SAMPLE_RENDERED.includes(from), `the sample holds ${JSON.stringify(from)}`).toBe(true);
      const broken = SAMPLE_RENDERED.replace(from, to);
      expect(rule(broken, SAMPLE_FEED, SAMPLE_WRAPPER)).not.toEqual([]);
    });
  }

  it('a concurrency group given as an expression is caught even when both files share it', () => {
    const expression = 'group: ${{ github.workflow }}';
    const rendered = SAMPLE_RENDERED.replace('group: sample-group', expression);
    const feed = SAMPLE_FEED.replace('group: sample-group', expression);
    expect(guardProblems(rendered, feed, SAMPLE_WRAPPER)).not.toEqual([]);
  });

  it('a first workflow with the notifier step after publish passes the pair rules', () => {
    const feed = SAMPLE_FEED.replace(PUBLISH_LINE, WITH_NOTIFIER);
    expect(feed).not.toBe(SAMPLE_FEED);
    expect(ALL_RULES(SAMPLE_RENDERED, feed, SAMPLE_WRAPPER)).toEqual([]);
  });

  it('a shared schedule minute is caught even when it is not 7 or 37', () => {
    const feed = SAMPLE_FEED.replace("'7,37 * * * *'", "'7,19,37 * * * *'");
    expect(triggerProblems(SAMPLE_RENDERED, feed, SAMPLE_WRAPPER)).not.toEqual([]);
  });

  it('a feed job that sets CIVIC_ADAPTERS or installs a browser is caught', () => {
    const adapters = SAMPLE_FEED.replace(
      '          CIVIC_DRY_RUN:',
      '          CIVIC_ADAPTERS: feed\n          CIVIC_DRY_RUN:',
    );
    const browser = SAMPLE_FEED.replace(VP_INSTALL, `${VP_INSTALL}${BROWSER}`);
    expect(adapters).not.toBe(SAMPLE_FEED);
    expect(browser).not.toBe(SAMPLE_FEED);
    expect(feedProblems(adapters)).not.toEqual([]);
    expect(feedProblems(browser)).not.toEqual([]);
  });

  // Other ways of writing the same schedule, browser install and concurrency are accepted.
  const accepted: ReadonlyArray<readonly [label: string, from: string, to: string]> = [
    ['a step schedule', "'19 0,6,12,18 * * *'", "'19 */6 * * *'"],
    ['a range schedule', "'19 0,6,12,18 * * *'", "'19 3-21/6 * * *'"],
    [
      'two cron entries',
      "    - cron: '19 0,6,12,18 * * *'",
      "    - cron: '19 0,12 * * *'\n    - cron: '49 6,18 * * *'",
    ],
    [
      'a browser install with system packages',
      '--only-shell chromium',
      '--with-deps --only-shell chromium',
    ],
    [
      'the concurrency on the job',
      'concurrency:\n  group: sample-group\n  cancel-in-progress: false\njobs:\n  collect:\n',
      'jobs:\n  collect:\n    concurrency:\n      group: sample-group\n      cancel-in-progress: false\n',
    ],
    // 0013, sandbox: the approved step between the tool setup and collect (workflows.sandbox).
    [
      'a sandbox step before collect',
      `${SETUP_STEP}\n`,
      `${SETUP_STEP}\n      - name: Allow the browser sandbox\n        run: sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0\n`,
    ],
  ];
  for (const [label, from, to] of accepted) {
    it(`${label}: accepted`, () => {
      expect(SAMPLE_RENDERED.includes(from), `the sample holds ${JSON.stringify(from)}`).toBe(true);
      const variant = SAMPLE_RENDERED.replace(from, to);
      expect(ALL_RULES(variant, SAMPLE_FEED, SAMPLE_WRAPPER)).toEqual([]);
    });
  }
});
