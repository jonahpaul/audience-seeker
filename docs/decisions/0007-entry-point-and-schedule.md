# 0007: Entry point and the scheduled collection job

Work item for build step 7 (spec §11). Contracts: C14, C16, C22, C23. Spec sections: §3.1, §7.3 ("Collection job" and the rules for every workflow), §9. Builds on 0006.

After this item the collector runs every 30 minutes from the public repository's workflow and commits its results to the private repository. The JSON-API adapter follows as its own item: the sources that need it also publish a feed, so it does not hold up the first scheduled run.

## Entry point (`src/main.ts`)

```ts
export interface MainOptions {
  readonly root: string | undefined; // the private checkout; from CIVIC_PRIVATE_DIR
  readonly dryRun: boolean; // from the --dry-run argument or CIVIC_DRY_RUN=1
}
/** Runs one collection and gives the process exit code. Never fails. */
export declare const program: (
  options: MainOptions,
) => Effect.Effect<number, never, Fetcher | LogSink>;
```

- `program` provides the store itself: `StoreLive(root)`, or `StoreDryRun(root)` when `dryRun` is set (C14).
- Exit codes: 0 when the run finished, whatever happened to single sources; 2 for a configuration failure, including `root` missing, empty, relative or not an existing folder; 3 for a storage failure; 4 for anything else, including a defect. The code is the only signal of a failed run: nothing but the logger's lines goes to standard output, and nothing goes to standard error (C16). A defect's message is never printed, because it can hold fetched or configured text.
- When the file is run directly it reads the environment and arguments, provides `FetcherLive` and a `LogSink` that writes lines to standard output (`src/layers/log-stdout.ts`), runs `program` and exits with its code. An argument other than `--dry-run` is exit code 2.
- `package.json` gets a `collect` script so the job is started with `vp run collect`. The implementer chooses how the TypeScript entry point is executed (run directly, or bundled first) after trying both with the installed toolchain; no new dependency, and it must work from a frozen install on the CI runner.

Settled with the tests:

- A `root` that is a file, not a folder, is exit code 2. A relative `root` is refused, not resolved against the working folder.
- A defect in the log sink does not stop the run and prints nothing.
- "Nothing printed" includes the console methods, not only the two output streams.
- For the defect path, `src/main.ts` also exports `programWith(options, storeLayer)`, which `program` calls with the store it builds; tests use it to supply a store that dies.

## Publishing script (`scripts/collect-publish.sh`)

`sh scripts/collect-publish.sh RUN_DIR REMOTE` publishes the result of a run. It is the only step that holds the deploy key after dependency code has run, so it trusts nothing in `RUN_DIR` except the data files.

1. Clone `REMOTE` afresh into a new temporary folder (shallow, quiet). The commit that the run started from is passed in as `EXPECTED_HEAD`; if the fresh clone is at a different commit, someone else pushed while the run was going, and the script fails without publishing. The next tick starts from the new commit.
2. Copy exactly `README.md`, `state/` and `digest/` from `RUN_DIR` into the fresh clone, replacing what is there. Nothing is ever deleted: a run never removes a stored file, so a file that is in the clone under `state/` or `digest/` and missing from `RUN_DIR` means the run folder is broken, and the script fails. Nothing else in `RUN_DIR` is read: not its `.git` folder, its configuration or its hooks. A symbolic link, or anything that is not a regular file or a folder, anywhere under those three paths fails the script before anything is committed.
3. If the fresh clone shows no change, say so and exit 0 without a commit.
4. Otherwise commit as a fixed generic author with the fixed message `collect: update`, and push to the branch that was cloned. Hooks are off for the commit and the push.
5. Output is counts and fixed words only: never a path, a file name, the remote or anything from a file (C16). The output of git and of every file command (`cp`, `rm`, `mkdir`, `find`) is discarded, including error output. No `set -x`.
6. Any failing step exits non-zero. A push that is rejected because the remote moved is a failure; the next tick publishes.

