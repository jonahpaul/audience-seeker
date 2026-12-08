// The source keys in the workflows: docs/decisions/0015-keyed-json-sources.md, "Parts", "Part B:
// the workflow" (approved by the owner), and "Added after the review", the "The browser" bullet
// (keys never go to the rendered-page workflow).
//
// The step of collect.yml that runs `vp run collect` may hold up to four secrets with fixed
// neutral names, SOURCE_KEY_1 to SOURCE_KEY_4, and nothing else. Rules pinned here:
//   1. The exception, exactly. In that step a secret, `github.token`, `GITHUB_TOKEN` or a
//      `SOURCE_KEY_` name appears only as `SOURCE_KEY_n: ${{ secrets.SOURCE_KEY_n }}`, one of the
//      four, the whole value of an entry of the step's own `env:` under the same name: no other
//      secret, no cross-wiring, no expression around it, nothing in `run:`, `with:`, `name:` or
//      `if:`, and no secret at the job or workflow level. The shared rules of
//      tests/support/workflow-rules.ts (dependencyStepRule, collectStepRule) agree, told the file.
//   2. All four are in that step, each exactly once.
//   3. Nowhere else: no other step of collect.yml, no step of collect-rendered.yml, nothing in
//      ci.yml and nothing in any other workflow file names `SOURCE_KEY_` in any form (YAML comment
//      lines excepted). The collect step of collect-rendered.yml holds no secret at all.
//   4. Everything else as before: every general rule, told the file's name (so every other step
//      that runs dependency code holds no secret); the clone and publish steps of the two
//      collection workflows are the same, line for line; the collect script still unsets the
//      runner's files before any dependency code, is exactly the script it was, and the script of
//      any step that holds a source key prints nothing of the environment (no `printenv`, bare
//      `env`, `set -x`, `export -p`, `declare -p`, bare `set`/`export`/`declare`, no read of
//      `/proc/<pid>/environ`, no `echo` or `printf` of a SOURCE_KEY variable).
//   5. The names in collect.yml are exactly the names the live Credentials layer reads
//      (tests/support/source-keys.ts, shared with tests/unit/credentials-live.test.ts).
//
// Every rule is applied to the real files, read at run time, and to a small invented set of
// workflows, compliant and then broken. All names and values below are invented.
import { existsSync, readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { SOURCE_KEY_NAMES } from '../support/source-keys.js';
import {
  anchorRule,
  at,
  chainOf,
  collectJobRule,
  collectStepRule,
  DEPENDENCY_CODE,
  dependencyStepRule,
  environmentRule,
  GENERAL_RULES,
  isNotifierStep,
  isSourceKeyEntry,
  jobUsesRule,
  keyOf,
  type Line,
  NOTIFIER_COMMAND,
  parse,
  readWorkflow,
  type Rule,
  runText,
  secretsByNameRule,
  secretsKeyRule,
  secretsRule,
  SOURCE_KEY_FILE,
  stepsOf,
  valueOf,
  withoutComment,
  WORKFLOWS,
} from '../support/workflow-rules.js';

type Lines = ReadonlyArray<Line>;
type Step = ReadonlyArray<number>;
type Files = ReadonlyMap<string, string>;
type Problems = ReadonlyArray<string>;
type FilesRule = (files: Files) => Problems;
type SourceCheck = (source: string) => Problems;

const FEED = 'collect.yml';
const RENDERED = 'collect-rendered.yml';
const CI = 'ci.yml';

/** The collect script of collect.yml as it is before part B, which part B does not change. */
const EXPECTED_SCRIPT: ReadonlyArray<string> = [
  'set -eu',
  'export CIVIC_PRIVATE_DIR="$RUNNER_TEMP/private"',
  'unset GITHUB_ENV GITHUB_PATH GITHUB_OUTPUT GITHUB_STATE GITHUB_STEP_SUMMARY',
  'vp install --frozen-lockfile',
  'vp run collect',
];

const RUNNER_FILES: ReadonlyArray<string> = [
  'GITHUB_ENV',
  'GITHUB_PATH',
  'GITHUB_OUTPUT',
  'GITHUB_STATE',
  'GITHUB_STEP_SUMMARY',
];

// ---------------------------------------------------------------------------------------------
// Helpers on top of the shared line parser.

/** The text of a line as the workflow means it: a node without its trailing YAML comment. */
const textOf = (line: Line): string => (line.kind === 'node' ? withoutComment(line) : line.text);

/** The line is code: not a YAML comment line and not blank. */
const isCode = (line: Line | undefined): line is Line => {
  return line !== undefined && line.kind !== 'comment' && line.kind !== 'blank';
};

const runsCollect = (lines: Lines, step: Step): boolean => {
  return runText(lines, step).includes('vp run collect');
};

const collectSteps = (lines: Lines): ReadonlyArray<Step> => {
  return stepsOf(lines).filter((step) => runsCollect(lines, step));
};

/** The script lines of a step's `run:` keys: a one-line value, or a block's non-blank lines. */
const scriptOf = (lines: Lines, step: Step): ReadonlyArray<string> => {
  const out: Array<string> = [];
  for (const index of step) {
    const line = lines[index];
    if (line?.kind !== 'node' || keyOf(line) !== 'run') continue;
    const value = valueOf(line);
    if (value !== '' && !/^[|>][-+0-9]*$/.test(value)) out.push(value);
    for (const other of lines) {
      if (other.kind === 'content' && other.owner === index && other.text !== '') {
        out.push(other.text);
      }
    }
  }
  return out;
};

/**
 * The code lines of a step, trimmed, joined. 0026, part B: empty lines are left out, so that the
 * last step of a file (which owns the file's final empty line) compares equal to the same step
 * followed by another.
 */
const codeOf = (lines: Lines, step: Step): string => {
  const code = step.map((index) => lines[index]).filter(isCode);
  const texts = code.map((line) => line.text);
  return texts.filter((text) => text !== '').join('\n');
};

const KEY_WORD = /SOURCE_KEY_/i;
const SECRET_WORD = /\bsecrets\b|\bgithub\.token\b|\bGITHUB_TOKEN\b|SOURCE_KEY_/i;

/**
 * The lines of collect.yml that are an allowed source-key entry of its collect step. 0015, part
 * B, review: none at all unless exactly one step runs (or names) `vp run collect`.
 */
const allowedEntries = (file: string, lines: Lines): ReadonlySet<number> => {
  const steps = collectSteps(lines);
  if (file !== SOURCE_KEY_FILE || steps.length !== 1) return new Set();
  return new Set((steps[0] ?? []).filter((index) => isSourceKeyEntry(lines, index)));
};

const sorted = (files: Files): ReadonlyArray<readonly [string, string]> => {
  return [...files].sort(([a], [b]) => a.localeCompare(b));
};

/** Applies `check` to one file of the set, its problems prefixed with the file's name. */
const withFile = (files: Files, file: string, check: SourceCheck): Problems => {
  const source = files.get(file);
  if (source === undefined) return [`${file} is missing`];
  return check(source).map((problem) => `${file}: ${problem}`);
};

/** The one step of the file that runs `vp run collect`, or a problem. */
const oneCollectStep = (lines: Lines): Step | string => {
  const steps = collectSteps(lines);
  if (steps.length !== 1) return `${steps.length} steps run vp run collect, not 1`;
  return steps[0] ?? [];
};

// ---------------------------------------------------------------------------------------------
// The rules.

/** Rule 1: in the collect step of collect.yml, only the four entries, each under its own name. */
const exceptionProblems: SourceCheck = (source) => {
  const lines = parse(source);
  const problems: Array<string> = [];
  for (const step of collectSteps(lines)) {
    for (const index of step) {
      const line = lines[index];
      if (!isCode(line) || !SECRET_WORD.test(textOf(line))) continue;
      if (!isSourceKeyEntry(lines, index)) {
        problems.push(`${at(lines, index)}: a secret or key that is not an allowed entry`);
      }
    }
  }
  problems.push(...secretsRule(source));
  problems.push(...collectStepRule(source, FEED), ...dependencyStepRule(source, FEED));
  return problems;
};

/** Rule 2: one collect step in collect.yml, holding each of the four entries exactly once. */
const presenceProblems: SourceCheck = (source) => {
  const lines = parse(source);
  const step = oneCollectStep(lines);
  if (typeof step === 'string') return [step];
  const entries = step.filter((index) => isSourceKeyEntry(lines, index));
  const names = entries.map((index) => keyOf(lines[index]));
  return SOURCE_KEY_NAMES.flatMap((name) => {
    const count = names.filter((other) => other === name).length;
    return count === 1 ? [] : [`${name} is held ${count} times, not once`];
  });
};

/** Rule 3: `SOURCE_KEY_` in no other place of any workflow file (comment lines excepted). */
const nowhereElse: FilesRule = (files) => {
  const problems: Array<string> = [];
  for (const [file, source] of sorted(files)) {
    const lines = parse(source);
    const allowed = allowedEntries(file, lines);
    for (const [index, line] of lines.entries()) {
      if (!isCode(line) || !KEY_WORD.test(textOf(line)) || allowed.has(index)) continue;
      problems.push(`${file} ${at(lines, index)}: a source key outside the allowed entries`);
    }
  }
  return problems;
};

/** Rule 3: the collect step of collect-rendered.yml holds no secret at all. */
const renderedProblems: SourceCheck = (source) => {
  const lines = parse(source);
  const step = oneCollectStep(lines);
  if (typeof step === 'string') return [step];
  const problems: Array<string> = [];
  for (const index of step) {
    const line = lines[index];
    if (isCode(line) && SECRET_WORD.test(textOf(line))) {
      problems.push(`${at(lines, index)}: the collect step names a secret`);
    }
  }
  problems.push(...collectStepRule(source, RENDERED), ...dependencyStepRule(source, RENDERED));
  return problems;
};

/** Rule 4: every general rule, and the collect-step rule of the two collection workflows. */
const generalRule: FilesRule = (files) => {
  const problems: Array<string> = [];
  for (const [file, source] of sorted(files)) {
    for (const [name, rule] of GENERAL_RULES) {
      problems.push(...rule(source, file).map((problem) => `${file}, ${name}: ${problem}`));
    }
    if (file === FEED || file === RENDERED) {
      const found = [...collectJobRule(source), ...collectStepRule(source, file)];
      problems.push(...found.map((problem) => `${file}: ${problem}`));
    }
  }
  return problems;
};

/**
 * The steps of a file, other than the collect step, that name a secret, as their code. 0026, part
 * B: with `notifier`, the step that sends alerts is left out too (its own rules are in
 * workflows.notifier.test.ts).
 */
const secretSteps = (source: string, notifier = false): ReadonlyArray<string> => {
  const lines = parse(source);
  const namesSecret = (step: Step): boolean => {
    return step.some((index) => /\bsecrets\b/.test(lines[index]?.text ?? ''));
  };
  const other = (step: Step): boolean => {
    return !runsCollect(lines, step) && !(notifier && isNotifierStep(lines, step));
  };
  const steps = stepsOf(lines).filter((step) => other(step) && namesSecret(step));
  return steps.map((step) => codeOf(lines, step));
};

/** Rule 4: the clone and publish steps of the two collection workflows are the same. */
const clonePublishRule: FilesRule = (files) => {
  const feed = files.get(FEED);
  const rendered = files.get(RENDERED);
  if (feed === undefined || rendered === undefined) return ['a collection workflow is missing'];
  const ours = secretSteps(feed, true);
  const theirs = secretSteps(rendered);
  const problems: Array<string> = [];
  if (ours.length !== 2) problems.push(`${FEED}: ${ours.length} other steps name a secret, not 2`);
  if (JSON.stringify(ours) !== JSON.stringify(theirs)) {
    problems.push('the clone and publish steps of the two workflows differ');
  }
  return problems;
};

/** `word` in the place of a command, with nothing after it but the end of that command. */
const bare = (word: string): RegExp => {
  const start = String.raw`(?:^|[;&|(\x60]|\$\(|\b(?:then|do|else)\s)\s*`;
  const end = String.raw`\s*(?:$|[;&|)>\x60])`;
  return new RegExp(`${start}${word}${end}`);
};

/** What prints the environment from a shell script line. */
const PRINTS: ReadonlyArray<readonly [what: string, pattern: RegExp]> = [
  ['printenv', /\bprintenv\b/],
  ['a bare env, or env with options only', bare(String.raw`env(?:\s+-[^\s;&|)]*)*`)],
  ['set -x', /\bset\s+(?:[-+][A-Za-z]*\s+)*-[A-Za-z]*x|\bset\s+-o\s+xtrace\b/],
  ['a bare set', bare('set')],
  ['export -p', /\bexport\s+-p\b/],
  ['a bare export', bare('export')],
  ['declare -p or typeset -p', /\b(?:declare|typeset)\s+(?:-[A-Za-z]*\s+)*-[A-Za-z]*p/],
  ['a bare declare or typeset', bare('(?:declare|typeset)')],
  ['a read of a process environment', /\/proc\/[^\s/]+\/environ\b/],
];
const ECHO = /\b(?:echo|printf)\b/;

/** The steps whose script must not print: those holding a key, and the collect step of FEED. */
const watchedSteps = (file: string, lines: Lines): ReadonlyArray<Step> => {
  const holdsKey = (index: number): boolean => {
    const line = lines[index];
    return isCode(line) && KEY_WORD.test(textOf(line));
  };
  const watched = (step: Step): boolean => {
    return step.some(holdsKey) || (file === FEED && runsCollect(lines, step));
  };
  return stepsOf(lines).filter(watched);
};

/** Rule 4: the script of a step that holds a source key prints nothing of the environment. */
const hygieneRule: FilesRule = (files) => {
  const problems: Array<string> = [];
  for (const [file, source] of sorted(files)) {
    const lines = parse(source);
    for (const step of watchedSteps(file, lines)) {
      const where = `${file} ${at(lines, step[0])}`;
      for (const text of scriptOf(lines, step)) {
        if (text.startsWith('#')) continue;
        for (const [what, pattern] of PRINTS) {
          if (pattern.test(text)) problems.push(`${where}: ${what}`);
        }
        if (ECHO.test(text) && KEY_WORD.test(text)) problems.push(`${where}: a key echoed`);
      }
    }
  }
  return problems;
};

/** Rule 4: the collect script of collect.yml unsets the runner's files before dependency code. */
const runnerFilesProblems: SourceCheck = (source) => {
  const lines = parse(source);
  const step = oneCollectStep(lines);
  if (typeof step === 'string') return [step];
  const script = scriptOf(lines, step);
  const unset = script.findIndex((text) => {
    const words = text.split(/\s+/);
    return words[0] === 'unset' && RUNNER_FILES.every((name) => words.includes(name));
  });
  const code = script.findIndex((text) => DEPENDENCY_CODE.test(text));
  if (unset === -1) return ['the runner files are not unset'];
  if (code === -1) return ['the script runs no dependency code'];
  return unset < code ? [] : ['the runner files are unset after dependency code runs'];
};

/** Rule 4: the collect script of collect.yml is the script it was. */
const scriptProblems: SourceCheck = (source) => {
  const lines = parse(source);
  const step = oneCollectStep(lines);
  if (typeof step === 'string') return [step];
  const script = scriptOf(lines, step);
  const same = JSON.stringify(script) === JSON.stringify(EXPECTED_SCRIPT);
  return same ? [] : [`the collect script is ${JSON.stringify(script)}`];
};

/** The `SOURCE_KEY_` names a workflow sets or reads as a secret. */
const keyNamesOf = (source: string): ReadonlyArray<string> => {
  const names = new Set<string>();
  for (const line of parse(source)) {
    if (!isCode(line)) continue;
    const key = line.kind === 'node' ? keyOf(line) : '';
    if (/^SOURCE_KEY_/i.test(key)) names.add(key);
    for (const match of textOf(line).matchAll(/secrets\.(SOURCE_KEY_[A-Za-z0-9_]*)/gi)) {
      names.add(match[1] ?? '');
    }
  }
  return [...names].sort();
};

/** Rule 5: collect.yml names exactly the four names the live Credentials layer reads. */
const namesProblems: SourceCheck = (source) => {
  const names = keyNamesOf(source);
  const expected = [...SOURCE_KEY_NAMES].sort();
  const same = JSON.stringify(names) === JSON.stringify(expected);
  return same ? [] : [`the names are ${JSON.stringify(names)}`];
};

/** The env names of a step's own `env:` block, sorted, or a problem when it is not a block. */
const envNamesOf = (lines: Lines, step: Step): ReadonlyArray<string> | string => {
  const names: Array<string> = [];
  for (const index of step) {
    const line = lines[index];
    if (line?.kind !== 'node') continue;
    const blockValue = line.indent === 8 && keyOf(line) === 'env' && valueOf(line) !== '';
    if (blockValue) return 'the env is given as one value, not as entries';
    const chain = chainOf(lines, index);
    const entry = line.indent === 10 && chain[0] === '8:env:' && chain[1]?.startsWith('6:- ');
    if (entry === true) names.push(keyOf(line));
  }
  return names.sort();
};

/** 0015, part B, review: the env names of the collect step of a file are exactly `expected`. */
const envNamesCheck = (expected: ReadonlyArray<string>): SourceCheck => {
  return (source) => {
    const lines = parse(source);
    const step = oneCollectStep(lines);
    if (typeof step === 'string') return [step];
    const names = envNamesOf(lines, step);
    if (typeof names === 'string') return [names];
    const same = JSON.stringify(names) === JSON.stringify([...expected].sort());
    return same ? [] : [`the collect step's env names are ${JSON.stringify(names)}`];
  };
};

const FEED_ENV: ReadonlyArray<string> = ['CIVIC_DRY_RUN', ...SOURCE_KEY_NAMES];
const RENDERED_ENV: ReadonlyArray<string> = ['CIVIC_ADAPTERS', 'CIVIC_DRY_RUN'];

/** 0015, part B, review: the collect steps' env names, exactly, in both collection workflows. */
const envNamesRule: FilesRule = (files) => [
  ...withFile(files, FEED, envNamesCheck(FEED_ENV)),
  ...withFile(files, RENDERED, envNamesCheck(RENDERED_ENV)),
];

const rule1: FilesRule = (files) => withFile(files, FEED, exceptionProblems);
const rule2: FilesRule = (files) => withFile(files, FEED, presenceProblems);
const rule3 = nowhereElse;
const renderedRule: FilesRule = (files) => withFile(files, RENDERED, renderedProblems);
const runnerFilesRule: FilesRule = (files) => withFile(files, FEED, runnerFilesProblems);
const scriptRule: FilesRule = (files) => withFile(files, FEED, scriptProblems);
const rule5: FilesRule = (files) => withFile(files, FEED, namesProblems);

const RULES: ReadonlyArray<readonly [name: string, rule: FilesRule]> = [
  ['1: the collect step of collect.yml holds only the four keys, each under its own name', rule1],
  ['2: all four keys are in that step, each once', rule2],
  ['3: no source key anywhere else', rule3],
  ['3: the collect step of collect-rendered.yml holds no secret', renderedRule],
  ['4: every general rule, told the file', generalRule],
  ['4: the clone and publish steps of the two collection workflows match', clonePublishRule],
  ['4: a step that holds a key prints nothing of the environment', hygieneRule],
  ['4: the collect script unsets the runner files before dependency code', runnerFilesRule],
  ['4: the collect script is unchanged', scriptRule],
  ['4: the collect steps have exactly their env names', envNamesRule],
  ['5: the names are the names the Credentials layer reads', rule5],
];

// ---------------------------------------------------------------------------------------------
// The real files.

const NAMES = existsSync(WORKFLOWS) ? readdirSync(WORKFLOWS).sort() : [];
const YAML_NAMES = NAMES.filter((name) => /\.ya?ml$/.test(name));
const REAL: Files = new Map(YAML_NAMES.map((name) => [name, readWorkflow(name) ?? ''] as const));
const UNIT_TEST = new URL('../unit/credentials-live.test.ts', import.meta.url);

describe('0015, part B: the real workflow files', () => {
  it('ci.yml, collect.yml and collect-rendered.yml are there', () => {
    for (const name of [CI, FEED, RENDERED]) {
      expect(REAL.has(name), `${name} is missing`).toBe(true);
    }
  });

  for (const [name, rule] of RULES) {
    it(`rule ${name}`, () => {
      expect(rule(REAL)).toEqual([]);
    });
  }

  it('rule 5: the four names, shared with the unit test of the live layer', () => {
    expect([...SOURCE_KEY_NAMES]).toEqual([
      'SOURCE_KEY_1',
      'SOURCE_KEY_2',
      'SOURCE_KEY_3',
      'SOURCE_KEY_4',
    ]);
    expect(readFileSync(UNIT_TEST, 'utf8')).toContain("from '../support/source-keys.js'");
  });

  it('rule 1: the keyed collect step of collect.yml is refused under any other name', () => {
    const feed = REAL.get(FEED) ?? '';
    for (const other of [undefined, RENDERED, CI]) {
      const label = String(other);
      expect(dependencyStepRule(feed, other), `dependency rule, ${label}`).not.toEqual([]);
      expect(collectStepRule(feed, other), `collect-step rule, ${label}`).not.toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The rules proven on an invented set of workflows.

const SHA_A = '0123456789abcdef'.repeat(3).slice(0, 40);
const SHA_B = 'fedcba9876543210'.repeat(3).slice(0, 40);

/** An env entry at a step's env column: `name: ${{ secrets.<secret> }}`. */
const entry = (name: string, secret: string = name): string => {
  return `          ${name}: \${{ secrets.${secret} }}\n`;
};

const KEY1 = entry('SOURCE_KEY_1');
const KEY2 = entry('SOURCE_KEY_2');
const KEY3 = entry('SOURCE_KEY_3');
const KEY4 = entry('SOURCE_KEY_4');
const KEYS = `${KEY1}${KEY2}${KEY3}${KEY4}`;
const DRY = "          CIVIC_DRY_RUN: ${{ inputs.dry_run && '1' || '0' }}\n";
const ADAPTERS = '          CIVIC_ADAPTERS: rendered-page\n';
const DEPLOY = entry('PRIVATE_DEPLOY_KEY');
const REPO = entry('PRIVATE_REPO');
const EXPECTED_HEAD = '          EXPECTED_HEAD: ${{ steps.clone.outputs.expected_head }}\n';
const FEED_NAME = '      - name: Install and collect\n';
const RENDERED_NAME = '      - name: Install, add the browser and collect\n';
const SETUP = `      - uses: example-org/setup-tool@${SHA_B} # v2\n`;
const ENVIRONMENT = '    environment: collect\n';
const CLONE_ID = '        id: clone\n';
const PUBLISH_IF = '        if: ${{ !inputs.dry_run }}\n';
const RUN_HEAD = '        run: |\n';
const SET_EU = '          set -eu\n';
const UNSET = `          ${EXPECTED_SCRIPT[2] ?? ''}\n`;
const INSTALL = '          vp install --frozen-lockfile\n';
const BROWSER = '          vp exec playwright install --only-shell chromium\n';
const COLLECT_LINE = '          vp run collect\n';
const KEY_COMMENT = '        # Only the collector reads SOURCE_KEY_1 to SOURCE_KEY_4.\n';
const EXPORT = '          export CIVIC_PRIVATE_DIR="$RUNNER_TEMP/private"\n';
const CLONE_RUN = '        run: sh scripts/collect-ssh.sh clone "$RUNNER_TEMP/private"\n';
const PUBLISH_RUN = '        run: sh scripts/collect-ssh.sh publish "$RUNNER_TEMP/private"\n';

/** The env entries, comment and script of the collect step. */
const collectBody = (rendered: boolean): string => {
  const env = rendered ? `${DRY}${ADAPTERS}` : `${DRY}${KEYS}${KEY_COMMENT}`;
  const browser = rendered ? BROWSER : '';
  return `${env}${RUN_HEAD}${SET_EU}${EXPORT}${UNSET}${INSTALL}${browser}${COLLECT_LINE}`;
};

const collection = (name: string, cron: string, rendered: boolean): string => `name: ${name}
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
    timeout-minutes: 15
${ENVIRONMENT}    steps:
      - uses: actions/checkout@${SHA_A} # v9
        with:
          persist-credentials: false
      - name: Clone
${CLONE_ID}        env:
${DEPLOY}${REPO}${CLONE_RUN}${SETUP}${rendered ? RENDERED_NAME : FEED_NAME}        env:
${collectBody(rendered)}      - name: Publish
${PUBLISH_IF}        env:
${DEPLOY}${REPO}${EXPECTED_HEAD}${PUBLISH_RUN}`;

const VERIFY = '      - run: vp run verify\n';
const CI_TIMEOUT = '    timeout-minutes: 20\n';

const SAMPLE_CI = `name: sample ci
on:
  push:
    branches: [main]
  pull_request:
permissions:
  contents: read
jobs:
  verify:
    runs-on: ubuntu-24.04
${CI_TIMEOUT}    steps:
      - uses: actions/checkout@${SHA_A} # v9
        with:
          persist-credentials: false
      - uses: example-org/setup-tool@${SHA_B} # v2
      - run: vp install --frozen-lockfile
${VERIFY}  browser:
    runs-on: ubuntu-24.04
${CI_TIMEOUT}    steps:
      - uses: actions/checkout@${SHA_A} # v9
        with:
          persist-credentials: false
      - uses: example-org/setup-tool@${SHA_B} # v2
      - run: vp install --frozen-lockfile
      - run: vp run test:browser
`;

const SAMPLE_FEED = collection('sample feed', '7,37 * * * *', false);
const SAMPLE_RENDERED = collection('sample rendered', '19 0,6,12,18 * * *', true);

const SAMPLES: Files = new Map([
  [CI, SAMPLE_CI],
  [FEED, SAMPLE_FEED],
  [RENDERED, SAMPLE_RENDERED],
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

const withEdit = (files: Files, file: string, edit: Edit): Files => {
  return new Map([...files, [file, edit(files.get(file) ?? '')]]);
};

/** Adds `extra` to the script of the collect step, just before `vp run collect`. */
const inScript = (extra: string): Edit => before(COLLECT_LINE, `          ${extra}\n`);

/** Adds `extra` to the env of the collect step of collect.yml, after the keys. */
const inFeedEnv = (extra: string): Edit => after(KEY4, extra);

/** Applies `first`, then `second`. */
const both = (first: Edit, second: Edit): Edit => {
  return (source) => second(first(source));
};

// 0015, part B, review: secrets read without `secrets.`, hand-overs and environments.
const JOB_ALL = '    env:\n      ALL: ${{ toJSON(secrets) }}\n';
const STEP_ALL = '        env:\n          ALL: ${{ toJSON(secrets) }}\n';
const STEP_INDEX = "        env:\n          K: ${{ secrets['PRIVATE_DEPLOY_KEY'] }}\n";
const REUSABLE = `  shared:\n    uses: example-org/shared/.github/workflows/w.yml@${SHA_A}\n`;
const INHERIT = `${REUSABLE}    secrets: inherit\n`;
const CI_ENVIRONMENT = '    environment: collect\n';

// 0015, part B, review: YAML anchors, aliases and merge keys.
const FEED_ENV_LINE = `${FEED_NAME}        env:\n`;
const ANCHOR_ENV = swap(FEED_ENV_LINE, `${FEED_NAME}        env: &k\n`);
const ANCHOR_ENTRY = swap(KEY1, '          SOURCE_KEY_1: &k ${{ secrets.SOURCE_KEY_1 }}\n');
const PUBLISH_LINE = '      - name: Publish\n';
const ALIAS_STEP = before(PUBLISH_LINE, '      - run: sh scripts/other.sh\n        env: *k\n');
const ALIAS_JOB = after(ENVIRONMENT, '    env: *k\n');
const MERGE = after(`${PUBLISH_IF}        env:\n`, '          <<: *k\n');

// 0015, part B, review: a second step that only names `vp run collect`, holding the keys.
const MENTION_STEP = `      - run: vp run check # vp run collect\n        env:\n${KEYS}`;
const ECHO_STEP = `      - name: Echo\n        env:\n${KEYS}        run: echo vp run collect\n`;
const MENTION = before(PUBLISH_LINE, MENTION_STEP);
const ECHOED = before(PUBLISH_LINE, ECHO_STEP);

// 0015, part B, review: env names added to a collect step.
const NODE_OPTIONS = '          NODE_OPTIONS: --max-old-space-size=4096\n';
const ADD_NODE_RENDERED = after(ADAPTERS, NODE_OPTIONS);
const NO_ADAPTERS = swap(ADAPTERS, '');
const ALL_AT_JOB = after(ENVIRONMENT, JOB_ALL);
const CI_ALL = after(VERIFY, STEP_ALL);
const CI_INDEX = after(VERIFY, STEP_INDEX);
const CI_INHERIT: Edit = (source) => `${source}${INHERIT}`;
const CI_REUSABLE: Edit = (source) => `${source}${REUSABLE}`;
const CI_ENV_JOB = after(CI_TIMEOUT, CI_ENVIRONMENT);
const STEP_ENVIRONMENT = after(FEED_NAME, '        environment: collect\n');
const ANCHOR_ALIAS = both(ANCHOR_ENV, ALIAS_STEP);
const RUN_ALIAS = swap(VERIFY, '      - run: *script\n');

// Broken entries and the places a key must not be.
const FORMAT = "          SOURCE_KEY_1: ${{ format('{0}', secrets.SOURCE_KEY_1) }}\n";
const FALLBACK = "          SOURCE_KEY_1: ${{ secrets.SOURCE_KEY_1 || 'none' }}\n";
const PREFIXED = '          SOURCE_KEY_1: k-${{ secrets.SOURCE_KEY_1 }}\n';
const TWO = '          SOURCE_KEY_1: ${{ secrets.SOURCE_KEY_1 }}${{ secrets.SOURCE_KEY_2 }}\n';
const BY_INDEX = "          SOURCE_KEY_1: ${{ secrets['SOURCE_KEY_1'] }}\n";
const CONTINUED = '            -tail\n';
const GH_TOKEN = '          GH_TOKEN: ${{ github.token }}\n';
const ALL_SECRETS = '          ALL: ${{ toJSON(secrets) }}\n';
const IN_RUN = 'export K="${{ secrets.SOURCE_KEY_1 }}"';
const KEY_VAR = 'test -n "$SOURCE_KEY_1"';
const IN_WITH = '        with:\n          key: ${{ secrets.SOURCE_KEY_1 }}\n';
const IN_NAME = '      - name: Install and collect ${{ secrets.SOURCE_KEY_1 }}\n';
const IN_IF = "        if: ${{ secrets.SOURCE_KEY_1 != '' }}\n";
const JOB_KEY = '    env:\n      SOURCE_KEY_1: ${{ secrets.SOURCE_KEY_1 }}\n';
const STEP_KEY = `        env:\n${KEY1}`;
const OTHER_STEP = `      - run: vp run check\n${STEP_KEY}`;
const WORKFLOW_KEY = 'env:\n  SOURCE_KEY_2: ${{ secrets.SOURCE_KEY_2 }}\n';
const CI_JOB_KEY = '    env:\n      SOURCE_KEY_3: ${{ secrets.SOURCE_KEY_3 }}\n';
const SETUP_WITH = '        with:\n          token: ${{ secrets.SOURCE_KEY_1 }}\n';
const SHELL = '        shell: bash\n';
const MOVED_UNSET = swap(`${UNSET}${INSTALL}`, `${INSTALL}${UNSET}`);
const KEYED_PRINTENV: Edit = (source) => inScript('printenv')(after(ADAPTERS, KEY1)(source));

// 0026, part B: the step that sends alerts, after the publish step of collect.yml only.
const NOTIFIER_STEP =
  '      - name: Send alerts\n        if: ${{ !inputs.dry_run }}\n        shell: sh\n' +
  `        env:\n${entry('NOTIFIER_TOKEN')}${REPO}` +
  `        run: ${NOTIFIER_COMMAND}\n`;
const WITH_NOTIFIER: Edit = (source) => `${source}${NOTIFIER_STEP}`;

type Break = readonly [label: string, rule: FilesRule, file: string, edit: Edit];

// One break per case: the invented set passes the rule, and a copy with `file` edited fails it.
const BREAKS: ReadonlyArray<Break> = [
  // Rule 1: only the four keys, each under its own name, as the whole value of its entry.
  ['rule 1: the deploy key next to the source keys', rule1, FEED, inFeedEnv(DEPLOY)],
  ['rule 1: the repository secret next to the source keys', rule1, FEED, inFeedEnv(REPO)],
  ['rule 1: GITHUB_TOKEN', rule1, FEED, inFeedEnv(entry('GH_TOKEN', 'GITHUB_TOKEN'))],
  ['rule 1: github.token', rule1, FEED, inFeedEnv(GH_TOKEN)],
  ['rule 1: every secret as JSON', rule1, FEED, inFeedEnv(ALL_SECRETS)],
  ['rule 1: a fifth key', rule1, FEED, inFeedEnv(entry('SOURCE_KEY_5'))],
  ['rule 1: a cross-wired entry', rule1, FEED, swap(KEY1, entry('SOURCE_KEY_1', 'SOURCE_KEY_2'))],
  ['rule 1: a key under another name', rule1, FEED, swap(KEY1, entry('ONE_KEY', 'SOURCE_KEY_1'))],
  ['rule 1: a key under a lower-case name', rule1, FEED, swap(KEY1, entry('source_key_1'))],
  ['rule 1: a key inside format()', rule1, FEED, swap(KEY1, FORMAT)],
  ['rule 1: a key with a fallback', rule1, FEED, swap(KEY1, FALLBACK)],
  ['rule 1: a key with text before it', rule1, FEED, swap(KEY1, PREFIXED)],
  ['rule 1: a key with an expression after it', rule1, FEED, swap(KEY1, TWO)],
  ['rule 1: a key continued on the next line', rule1, FEED, after(KEY1, CONTINUED)],
  ['rule 1: a key read by index', rule1, FEED, swap(KEY1, BY_INDEX)],
  ['rule 1: a key in run', rule1, FEED, inScript(IN_RUN)],
  ['rule 1: a key variable in the script', rule1, FEED, inScript(KEY_VAR)],
  ['rule 1: a key in with', rule1, FEED, before(RUN_HEAD, IN_WITH)],
  ['rule 1: a key in the name', rule1, FEED, swap(FEED_NAME, IN_NAME)],
  ['rule 1: a key in an if', rule1, FEED, after(FEED_NAME, IN_IF)],
  ['rule 1: a key at the job-level env', rule1, FEED, after(ENVIRONMENT, JOB_KEY)],
  // Rule 2: all four, each once.
  ['rule 2: no keys (the state before part B)', rule2, FEED, swap(KEYS, '')],
  ['rule 2: one key missing', rule2, FEED, swap(KEY3, '')],
  ['rule 2: a key twice', rule2, FEED, after(KEY2, KEY2)],
  ['rule 2: a key cross-wired', rule2, FEED, swap(KEY4, entry('SOURCE_KEY_4', 'SOURCE_KEY_1'))],
  // Rule 3: nowhere else.
  ['rule 3: a key in the rendered collect step', rule3, RENDERED, after(ADAPTERS, KEY1)],
  ['rule 3: the four keys in the rendered collect step', rule3, RENDERED, after(ADAPTERS, KEYS)],
  ['rule 3: a key in the rendered clone step', rule3, RENDERED, after(DEPLOY, KEY2)],
  ['rule 3: a key in the rendered script', rule3, RENDERED, inScript(KEY_VAR)],
  ['rule 3: a key at the rendered job level', rule3, RENDERED, after(ENVIRONMENT, JOB_KEY)],
  ['rule 3: a key in CI', rule3, CI, after(VERIFY, STEP_KEY)],
  ['rule 3: a key at the CI workflow level', rule3, CI, before('jobs:\n', WORKFLOW_KEY)],
  ['rule 3: a key at a CI job level', rule3, CI, after(CI_TIMEOUT, CI_JOB_KEY)],
  ['rule 3: a key in the clone step of collect.yml', rule3, FEED, after(DEPLOY, KEY1)],
  ['rule 3: a key in the publish step of collect.yml', rule3, FEED, before(EXPECTED_HEAD, KEY1)],
  ['rule 3: a key at the job level of collect.yml', rule3, FEED, after(ENVIRONMENT, JOB_KEY)],
  ['rule 3: a key given to the tool setup', rule3, FEED, after(SETUP, SETUP_WITH)],
  ['rule 3: a key in another dependency step', rule3, FEED, before(FEED_NAME, OTHER_STEP)],
  [
    'rule 3: the rendered collect step with another secret',
    renderedRule,
    RENDERED,
    after(ADAPTERS, entry('OTHER_VALUE', 'SAMPLE_OTHER')),
  ],
  [
    'rule 3: the rendered collect step with the deploy key',
    renderedRule,
    RENDERED,
    after(ADAPTERS, DEPLOY),
  ],
  [
    'rule 3: the rendered collect step with github.token',
    renderedRule,
    RENDERED,
    after(ADAPTERS, GH_TOKEN),
  ],
  [
    'rule 3: the rendered collect step with the four keys',
    renderedRule,
    RENDERED,
    after(ADAPTERS, KEYS),
  ],
  // Rule 4: everything else as before.
  ['rule 4: a key in another dependency step', generalRule, FEED, before(FEED_NAME, OTHER_STEP)],
  ['rule 4: the deploy key in the collect step', generalRule, FEED, inFeedEnv(DEPLOY)],
  ['rule 4: the keys in the rendered collect step', generalRule, RENDERED, after(ADAPTERS, KEYS)],
  ['rule 4: a key in CI', generalRule, CI, after(VERIFY, STEP_KEY)],
  ['rule 4: the clone step changed', clonePublishRule, FEED, after(CLONE_ID, SHELL)],
  ['rule 4: the publish step changed', clonePublishRule, RENDERED, after(PUBLISH_IF, SHELL)],
  ['rule 4: a notifier step in the rendered workflow', clonePublishRule, RENDERED, WITH_NOTIFIER],
  ['rule 4: printenv', hygieneRule, FEED, inScript('printenv')],
  ['rule 4: printenv of one key', hygieneRule, FEED, inScript('printenv SOURCE_KEY_1')],
  ['rule 4: a bare env', hygieneRule, FEED, inScript('env')],
  ['rule 4: env piped', hygieneRule, FEED, inScript('env | sort')],
  ['rule 4: env with an option only', hygieneRule, FEED, inScript('env -0')],
  ['rule 4: set -x', hygieneRule, FEED, swap(SET_EU, '          set -eux\n')],
  ['rule 4: set -x on its own line', hygieneRule, FEED, inScript('set -x')],
  ['rule 4: set -o xtrace', hygieneRule, FEED, inScript('set -o xtrace')],
  ['rule 4: a bare set', hygieneRule, FEED, inScript('set')],
  ['rule 4: export -p', hygieneRule, FEED, inScript('export -p')],
  ['rule 4: a bare export', hygieneRule, FEED, inScript('export')],
  ['rule 4: declare -p', hygieneRule, FEED, inScript('declare -p')],
  ['rule 4: declare -px', hygieneRule, FEED, inScript('declare -px')],
  ['rule 4: typeset -p', hygieneRule, FEED, inScript('typeset -p')],
  ['rule 4: the process environment read', hygieneRule, FEED, inScript('cat /proc/self/environ')],
  ['rule 4: echo of a key', hygieneRule, FEED, inScript('echo "$SOURCE_KEY_1"')],
  ['rule 4: printf of a key', hygieneRule, FEED, inScript('printf %s "${SOURCE_KEY_2}"')],
  ['rule 4: printenv in a keyed rendered step', hygieneRule, RENDERED, KEYED_PRINTENV],
  ['rule 4: the runner files not unset', runnerFilesRule, FEED, swap(UNSET, '')],
  ['rule 4: the runner files unset after the install', runnerFilesRule, FEED, MOVED_UNSET],
  ['rule 4: one runner file left set', runnerFilesRule, FEED, swap(' GITHUB_STEP_SUMMARY', '')],
  ['rule 4: a line added to the script', scriptRule, FEED, inScript('true')],
  ['rule 4: a line removed from the script', scriptRule, FEED, swap(SET_EU, '')],
  // Rule 5: the names the Credentials layer reads.
  ['rule 5: a fifth key', rule5, FEED, inFeedEnv(entry('SOURCE_KEY_5'))],
  ['rule 5: a key renamed', rule5, FEED, swap(KEY4, entry('SOURCE_KEY_9'))],
  ['rule 5: a key missing', rule5, FEED, swap(KEY2, '')],
  // 0015, part B, review, 1: secrets read without `secrets.`, hand-overs and environments.
  ['review 1: toJSON(secrets) at the rendered job level', generalRule, RENDERED, ALL_AT_JOB],
  ['review 1: toJSON(secrets) at the feed job level', generalRule, FEED, ALL_AT_JOB],
  ['review 1: toJSON(secrets) in a CI step', generalRule, CI, CI_ALL],
  ["review 1: secrets['X'] in a CI step", generalRule, CI, CI_INDEX],
  ['review 1: secrets: inherit to a reusable workflow', generalRule, CI, CI_INHERIT],
  ['review 1: a job that calls a reusable workflow', generalRule, CI, CI_REUSABLE],
  ['review 1: environment: collect on a CI job', generalRule, CI, CI_ENV_JOB],
  ['review 1: toJSON(secrets) in the feed collect step', rule1, FEED, inFeedEnv(ALL_SECRETS)],
  // 0015, part B, review, 2: YAML anchors, aliases and merge keys.
  ['review 2: an anchor on the collect env', generalRule, FEED, ANCHOR_ENV],
  ['review 2: an anchor on a key entry', generalRule, FEED, ANCHOR_ENTRY],
  ['review 2: env: *k on another step', generalRule, FEED, ALIAS_STEP],
  ['review 2: an anchor and env: *k on another step', generalRule, FEED, ANCHOR_ALIAS],
  ['review 2: env: *k at the job level', generalRule, FEED, ALIAS_JOB],
  ['review 2: env: *k at the rendered job level', generalRule, RENDERED, ALIAS_JOB],
  ['review 2: a merge key <<: *k', generalRule, FEED, MERGE],
  // 0015, part B, review, 3: a second step that only names the collector, holding the keys.
  ['review 3: keys in a step whose comment names vp run collect', rule1, FEED, MENTION],
  ['review 3: keys in a step that echoes vp run collect', rule1, FEED, ECHOED],
  ['review 3: keys in a step whose comment names it, rule 3', rule3, FEED, MENTION],
  ['review 3: keys in a step that echoes it, rule 3', rule3, FEED, ECHOED],
  ['review 3: keys in a step whose comment names it, general', generalRule, FEED, MENTION],
  ['review 3: keys in a step that echoes it, general', generalRule, FEED, ECHOED],
  // 0015, part B, review, 4: the env names of the collect steps, exactly.
  ['review 4: CIVIC_ADAPTERS in the feed collect step', envNamesRule, FEED, inFeedEnv(ADAPTERS)],
  ['review 4: NODE_OPTIONS in the feed collect step', envNamesRule, FEED, inFeedEnv(NODE_OPTIONS)],
  ['review 4: a key missing from the feed collect step', envNamesRule, FEED, swap(KEY3, '')],
  ['review 4: NODE_OPTIONS in the rendered step', envNamesRule, RENDERED, ADD_NODE_RENDERED],
  ['review 4: no CIVIC_ADAPTERS in the rendered step', envNamesRule, RENDERED, NO_ADAPTERS],
];

const OTHER = `name: sample other
on:
  workflow_dispatch:
permissions:
  contents: read
jobs:
  other:
    runs-on: ubuntu-24.04
    steps:
      - name: Other
${STEP_KEY}        run: sh scripts/other.sh
`;

describe('0015, part B: each rule fails when it is broken', () => {
  it('the invented set passes every rule', () => {
    for (const [name, rule] of RULES) expect(rule(SAMPLES), name).toEqual([]);
  });

  for (const [label, rule, file, edit] of BREAKS) {
    it(`${label}: caught`, () => {
      expect(rule(SAMPLES)).toEqual([]);
      const source = SAMPLES.get(file) ?? '';
      expect(edit(source), `the edit changes ${file}`).not.toBe(source);
      expect(rule(withEdit(SAMPLES, file, edit))).not.toEqual([]);
    });
  }

  it('rule 3: a key in any other workflow file is caught', () => {
    expect(rule3(new Map([...SAMPLES, ['other.yml', OTHER]]))).not.toEqual([]);
  });

  const TRAILING = '          SOURCE_KEY_1: ${{ secrets.SOURCE_KEY_1 }} # 0015\n';
  const TIGHT = '          SOURCE_KEY_2: ${{secrets.SOURCE_KEY_2}}\n';
  const CI_COMMENT = '      # SOURCE_KEY_1 is not given to this job.\n';
  const RENDERED_COMMENT = '        # No SOURCE_KEY_ is given to this step.\n';
  const CI_CONDITION = "        if: github.event_name == 'push' && success()\n";
  const CI_PROSE = '      # no secrets, no *k\n';

  // Other ways of writing the same entries, and comments, are accepted by every rule.
  const accepted: ReadonlyArray<readonly [label: string, file: string, edit: Edit]> = [
    ['the keys in another order', FEED, swap(KEYS, `${KEY4}${KEY2}${KEY3}${KEY1}`)],
    ['the keys before CIVIC_DRY_RUN', FEED, swap(`${DRY}${KEYS}`, `${KEYS}${DRY}`)],
    ['a trailing comment on an entry', FEED, swap(KEY1, TRAILING)],
    ['no spaces inside the braces', FEED, swap(KEY2, TIGHT)],
    ['a comment in ci.yml that names a key', CI, before(VERIFY, CI_COMMENT)],
    ['a comment in the rendered collect step', RENDERED, before(RUN_HEAD, RENDERED_COMMENT)],
    // 0015, part B, review: quoted cron lines, shell globs and && are not anchors or aliases.
    ['a quoted cron line with stars', RENDERED, swap('19 0,6,12,18 * * *', '23 2,8,14,20 * * *')],
    ['a shell glob in the rendered script', RENDERED, inScript('ls dist/*.js')],
    ['a shell glob in a CI step', CI, after(VERIFY, '      - run: rm -f dist/*.tmp\n')],
    ['an unbraced condition with &&', CI, after(VERIFY, CI_CONDITION)],
    ['a comment that names secrets and an alias', CI, before(VERIFY, CI_PROSE)],
    // 0026, part B: the step that sends alerts, after the publish step of collect.yml.
    ['the notifier step after publish', FEED, WITH_NOTIFIER],
  ];
  for (const [label, file, edit] of accepted) {
    it(`${label}: accepted`, () => {
      const variant = withEdit(SAMPLES, file, edit);
      expect(variant.get(file)).not.toBe(SAMPLES.get(file));
      for (const [name, rule] of RULES) expect(rule(variant), name).toEqual([]);
    });
  }
});

describe('0015, part B: the shared rules apply the exception to collect.yml only', () => {
  const ruleCases = [
    ['dependencyStepRule', dependencyStepRule],
    ['collectStepRule', collectStepRule],
  ] as const;

  // Every other secret in the collect step of collect.yml still fails, as before part B.
  const others: ReadonlyArray<readonly [label: string, edit: Edit]> = [
    ['the deploy key', inFeedEnv(DEPLOY)],
    ['the repository secret', inFeedEnv(REPO)],
    ['an invented secret', inFeedEnv(entry('TZ', 'SAMPLE_SSH'))],
    ['GITHUB_TOKEN', inFeedEnv(entry('GH_TOKEN', 'GITHUB_TOKEN'))],
    ['a fifth key', inFeedEnv(entry('SOURCE_KEY_5'))],
    ['a cross-wired entry', swap(KEY1, entry('SOURCE_KEY_1', 'SOURCE_KEY_2'))],
    ['a key under another name', swap(KEY1, entry('ONE_KEY', 'SOURCE_KEY_1'))],
    ['a key with a fallback', swap(KEY1, FALLBACK)],
    ['a key inside format()', swap(KEY1, FORMAT)],
    ['a key continued on the next line', after(KEY1, CONTINUED)],
    ['a key in run', inScript(IN_RUN)],
    ['a key in the name', swap(FEED_NAME, IN_NAME)],
  ];

  for (const [name, rule] of ruleCases) {
    it(`${name}: the keyed collect step passes as collect.yml`, () => {
      expect(rule(SAMPLE_FEED, FEED)).toEqual([]);
    });

    it(`${name}: the same step fails without a file name, or under another name`, () => {
      for (const other of [undefined, RENDERED, CI, 'other.yml']) {
        expect(rule(SAMPLE_FEED, other), String(other)).not.toEqual([]);
      }
    });

    it(`${name}: the rendered workflow with the keys fails`, () => {
      const keyed = after(ADAPTERS, KEYS)(SAMPLE_RENDERED);
      expect(keyed).not.toBe(SAMPLE_RENDERED);
      expect(rule(keyed, RENDERED)).not.toEqual([]);
    });

    for (const [label, edit] of others) {
      it(`${name}: ${label} in the collect step of collect.yml fails`, () => {
        const broken = edit(SAMPLE_FEED);
        expect(broken).not.toBe(SAMPLE_FEED);
        expect(rule(broken, FEED)).not.toEqual([]);
      });
    }
  }

  // 0015, part B, review, 3: the exemption needs exactly one step that runs the collector.
  const secondCollectors: ReadonlyArray<readonly [label: string, edit: Edit]> = [
    ['a step whose comment names vp run collect', MENTION],
    ['a step that echoes vp run collect', ECHOED],
  ];
  for (const [name, rule] of ruleCases) {
    for (const [label, edit] of secondCollectors) {
      it(`${name}: the keys in ${label} fail, as collect.yml`, () => {
        const broken = edit(SAMPLE_FEED);
        expect(broken).not.toBe(SAMPLE_FEED);
        expect(rule(broken, FEED)).not.toEqual([]);
      });
    }
  }

  it('dependencyStepRule: a key in another dependency step of collect.yml fails', () => {
    const broken = before(FEED_NAME, OTHER_STEP)(SAMPLE_FEED);
    expect(broken).not.toBe(SAMPLE_FEED);
    expect(dependencyStepRule(broken, FEED)).not.toEqual([]);
  });

  it('secretsRule: a key at the job-level env fails', () => {
    const broken = after(ENVIRONMENT, JOB_KEY)(SAMPLE_FEED);
    expect(broken).not.toBe(SAMPLE_FEED);
    expect(secretsRule(broken)).not.toEqual([]);
  });

  // 0015, part B, review: each new or tightened general rule, on its own.
  type ReviewCase = readonly [label: string, rule: Rule, file: string, edit: Edit];
  const reviewCases: ReadonlyArray<ReviewCase> = [
    ['secretsRule: toJSON(secrets) at the rendered job level', secretsRule, RENDERED, ALL_AT_JOB],
    ['secretsRule: secrets: inherit', secretsRule, CI, CI_INHERIT],
    ['secretsByNameRule: toJSON(secrets) in a CI step', secretsByNameRule, CI, CI_ALL],
    ["secretsByNameRule: secrets['X'] in a CI step", secretsByNameRule, CI, CI_INDEX],
    ['dependencyStepRule: toJSON(secrets) in a CI step', dependencyStepRule, CI, CI_ALL],
    ['secretsKeyRule: secrets: inherit', secretsKeyRule, CI, CI_INHERIT],
    ['jobUsesRule: a job that calls a reusable workflow', jobUsesRule, CI, CI_REUSABLE],
    ['environmentRule: environment on a CI job', environmentRule, CI, CI_ENV_JOB],
    ['environmentRule: environment on a feed step', environmentRule, FEED, STEP_ENVIRONMENT],
    ['anchorRule: an anchor on the collect env', anchorRule, FEED, ANCHOR_ENV],
    ['anchorRule: env: *k on another step', anchorRule, FEED, ALIAS_STEP],
    ['anchorRule: env: *k at the job level', anchorRule, FEED, ALIAS_JOB],
    ['anchorRule: a merge key', anchorRule, FEED, MERGE],
    ['anchorRule: a run script given as an alias', anchorRule, CI, RUN_ALIAS],
  ];
  for (const [label, rule, file, edit] of reviewCases) {
    it(`${label}: caught`, () => {
      const source = SAMPLES.get(file) ?? '';
      expect(rule(source, file)).toEqual([]);
      expect(edit(source)).not.toBe(source);
      expect(rule(edit(source), file)).not.toEqual([]);
    });
  }

  it('environmentRule: the collect job may name it only in the two collection workflows', () => {
    expect(environmentRule(SAMPLE_FEED, FEED)).toEqual([]);
    expect(environmentRule(SAMPLE_RENDERED, RENDERED)).toEqual([]);
    for (const other of [undefined, CI, 'other.yml']) {
      expect(environmentRule(SAMPLE_FEED, other), String(other)).not.toEqual([]);
    }
  });

  it('every general rule passes the invented set, told the file', () => {
    for (const [file, source] of SAMPLES) {
      for (const [name, rule] of GENERAL_RULES) {
        expect(rule(source, file), `${file}: ${name}`).toEqual([]);
      }
    }
  });
});
