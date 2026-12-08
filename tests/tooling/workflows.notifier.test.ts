// The step that sends alerts: docs/decisions/0026-delivering-alerts.md, part B, "The step" and
// acceptance criterion 10.
//
// Rules pinned here, for `.github/workflows/collect.yml`:
//   1. Place: exactly one step named `Send alerts`, in the `collect` job, after the step that
//      publishes (the step whose run is the publish command of tests/support/workflow-wiring.ts).
//   2. Condition: exactly one `if:`, the same text as the publish step's one `if:`, which is
//      `${{ !inputs.dry_run }}` (so it never runs in a dry run and always runs on a schedule).
//   3. Shell: `shell: sh`.
//   4. Environment: an `env:` block of exactly two entries,
//      `NOTIFIER_TOKEN: ${{ secrets.NOTIFIER_TOKEN }}` and
//      `PRIVATE_REPO: ${{ secrets.PRIVATE_REPO }}`.
//   5. Command: one `run:` whose whole one-line value is NOTIFIER_COMMAND of
//      tests/support/workflow-rules.ts (since the review: `/usr/bin/env -i`, a fixed PATH, the two
//      variables from the shell, then `node scripts/notify-issues.mjs "$RUNNER_TEMP/private"`):
//      no install, no `vp`, no other command or variable, not a block.
//   6. Nothing else on the step: its keys are only name, if, shell, env and run.
//   7. Nowhere else: `NOTIFIER_TOKEN` (in any letter case, since the service reads secret names
//      without regard to case) appears on no line of any workflow file but rule 4's entry. YAML
//      comment lines in collect.yml are excepted (a comment beside the step may name it);
//      comment lines in any other file are not. The step's own run line (rule 5) names the
//      shell variable too. The same for `notify-issues`, but for rule 5's run.
//   8. Every existing workflow rule still holds with the step present: the general rules of
//      tests/support/workflow-rules.ts told the file's name (its dependency-step rule allows this
//      one step its two entries, in collect.yml only), the collect-job and collect-step rules and
//      the publish wiring.
//   9. Settings (added after the review): in collect.yml the `env:` of the workflow and of its
//      jobs hold, between them, exactly the names `TZ` and `VP_GIT_HOOKS`, each once, as blocks of
//      entries; and the file has no `defaults:` and no `container:` key at any level.
//
// Every rule is applied to the real files, read at run time, and to a small invented set of
// workflows, compliant and then broken. All names below are invented.
import { existsSync, readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  at,
  chainOf,
  collectJobRule,
  collectStepRule,
  dependencyStepRule,
  GENERAL_RULES,
  isNotifierEntry,
  isNotifierStep,
  keyOf,
  type Line,
  NOTIFIER_COMMAND,
  parse,
  readWorkflow,
  stepsOf,
  valueOf,
  withoutComment,
  WORKFLOWS,
} from '../support/workflow-rules.js';
import {
  CLONE_RUN,
  DRY_RUN_ENV,
  EXPECTED_ENV,
  PUBLISH_IF,
  PUBLISH_RUN,
  wiringProblems,
} from '../support/workflow-wiring.js';

type Lines = ReadonlyArray<Line>;
type Step = ReadonlyArray<number>;
type Files = ReadonlyMap<string, string>;
type Problems = ReadonlyArray<string>;
type SourceCheck = (source: string) => Problems;
type FilesRule = (files: Files) => Problems;

const FEED = 'collect.yml';
const RENDERED = 'collect-rendered.yml';
const CI = 'ci.yml';
const STEP_NAME = 'Send alerts';
const CONDITION = 'if: ${{ !inputs.dry_run }}';
const ALLOWED_KEYS: ReadonlyArray<string> = ['env', 'if', 'name', 'run', 'shell'];

// ---------------------------------------------------------------------------------------------
// Helpers on top of the shared line parser.

/** The key lines of a step: its `- ` item line and the node lines at a step's key column. */
const keyLines = (lines: Lines, step: Step): Step => {
  return step.filter((index) => {
    const line = lines[index];
    if (line?.kind !== 'node') return false;
    return line.indent === 8 || (line.indent === 6 && line.text.startsWith('- '));
  });
};

const keyed = (lines: Lines, step: Step, key: string): Step => {
  return keyLines(lines, step).filter((index) => keyOf(lines[index]) === key);
};

const isNamed = (lines: Lines, step: Step): boolean => {
  return keyed(lines, step, 'name').some((index) => {
    const line = lines[index];
    return line !== undefined && valueOf(line) === STEP_NAME;
  });
};

const isPublish = (lines: Lines, step: Step): boolean => {
  return step.some((index) => lines[index]?.text === PUBLISH_RUN.trim());
};