`scripts/collect-publish.selftest.mjs` (run with `node --test`, added to the gate) proves the above against a local bare repository: a changed state file is pushed; a file outside the three paths is not pushed; a symbolic link under `state/` fails with nothing pushed; a hook and a `core.sshCommand` planted in `RUN_DIR/.git` are not run; no change makes no commit; the script's output holds none of the file names or the remote's path.

## Workflow (`.github/workflows/collect.yml`)

- Triggers: `schedule` at minutes 7 and 37 of every hour, and `workflow_dispatch` with one boolean input `dry_run`.
- Top level `permissions: contents: read`. One job, `collect`, on the same runner image as CI, `timeout-minutes: 10`, `environment: collect`, concurrency group `collect` without cancelling a run in progress.
- No secret in workflow-level or job-level `env`. Each secret is in the `env` of the one step that needs it.
- Steps, in the order of spec §7.3:
  1. Check out this repository at a pinned action SHA with `persist-credentials: false`.
  2. Clone the private repository into `$RUNNER_TEMP/private`, and give the commit it is at to the publish step as a step output. This step alone gets the deploy key and the repository name. The key goes into an SSH agent started in the step and killed at its end; it is never written to disk. GitHub's host keys are pinned in a `known_hosts` file written by the step, and `StrictHostKeyChecking` is on.
  3. Set up the toolchain and `vp install --frozen-lockfile`, then `vp run collect` with `CIVIC_PRIVATE_DIR` pointing at the clone. No secret in this step's environment and no key on the runner. The `dry_run` input reaches the script through `env`, never by interpolation into the script text.
  4. Unless it is a dry run: `sh scripts/collect-publish.sh` with a fresh agent holding the key, as in step 2.
- No step that runs dependency code (`vp`, `pnpm`, `npm`, `npx`, `node`, `corepack`) has a secret. No `permissions:` below the top level.
- Every `uses:` is pinned to a full commit SHA. No `pull_request_target`, no `workflow_run`, no `${{ github.event.* }}` or `${{ inputs.* }}` inside a `run:` script, no step debug logging.
- A failed run fails the job, so the owner is told by GitHub's own notification.

`tests/tooling/workflows.test.ts` checks the rules above by reading every file in `.github/workflows/`: top-level permissions, no secret outside step-level `env`, every action pinned to 40 hexadecimal characters, the forbidden triggers and interpolations absent, `persist-credentials: false` on every checkout, the step that runs `vp run collect` has no `secrets.` reference, and `collect.yml` names the `collect` environment.

## Owner actions (not done by agents)

**Order matters.** The `collect` environment, its branch rule and its secrets must exist before `collect.yml` reaches `main`. A workflow that names an environment which does not exist makes the service create it with no branch rule, and the schedule starts as soon as the file is on `main`.

The deploy key pair, the `collect` environment limited to `main`, and its two secrets are created by the owner: `PRIVATE_DEPLOY_KEY` (the private half of the key) and `PRIVATE_REPO` (the private repository as `owner/name`). The private repository needs `config/sources.json` and `config/subject.json` before the first run. Scheduled workflows in a public repository stop after 60 days without repository activity; a commit or a manual re-enable restarts them.

## Acceptance criteria

1. `program` with a test fetcher and a temporary folder holding the fixture configuration: exit code 0, the five files are written under the folder, and the captured log lines are the run's lines only.
2. `program` with `dryRun`: exit code 0, the same log lines, and no file in the folder is created or changed (C14).
3. Exit code 2 for `root` undefined, empty, relative, missing on disk, and for a configuration file that is missing or invalid; 3 when a state file does not decode; in each case nothing is written and no line other than the logger's appears.
4. A store whose read dies with a defect whose message holds a unique token: exit code 4 and the token is in no output. (A defect inside one source's fetch is that source failing, by 0006, and the exit code stays 0.)
5. The publishing script's self-test, as listed above, passes and is part of `vp run verify`.
6. The workflow rule test passes for `ci.yml` and `collect.yml`, and fails when each rule is broken in a copy of the file.
7. After the owner's actions: one manual dry run and one real run from the workflow. The lead reads the public log of both and confirms it holds only the logger's lines and fixed words (spec §11 step 7).
