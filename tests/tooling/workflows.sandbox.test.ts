// The browser sandbox step: docs/decisions/0013-rendered-page-adapter.md, "Added after the review
// of part B", the "Sandbox" bullet. On the hosted runner the browser's sandbox cannot start until
// one system setting is changed. The owner approved exactly one command, in exactly two jobs (the
// `collect` job of collect-rendered.yml and the `browser` job of ci.yml), before the browser
// starts and in a step that holds no secret:
//
//   sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
//
// Rules pinned here:
//   1. In each of the two jobs exactly one step runs exactly that command: nothing chained, no
//      pipe, no block, no continued line.
//   2. That step comes before every step of its job that runs playwright, `vp run collect` or
//      `vp run test:browser`.
//   3. That step has only a name and a run: no env, with, if, uses, shell or other key, and no
//      secret.
//   4. `sudo` and `sysctl` appear nowhere else in any workflow file (comments excepted), so not in
//      collect.yml and not in the verify job of ci.yml.
//   5. The setting is never switched back on or set to another value, and no other kernel or
//      AppArmor setting is touched.
//   6. The existing rules still hold with the step present (see also the "a sandbox step before
//      collect" case of tests/tooling/workflows.rendered.test.ts, which proves the pair rules of
//      that file accept the step).
//
// Every rule is applied to the real files, read at run time, and to a small invented set of
// workflows, compliant and then broken. The rules are line-based, on the helpers of
// tests/support/workflow-rules.ts. All names below are invented.
import { existsSync, readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  at,
  chainOf,
  collectJobRule,
  collectStepRule,
  GENERAL_RULES,
  keyOf,
  type Line,
  parse,
  readWorkflow,
  runText,
  stepsOf,
  valueOf,
  withoutComment,
  WORKFLOWS,
} from '../support/workflow-rules.js';
import { wiringProblems } from '../support/workflow-wiring.js';

const COMMAND = 'sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0';

/** The two jobs that may hold the sandbox step, and no other. */
const SANDBOX_JOBS: ReadonlyArray<readonly [file: string, job: string]> = [
  ['collect-rendered.yml', 'collect'],
  ['ci.yml', 'browser'],
];

type Lines = ReadonlyArray<Line>;
type Step = ReadonlyArray<number>;
type Files = ReadonlyMap<string, string>;
type JobRule = (source: string, job: string) => ReadonlyArray<string>;
type FilesRule = (files: Files) => ReadonlyArray<string>;

// ---------------------------------------------------------------------------------------------
// Helpers on top of the shared line parser.

/** The name of the job a step belongs to (`jobs:` > `<job>:` > `steps:` > `- `). */
const jobOf = (lines: Lines, step: Step): string => {
  const chain = chainOf(lines, step[0] ?? -1);
  if (chain[0] !== '4:steps:' || chain[2] !== '0:jobs:') return '';
  return /^2:([A-Za-z0-9_.-]+):$/.exec(chain[1] ?? '')?.[1] ?? '';
};

const jobSteps = (lines: Lines, job: string): ReadonlyArray<Step> => {
  return stepsOf(lines).filter((step) => jobOf(lines, step) === job);
};

/** The key lines of a step: its `- ` item line and the node lines at column 8. */
const keyLines = (lines: Lines, step: Step): Step => {
  return step.filter((index) => {
    const line = lines[index];
    if (line?.kind !== 'node') return false;
    return line.indent === 8 || (line.indent === 6 && line.text.startsWith('- '));
  });
};

const runLines = (lines: Lines, step: Step): Step => {
  return keyLines(lines, step).filter((index) => keyOf(lines[index]) === 'run');
};

/** The step has one `run:` whose whole value, on its own line, is exactly the command. */
const isSandboxStep = (lines: Lines, step: Step): boolean => {
  const runs = runLines(lines, step);
  const run = runs[0];
  const line = lines[run ?? -1];
  if (runs.length !== 1 || run === undefined || line === undefined) return false;
  if (valueOf(line) !== COMMAND) return false;
  // A plain value continued on deeper lines is one longer command.
  const continued = lines.filter((other) => other.kind === 'content' && other.owner === run);
  return continued.every((other) => other.text === '');
};

