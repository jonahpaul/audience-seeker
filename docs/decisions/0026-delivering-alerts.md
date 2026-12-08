# 0026: Delivering alerts

Second work item for spec §11, step 9 (§3.3, "Alerts"; §7.3, the notifier token). Contracts C14 and C16, with C23 for the credential. It builds on 0025, which says which alerts are due and writes their text. The owner chose delivery as an issue in the private repository.

## Why this shape

The spec puts delivery "behind a `Notifier` service". This note keeps the seam and moves it: the seam is a file. The run writes the alerts that are due to the private repository, and a separate step of the collection workflow, which loads no dependency code, opens an issue for each one that has no issue yet.

The reason is the token. The step that installs and runs the collector runs code from every dependency, and decision 0007 keeps the deploy key out of it. A notifier inside the collector would put the token in that step. As a file and a script, the token is held by a step that runs one file of this repository and Node's own modules, as the publishing step holds the deploy key.

It also gives "at most once" a plain meaning: an alert was sent when an issue carrying its key exists. Nothing has to be stored about sending, so a failed send is made up by the next run and a run that repeats cannot send twice.

## Part A: the alerts file in a run

Built alone, after 0025 is on `main`: it joins 0021 and 0025.

1. **When events are on** (0021), the run calls `alertsFor` (0025) with the day, the events and the evidence it is about to store, and writes `state/alerts.json`:

   ```json
   {
     "alerts": [
       {
         "body": "…",
         "day": "2031-07-01",
         "event_id": "evt-…",
         "key": "alert-…",
         "kind": "actionable",
         "title": "…"
       }
     ],
     "version": 1
   }
   ```

   Canonical JSON as the other state files, in the order `alertsFor` gives. With no alert due the list is empty.

2. **Write order:** evidence, health, events, signals, alerts, markers, digest, README. A failed write of the file fails the run as any state write does. The file is a pure function of stored state and the day, so the next run writes the same thing.
3. **The run never uses what the file holds.** Like every state file it is written only when its text would change (0021, rule 10), so the run compares the stored bytes with the new ones and does nothing else with them. A file left by an older run, whatever it holds, changes nothing but that.
4. **When events are off**, the file is neither read nor written, and a run is exactly as before.
5. **A dry run writes nothing (C14)**, this file included.
6. **The log** gains one count on `run_finished`, `alerts`, the number of alerts in the file, present only when events are on (C16). The run's summary carries the same number.
7. **The dashboard and the digest are unchanged.**

### Added after the review (part A)

The delivery script refuses the whole file when one alert breaks its limits, so the run never writes such a file.

- **At most 200 alerts** are written, the first 200 in `alertsFor`'s order. The count in the log and the summary is the number written.
- **An alert whose body is over 60,000 characters is left out.** 0025 now caps a body's change lines at ten, so this should not happen; the run does not rely on that.
- **A read error of the file** fails the run before any request, as for every state file.
- More than 200 alerts in two days cannot be reached by one subject's events; the delivery step sends five in a run. It is a bound, not a queue.

### Acceptance criteria, part A

1. Events off: no file, and every existing run test gives the same files, summary and log lines.
2. Events on, nothing due: the file with an empty list. A second run with nothing changed leaves it byte-identical.
3. An event that becomes actionable in a run: the file holds its alert, equal to what `alertsFor` gives for the stored state.
4. A dry run: no file written; an existing file untouched.
5. A file with wrong or hostile content before the run: the run is unaffected and replaces it.
6. The write order, and each failed write before and at this file: what is on disk afterwards, and that the next run gives the same file.
7. The log line holds the count and no text of an alert.

## Part B: the delivery script and its step

Independent of `src/`: it depends only on the file format above.

### Interface

```js
// scripts/notify-issues.mjs — Node's own modules only; no import from the project or node_modules
export const deliver: (input: {
  folder: string;      // the private checkout
  token: string;       // '' when not set
  repo: string;        // 'owner/name'
  dryRun: boolean;
  now: number;         // milliseconds
  fetch: typeof fetch; // injected, so tests use no network
}) => Promise<{
  result: 'ok' | 'dry_run' | 'no_file' | 'no_token' | 'invalid_file' | 'invalid_repo' | 'list_failed' | 'send_failed';
  // the command form may also print 'crashed'
  due: number; already: number; sent: number; deferred: number; stale: number;
  status: number | null; // the HTTP status of the request that failed
}>;
```

