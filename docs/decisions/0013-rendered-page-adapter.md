# 0013: Rendered-page adapter

Work item for build step 13 and contracts C03, C08, C12, C16 and C18. It reuses 0011 (the page adapter) for parsing.

**Status: approved by the owner on 2026-12-05**, including the dependency, the browser download and the second workflow listed under "Sign-off". It is built in two parts (see "Parts").

## Why

Some listing pages hold no entries in the HTML they send: a script builds the list after the page loads, over a connection the page opens itself. The fetcher gets an empty shell. Reading such a page needs a browser to run it.

## Design

The browser's only job is to turn an address into the HTML of the finished page. Everything after that is the page adapter of 0011, unchanged: the same selectors, the same nesting scan, the same key and link rules, the same limit of 500 entries.

```ts
// src/domain/config.ts
export type AdapterType = 'json-api' | 'feed' | 'page' | 'rendered-page';
export interface RenderMapping {
  readonly waitFor: string; // CSS selector that must appear before the page is read
}
// Source gains: readonly render?: RenderMapping; a rendered-page source has both `page` and `render`.

// src/services/renderer.ts
export interface RenderRequest {
  readonly url: string;
  readonly waitFor: string;
}
export type RenderFailure = {
  readonly _tag: 'RenderFailure';
  readonly errorClass: 'network' | 'timeout' | 'too_large' | 'internal';
};
export class Renderer extends Context.Service<
  Renderer,
  {
    readonly render: (request: RenderRequest) => Effect.Effect<string, RenderFailure>;
  }
>() {}
```

Configuration (`config/sources.example.json` gets an invented example):

```json
{
  "id": "src-006",
  "status": "active",
  "adapter": "rendered-page",
  "url": "https://permits.harborvale.example/list",
  "cadence_minutes": 360,
  "authority": "permit",
  "role_titles_apply": true,
  "page": { "container": "table.list", "item": "tr.entry", "title": "td.title", "link": "a" },
  "render": { "wait_for": "table.list tr.entry" }
}
```

## Rules

1. **Only `https`, only the configured host.** The renderer refuses any other scheme. Requests the page makes to another host are blocked, so a third-party script never runs and nothing is sent to a third party. If the page cannot build its list without one, the source is `malformed`; the adapter does not loosen the rule.
2. **A challenge is a stop.** When `wait_for` does not appear within 30 seconds the source is `failed` with `timeout`. When the container of 0011 is missing from the finished page it is `malformed`. The adapter never interacts with the page: no clicks, no typing, no form, no challenge.
3. **Limits.** One page per source per run. The finished HTML is cut off at 2 MB (`too_large`). 45 seconds for the whole render.
4. **Nothing persists.** A fresh browser context per source: no cookies, storage or cache carried between sources or runs. No downloads, no permissions, no file access.
5. **Leads only.** Entries go through the same subject match as every adapter and unmatched entries are discarded unsaved (C18). The source's `authority` decides what a match may become; a `permit` source can only ever produce a lead (C03).
6. **Its own job.** The collector takes an optional `CIVIC_ADAPTERS` list. The 30-minute job runs every adapter except `rendered-page`; a second workflow runs only `rendered-page`, on its own schedule (four times a day), in the same concurrency group, so the two never write at once. The feed job never installs a browser.
7. **Logs.** The adapter value `rendered-page` joins the logger's allow-list. No other new log field.

## Acceptance criteria

1. Configuration: a `rendered-page` source needs `page` and `render`, an `https` address, and a `wait_for` selector under the limits of 0011; any other adapter with `render` is refused.
2. With a fixture renderer: a finished page gives the same entries as the page adapter gives for that HTML.
3. `RenderFailure` classes reach the log and health as for a fetch failure; a missing container is `malformed`; a failing rendered source leaves stored evidence untouched.
4. The run selects by `CIVIC_ADAPTERS`: unset means every adapter except `rendered-page`; a source not selected keeps its markers and health.
5. The live renderer, against a local test page served in the test: blocks a request to another host, refuses `http`, cuts off at the size limit, times out on a `wait_for` that never appears, and carries no cookie from one render to the next.
6. Workflow rule test: the second workflow uses the same environment, the same concurrency group and the same step order for the key as the first.

## Sign-off (given 2026-12-05)

- **Dependency:** `playwright` 1.65.2, pinned exactly, with its Chromium headless shell (about 100 MB, downloaded by the workflow and once on a developer machine).
- **Workflow:** a second scheduled workflow, and a browser-install step in it. The browser is dependency code and runs page scripts; it runs in the step that has no key, like the collector today (the shared-machine limitation of 0007 applies to it too).
- **A first check before building:** one render of the real page from the scheduled job's network, to learn whether an automated browser is shown a challenge. If it is, the item stops there and the owner asks the page's operator.

