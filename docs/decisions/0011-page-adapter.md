# 0011: Page adapter

Work item for build step 12 (spec §11), the page-watching half. Contracts: C08, C12, C17, C18. Builds on 0001, 0004 and 0006.

Many organizers list their events only on a web page: no feed, no API. This adapter reads such a page as a list of items, one per listed entry, so that an entry which mentions the subject becomes an evidence record like any other. It is one adapter for the feed type: which elements are the entries is configuration, never code. Pages that need a browser to render are a later item (build step 13).

## Why items and not one hash per page

A hash of the whole page changes when anything on it changes, and says nothing about what. With one item per entry, an entry that does not mention the subject is discarded unsaved (C18), a new entry that does is a new record, and an edit to a stored entry is a change to that record (0004).

## Configuration (extends 0001)

`adapter` gains the value `page`. A `page` source must carry a `page` object; other sources must not.

```json
{
  "id": "src-005",
  "status": "active",
  "adapter": "page",
  "url": "https://club.harborvale.example/events/",
  "cadence_minutes": 120,
  "authority": "organizer_first_party",
  "role_titles_apply": false,
  "page": {
    "container": "main .event-list",
    "item": "article.event",
    "title": "h3",
    "link": "a.more"
  }
}
```

- `container` and `item` are required; `title` and `link` are optional. Each is a CSS selector: a string of 1 to 200 characters with no control characters. Decoding checks only that; whether the selector can be parsed is found when the page is read.
- A missing `page` on a `page` source is `missing` at `sources[i].page`; a `page` object on another adapter is `invalid_value` there. Unknown keys are refused as elsewhere.

## Adapter (`src/adapters/page.ts`)

```ts
export declare const parsePageItems: (
  body: string,
  mapping: PageMapping,
  pageUrl: string,
) => Result.Result<ReadonlyArray<FeedItem>, Malformed>;
```

- The body is read as HTML. Any text can be read as HTML, so being readable proves nothing: the page is `Malformed` when `container` matches no element, or when a selector cannot be parsed. A page whose container is there and holds no entry is a success with no items. This is how a changed page layout is told apart from a quiet page (C08).
- Entries are the elements matching `item` inside a container, in document order, each once. An entry inside another entry is skipped. At most 500 are read.
- `text` is the entry's text through `toPlainText` (0006). An entry with no text is skipped.
- `title` is the text of the first element matching `title` inside the entry; without the mapping or a match, the first line of the entry's text. At most 200 characters.
- The link is the `href` of the first element matching `link` inside the entry, trimmed and resolved against `pageUrl`. It is kept only if the result is an absolute `http` or `https` address without user information. `url` is that link, or `pageUrl` when there is none.
- `key` is the link when there is one; otherwise `sha256:` and the lowercase hex SHA-256 of the entry's text with runs of white space made single spaces. So an edit to an entry with a link changes its record, and an edit to an entry without one makes a new record beside the old.
- `publishedAt` is always null: a date on an events page is the date of the event, not of publication, and is not guessed (C10).
- Nothing in the page is executed, loaded or requested (C12): no scripts, frames, images or links. A link is only stored. Reading is linear in the size of the page.

## The run

A `page` source is fetched like a feed source, with conditional requests, stored validators and `checked` (0009), and parsed with its mapping and its own address as `pageUrl`. Everything else is unchanged.

## Acceptance criteria

1. Configuration: a `page` source with its mapping decodes; `page` missing, `page` on a `feed` or `json-api` source, a selector that is empty, longer than 200 characters, not a string or holding a control character, and an unknown key are each refused with the fixed path and code. The example file gains one `page` source with invented values.
2. Entries: three entries in a container give three items in document order; an entry outside every container is not read; an entry inside another entry is skipped; two containers are both read; the 501st entry is not read.
3. Told apart (C08): no element for `container` is `Malformed`; a container without entries is an empty success; an empty body and a body that is not HTML are `Malformed`; a selector that cannot be parsed is `Malformed`, for each of the four selectors.
4. Title: from the mapped element; from the first line without a mapping or a match; cut at 200 characters; markup inside it removed.
5. Link and key: a relative, a root-relative and an absolute link each resolve against the page address; a link with user information, a `javascript:` or `mailto:` link and an empty `href` are not kept, and the item then has the page address as `url` and a `sha256:` key; the same text with different white space gives the same key; different text gives a different key.
6. Text: scripts, styles and comments inside an entry do not reach `text`; entities are decoded once; an entry with only white space is skipped.
7. Inert (C12): an entry holding a script, an image, a frame and a form causes no request and no execution; text that reads like an instruction is kept as text.
8. Run: a `page` source is requested once with stored validators; a matching entry becomes a record whose `url` is the entry's link; a non-matching entry is not stored anywhere; `NotModified` and failure behave as for a feed source; a `Malformed` page keeps earlier records and shows a format change.
9. Run, edit: on the next fetch, an edited entry with a link changes its record (same id, new hash, `first_seen` kept), and a new matching entry adds one.
10. Determinism: the same page, configuration, state and clock give byte-identical files (C13).

## Details settled with the tests

- The logger's adapter values gain `page` (0002), so a failing `page` source is logged like any other.
- The "first line" of an entry is its first non-empty line before white space is collapsed: the end of a block element and a line break both end it. It is trimmed.
- The 500 limit counts entries that are kept. A nested entry and an entry with no text do not count, so a page whose entries hold elements that also match `item` is not cut short by them.
- Control characters in a selector are U+0000 to U+001F and U+007F to U+009F.
- A `page` that is not an object and an optional selector that is null are `wrong_type`; `json` on a `page` source is `invalid_value` at `sources[i].json`.
- A `<base>` element in the page is ignored: links resolve against the source's address only.
- **Nesting limit.** Before the page is parsed, one linear pass over the body works out how deeply its elements will be nested, counting the way the installed HTML parser builds its tree: a closing tag counts only when an element of that name is open, a self-closed tag closes only inside `svg` and `math`, the parser's implied closes are applied, and comments, CDATA, declarations and raw-text elements (`script`, `style`, `title`, `textarea`, `xmp`) are passed over. A body that goes deeper than 1,000 is `Malformed` and is not parsed. The same limit applies to the parser's count of open `svg` and `math` contexts, which a run of self-closed `<svg/>` tags grows without adding depth. The parser and the selector engine both slow down sharply on deep nesting (a 2 MB body of nested tags took over four minutes without the limit), the scheduled job has a fixed time limit, and no real page comes near this depth. The pass must never give less than the real depth; a simpler rule that subtracts for every closing tag does, so it was rejected. Because the pass mirrors the parser, a parser upgrade means checking it again, and a seeded property test compares the two.
- Selectors match as in the whole document, as a browser's developer tools would: an entry is an element matching `item` with a container above it, and the title and link are the first matching elements below the entry.
- When the first element matching `title` has no text, the title falls back to the first line. When the first element matching `link` has no `href`, no link is kept.
- The link is the key only when no other entry read from the page has the same link. Entries that share a link (a common "book tickets" address, or `#`) each keep it as `url` and get a `sha256:` key, so none of them replaces another.
- Links resolve against the source's configured address. The fetcher does not report where a redirect ended, so the configured address should be the one the page is finally served from (for example with its trailing slash).
- A link longer than 500 characters is not kept, so the entry has the page address as `url` and a `sha256:` key, and is not dropped for an unusable key.
- A kept link is the parsed address, fragment included. Lengths (selectors, the title cut) count code points.
- The example file's `page` source is `src-005`, as in the configuration example above.