Run as `node scripts/notify-issues.mjs FOLDER`, it reads `NOTIFIER_TOKEN`, `PRIVATE_REPO` and `CIVIC_DRY_RUN` from the environment, calls `deliver` with the real clock and `fetch`, prints the result as one line of JSON with `"event":"alerts"` first, and exits 0 for `ok`, `dry_run`, `no_file` and `no_token`, and 1 for the rest.

### Rules

1. **Order of refusals**, each before any request: a dry run (`dry_run`); no `state/alerts.json` in the folder (`no_file`); a file that is not valid (`invalid_file`); no alert due after rule 3 (`ok`, all counts zero or `stale`); no token (`no_token`, with `due` counted); a repository name that is not `owner/name` in the service's characters (`invalid_repo`).
2. **The file is data from a step that ran dependency code, so it is checked whole before use.** It must be a regular file, not a link, of at most one megabyte, the JSON of the format above with no other key, at most 200 alerts. For each alert: the key has its form (`alert-` and 24 lower-case hex characters) and no two alerts share one; the day is a real date; the title is exactly one of 0025's four forms for that kind with a date in one of its three forms; the body is text of at most 60,000 characters that holds the key. One bad alert makes the whole file invalid: nothing is sent.
3. **Stale alerts are skipped.** An alert whose day is more than three days before the day of `now` in UTC, or after the day following it, is counted as `stale` and not sent.
4. **Already sent.** The script lists the repository's issues changed in the last seven days, open and closed, 100 to a page, at most five pages. An alert is already sent when a listed issue's body holds its key. If a request of the listing fails, or the fifth page is full, nothing is sent (`list_failed`): the script cannot show that it would send only once.
5. **Sending.** For each alert not yet sent, in the file's order, one issue with the alert's title and body. At most five in one run; the rest are counted as `deferred` and go with the next run. The first failure stops the run (`send_failed`).
6. **Requests** go to `https://api.github.com` only, with the token in the `Authorization` header, the service's JSON media type and version header, and a fixed neutral client name. A redirect is an error, so the token never follows one to another host. Each request has a limit of 20 seconds. Nothing is retried.
7. **What is printed (C16).** The one line of counts, the result word and the failing status. Never a title, a body, a key, an event id, the repository's name, the token, a response body or an error message. An unexpected error prints the same line with the result that fits and nothing else.
8. **What is touched.** The script reads the one file and nothing else in the folder, writes no file, runs no command, and reads no other environment variable.
9. **Alerts are off until the token exists.** Without it the step says `no_token` and passes, so the workflow is the same before and after the owner creates the token.

### The step

In `collect.yml` only, after `Publish`, so an alert is sent only for state that reached the private repository:

- It runs under the same condition as `Publish` (not in a dry run), with `shell: sh`.
- Its environment holds `NOTIFIER_TOKEN` and `PRIVATE_REPO` from the secrets and nothing else: no deploy key, no source key.
- It runs `node scripts/notify-issues.mjs` on the private folder, in an empty environment, and nothing else: no install, no `vp`, no package script.
- No other step and no other workflow names `NOTIFIER_TOKEN`. The rendered-page workflow writes the same file and sends nothing; its alerts go with the next run of `collect.yml`.
- The job's time limit is unchanged.

### Acceptance criteria, part B

1. Each refusal of rule 1, in order, with a `fetch` that fails the test if it is called.
2. Rule 2: each way a file can be invalid, one per row, including a link, an oversized file, an extra key, two alerts with one key, a title with other text, a title of another kind, and a body without the key. One bad alert among good ones sends nothing.
3. Rule 3 at each edge of the span.
4. Rule 4: a key found in an open issue, in a closed one, on the second page; a failed first page; a failed later page; five full pages; a listed item with no body.
5. Rule 5: none, one, five and seven due; a failure at the first and at the third; the order; the title and body sent are the file's, byte for byte.
6. Rule 6: the host, the path with the repository's name, the method and headers of each request; a `fetch` that reports a redirect gives a failure and no second request; the time limit is passed to `fetch`.
7. Rule 7: with hostile text and planted markers in every field, in the repository name, in the token and in the listing's answers, the printed line holds none of them; an error thrown by `fetch` with a marker in its message prints none of it.
8. Run as a command: the exit status and the one line for a dry run, no file, an invalid file and no token, with no request possible.
9. The script's text imports only `node:` modules.
10. The workflow: the step's place, condition, shell, environment and command; the token named nowhere else in any workflow; every existing workflow rule still passes.

### Settled while the tests were written (part B)

