// The publish wiring of a collection workflow (docs/decisions/0007, "Workflow"). Moved here from
// tests/tooling/workflows.extra.test.ts unchanged, so that the same check can be applied to more
// than one collection workflow.
//
// The publish step must run on every scheduled tick and be skipped only on a manual dry run, so
// its condition is held to one exact text: a condition that is false whenever `inputs` is empty
// (as on a schedule) would leave the job green with nothing ever published. The same goes for
// the dry-run value given to the collect step. The publish step must also receive the commit
// the clone step recorded, under the output name the wrapper script writes.
//
// The check is line-based on the two-space indentation the formatter keeps: steps start with
// `      - ` at column 6 and a step's keys sit at column 8, its `env:` entries at column 10.

export const PUBLISH_IF = '        if: ${{ !inputs.dry_run }}';
export const DRY_RUN_ENV = "          CIVIC_DRY_RUN: ${{ inputs.dry_run && '1' || '0' }}";
export const EXPECTED_ENV = '          EXPECTED_HEAD: ${{ steps.clone.outputs.expected_head }}';
export const CLONE_RUN = '        run: sh scripts/collect-ssh.sh clone "$RUNNER_TEMP/private"';
export const PUBLISH_RUN = '        run: sh scripts/collect-ssh.sh publish "$RUNNER_TEMP/private"';

/** The steps of the file, each as its lines, comments and blank lines dropped. */
const stepsOf = (source: string): ReadonlyArray<ReadonlyArray<string>> => {
  const steps: Array<Array<string>> = [];
  let current: Array<string> | null = null;
  for (const raw of source.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const text = line.trim();
    if (text === '' || text.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 6 && text.startsWith('- ')) {
      current = [line.replace(/^ {6}- /, '        ')];
      steps.push(current);
    } else if (indent <= 6) {
      current = null;
    } else if (current !== null) {
      current.push(line);
    }
  }
  return steps;
};

const indexOf = (
  steps: ReadonlyArray<ReadonlyArray<string>>,
  test: (step: ReadonlyArray<string>) => boolean,
): number => steps.findIndex(test);

/** What is wrong with the wiring of a collection job; empty when it is right. */
export const wiringProblems = (source: string, wrapper: string): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  const steps = stepsOf(source);
  const clone = indexOf(steps, (step) => step.includes(CLONE_RUN));
  const collect = indexOf(steps, (step) => step.some((line) => line.includes('vp run collect')));
  const publish = indexOf(steps, (step) => step.includes(PUBLISH_RUN));
  if (clone === -1 || collect === -1 || publish === -1) return ['a step is missing'];
  if (!(clone < collect && collect < publish)) problems.push('the steps are out of order');

  const conditions = (index: number): ReadonlyArray<string> =>
    (steps[index] ?? []).filter((line) => /^ {8}if:/.test(line));
  if (conditions(clone).length > 0) problems.push('the clone step has a condition');
  if (conditions(collect).length > 0) problems.push('the collect step has a condition');
  const publishIf = conditions(publish);
  if (publishIf.length !== 1 || publishIf[0] !== PUBLISH_IF) {
    problems.push('the publish condition is not exactly !inputs.dry_run');
  }
  if (!(steps[collect] ?? []).includes(DRY_RUN_ENV)) {
    problems.push('the dry-run value is not the expected expression');
  }
  if (!(steps[clone] ?? []).includes('        id: clone'))
    problems.push('the clone step has no id');
  const ids = steps.filter((step) => step.some((line) => /^ {8}id: clone\s*$/.test(line)));
  if (ids.length !== 1) problems.push('the clone id is not unique');
  if (!(steps[publish] ?? []).includes(EXPECTED_ENV)) {
    problems.push('the publish step does not receive the cloned commit');
  }
  if (!wrapper.includes("printf 'expected_head=%s\\n'")) {
    problems.push('the wrapper does not write the expected_head output');
  }
  // A condition on the job or the workflow could skip everything.
  if (source.split('\n').some((line) => /^ {0,4}if:/.test(line))) {
    problems.push('a condition above the steps');
  }
  return problems;
};
