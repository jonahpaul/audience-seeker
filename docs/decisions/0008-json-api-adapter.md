# 0008: JSON-API adapter

Work item for build step 6 (spec §11), second half. Contracts: C08, C12, C17. Builds on 0001 and 0006.

Some sources publish their items as a JSON array as well as, or instead of, a feed. This adapter reads such an array. It is one adapter for the feed type: which fields hold the key, the link, the title, the text and the date is configuration, never code.

## Configuration (extends 0001)

A source whose `adapter` is `json-api` must carry a `json` object; a `feed` source must not.

```json
{
  "id": "src-002",
  "status": "active",
  "adapter": "json-api",
  "url": "https://office.harborvale.example/api/posts?per_page=50",
  "cadence_minutes": 60,
  "authority": "official_office",
  "role_titles_apply": true,
  "json": {
    "items": "",
    "key": "id",
    "url": "link",
    "title": "title.rendered",
    "text": "content.rendered",
    "published_at": "date_gmt",
    "published_at_is_utc": true
  }
}
```

- Each of `items`, `key`, `url`, `title`, `text` and `published_at` is a path: property names joined by dots, each name 1 to 64 characters of letters, digits, `_` or `-`, at most 8 names. `items` may be the empty string, meaning the document itself is the array. `key` and `title` are required; `url`, `text` and `published_at` are optional. `published_at_is_utc` is an optional boolean, default false. Unknown keys are refused, as everywhere in 0001.
- A path is followed through own properties of plain objects only. It never reaches a prototype: `__proto__`, `constructor` and `prototype` are refused in configuration.

## Adapter (`src/adapters/json-api.ts`)

```ts
export declare const parseJsonItems: (
  body: string,
  mapping: JsonMapping,
) => Result.Result<ReadonlyArray<FeedItem>, Malformed>;
```

- A body that is not JSON, or where `items` does not lead to an array, is `Malformed`. An empty array is a success with no items. These are never confused (C08).
- At most 500 elements are read, in order. An element that is not an object is skipped. If the array is not empty and no item results, or no element has a string title, the answer is `Malformed` (see below).
- `key`: a string or a finite number, taken as text; anything else, or empty after trimming, falls back to the link; with neither, the element is skipped.
- `url`, `title`, `text`: used only when the value is a string. `title` and `text` go through `toPlainText` (0006): these APIs return markup. A missing title or text is the empty string.
- `published_at`: used only when the value is a string, passed on as written. With `published_at_is_utc`, a value in the form `YYYY-MM-DDTHH:mm:ss` with no offset gets `Z` appended, so 0004's strict reader accepts it; any other form is passed on unchanged and 0004 decides.
- Nothing in the body is executed or followed (C12). Parsing is linear in the size of the body. _Extended by 0010:_ a paged source's mapping may name a `next` path, whose address the run follows under 0010's rules; the adapter only returns it as text.

## The run

0006's rule that a `json-api` source is counted as failed is replaced: it is fetched like any other selected source and parsed with its mapping. Everything else in the run is unchanged, including markers, health and the handling of a malformed answer.

_Extended by 0010:_ one answer is the whole listing only for a source whose mapping names no `next`. A paged source is read page after page, sends no conditional headers and stores no validators.

## Details settled with the tests

- `items`, `key` and `title` are required in `json`. A `feed` source that carries `json` is `invalid_value` at `sources[i].json`; a `json-api` source without it is `missing` there.
- A numeric key keeps its digits exactly as they are written in the body, also beyond the range where numbers are exact, so two items never share a key through rounding. A number that is not finite falls back to the link.
- The 500 limit counts elements, skipped ones included. An array counts as "not an object", and a path never walks through an array.
- String keys and links are trimmed, as in the feed adapter.
- A non-empty array from which no item can be made is `Malformed`: when every element is skipped (none is an object with a key or a link), or when no element has a string at the `title` path. A renamed field or a changed answer must show up as a format change, not as a quiet day (C08). Only an empty array is an empty success. The title check looks at every object element that was read, including ones skipped for having no key or link. An array where some elements are skipped and others give items is a success.
- A body nested deeper than 256 levels is `Malformed`. The limit is fixed so that the result does not depend on the stack of the machine that runs it.
- `published_at` is passed on exactly as written, untrimmed; 0004's reader decides.

## Acceptance criteria

1. Configuration: the example above decodes; a `json-api` source without `json`, a `feed` source with it, an unknown key, a path with an empty name, more than 8 names, or a prototype name are each refused with the path of the fault.
2. `parseJsonItems` on a fixture shaped like a common publishing system's posts endpoint gives hand-written expected items, with markup removed and the date completed to UTC.
3. Not JSON, a JSON object where an array is expected, a path that leads nowhere, and a truncated body are each `Malformed`; `[]` is an empty success.
4. Elements that are not objects, or have neither key nor link, are skipped and their neighbours kept; a numeric key stays exact as text; a key of `00731` given as a string stays `00731`.
5. A body with `__proto__` and `constructor` properties changes nothing outside the returned items.
6. End to end with the test layers: a run over one feed source and one `json-api` source stores records from both, and a malformed JSON answer leaves that source's earlier records and marks its health as a format change.