/** The name of the job a step belongs to. */
const jobOf = (lines: Lines, step: Step): string => {
  const chain = chainOf(lines, step[0] ?? -1);
  if (chain[0] !== '4:steps:' || chain[2] !== '0:jobs:') return '';
  return /^2:([A-Za-z0-9_.-]+):$/.exec(chain[1] ?? '')?.[1] ?? '';
};

const ifText = (lines: Lines, step: Step): ReadonlyArray<string> => {
  return keyed(lines, step, 'if').map((index) => withoutComment(lines[index]).replace(/^- /, ''));
};

/** The one step named Send alerts, or a problem. */
const theStep = (lines: Lines): Step | string => {
  const named = stepsOf(lines).filter((step) => isNamed(lines, step));
  if (named.length !== 1) return `${named.length} steps are named ${STEP_NAME}, not 1`;
  return named[0] ?? [];
};

const withStep = (check: (lines: Lines, step: Step) => Problems): SourceCheck => {
  return (source) => {
    const lines = parse(source);
    const step = theStep(lines);
    return typeof step === 'string' ? [step] : check(lines, step);
  };
};

// ---------------------------------------------------------------------------------------------
// The rules.

/** Rule 1: one step named Send alerts, in the collect job, after the one publish step. */
const placeRule: SourceCheck = withStep((lines, step) => {
  const steps = stepsOf(lines);
  const publish = steps.filter((other) => isPublish(lines, other));
  if (publish.length !== 1) return [`${publish.length} publish steps, not 1`];
  const problems: Array<string> = [];
  if (jobOf(lines, step) !== 'collect') problems.push('the step is not in the collect job');
  if ((step[0] ?? -1) <= (publish[0]?.[0] ?? -1)) {
    problems.push('the step is not after the publish step');
  }
  return problems;
});

/** Rule 2: one `if:`, the publish step's, which is exactly `!inputs.dry_run`. */
const conditionRule: SourceCheck = withStep((lines, step) => {
  const publish = stepsOf(lines).filter((other) => isPublish(lines, other));
  const ours = ifText(lines, step);
  const theirs = publish.length === 1 ? ifText(lines, publish[0] ?? []) : [];
  const problems: Array<string> = [];
  if (ours.length !== 1) problems.push(`${ours.length} conditions, not 1`);
  if (ours[0] !== CONDITION) problems.push('the condition is not exactly !inputs.dry_run');
  if (theirs.length !== 1 || ours[0] !== theirs[0]) {
    problems.push("the condition is not the publish step's");
  }
  return problems;
});

/** Rule 3: `shell: sh`. */
const shellRule: SourceCheck = withStep((lines, step) => {
  const shells = keyed(lines, step, 'shell').map((index) => withoutComment(lines[index]));
  return shells.length === 1 && shells[0] === 'shell: sh' ? [] : ['the shell is not exactly sh'];
});

/** Rule 4: an `env:` block of exactly the two entries. */
const envRule: SourceCheck = withStep((lines, step) => {
  const envs = keyed(lines, step, 'env');
  const env = envs[0];
  const envLine = lines[env ?? -1];
  if (envs.length !== 1 || env === undefined || envLine === undefined) {
    return ['not exactly one env'];
  }
  if (valueOf(envLine) !== '' && !valueOf(envLine).startsWith('#')) {
    return ['the env is one value, not a block of entries'];
  }
  const problems: Array<string> = [];
  const isUnderEnv = (index: number): boolean => {
    const line = lines[index];
    return line?.kind === 'node' && line.indent > 8 && chainOf(lines, index).includes('8:env:');
  };
  const entries = step.filter(isUnderEnv);
  const names = entries.map((index) => keyOf(lines[index])).sort();
  if (JSON.stringify(names) !== JSON.stringify(['NOTIFIER_TOKEN', 'PRIVATE_REPO'])) {
    problems.push(`the env names are ${JSON.stringify(names)}`);
  }
  for (const index of entries) {
    if (!isNotifierEntry(lines, index)) problems.push(`${at(lines, index)}: not an exact entry`);
  }
  return problems;
});

/** Rule 5: one `run:`, exactly the notifier command on one line. */
const runRule: SourceCheck = withStep((lines, step) => {
  return isNotifierStep(lines, step) ? [] : ['the run is not exactly the notifier command'];
});

/** Rule 6: no key on the step but name, if, shell, env and run. */
const keysRule: SourceCheck = withStep((lines, step) => {
  const keys = keyLines(lines, step).map((index) => keyOf(lines[index]));
  const problems = keys.filter((key) => !ALLOWED_KEYS.includes(key)).map((key) => `it has ${key}`);
  for (const key of ALLOWED_KEYS) {
    const count = keys.filter((other) => other === key).length;
    if (count > 1) problems.push(`it has ${key} ${count} times`);
  }
  return problems;
});

