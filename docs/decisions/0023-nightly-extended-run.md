# 0023: The nightly extended run

Spec §11, step 11, and §9 "Extended and operational workflows". It is a workflow, so it is a consequential item. It depends on nothing in steps 8 to 10.

## Why

The gate runs every property 100 times with one fixed seed, so that a pass or a failure is the same on every machine. That also means the same 100 cases are tried for ever. The nightly run tries the whole default suite with 1000 runs and a seed that changes each day, to find the input nobody listed. On 2026-12-08 the whole suite at 1000 runs took 8 seconds on the lead's machine.

## What is added

One workflow file, `.github/workflows/extended.yml`. No source file, script, dependency or other workflow changes.

## Rules

1. **When it runs.** Once a night on a schedule, and when started by hand. Never on a push or a pull request: a failed extended run is something to look into, not a condition for merging.
2. **The seed.** Started by hand with a seed, it uses that seed. Otherwise the seed is the UTC date of the run as a number, `YYYYMMDD`. Either way the seed is an integer from 0 to 2147483647; anything else given by hand fails the run before any test.
3. **The runs.** `PBT_RUNS` is 1000, or the number given by hand, a whole number from 1 to 1000.
4. **What it runs.** `vp test run`, the default suite, with `TZ=UTC`, `PBT_SEED` and `PBT_RUNS` set, on the same frozen toolchain as CI: the same pinned actions, the pinned Node from `.node-version`, `vp install --frozen-lockfile`.
5. **It reports what it used.** Before the tests, one line with the seed and the runs in effect, so that a failure can be replayed with `PBT_SEED=… PBT_RUNS=… vp test run`. The line holds the two numbers and nothing else.
6. **Text given by hand is data.** The two inputs reach the shell only as environment variables and are checked against a pattern of digits before use. They are never written into a script by the workflow's template syntax.
7. **No rights and no secrets.** `permissions: contents: read`. No secret, no environment, no deploy key, no `sudo`, no cache written. It never checks out the private repository and never runs the collector.
8. **One job**, `extended`, on the same runner image as CI, with a time limit of 20 minutes, in its own concurrency group; a second start waits for the first.
9. **A failure is visible.** The job fails when a test fails, so the owner is told by the usual notice. Nothing is retried.
10. **The existing workflow rules hold** for the new file as for the others: every action pinned to a full commit, credentials not kept by the checkout, and the rest of the rules in `tests/support/workflow-rules.ts`.

## Acceptance criteria

1. The file's triggers are exactly a schedule and a manual start with two optional inputs.
2. The permissions, and the absence of secrets, environments, `sudo`, the private repository and the collector.
3. The actions are the ones CI uses, at the same commits; the install is frozen.
4. The seed and runs: the default seed comes from the UTC date; an input is used when given; both are checked as digits within their ranges before any test runs; neither input appears inside a script through the template syntax.
5. The test step runs `vp test run` with `TZ`, `PBT_SEED` and `PBT_RUNS` set from the checked values.
6. The report line comes before the test step.
7. Every existing rule that is applied to all workflow files passes for the new file.
8. The seed check itself, taken out of the workflow as text and run in a shell with sample inputs: an empty input gives the date; `0`, `2147483647` and `424242` are accepted; `-1`, `2147483648`, `1e3`, `12 34`, `$(id)` and a line break are refused. For the runs: `1` and `1000` are accepted; `0`, `1001` and `1.5` are refused.

## Settled while the tests were written

- **The inputs** are `seed` and `runs`, both text, both optional, with no default.
- **The check step** is named `Check the seed and the runs`. It gets the two inputs as the environment variables `INPUT_SEED` and `INPUT_RUNS`, is plain POSIX shell, and on success appends `PBT_SEED=<n>` and `PBT_RUNS=<n>` to the file named by `GITHUB_ENV` and prints one line, `extended: seed=<n> runs=<n>`. That line is rule 5's report. On a refusal it exits with an error, writes nothing and prints no report line.
- **No other line** of the file reads an input or names `GITHUB_ENV`, `PBT_SEED` or `PBT_RUNS`.
- **The actions** are those of CI's `verify` job that come before its frozen install, in the same order, at the same commits and with the same settings, except that the pnpm store is not cached (`cache: false`) and the history is not fetched in full.
- **The test step** runs `vp test run` and nothing else. The install is its own step.
- **No conditions.** No `if:` and no `continue-on-error` anywhere in the file.
- **The second start waits:** the concurrency group does not cancel a run in progress.

## Added after the review

- **The runs stop at 1000.** Each test has five seconds. On the lead's machine the suite passed at 5000 runs and two properties ran out of time at 10000; a hosted runner is several times slower. A run that fails on time looks like any other failure and gives no counterexample to replay, so the limit is the default itself, and a number given by hand can only be lower. Raising it means giving the extended run its own time limit, which is a later change.
- **The check runs in the shell it is tested in.** The step sets `shell: sh`, and the tests run its script with `sh`.
- **A refusal never repeats the input**, on either output, so a hand-given value cannot write a command into the log.
- **The inputs are read in two lines only.** The file holds no other `${{` than the two lines that pass `inputs.seed` and `inputs.runs` into the check step's environment.
- **Leading zeros** are dropped before the range check: `0042` is 42, and `000` is 0.
- **Three starts.** The service keeps one run waiting for a group. If a run is in progress and one started by hand is waiting, the nightly start replaces the waiting one. The workflow says so in a comment.

## Out of scope

- Mutation testing (phase 4).
- Adding a found counterexample to the default suite: a person reviews it first.
- The browser tier.
