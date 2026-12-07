// Workflow rules: docs/decisions/0007-entry-point-and-schedule.md, acceptance criterion 6, from
// spec §7.3 ("Collection job" and "Further rules for every workflow").
//
// Every `.yml` file in .github/workflows/ is read at run time and each rule is applied to its
// text. The rules themselves live in tests/support/workflow-rules.ts (line-based, no YAML
// parser), so that other workflow tests can reuse them. Each rule is also applied to a small
// hand-written workflow, compliant and then broken, so the rules are proven without the real
// files. All names below are invented.
import { existsSync, readdirSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  checkoutRule,
  collectJobRule,
  collectStepRule,
  debugRule,
  dependencyStepRule,
  GENERAL_RULES,
  interpolationRule,
  permissionsRule,
  pinnedRule,
  readWorkflow,
  type Rule,
  secretsRule,
  triggersRule,
  WORKFLOWS,
} from '../support/workflow-rules.js';

const FILES: ReadonlyArray<string> = existsSync(WORKFLOWS) ? readdirSync(WORKFLOWS).sort() : [];
const YAML_FILES = FILES.filter((name) => /\.ya?ml$/.test(name));

describe('criterion 6: the rules hold for every workflow file', () => {
  it('the folder holds ci.yml and collect.yml', () => {
    expect(YAML_FILES, 'ci.yml is missing').toContain('ci.yml');
    expect(YAML_FILES, 'collect.yml is missing').toContain('collect.yml');
  });

  // Each rule is told the file's name: 0015, part B, allows the source keys in collect.yml only.
  for (const name of YAML_FILES) {
    for (const [ruleName, rule] of GENERAL_RULES) {
      it(`${name}: ${ruleName}`, () => {
        expect(rule(readWorkflow(name) ?? '', name)).toEqual([]);
      });
    }
  }

  const collectRules: ReadonlyArray<readonly [name: string, rule: Rule]> = [
    ['the one job, collect, names the collect environment', collectJobRule],
    ['the step that runs vp run collect holds no secret but the source keys', collectStepRule],
  ];
  for (const [ruleName, rule] of collectRules) {
    it(`collect.yml: ${ruleName}`, () => {
      const source = readWorkflow('collect.yml');
      expect(source, 'collect.yml is missing').not.toBeNull();
      expect(rule(source ?? '', 'collect.yml')).toEqual([]);
    });
  }

  // A copy of each real file with one rule broken fails that rule.
  const copies: ReadonlyArray<readonly [label: string, rule: Rule, from: RegExp, to: string]> = [
    ['permissions widened', permissionsRule, /^ {2}contents: read$/m, '  contents: write'],
    ['an action moved to a tag', pinnedRule, /@[0-9a-f]{40}/, '@v9'],
    ['credentials kept', checkoutRule, /persist-credentials: false/, 'persist-credentials: true'],
  ];
  for (const name of YAML_FILES) {
    for (const [label, rule, from, to] of copies) {
      it(`a copy of ${name} with ${label} fails the rule`, () => {
        const source = readWorkflow(name) ?? '';
        const broken = source.replace(from, to);
        expect(broken, `${name} has nothing to break`).not.toBe(source);
        expect(rule(broken)).not.toEqual([]);
      });
    }
  }
});

const SHA = '0123456789abcdef'.repeat(3).slice(0, 40);

// A compliant workflow, shaped like the collection job of the note.
const SAMPLE = `name: sample
on:
  schedule:
    - cron: '7,37 * * * *'
  workflow_dispatch:
    inputs:
      dry_run:
        type: boolean
permissions:
  contents: read
jobs:
  collect:
    runs-on: ubuntu-24.04
    environment: collect
    env:
      TZ: UTC
    steps:
      - uses: actions/checkout@${SHA} # v9
        with:
          persist-credentials: false
      - name: Clone
        env:
          SAMPLE_SSH: \${{ secrets.SAMPLE_SSH }}
        run: |
          eval "$(ssh-agent -s)" > /dev/null
          git clone --quiet "$SAMPLE_REMOTE" "$RUNNER_TEMP/private"
      - uses: example-org/setup-tool@${SHA}
      - name: Collect
        if: \${{ github.event_name == 'schedule' || inputs.dry_run }}
        env:
          CIVIC_DRY_RUN: \${{ inputs.dry_run && '1' || '0' }}
        run: |
          set -eu
          vp install --frozen-lockfile
          vp run collect
      - name: Publish
        if: \${{ !inputs.dry_run }}
        env:
          SAMPLE_SSH: \${{ secrets.SAMPLE_SSH }}
        run: sh scripts/collect-publish.sh "$RUNNER_TEMP/private" "$SAMPLE_REMOTE"
`;

const STORED_REF = '${{ secrets.SAMPLE_SSH }}';
const EXTRA_JOB = 'jobs:\n  other:\n    runs-on: ubuntu-24.04\n';

// One break per rule: the sample passes every rule, and a copy with `from` replaced by `to`
// fails the rule named.
const BREAKS: ReadonlyArray<readonly [name: string, rule: Rule, from: string, to: string]> = [
  ['permissions', permissionsRule, '  contents: read', '  contents: write'],
  ['secrets', secretsRule, '      TZ: UTC', `      TZ: ${STORED_REF}`],
  ['pinned actions', pinnedRule, `checkout@${SHA}`, 'checkout@v9'],
  ['triggers', triggersRule, '  workflow_dispatch:', '  pull_request_target:'],
  ['interpolation', interpolationRule, 'vp run collect', 'vp run "${{ inputs.dry_run }}"'],
  ['checkout', checkoutRule, 'persist-credentials: false', 'persist-credentials: true'],
  ['debug', debugRule, 'set -eu', 'set -eux'],
  ['dependency step', dependencyStepRule, 'CIVIC_DRY_RUN:', `TZ: ${STORED_REF}\n          X:`],
  ['collect job', collectJobRule, 'jobs:\n', EXTRA_JOB],
  ['collect step', collectStepRule, 'CIVIC_DRY_RUN:', `TZ: ${STORED_REF}\n          X:`],
];

describe('criterion 6: each rule fails when it is broken', () => {
  for (const [name, rule, from, to] of BREAKS) {
    it(`${name}: the sample passes, and a copy with the rule broken fails`, () => {
      expect(rule(SAMPLE)).toEqual([]);
      expect(SAMPLE.includes(from), `the sample holds ${JSON.stringify(from)}`).toBe(true);
      expect(rule(SAMPLE.replace(from, to))).not.toEqual([]);
    });
  }

  // The sample stands for collect.yml (0015, part B, review: the environment rule needs the name).
  it('every general rule passes the sample', () => {
    for (const [name, rule] of GENERAL_RULES) expect(rule(SAMPLE, 'collect.yml'), name).toEqual([]);
  });
});