const SECRET = /\$\{\{[^}]*\bsecrets\b/;
const BROWSER_OR_COLLECT = /\bplaywright\b|\bvp\s+run\s+(?:collect|test:browser)\b/;

// ---------------------------------------------------------------------------------------------
// The rules.

/** Rule 1: exactly one step of the job runs exactly the command. */
const exactRule: JobRule = (source, job) => {
  const lines = parse(source);
  const steps = jobSteps(lines, job);
  if (steps.length === 0) return [`no job ${job} with steps`];
  const sandbox = steps.filter((step) => isSandboxStep(lines, step));
  if (sandbox.length === 1) return [];
  return [`${sandbox.length} steps run exactly the sandbox command, not 1`];
};

/** Rule 2: the step comes before every step that runs the browser, the collector or its tests. */
const orderRule: JobRule = (source, job) => {
  const lines = parse(source);
  const steps = jobSteps(lines, job);
  const sandbox = steps.flatMap((step, i) => (isSandboxStep(lines, step) ? [i] : []));
  if (sandbox.length !== 1) return ['no single sandbox step to order'];
  const position = sandbox[0] ?? -1;
  const runsBrowser = (step: Step): boolean => BROWSER_OR_COLLECT.test(runText(lines, step));
  const runners = steps.flatMap((step, i) => (runsBrowser(step) ? [i] : []));
  if (runners.length === 0) return ['no step runs the browser or the collector'];
  const early = runners.filter((i) => i < position);
  return early.map((i) => `step ${i + 1} runs the browser or the collector before the sandbox`);
};

const namesSecret = (text: string): boolean => text.includes('secrets.') || SECRET.test(text);

/** Rule 3: the step holds a name and a run and nothing else, and names no secret. */
const shapeRule: JobRule = (source, job) => {
  const lines = parse(source);
  const sandbox = jobSteps(lines, job).filter((step) => isSandboxStep(lines, step));
  if (sandbox.length === 0) return ['no sandbox step'];
  const problems: Array<string> = [];
  for (const step of sandbox) {
    const where = at(lines, step[0]);
    const keys = keyLines(lines, step).map((index) => keyOf(lines[index]));
    for (const key of keys) {
      if (key !== 'name' && key !== 'run') problems.push(`${where}: it has ${key}`);
    }
    if (keys.filter((key) => key === 'name').length > 1) problems.push(`${where}: two names`);
    const isNested = (index: number): boolean => {
      const line = lines[index];
      return line?.kind === 'node' && line.indent > 8;
    };
    if (step.some(isNested)) problems.push(`${where}: it has nested settings`);
    const code = step.filter((index) => lines[index]?.kind !== 'comment');
    const secret = code.some((index) => namesSecret(lines[index]?.text ?? ''));
    if (secret) problems.push(`${where}: it names a secret`);
  }
  return problems;
};

const perJob = (rule: JobRule): FilesRule => {
  return (files) => {
    return SANDBOX_JOBS.flatMap(([file, job]) => {
      const source = files.get(file);
      if (source === undefined) return [`${file} is missing`];
      return rule(source, job).map((problem) => `${file}, job ${job}: ${problem}`);
    });
  };
};

/** The `run:` lines of the sandbox steps in the jobs allowed to hold one. */
const allowedLines = (file: string, lines: Lines): ReadonlySet<number> => {
  const jobs = SANDBOX_JOBS.filter(([name]) => name === file).map(([, job]) => job);
  const allowed = (step: Step): boolean => jobs.includes(jobOf(lines, step));
  const steps = stepsOf(lines).filter((step) => allowed(step) && isSandboxStep(lines, step));
  return new Set(steps.flatMap((step) => runLines(lines, step)));
};

/** Every line, outside comments, that matches `pattern` and is not an allowed sandbox run. */
const onlyInTheSandboxStep = (pattern: RegExp, what: string): FilesRule => {
  return (files) => {
    const problems: Array<string> = [];
    for (const [file, source] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
      const lines = parse(source);
      const allowed = allowedLines(file, lines);
      for (const [index, line] of lines.entries()) {
        if (line.kind === 'comment' || line.kind === 'blank') continue;
        const text = line.kind === 'node' ? withoutComment(line) : line.text;
        if (pattern.test(text) && !allowed.has(index)) {
          problems.push(`${file} ${at(lines, index)}: ${what}`);
        }
      }
    }
    return problems;
  };
};

const rule1 = perJob(exactRule);
const rule2 = perJob(orderRule);
const rule3 = perJob(shapeRule);

/** Rule 4: `sudo` and `sysctl` only in the approved step of the two jobs. */
const rule4 = onlyInTheSandboxStep(/\b(?:sudo|sysctl)\b/, 'sudo or sysctl outside the step');

/** Rule 5: no other value for the setting, and no other kernel or AppArmor setting. */
const rule5 = onlyInTheSandboxStep(
  /\bkernel[./]|apparmor|userns|\/proc\/sys\b/i,
  'a kernel or AppArmor setting outside the step',
);

const RULES: ReadonlyArray<readonly [name: string, rule: FilesRule]> = [
  ['1: exactly one step runs exactly the command', rule1],
  ['2: it comes before every browser, collect or browser-test step', rule2],
  ['3: it has only a name and a run, and no secret', rule3],
  ['4: sudo and sysctl appear nowhere else', rule4],
  ['5: the setting only ever goes to 0, and no other kernel setting is touched', rule5],
];

// ---------------------------------------------------------------------------------------------
// The real files.

const NAMES = existsSync(WORKFLOWS) ? readdirSync(WORKFLOWS).sort() : [];
const YAML_NAMES = NAMES.filter((name) => /\.ya?ml$/.test(name));
const REAL: Files = new Map(YAML_NAMES.map((name) => [name, readWorkflow(name) ?? ''] as const));
const WRAPPER = readFileSync(new URL('../../scripts/collect-ssh.sh', import.meta.url), 'utf8');

describe('0013, sandbox: the real workflow files', () => {
  it('ci.yml, collect.yml and collect-rendered.yml are there', () => {
    for (const name of ['ci.yml', 'collect.yml', 'collect-rendered.yml']) {
      expect(REAL.has(name), `${name} is missing`).toBe(true);
    }
  });

  for (const [name, rule] of RULES) {
    it(`rule ${name}`, () => {
      expect(rule(REAL)).toEqual([]);
    });
  }

  // Each general rule is told the file's name (0015, part B, review: the environment rule).
  it('rule 6: the existing rules still hold for collect-rendered.yml', () => {
    const source = REAL.get('collect-rendered.yml') ?? '';
    for (const [name, rule] of GENERAL_RULES) {
      expect(rule(source, 'collect-rendered.yml'), name).toEqual([]);
    }
    expect(collectJobRule(source), 'one job, collect').toEqual([]);
    expect(collectStepRule(source), 'the collect step').toEqual([]);
    expect(wiringProblems(source, WRAPPER), 'the publish wiring').toEqual([]);
  });

  it('rule 6: the existing rules still hold for ci.yml', () => {
    const source = REAL.get('ci.yml') ?? '';
    for (const [name, rule] of GENERAL_RULES) expect(rule(source, 'ci.yml'), name).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// The rules proven on an invented set of workflows.

const SHA_A = '0123456789abcdef'.repeat(3).slice(0, 40);
const SHA_B = 'fedcba9876543210'.repeat(3).slice(0, 40);
const SAMPLE_WRAPPER = '#!/bin/sh\nprintf \'expected_head=%s\\n\' "$head" >> "$GITHUB_OUTPUT"\n';

const NAME = '      - name: Allow the browser sandbox';
const RUN = `        run: ${COMMAND}`;
const STEP = `${NAME}\n${RUN}\n`;
const BLOCK = `        run: |\n          ${COMMAND}`;
const INSTALL = '      - run: vp exec playwright install --only-shell chromium\n';
const TESTS = '      - run: vp run test:browser\n';
const VERIFY = '      - run: vp run verify\n';
const COLLECT = '      - name: Collect\n';
const COLLECT_LINE = '          vp run collect\n';
const PUBLISH = '      - name: Publish\n';
const SECRET_REF = '${{ secrets.SAMPLE_KEY }}';
const SET_TO_1 = COMMAND.replace('=0', '=1');
const NAME_KEY = '        name: Allow the browser sandbox';
const BLOCK_TWO = `${BLOCK}\n          sudo true`;
const SCRIPT_SUDO = '          sudo true\n';
const SCRIPT_SYSCTL = '          sysctl -a\n';
const PROC_ON =
  '      - run: echo 1 | sudo tee /proc/sys/kernel/apparmor_restrict_unprivileged_userns\n';
const OTHER_KERNEL = '      - run: sudo sysctl -w kernel.unprivileged_userns_clone=1\n';
const STOP_APPARMOR = '      - run: sudo systemctl stop apparmor\n';
const BACK_ON = `      - run: ${SET_TO_1}\n`;
const APT = '      - run: sudo apt-get update\n';
const ENV_FLAG = '        env:\n          FLAG: on\n';
const ENV_SECRET = `        env:\n          K: ${SECRET_REF}\n`;
const ENV_SUDO = '        env:\n          U: sudo\n';
const COMMENT_ON = `      # ${SET_TO_1}\n`;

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
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@${SHA_A} # v9
        with:
          persist-credentials: false
      - uses: example-org/setup-tool@${SHA_B} # v2
      - run: vp install --frozen-lockfile
${VERIFY}  browser:
    runs-on: ubuntu-24.04
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@${SHA_A} # v9
        with:
          persist-credentials: false
      - uses: example-org/setup-tool@${SHA_B} # v2
      - run: vp install --frozen-lockfile
${STEP}${INSTALL}${TESTS}`;

const ADAPTERS_ENV = '          CIVIC_ADAPTERS: rendered-page\n';
const BROWSER_LINE = '          vp exec playwright install --only-shell chromium\n';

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
    environment: collect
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
${rendered ? STEP : ''}${COLLECT}        env:
          CIVIC_PRIVATE_DIR: \${{ runner.temp }}/private
          CIVIC_DRY_RUN: \${{ inputs.dry_run && '1' || '0' }}
${rendered ? ADAPTERS_ENV : ''}        run: |
          set -eu
          vp install --frozen-lockfile
${rendered ? BROWSER_LINE : ''}${COLLECT_LINE}${PUBLISH}        if: \${{ !inputs.dry_run }}
        env:
          SAMPLE_KEY: \${{ secrets.SAMPLE_KEY }}
          SAMPLE_REPO: \${{ secrets.SAMPLE_REPO }}
          EXPECTED_HEAD: \${{ steps.clone.outputs.expected_head }}
        run: sh scripts/collect-ssh.sh publish "$RUNNER_TEMP/private"
`;

const SAMPLE_RENDERED = collection('sample rendered', '19 0,6,12,18 * * *', true);
const SAMPLE_FEED = collection('sample feed', '7,37 * * * *', false);

const CI = 'ci.yml';
const RENDERED = 'collect-rendered.yml';
const FEED = 'collect.yml';

const SAMPLES: Files = new Map([
  [CI, SAMPLE_CI],
  [RENDERED, SAMPLE_RENDERED],
  [FEED, SAMPLE_FEED],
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

/** Moves the sandbox step to just before `anchor`. */
const moveBefore = (anchor: string): Edit => {
  return (source) => before(anchor, STEP)(source.replace(STEP, ''));
};

/** Adds `extra` to the sandbox step, between its name and its run. */
const addToStep = (extra: string): Edit => before(RUN, extra);

/** Appends `tail` to the command's line. */
const chain = (tail: string): Edit => after(RUN, tail);

type Break = readonly [label: string, rule: FilesRule, file: string, edit: Edit];

// One break per case: the invented set passes the rule, and a copy with `file` edited fails it.
const BREAKS: ReadonlyArray<Break> = [
  // Rule 1: one command, nothing chained, no block.
  ['rule 1: the command chained with &&', rule1, CI, chain(' && true')],
  ['rule 1: the command chained with ;', rule1, RENDERED, chain('; true')],
  ['rule 1: the command piped', rule1, CI, chain(' | cat')],
  ['rule 1: the command with || true', rule1, CI, chain(' || true')],
  ['rule 1: the command in a block', rule1, CI, swap(RUN, BLOCK)],
  ['rule 1: a block with a second command', rule1, RENDERED, swap(RUN, BLOCK_TWO)],
  ['rule 1: the command continued on a second line', rule1, CI, chain('\n          && true')],
  ['rule 1: the command without -w', rule1, CI, swap('sysctl -w ', 'sysctl ')],
  ['rule 1: the value 1', rule1, RENDERED, swap('userns=0', 'userns=1')],
  ['rule 1: no sandbox step in the browser job', rule1, CI, swap(STEP, '')],
  ['rule 1: no sandbox step in the rendered job', rule1, RENDERED, swap(STEP, '')],
  ['rule 1: the step twice in the browser job', rule1, CI, swap(STEP, `${STEP}${STEP}`)],
  ['rule 1: the step in the verify job instead', rule1, CI, moveBefore(VERIFY)],
  // Rule 2: before the browser and the collector.
  ['rule 2: the step after the browser install', rule2, CI, moveBefore(TESTS)],
  ['rule 2: the step after the browser tests', rule2, CI, (s) => `${s.replace(STEP, '')}${STEP}`],
  ['rule 2: the step after the collect step', rule2, RENDERED, moveBefore(PUBLISH)],
  ['rule 2: the browser installed in an earlier step', rule2, RENDERED, before(STEP, INSTALL)],
  ['rule 2: a browser job that runs no browser', rule2, CI, swap(`${INSTALL}${TESTS}`, '')],
  // Rule 3: only a name and a run.
  ['rule 3: the step given an env', rule3, CI, addToStep(ENV_FLAG)],
  ['rule 3: a secret in its env', rule3, RENDERED, addToStep(ENV_SECRET)],
  ['rule 3: a secret in its name', rule3, CI, after(NAME, ` ${SECRET_REF}`)],
  ['rule 3: the step given a with', rule3, CI, addToStep('        with:\n          flag: on\n')],
  ['rule 3: the step given an if', rule3, CI, addToStep('        if: ${{ always() }}\n')],
  ['rule 3: the step given a uses', rule3, CI, addToStep(`        uses: example-org/x@${SHA_B}\n`)],
  ['rule 3: the step given a shell', rule3, RENDERED, addToStep('        shell: bash\n')],
  ['rule 3: the step given an id', rule3, CI, addToStep('        id: sandbox\n')],
  ['rule 3: continue-on-error', rule3, CI, addToStep('        continue-on-error: true\n')],
  ['rule 3: a working directory', rule3, CI, addToStep('        working-directory: /tmp\n')],
  // Rule 4: no second sudo or sysctl.
  ['rule 4: sudo in the verify job', rule4, CI, before(VERIFY, APT)],
  ['rule 4: the sandbox step copied into the verify job', rule4, CI, before(VERIFY, STEP)],
  ['rule 4: a second sudo in the browser job', rule4, CI, after(TESTS, '      - run: sudo true\n')],
  ['rule 4: sudo in the collect script', rule4, RENDERED, before(COLLECT_LINE, SCRIPT_SUDO)],
  ['rule 4: sysctl in the collect script', rule4, RENDERED, before(COLLECT_LINE, SCRIPT_SYSCTL)],
  ['rule 4: sudo in collect.yml', rule4, FEED, before(COLLECT_LINE, SCRIPT_SUDO)],
  ['rule 4: the sandbox step in collect.yml', rule4, FEED, before(COLLECT, STEP)],
  ['rule 4: sudo in the sandbox step env', rule4, CI, addToStep(ENV_SUDO)],
  // Rule 5: the value 0 only, and nothing else in the kernel.
  ['rule 5: the value 1', rule5, CI, swap('userns=0', 'userns=1')],
  ['rule 5: the value 2', rule5, RENDERED, swap('userns=0', 'userns=2')],
  ['rule 5: switched back on in a later step', rule5, CI, after(TESTS, BACK_ON)],
  ['rule 5: switched back on through /proc', rule5, RENDERED, before(PUBLISH, PROC_ON)],
  ['rule 5: another kernel setting', rule5, CI, before(INSTALL, OTHER_KERNEL)],
  ['rule 5: AppArmor stopped', rule5, CI, before(INSTALL, STOP_APPARMOR)],
];

const withEdit = (files: Files, file: string, edit: Edit): Files => {
  return new Map([...files, [file, edit(files.get(file) ?? '')]]);
};

const OTHER = `name: sample other
on:
  workflow_dispatch:
permissions:
  contents: read
jobs:
  other:
    runs-on: ubuntu-24.04
    steps:
      - run: sudo true
`;

describe('0013, sandbox: each rule fails when it is broken', () => {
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

  it('rule 4: sudo in any other workflow file is caught', () => {
    expect(rule4(new Map([...SAMPLES, ['other.yml', OTHER]]))).not.toEqual([]);
  });

  it('without the sandbox step the set fails rules 1, 2 and 3 and passes 4 and 5', () => {
    const without = withEdit(withEdit(SAMPLES, CI, swap(STEP, '')), RENDERED, swap(STEP, ''));
    expect(without.get(CI)).not.toBe(SAMPLE_CI);
    expect(without.get(RENDERED)).not.toBe(SAMPLE_RENDERED);
    expect(rule1(without)).not.toEqual([]);
    expect(rule2(without)).not.toEqual([]);
    expect(rule3(without)).not.toEqual([]);
    expect(rule4(without)).toEqual([]);
    expect(rule5(without)).toEqual([]);
  });

  // Other ways of writing the same step, and comments, are accepted by every rule.
  const accepted: ReadonlyArray<readonly [label: string, file: string, edit: Edit]> = [
    ['a comment that names sudo, sysctl and the setting', CI, before(NAME, COMMENT_ON)],
    ['a trailing comment on the run line', CI, chain(' # decision 0013')],
    ['the command in quotes', RENDERED, swap(RUN, `        run: '${COMMAND}'`)],
    ['the run written before the name', CI, swap(STEP, `      - run: ${COMMAND}\n${NAME_KEY}\n`)],
  ];
  for (const [label, file, edit] of accepted) {
    it(`${label}: accepted`, () => {
      const variant = withEdit(SAMPLES, file, edit);
      expect(variant.get(file)).not.toBe(SAMPLES.get(file));
      for (const [name, rule] of RULES) expect(rule(variant), name).toEqual([]);
    });
  }
});

describe('0013, sandbox, rule 6: the existing rules accept the invented set with the step', () => {
  for (const [file, source] of SAMPLES) {
    it(`${file}: every general rule`, () => {
      for (const [name, rule] of GENERAL_RULES) expect(rule(source, file), name).toEqual([]);
    });
  }

  it('collect-rendered.yml: one job, the collect step and the publish wiring', () => {
    expect(collectJobRule(SAMPLE_RENDERED)).toEqual([]);
    expect(collectStepRule(SAMPLE_RENDERED)).toEqual([]);
    expect(wiringProblems(SAMPLE_RENDERED, SAMPLE_WRAPPER)).toEqual([]);
  });

  it('collect.yml: one job, the collect step and the publish wiring', () => {
    expect(collectJobRule(SAMPLE_FEED)).toEqual([]);
    expect(collectStepRule(SAMPLE_FEED)).toEqual([]);
    expect(wiringProblems(SAMPLE_FEED, SAMPLE_WRAPPER)).toEqual([]);
  });
});
