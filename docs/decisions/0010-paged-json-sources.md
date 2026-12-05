# 0010: Paged JSON sources

Work item for build step 12 (spec §11), the events-API and platform-scan half. Contracts: C08, C09, C12, C17. Builds on 0006, 0008 and 0009.

Event platforms and events-calendar APIs publish their listings as JSON in pages: each answer holds some items and the address of the next page. Reading only the first page would miss most of a listing. This item lets a `json-api` source follow such pages. It stays one adapter per feed type: which field holds the next address is configuration.

## Configuration (extends 0008)

Two optional fields in a source's `json` object, used together:

```json
"json": {
  "items": "data",
  "key": "id",
  "url": "page_url",
  "title": "title",
  "text": "description",
  "next": "next",
  "max_pages": 60
}
```

- `next` is a path with the same rules as the other paths. It may not be the empty string.
- `max_pages` is an integer from 2 to 100.
- Either both are present or neither: one without the other is `missing` at the absent one's path. A source without them is read as one page, exactly as in 0008.

## Adapter

```ts
export interface JsonPage {
  readonly items: ReadonlyArray<FeedItem>;
  readonly next: string | null; // as written in the body, trimmed; null at the end
}

export declare const parseJsonPage: (
  body: string,
  mapping: JsonMapping,
) => Result.Result<JsonPage, Malformed>;
```

- Items are read by the rules of 0008, per page. `parseJsonItems` stays and gives the same items.
- The value at `next`: absent or `null` means the last page. A string that is not blank after trimming is the next address. Anything else (a number, an object, a blank string) is `Malformed`.
- Without `next` in the mapping, `next` is always null.
- A page whose array is empty is a success with no items; with a next address, reading goes on.

## The run

For a source whose mapping has `next`:

1. The first request goes to the source's address. Paged sources send no conditional headers and store no validators: a first page that has not changed says nothing about the others. Whether the source is due is decided by `checked` alone (0009).
2. After each page, a next address is accepted only if it is an absolute `https` address with the same host and port as the source's address and no user information. This is the one case where an address from fetched text is followed (C12), and every address the run asks for is on the configured host. A redirect answered by that host is followed under the fetcher's existing rules, exactly as for a first page. Any other next address makes the source `malformed`.
3. A next address that was already requested in this run makes the source `malformed` (a loop).
4. At most `max_pages` pages are requested. If the last allowed page still names a next page, the source is `malformed`: a listing that is cut short must not look complete (C08). The owner raises the limit.
5. A page that fails makes the source `failed` with that page's class; a page that is `Malformed` makes the source `malformed`.
6. **All or nothing.** Only when every page was read does the source count as `ok`: its items are those of all pages in order, an item whose key already appeared on an earlier page is ignored, and `checked` is set. Otherwise nothing from this run is kept for the source, earlier records and its markers entry stay as they were (C09), and the next run tries again.
7. Requests are made one at a time. The summary's `items` counts the items of all pages.
8. **Time budget.** A paged source may spend 180 seconds, measured on the Clock from just before its first request. Before each further page is requested, a source that has used its budget fails with class `timeout`, by the all-or-nothing rule. The scheduled job has a fixed time limit and writes state only at the end, so without this one slow listing would end the job before anything was written, for every source, on every run.

A source whose address is not `https` and whose mapping has `next` is refused in configuration (`invalid_value` at `sources[i].json.next`).

Known costs, accepted: a paged source that keeps failing is tried on every run, up to `max_pages` requests each time; and an item's date is taken only from a string field, so a platform that gives dates as numbers or inside a list of time slots yields records without a date until events are modeled (build step 8).

## Acceptance criteria

1. Configuration: `next` with `max_pages` decodes; each alone, an empty `next`, a `max_pages` of 1, 101, 2.5 or a string, and `next` on a source whose address is `http` are refused with the fixed path and code. The example file gains one paged source with invented values.
2. `parseJsonPage`: next absent, null, a string, a padded string, a blank string, a number and an object; no `next` in the mapping; an empty array with a next address; and the item rules of 0008 unchanged on a page.
3. Run, three pages: all three are requested in order, the third has no next; records come from all pages; the summary counts all items; `checked` is set; no request carries a conditional header and no validator is stored, even when answers carry them.
4. Run, same key on two pages: one record.
5. Run, failure on a later page (each class), and a `Malformed` later page: no new record, earlier records and the markers entry byte-identical, health shows the failure or the format change, and the next run in the same slot requests the source again from the first page.
6. Run, next address rules: another host, another port, `http`, user information, a relative address and text that is not an address each make the source `malformed`, and no request goes to that address.
7. Run, loop: a page that names an address already requested makes the source `malformed` after exactly one request to that address.
8. Run, limit: with `max_pages` 3 and a fourth page named, exactly three requests are made and the source is `malformed`; with exactly three pages it is `ok`.
9. A `json-api` source without `next` behaves as before, including conditional requests and stored validators.
10. Determinism: the same configuration, state, answers and clock give byte-identical files (C13).
11. Time budget: with pages that each take 70 seconds on the test clock, the third page is requested (140 seconds used) and the fourth is not (210); the source fails with `timeout`, nothing from it is kept, and other sources in the run are stored as usual. A listing whose pages together take 179 seconds is `ok`. An unpaged source is not affected.

## Details settled with the tests

- A failed or cut-short paged source adds nothing to the summary's `items` and `matched`.
- An item ignored because its key appeared on an earlier page is not counted in `items`.
- Validators stored for a source before it became paged are not sent, and are dropped once the source is `ok`.
- A scheme-relative next address (`//host/path`) is not absolute and is refused.
- `parseJsonPage` passes any non-blank string on as `next`; whether it is an acceptable address is the run's decision. A `next` path that leads nowhere is the last page.
- A next address is compared after parsing: a backslash form, a percent-encoded or numeric host, an IPv6 host and a host with a trailing dot are judged by the host the parser gives, and refused unless it equals the source's.
- The example file's paged source is `src-004`: active, `json-api`, `https://listings.harborvale.example/api/events?per_page=100`, cadence 1440, authority `organizer_first_party`, `role_titles_apply` false, and the mapping `items` `data`, `key` `id`, `url` `page_url`, `title` `title`, `text` `description`, `next` `next`, `max_pages` 60.
