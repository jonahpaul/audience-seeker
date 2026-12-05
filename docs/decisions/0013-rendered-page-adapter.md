# 0013: Rendered-page adapter (proposal, not yet approved)

Work item for build step 13 and contracts C03, C08, C12, C16 and C18. It reuses 0011 (the page adapter) for parsing.

**Status: proposal.** It adds a dependency, a browser download and a second workflow. Each needs the owner's review before anything is built (see "Needs sign-off").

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

## Needs sign-off

- **Dependency:** `playwright` 1.65.2, pinned exactly, with its Chromium headless shell (about 100 MB, downloaded by the workflow and once on a developer machine).
- **Workflow:** a second scheduled workflow, and a browser-install step in it. The browser is dependency code and runs page scripts; it runs in the step that has no key, like the collector today (the shared-machine limitation of 0007 applies to it too).
- **A first check before building:** one render of the real page from the scheduled job's network, to learn whether an automated browser is shown a challenge. If it is, the item stops there and the owner asks the page's operator.

## Out of scope

- Opening an entry's detail page.
- Matching on extra per-source keywords (a separate small item, if wanted).
- Any page that needs a sign-in or an interaction.