## Parts

**Part A: everything except the browser.** No new dependency, default tests only.

```ts
// src/domain/config.ts
export type AdapterType = 'json-api' | 'feed' | 'page' | 'rendered-page';
export interface RenderMapping {
  readonly waitFor: string;
}
// Source gains: readonly render?: RenderMapping;

// src/services/renderer.ts (new)
export interface RenderRequest {
  readonly url: string;
  readonly waitFor: string;
}
export interface RenderFailure {
  readonly _tag: 'RenderFailure';
  readonly errorClass: 'network' | 'timeout' | 'too_large' | 'internal';
}
export class Renderer extends Context.Service<
  Renderer,
  { readonly render: (request: RenderRequest) => Effect.Effect<string, RenderFailure> }
>()('services/Renderer') {}

// src/pipeline/run.ts
export interface RunOptions {
  /** The adapters this run reads. Null: every adapter except 'rendered-page'. */
  readonly adapters: ReadonlyArray<AdapterType> | null;
}
export declare const runWith: (
  options: RunOptions,
) => Effect.Effect<RunSummary, RunFailure, Fetcher | Store | LogSink>;
// `run` stays and equals runWith({ adapters: null }).

// src/main.ts
// MainOptions gains: readonly adapters?: ReadonlyArray<AdapterType>; // absent: as null above
export declare const optionsFrom: (
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>>,
) => MainOptions | null;
```

Details of part A:

- **Configuration.** `render` is `{ "wait_for": selector }`, the selector under the same limits as the selectors of 0011 (1 to 200 code points, no control characters). A `rendered-page` source needs both `page` and `render` and an `https` address. `render` on any other adapter is refused; so is a `rendered-page` source without `page` or without `render`. Unknown keys inside `render` are refused.
- **The renderer is optional in the run.** The run looks the `Renderer` up when it meets a selected `rendered-page` source. When none is provided that source fails with `internal`; the run goes on. This keeps the run's requirements as they are.
- **Reading.** One `render` call per source per run, with the source's address and `wait_for`. The answer goes through `parsePageItems` with the source's `page` mapping and address. A `RenderFailure` gives the outcome `failed` with its class; a parse failure gives `malformed`. A rendered source has no validators: an `ok` answer stores `checked` with `etag` and `last_modified` null. The fetcher is never called for it.
- **The run's own limits (added after review).** The run does not rely on the renderer for its limits. A finished page longer than 2,000,000 characters (the string's length, in UTF-16 code units) is `too_large` and is not parsed. A render that has not answered after 60 seconds on the Clock is `timeout`, and the run goes on to the next source. Both are tested in the default suite with the test renderer.
- **Selection.** A source is read only when its adapter is in the run's set. A source that is not selected is left exactly as it is: no request, no log line, its markers and health untouched, its stored evidence kept. `CIVIC_ADAPTERS` is a comma-separated list of adapter names with no spaces; unset or empty means absent. An unknown name, an empty element or a repeated name makes `optionsFrom` return null, like a bad `CIVIC_DRY_RUN`.
- **Logs.** `rendered-page` joins the logger's adapter allow-list.
- **Settled while the tests were written.** An address that is not `https` on a rendered source is `invalid_value` at the source's `url`. A renderer that crashes instead of answering is that source failing with `internal`, with nothing of the crash in the log. `runWith({ adapters: [] })` reads nothing. The order of the names in `CIVIC_ADAPTERS` does not matter. The dashboard and the digest never name the adapter, so a rendered source's files are byte-identical to a page source's over the same HTML.

Acceptance criteria 1 to 4 above are part A, plus: with no `Renderer` provided, a selected rendered source fails with `internal` and every other source is processed; with the default selection a configured rendered source is never read, and its markers entry, its health and its stored evidence are exactly as they were before the run; `optionsFrom` accepts and refuses as described.

**Notes for part B from the review of part A.** The second workflow sets `CIVIC_ADAPTERS: rendered-page` as a literal, and its rule test asserts that: an empty value reads as the default selection and would turn the job into a second feed run. Its schedule and the source's cadence are chosen together, so that a late run cannot use up the next slot (a cadence shorter than the gap between runs is the simple way).

**Part B: the browser.** Checked by hand on 2026-12-05: an automated headless browser, with every other host blocked and no interaction, produced a finished page of this kind that the page adapter read in full.

```ts
// src/layers/renderer-live.ts (new)
export interface Served {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
}
export interface RendererLiveOptions {
  /** Tests only: answer a request to the configured host from memory instead of the network. */
  readonly serve?: (url: URL) => Served | null;
  /** Tests only: shorter limits. Production uses 30,000 ms, 45,000 ms and 2,000,000 characters. */
  readonly limits?: {
    readonly waitForMillis: number;
    readonly totalMillis: number;
    readonly maxChars: number;
  };
}
export declare const RendererLive: (options?: RendererLiveOptions) => Layer.Layer<Renderer>;
```