/** The lines of a file allowed to hold `pattern`: in collect.yml, in the one notifier step. */
const allowedLines = (
  file: string,
  lines: Lines,
  allowed: (index: number) => boolean,
): ReadonlySet<number> => {
  if (file !== FEED) return new Set();
  const step = theStep(lines);
  if (typeof step === 'string' || !isNotifierStep(lines, step)) return new Set();
  return new Set(step.filter(allowed));
};

const onlyInTheStep = (
  pattern: RegExp,
  what: string,
  allowed: (lines: Lines, index: number) => boolean,
): FilesRule => {
  return (files) => {
    const problems: Array<string> = [];
    for (const [file, source] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
      const lines = parse(source);
      const ok = allowedLines(file, lines, (index) => allowed(lines, index));
      for (const [index, line] of lines.entries()) {
        if (line.kind === 'blank' || (file === FEED && line.kind === 'comment')) continue;
        if (pattern.test(line.text) && !ok.has(index)) {
          problems.push(`${file} ${at(lines, index)}: ${what}`);
        }
      }
    }
    return problems;
  };
};

/** Rule 7: the token's name only in the step's own entry and its exact run line. */
const tokenNowhereElse = onlyInTheStep(
  /NOTIFIER_TOKEN/i,
  'NOTIFIER_TOKEN outside the step',
  (lines, index) => {
    const key = keyOf(lines[index]);
    if (key === 'run') return lines[index]?.kind === 'node';
    return isNotifierEntry(lines, index) && key === 'NOTIFIER_TOKEN';
  },
);

/** Rule 7: the script only in the step's own run. */
const scriptNowhereElse = onlyInTheStep(
  /notify-issues/i,
  'the notifier script outside the step',
  (lines, index) => keyOf(lines[index]) === 'run' && lines[index]?.kind === 'node',
);

/** Rule 8: the existing rules, told the file's name, and the wiring of the collection jobs. */
const existingRules = (wrapper: string): FilesRule => {
  return (files) => {
    const problems: Array<string> = [];
    for (const [file, source] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
      for (const [name, rule] of GENERAL_RULES) {
        problems.push(...rule(source, file).map((problem) => `${file}, ${name}: ${problem}`));
      }
      if (file === FEED || file === RENDERED) {
        const found = [
          ...collectJobRule(source),
          ...collectStepRule(source, file),
          ...wiringProblems(source, wrapper),
        ];
        problems.push(...found.map((problem) => `${file}: ${problem}`));
      }
    }
    return problems;
  };
};

const SETTING_NAMES: ReadonlyArray<string> = ['TZ', 'VP_GIT_HOOKS'];

