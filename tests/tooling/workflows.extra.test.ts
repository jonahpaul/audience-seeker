// The collection job's wiring, beyond tests/tooling/workflows.test.ts (docs/decisions/0007,
// "Workflow").
//
// The publish step must run on every scheduled tick and be skipped only on a manual dry run, so
// its condition is held to one exact text. The check itself lives in
// tests/support/workflow-wiring.ts, so that it can be applied to other collection workflows.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';

import { EXPECTED_ENV, PUBLISH_IF, wiringProblems } from '../support/workflow-wiring.js';

const read = (path: string): string =>
  readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const WORKFLOW = read('.github/workflows/collect.yml');
const WRAPPER = read('scripts/collect-ssh.sh');

describe('collect.yml: the publish wiring (docs/decisions/0007)', () => {
  it('the workflow as written has none of the problems', () => {
    expect(wiringProblems(WORKFLOW, WRAPPER)).toEqual([]);
  });

  const breaks: ReadonlyArray<readonly [label: string, from: string, to: string]> = [
    [
      'a publish condition that is false on a schedule',
      '!inputs.dry_run',
      'inputs.dry_run == false',
    ],
    ['a second publish condition', PUBLISH_IF, `${PUBLISH_IF}\n        if: false`],
    ['a dry-run value that is always 1', "inputs.dry_run && '1' || '0'", "'1'"],
    ['a dry-run value that is 1 when the input is empty', "&& '1' || '0'", "&& '0' || '1'"],
    ['the cloned commit not passed on', `${EXPECTED_ENV}\n`, ''],
    ['the cloned commit from another output', 'outputs.expected_head', 'outputs.head'],
    ['the clone step without its id', '        id: clone\n', ''],
    [
      'a condition on the clone step',
      '        id: clone\n',
      '        id: clone\n        if: false\n',
    ],
    [
      'a condition on the job',
      '    environment: collect\n',
      '    environment: collect\n    if: false\n',
    ],
  ];
  for (const [label, from, to] of breaks) {
    it(`a copy with ${label} is caught`, () => {
      expect(WORKFLOW.includes(from), `the workflow holds ${JSON.stringify(from)}`).toBe(true);
      expect(wiringProblems(WORKFLOW.replace(from, to), WRAPPER)).not.toEqual([]);
    });
  }

  it('a wrapper that writes another output name is caught', () => {
    const wrapper = WRAPPER.replace("'expected_head=%s\\n'", "'head=%s\\n'");
    expect(wrapper).not.toBe(WRAPPER);
    expect(wiringProblems(WORKFLOW, wrapper)).not.toEqual([]);
  });
});