- **Dependency.** `playwright` 1.65.2, exact, as a runtime dependency. Only `src/layers/renderer-live.ts` imports it. The live renderer is provided where the live fetcher is: in the part of `src/main.ts` that runs when the file is run directly, and only when the selection contains `rendered-page`, through a dynamic import. `program` and `programWith` never provide it, so no default test and no run without rendered sources loads the module or starts a browser.
- **One render.** The browser starts on the first render of a run and is closed when the run ends. Each render gets a new context with downloads off, no permissions, service workers blocked and no stored state. The page's own requests are let through only when they are `https` to the configured host; everything else is aborted, including a web socket to another host. Then: go to the address, wait up to 30 seconds for `wait_for` to be attached, read the finished HTML. A main answer outside 200 to 299 is `network`. A `wait_for` that does not appear is `timeout`. HTML over 2,000,000 characters is `too_large`. Anything else is `internal`. The context is closed in every case, and the work can be interrupted by the run's 60-second limit. The renderer never clicks, types, scrolls or answers a dialog; a dialog is dismissed.
- **No other host, below the page as well.** Request routing only sees what the page asks for through the browser's request path. Connections that go around it (a preconnect or DNS prefetch, a web socket opened in a worker, the download manager) are stopped lower down: the browser is started so that nothing resolves except the configured host on its configured port, and a browser is therefore started per configured host and port. (An exclusion by name alone was tried first and let another port of the same host through.) Peer-to-peer connections are switched off in every frame before any page script runs. The tests cover each of these.
- **Added after the review of part B.**
  - Redirects: the browser follows a redirect without asking the request routing. After the navigation the renderer therefore checks the final address and every hop before it; unless each is `https` on exactly the configured host and port, the render is `network`.
  - Windows: the browser's own popup blocking is left on and new windows are blocked outright, so a page cannot open one. Peer-to-peer traffic that does not go through a proxy is also switched off in the browser itself, since a page had been able to reach it through a new window.
  - Numbered addresses: a test with a listener on the local machine shows that an address written as a number is stopped as well, in served mode and with the live arguments.
  - Sandbox: the browser's sandbox is switched on. The page's scripts run in the workflow step just before the one that holds the key, so they must not run unconfined. There is no fallback that turns it off. On the hosted runner the system forbids the kernel feature the sandbox needs (the first run of the browser job failed with "No usable sandbox"). The owner approved, on 2026-12-05, one step in each of the two workflows that run the browser: `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`, before the browser starts and in a step that holds no secret. The machine is discarded after the job and its user already has full `sudo`, so the restriction protects little there, while the sandbox confines the page's scripts in the job that later holds the key. A narrower rule for the browser binary alone was considered and left: it names a path that changes with every browser version.
  - Waits: creating a context, closing one and closing a browser each have a time limit. When one runs out, that host's browser is dropped and the render is `timeout`.
  - Size: the page's length is read before the page is copied out of the browser.
- **Honest client.** The browser's own name is not changed: the page can see that it is automated.
- **Browser test tier.** `tests/browser/` holds tests that need the real browser. They are left out of `vp test run` and of `vp run verify`, and run with `vp run test:browser`. They never use the network: the invented pages are served from memory through `serve`. They cover criterion 5: another host's request is blocked (script, image, frame, web socket), `http` is refused, the size limit, a `wait_for` that never appears, no cookie or storage carried from one render to the next, a dialog, a download link, a page that never stops loading, and interruption.
- **Second workflow.** `.github/workflows/collect-rendered.yml`: its own schedule four times a day, `workflow_dispatch` with `dry_run`, the same environment, the same concurrency group and the same step order for the key as the first. Its collect step installs the browser (`playwright install --only-shell chromium`) and sets `CIVIC_ADAPTERS: rendered-page` as a literal. A rule test asserts all of this (criterion 6).
- **CI.** A second CI job installs the browser and runs `vp run test:browser`, so the live renderer is tested on every push without slowing the main gate. Approved by the owner on 2026-12-05.

## Out of scope

- Opening an entry's detail page.
- Matching on extra per-source terms (decision 0014).
- Any page that needs a sign-in or an interaction.

## First hosted runs (2026-12-07)

- The browser job of CI passed on the hosted runner with the sandbox on: 36 tests, about 20 seconds.
- One dry run and one real run of the rendered-page workflow succeeded. The configured page was rendered without a challenge or a refusal, every entry was read, and the public log held only counts.
- No extra system packages were needed for the headless shell.