/** The env block a node line is an entry of: the workflow's, a job's, or neither. */
const settingLevel = (lines: Lines, index: number): 'workflow' | 'job' | null => {
  const line = lines[index];
  if (line?.kind !== 'node') return null;
  const chain = chainOf(lines, index).map((text) => text.replace(/\s+#.*$/, ''));
  if (chain[0] === '0:env:' && chain.length === 1) return 'workflow';
  const onJob = chain[1]?.startsWith('2:') === true && chain[2] === '0:jobs:';
  return chain[0] === '4:env:' && onJob && chain.length === 3 ? 'job' : null;
};

/** The line is the `env:` key of the workflow or of a job. */
const isSettingEnv = (lines: Lines, index: number): boolean => {
  const line = lines[index];
  if (line?.kind !== 'node' || keyOf(line) !== 'env') return false;
  if (line.indent === 0) return true;
  const chain = chainOf(lines, index);
  return line.indent === 4 && chain[0]?.startsWith('2:') === true && chain[1] === '0:jobs:';
};

/**
 * Rule 9 (added after the review): the workflow and job `env:` blocks of collect.yml hold exactly
 * TZ and VP_GIT_HOOKS between them, each once; no `defaults:` and no `container:` key anywhere.
 */
const settingsRule: SourceCheck = (source) => {
  const lines = parse(source);
  const problems: Array<string> = [];
  const names: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    if (line.kind !== 'node') continue;
    if (keyOf(line) === 'defaults') problems.push(`${at(lines, index)}: a defaults: key`);
    if (keyOf(line) === 'container') problems.push(`${at(lines, index)}: a container: key`);
    if (isSettingEnv(lines, index) && withoutComment(line) !== 'env:') {
      problems.push(`${at(lines, index)}: an env that is not a block of entries`);
    }
    if (settingLevel(lines, index) !== null) names.push(keyOf(line));
  }
  const sorted = [...names].sort();
  if (JSON.stringify(sorted) !== JSON.stringify(SETTING_NAMES)) {
    problems.push(`the workflow and job env names are ${JSON.stringify(sorted)}`);
  }
  return problems;
};

const inFeed = (check: SourceCheck): FilesRule => {
  return (files) => {
    const source = files.get(FEED);
    if (source === undefined) return [`${FEED} is missing`];
    return check(source).map((problem) => `${FEED}: ${problem}`);
  };
};

const RULES: ReadonlyArray<readonly [name: string, rule: FilesRule]> = [
  ['1: one Send alerts step, in the collect job, after the publish step', inFeed(placeRule)],
  ["2: its condition is the publish step's, !inputs.dry_run", inFeed(conditionRule)],
  ['3: its shell is sh', inFeed(shellRule)],
  ['4: its env is exactly NOTIFIER_TOKEN and PRIVATE_REPO from the secrets', inFeed(envRule)],
  ['5: its run is exactly the notifier command', inFeed(runRule)],
  ['6: it has no other key', inFeed(keysRule)],
  ['7: NOTIFIER_TOKEN appears nowhere else', tokenNowhereElse],
  ['7: the notifier script appears nowhere else', scriptNowhereElse],
  ['9: workflow and job env hold only TZ and VP_GIT_HOOKS; no defaults', inFeed(settingsRule)],
];

// ---------------------------------------------------------------------------------------------
// The real files.

const NAMES = existsSync(WORKFLOWS) ? readdirSync(WORKFLOWS).sort() : [];
const YAML_NAMES = NAMES.filter((name) => /\.ya?ml$/.test(name));
const REAL: Files = new Map(YAML_NAMES.map((name) => [name, readWorkflow(name) ?? ''] as const));
const WRAPPER = readFileSync(new URL('../../scripts/collect-ssh.sh', import.meta.url), 'utf8');

describe('0026 criterion 10: the Send alerts step in the real workflow files', () => {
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

  it('rule 8: every existing workflow rule still holds', () => {
    expect(existingRules(WRAPPER)(REAL)).toEqual([]);
  });

  it('rule 8: the dependency-step rule refuses the step under any other file name', () => {
    const feed = REAL.get(FEED) ?? '';
    for (const other of [undefined, RENDERED, CI, 'other.yml']) {
      expect(dependencyStepRule(feed, other), String(other)).not.toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The rules proven on an invented set of workflows.

const SHA_A = '0123456789abcdef'.repeat(3).slice(0, 40);
const SHA_B = 'fedcba9876543210'.repeat(3).slice(0, 40);
const SAMPLE_WRAPPER = '#!/bin/sh\nprintf \'expected_head=%s\\n\' "$head" >> "$GITHUB_OUTPUT"\n';

const entry = (name: string, secret: string = name): string => {
  return `          ${name}: \${{ secrets.${secret} }}\n`;
};

const NAME = `      - name: ${STEP_NAME}\n`;
const IF = `        ${CONDITION}\n`;
const SHELL = '        shell: sh\n';
const ENV = '        env:\n';
const TOKEN_ENTRY = entry('NOTIFIER_TOKEN');
const REPO_ENTRY = entry('PRIVATE_REPO');
const RUN = `        run: ${NOTIFIER_COMMAND}\n`;
const STEP = `${NAME}${IF}${SHELL}${ENV}${TOKEN_ENTRY}${REPO_ENTRY}${RUN}`;
const DEPLOY = entry('PRIVATE_DEPLOY_KEY');
const PUBLISH_NAME = '      - name: Publish\n';
const PUBLISH_ENV = `${ENV}${DEPLOY}${REPO_ENTRY}${EXPECTED_ENV}\n`;
const PUBLISH_BLOCK = `${PUBLISH_NAME}${PUBLISH_IF}\n${PUBLISH_ENV}${PUBLISH_RUN}\n`;
const COLLECT_NAME = '      - name: Install and collect\n';
const VERIFY = '      - run: vp run verify\n';
// Rule 9: the workflow's own settings, one name at each level in the sample.
const TZ_ENTRY = '  TZ: UTC\n';
const WORKFLOW_ENV = `env:\n${TZ_ENTRY}`;
const HOOKS_ENTRY = "      VP_GIT_HOOKS: '0'\n";
const JOB_ENV = `    env:\n${HOOKS_ENTRY}`;

const collection = (name: string, cron: string, notifier: boolean): string => `name: ${name}
on:
  schedule:
    - cron: '${cron}'
  workflow_dispatch:
    inputs:
      dry_run:
        type: boolean
        default: false
permissions:
  contents: read
${WORKFLOW_ENV}concurrency:
  group: sample-group
  cancel-in-progress: false
jobs:
  collect:
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    environment: collect
${JOB_ENV}    steps:
      - uses: actions/checkout@${SHA_A} # v9
        with:
          persist-credentials: false
      - name: Clone
        id: clone
${ENV}${DEPLOY}${REPO_ENTRY}${CLONE_RUN}
      - uses: example-org/setup-tool@${SHA_B} # v2
${COLLECT_NAME}${ENV}${DRY_RUN_ENV}
        run: |
          set -eu
          vp install --frozen-lockfile
          vp run collect
${PUBLISH_BLOCK}${notifier ? STEP : ''}`;

const SAMPLE_CI = `name: sample ci
on:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  verify:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@${SHA_A} # v9
        with:
          persist-credentials: false
      - run: vp install --frozen-lockfile
${VERIFY}`;

const SAMPLE_FEED = collection('sample feed', '7,37 * * * *', true);
const SAMPLE_RENDERED = collection('sample rendered', '19 0,6,12,18 * * *', false);

const SAMPLES: Files = new Map([
  [CI, SAMPLE_CI],
  [FEED, SAMPLE_FEED],
  [RENDERED, SAMPLE_RENDERED],
]);

type Edit = (source: string) => string;

const swap = (from: string, to: string): Edit => {
  return (source) => source.replace(from, to);
};
const before = (anchor: string, extra: string): Edit => swap(anchor, `${extra}${anchor}`);
const after = (anchor: string, extra: string): Edit => swap(anchor, `${anchor}${extra}`);
const moveStep = (anchor: string): Edit => {
  return (source) => before(anchor, STEP)(source.replace(STEP, ''));
};
const inStep = (extra: string): Edit => before(RUN, extra);
const append = (extra: string): Edit => {
  return (source) => `${source}${extra}`;
};

const withEdit = (files: Files, file: string, edit: Edit): Files => {
  return new Map([...files, [file, edit(files.get(file) ?? '')]]);
};

const place = inFeed(placeRule);
const condition = inFeed(conditionRule);
const shell = inFeed(shellRule);
const env = inFeed(envRule);
const run = inFeed(runRule);
const keys = inFeed(keysRule);
const existing = existingRules(SAMPLE_WRAPPER);
const dependency: FilesRule = (files) => dependencyStepRule(files.get(FEED) ?? '', FEED);

const RUN_BLOCK = `        run: |\n          ${NOTIFIER_COMMAND}\n`;
const LOWER = '          OTHER: ${{ secrets.notifier_token }}\n';
const DRY_LINE = `${DRY_RUN_ENV}\n`;
const ENVIRONMENT = '    environment: collect\n';
const JOB_TOKEN = '    env:\n      NOTIFIER_TOKEN: ${{ secrets.NOTIFIER_TOKEN }}\n';
const CHAINED = `        run: ${NOTIFIER_COMMAND} && vp run x\n`;
const DRY_ONLY = '        if: ${{ inputs.dry_run }}\n';
const SCHEDULE_FALSE = '        if: inputs.dry_run == false\n';
const ON_FAILURE = '        if: ${{ !inputs.dry_run || failure() }}\n';
const PLAIN = '          NODE_OPTIONS: --inspect\n';
const GH = entry('GH_TOKEN', 'GITHUB_TOKEN');
const RENAMED = entry('GH_TOKEN', 'NOTIFIER_TOKEN');
const AND_TRUE = `        run: ${NOTIFIER_COMMAND} && true\n`;
const INSTALL_FIRST = `        run: |\n          vp install\n          ${NOTIFIER_COMMAND}\n`;
const COLLECT_RUN = '          vp run collect';
const READ_IT = '          test -n "$NOTIFIER_TOKEN"\n';
const CI_COMMENT = '      # NOTIFIER_TOKEN\n';
const SCRIPT_STEP = `      - run: ${NOTIFIER_COMMAND}\n`;
const SCRIPT_X = 'node scripts/notify-issues.mjs x\n';
const SCRIPT_LINE = `          ${SCRIPT_X}`;
const tokenRule = tokenNowhereElse;
const scriptRule = scriptNowhereElse;
const settings = inFeed(settingsRule);
// Parts of the command (added after the review).
const NODE_PART = ' node scripts';
const FIXED_PATH = 'PATH=/usr/local/bin:/usr/bin:/bin';
const TOKEN_VAR = 'NOTIFIER_TOKEN="$NOTIFIER_TOKEN"';
const REPO_VAR = 'PRIVATE_REPO="$PRIVATE_REPO"';
const TOKEN_TEMPLATE = 'NOTIFIER_TOKEN="${{ secrets.NOTIFIER_TOKEN }}"';
const PASS_OPTIONS = ' NODE_OPTIONS="$NODE_OPTIONS"';
const PASS_PROXY = ' HTTPS_PROXY="$HTTPS_PROXY"';
// The workflow's own settings (rule 9).
const JOB_OPTIONS = '      NODE_OPTIONS: --require ./x.js\n';
const WORKFLOW_PROXY = '  HTTPS_PROXY: http://proxy.invalid:8080\n';
const JOB_DEFAULTS = '    defaults:\n      run:\n        working-directory: /tmp\n';
const WORKFLOW_DEFAULTS = 'defaults:\n  run:\n    working-directory: /tmp\n';
const STEP_DEFAULTS = '        defaults: x\n';
const JOB_CONTAINER = '    container:\n      image: example-org/image:1\n';
const TOP_CONTAINER = 'container: example-org/image:1\n';
const ENV_EXPRESSION = 'env: ${{ fromJSON(vars.SETTINGS) }}\n';
const ENV_FLOW = '    env: { NODE_OPTIONS: --require ./x.js }\n';
const HOOKS_UP = "  VP_GIT_HOOKS: '0'\n";
const TZ_DOWN = '      TZ: UTC\n';

/** Applies `first`, then `second`. */
const both = (first: Edit, second: Edit): Edit => {
  return (source) => second(first(source));
};

type Break = readonly [label: string, rule: FilesRule, file: string, edit: Edit];

const BREAKS: ReadonlyArray<Break> = [
  // Rule 1: place.
  ['rule 1: no Send alerts step', place, FEED, swap(STEP, '')],
  ['rule 1: the step renamed', place, FEED, swap(NAME, '      - name: Send the alerts\n')],
  ['rule 1: the step twice', place, FEED, append(STEP)],
  ['rule 1: the step before the publish step', place, FEED, moveStep(PUBLISH_NAME)],
  ['rule 1: the step before the collect step', place, FEED, moveStep(COLLECT_NAME)],
  ['rule 1: no publish step', place, FEED, swap(PUBLISH_BLOCK, '')],
  // Rule 2: condition.
  ['rule 2: no condition', condition, FEED, swap(IF, '')],
  ['rule 2: always', condition, FEED, swap(IF, '        if: ${{ always() }}\n')],
  ['rule 2: only in a dry run', condition, FEED, swap(IF, DRY_ONLY)],
  ['rule 2: false on a schedule', condition, FEED, swap(IF, SCHEDULE_FALSE)],
  ['rule 2: a second condition', condition, FEED, after(IF, '        if: false\n')],
  ['rule 2: also on failure', condition, FEED, swap(IF, ON_FAILURE)],
  // Rule 3: shell.
  ['rule 3: no shell', shell, FEED, swap(SHELL, '')],
  ['rule 3: bash', shell, FEED, swap(SHELL, '        shell: bash\n')],
  ['rule 3: sh with options', shell, FEED, swap(SHELL, '        shell: sh -x {0}\n')],
  // Rule 4: env.
  ['rule 4: the deploy key added', env, FEED, after(TOKEN_ENTRY, DEPLOY)],
  ['rule 4: a source key added', env, FEED, after(TOKEN_ENTRY, entry('SOURCE_KEY_1'))],
  ['rule 4: GITHUB_TOKEN added', env, FEED, after(TOKEN_ENTRY, GH)],
  ['rule 4: a plain variable added', env, FEED, after(TOKEN_ENTRY, PLAIN)],
  ['rule 4: no token', env, FEED, swap(TOKEN_ENTRY, '')],
  ['rule 4: no repository', env, FEED, swap(`${TOKEN_ENTRY}${REPO_ENTRY}`, TOKEN_ENTRY)],
  ['rule 4: cross-wired', env, FEED, swap(TOKEN_ENTRY, entry('NOTIFIER_TOKEN', 'PRIVATE_REPO'))],
  ['rule 4: the token under another name', env, FEED, swap(TOKEN_ENTRY, RENAMED)],
  [
    'rule 4: the token with a fallback',
    env,
    FEED,
    swap(TOKEN_ENTRY, "          NOTIFIER_TOKEN: ${{ secrets.NOTIFIER_TOKEN || 'x' }}\n"),
  ],
  ['rule 4: the token continued', env, FEED, after(TOKEN_ENTRY, '            -tail\n')],
  ['rule 4: no env at all', env, FEED, swap(`${ENV}${TOKEN_ENTRY}${REPO_ENTRY}${RUN}`, RUN)],
  // Rule 5: run.
  ['rule 5: another command chained', run, FEED, swap(RUN, AND_TRUE)],
  ['rule 5: an install first', run, FEED, swap(RUN, INSTALL_FIRST)],
  ['rule 5: the command as a block', run, FEED, swap(RUN, RUN_BLOCK)],
  ['rule 5: another folder', run, FEED, swap(RUN, RUN.replace('/private"', '"'))],
  ['rule 5: a package script', run, FEED, swap(RUN, '        run: vp run notify\n')],
  ['rule 5: node with options', run, FEED, swap(NODE_PART, ' node --require x scripts')],
  // Rule 5, added after the review: the empty environment and its fixed contents.
  ['rule 5: without env -i', run, FEED, swap('run: /usr/bin/env -i ', 'run: ')],
  ['rule 5: env without -i', run, FEED, swap('run: /usr/bin/env -i ', 'run: /usr/bin/env ')],
  ['rule 5: a bare env -i', run, FEED, swap('run: /usr/bin/env -i ', 'run: env -i ')],
  ['rule 5: the runner PATH passed on', run, FEED, swap(FIXED_PATH, 'PATH="$PATH"')],
  ['rule 5: another PATH', run, FEED, swap(FIXED_PATH, 'PATH=/tmp/bin:/usr/bin:/bin')],
  ['rule 5: NODE_OPTIONS passed through', run, FEED, before(NODE_PART, PASS_OPTIONS)],
  ['rule 5: a proxy passed through', run, FEED, before(NODE_PART, PASS_PROXY)],
  ['rule 5: the token from the template', run, FEED, swap(TOKEN_VAR, TOKEN_TEMPLATE)],
  ['rule 5: no token passed', run, FEED, swap(`${TOKEN_VAR} `, '')],
  ['rule 5: no repository passed', run, FEED, swap(`${REPO_VAR} `, '')],
  ['rule 7: the token from the template', tokenRule, FEED, swap(TOKEN_VAR, TOKEN_TEMPLATE)],
  ['rule 8: the token from the template', existing, FEED, swap(TOKEN_VAR, TOKEN_TEMPLATE)],
  // Rule 6: keys.
  ['rule 6: uses', keys, FEED, inStep(`        uses: example-org/x@${SHA_B}\n`)],
  ['rule 6: with', keys, FEED, inStep('        with:\n          flag: on\n')],
  ['rule 6: continue-on-error', keys, FEED, inStep('        continue-on-error: true\n')],
  ['rule 6: working-directory', keys, FEED, inStep('        working-directory: /tmp\n')],
  ['rule 6: a second env', keys, FEED, inStep(`${ENV}${entry('PRIVATE_REPO')}`)],
  // Rule 7: nowhere else.
  ['rule 7: the token in the clone step', tokenRule, FEED, after(DEPLOY, TOKEN_ENTRY)],
  ['rule 7: the token in the publish step', tokenRule, FEED, before(EXPECTED_ENV, TOKEN_ENTRY)],
  ['rule 7: the token in the collect step', tokenRule, FEED, after(DRY_LINE, TOKEN_ENTRY)],
  ['rule 7: the token in lower case elsewhere', tokenRule, FEED, before(EXPECTED_ENV, LOWER)],
  ['rule 7: the token at the job level', tokenRule, FEED, after(ENVIRONMENT, JOB_TOKEN)],
  ['rule 7: the token read in a script', tokenRule, FEED, before(COLLECT_RUN, READ_IT)],
  ['rule 7: the step in the rendered workflow', tokenRule, RENDERED, append(STEP)],
  ['rule 7: the token in CI', tokenRule, CI, append(`        env:\n${TOKEN_ENTRY}`)],
  ['rule 7: a comment in CI naming it', tokenRule, CI, before(VERIFY, CI_COMMENT)],
  ['rule 7: the script in the rendered workflow', scriptRule, RENDERED, append(SCRIPT_STEP)],
  ['rule 7: the script in CI', scriptRule, CI, append(`      - run: ${SCRIPT_X}`)],
  ['rule 7: the script in the collect step', scriptRule, FEED, before(COLLECT_RUN, SCRIPT_LINE)],
  // Rule 8: the shared dependency-step rule allows the step its two entries and nothing more.
  ['rule 8: a third secret in the step', dependency, FEED, after(TOKEN_ENTRY, DEPLOY)],
  ['rule 8: the step twice', dependency, FEED, append(STEP)],
  ['rule 8: another command chained', dependency, FEED, swap(RUN, CHAINED)],
  ['rule 8: cross-wired', dependency, FEED, swap(TOKEN_ENTRY, entry('NOTIFIER_TOKEN', 'OTHER'))],
  ['rule 8: the token in the collect step', dependency, FEED, after(DRY_LINE, TOKEN_ENTRY)],
  ['rule 8: the step in the rendered workflow', existing, RENDERED, append(STEP)],
  // Rule 9: the workflow's own settings (added after the review).
  ['rule 9: NODE_OPTIONS at job level', settings, FEED, after(HOOKS_ENTRY, JOB_OPTIONS)],
  ['rule 9: a proxy at workflow level', settings, FEED, after(TZ_ENTRY, WORKFLOW_PROXY)],
  ['rule 9: defaults at job level', settings, FEED, after(JOB_ENV, JOB_DEFAULTS)],
  ['rule 9: defaults at workflow level', settings, FEED, before('jobs:\n', WORKFLOW_DEFAULTS)],
  ['rule 9: a defaults key in a step', settings, FEED, inStep(STEP_DEFAULTS)],
  ['rule 9: a container at job level', settings, FEED, after(JOB_ENV, JOB_CONTAINER)],
  ['rule 9: a container at workflow level', settings, FEED, before('jobs:\n', TOP_CONTAINER)],
  ['rule 9: workflow env as an expression', settings, FEED, swap(WORKFLOW_ENV, ENV_EXPRESSION)],
  ['rule 9: the job env as a flow mapping', settings, FEED, swap(JOB_ENV, ENV_FLOW)],
  ['rule 9: TZ at both levels', settings, FEED, after(HOOKS_ENTRY, '      TZ: UTC\n')],
  ['rule 9: no TZ', settings, FEED, swap(WORKFLOW_ENV, '')],
  ['rule 9: no VP_GIT_HOOKS', settings, FEED, swap(JOB_ENV, '')],
];

describe('0026 criterion 10: each rule fails when it is broken', () => {
  it('the invented set passes every rule, and every existing rule', () => {
    for (const [name, rule] of RULES) expect(rule(SAMPLES), name).toEqual([]);
    expect(existing(SAMPLES)).toEqual([]);
    expect(dependency(SAMPLES)).toEqual([]);
  });

  for (const [label, rule, file, edit] of BREAKS) {
    it(`${label}: caught`, () => {
      expect(rule(SAMPLES)).toEqual([]);
      const source = SAMPLES.get(file) ?? '';
      expect(edit(source), `the edit changes ${file}`).not.toBe(source);
      expect(rule(withEdit(SAMPLES, file, edit))).not.toEqual([]);
    });
  }

  it('without the step, rules 1 to 6 fail and rule 7 and the existing rules pass', () => {
    const without = withEdit(SAMPLES, FEED, swap(STEP, ''));
    for (const [name, rule] of RULES.slice(0, 6)) expect(rule(without), name).not.toEqual([]);
    for (const [name, rule] of RULES.slice(6)) expect(rule(without), name).toEqual([]);
    expect(existing(without)).toEqual([]);
  });

  it('the dependency-step rule refuses the step in any file but collect.yml', () => {
    for (const other of [undefined, RENDERED, CI, 'other.yml']) {
      expect(dependencyStepRule(SAMPLE_FEED, other), String(other)).not.toEqual([]);
    }
  });

  const COMMENT = `      # The ${STEP_NAME} step alone holds NOTIFIER_TOKEN (decision 0026).\n`;
  const BOTH = `${TOKEN_ENTRY}${REPO_ENTRY}`;
  const TIGHT = '          NOTIFIER_TOKEN: ${{secrets.NOTIFIER_TOKEN}}\n';
  const TRAILING = `${TOKEN_ENTRY.trimEnd()} # 0026\n`;
  const accepted: ReadonlyArray<readonly [label: string, file: string, edit: Edit]> = [
    ['a comment beside the step naming the token', FEED, before(NAME, COMMENT)],
    ['the entries in the other order', FEED, swap(BOTH, `${REPO_ENTRY}${TOKEN_ENTRY}`)],
    ['no spaces inside the braces', FEED, swap(TOKEN_ENTRY, TIGHT)],
    ['a trailing comment on an entry', FEED, swap(TOKEN_ENTRY, TRAILING)],
    ['the keys in another order', FEED, swap(`${IF}${SHELL}`, `${SHELL}${IF}`)],
    ['the step with a later step after it', FEED, append('      - run: echo done\n')],
    ['both settings at workflow level', FEED, both(swap(JOB_ENV, ''), after(TZ_ENTRY, HOOKS_UP))],
    ['both settings at job level', FEED, both(swap(WORKFLOW_ENV, ''), after(HOOKS_ENTRY, TZ_DOWN))],
    ['a comment on the job env line', FEED, swap(JOB_ENV, `    env: # settings\n${HOOKS_ENTRY}`)],
  ];
  for (const [label, file, edit] of accepted) {
    it(`${label}: accepted`, () => {
      const variant = withEdit(SAMPLES, file, edit);
      expect(variant.get(file)).not.toBe(SAMPLES.get(file));
      for (const [name, rule] of RULES) expect(rule(variant), name).toEqual([]);
      expect(existing(variant)).toEqual([]);
    });
  }
});