- **The step** has only the keys `name`, `if`, `shell`, `env` and `run`, and its `run` is one line (see "Added after the review" for the line).
- **The existing workflow rules** that say which steps may hold a secret gain one exemption, and nothing else in them changes: in `collect.yml` only, the one step that runs exactly that command may hold `NOTIFIER_TOKEN` and `PRIVATE_REPO`, each under its own name in its own `env:`.
- **The token's name and the script's name** appear nowhere else in any workflow, in any letter case; a comment in `collect.yml` may name them.
- **A key counts as sent** only when it is in an issue's body; a key in a title does not count.
- **The listing** asks for issues changed since exactly seven days before `now`. An answer that is a redirect, or is not a list, is a failed listing.
- **The request that opens an issue** carries the title and the body and nothing else.
- **The repository name** `owner/..` and the like are refused.
- **The script's text** names no function that writes, renames or removes a file, and reads no environment variable but its three.
- **Not pinned by a test:** the 20 seconds themselves (only that a limit is passed); a file between one million bytes and one megabyte; the path being a folder or a broken link.

### Added after the review (part B)

The review found the token's handling and the file checks sound, and these gaps.

- **The step starts Node in an empty environment.** Its command is now

  ```
  /usr/bin/env -i PATH=/usr/local/bin:/usr/bin:/bin NOTIFIER_TOKEN="$NOTIFIER_TOKEN" PRIVATE_REPO="$PRIVATE_REPO" node scripts/notify-issues.mjs "$RUNNER_TEMP/private"
  ```

  The earlier step can leave variables for later steps. With `NODE_OPTIONS` it could make Node load other code beside the token, and with a proxy and a certificate setting it could have the token read on its way. An empty environment closes both, as the publishing script's `env -i` does for git. `env` is named by its full path, so the shell does not look it up on a `PATH` an earlier step could have added to. The fixed `PATH` takes the runner image's own Node, not the toolchain's launcher; the script needs Node 20 or later and says `crashed` on anything older.

- **The workflow's own settings cannot reach the step either.** In `collect.yml` the `env:` of the workflow and of the job hold exactly `TZ` and `VP_GIT_HOOKS`, and the file has no `defaults:` key and no `container:` key, which would run the step inside an image of the editor's choosing. Before this item no step with a secret ran Node, so these were not rules.
- **The listing follows the service's own word for "more".** There is a next page when the answer's `Link` header names one or the page is full. After the fifth page, a next page means `list_failed`.
- **A body is sent as well-formed text.** A lone surrogate, which the file can hold as an escape, is replaced by U+FFFD before sending, so one unreadable character cannot make the service refuse an alert on every run.
- **`crashed`.** An error that escapes `deliver` in the command form prints the one line with the result `crashed` and zero counts, and exits 1.
- **Tests added:** the exit status of every result that fails; the exact set of the listing's query parameters; that no request's address holds the token.

### What this design cannot prevent

The step that ran dependency code can still change the checkout's copy of the script, or the machine's Node, or what the step's shell loads when it starts, before this step runs; a hosted runner lets its user do anything. The token is also in the argument list of `env` for the moment before Node starts, readable by the machine's own user, who could read the step's environment as well. The publishing step has the same exposure for the deploy key, and the spec's §7.3 accepts it for that key; its paragraph now names the token too. What limits the damage is the token itself: one repository, issues only, with an expiry date.

## The credential (spec §7.3, C23)

`NOTIFIER_TOKEN`: a fine-grained token made by the owner, limited to the private repository, with read and write on issues and nothing else, and an expiry date. It is stored as a secret of the collection environment. The spec's table already lists it; its row gains the secret's name and the step's name.

## Changes to the spec and the instructions, with this item

- §3.3 "Alerts": delivery is the file and the step, not a service inside the collector; the reason above in one sentence.
- §7.3: the token's row names `NOTIFIER_TOKEN` and the `Send alerts` step.
- `CLAUDE.md`: the `src/notify/` line and the credentials rule say the same.

## Limits

- A body the collector's dependencies had altered would still be sent, if it passes rule 2. It goes to the owner's private repository only.
- If the owner edits the key out of an issue within seven days, the alert is sent again.
- An alert waits for the next run when more than five are due or a request fails. An alert the service refuses blocks the ones after it, and fails the step each run, until it is stale.
- The script sends the service's 2022-11-28 version header. The service lists a newer one; the older will be retired one day.

## Out of scope

- Email.
- Closing or updating an issue when the event changes again: each change is its own alert.
- Labels.
