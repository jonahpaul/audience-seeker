# 0001: Source configuration and source lifecycle

Work item for build step 5 (spec §11). Contracts: C01 (for configuration), C17, C23. Spec sections: §3.1, §3.2, §7.3.

This note is the agreed target: the public interface and the acceptance criteria. Tests are written from it before the implementation exists.

## Module

`src/domain/config.ts`. Pure: no IO, no clock, no environment access. The current time is always passed in.

```ts
import type { Result } from 'effect';

export type SourceStatus = 'candidate' | 'active' | 'retired';
export type AdapterType = 'json-api' | 'feed'; // extended by 0011: 'page', which carries a `page` object and no `json`
export type SourceAuthority =
  | 'official_office'
  | 'subject_first_party'
  | 'organizer_first_party'
  | 'wire'
  | 'major_news'
  | 'secondary'
  | 'permit';

/** A source id that came out of a decoder: of the configuration, or of a stored state file. No other code in `src/` may create one. */
export type SourceId = string & { readonly __brand: 'SourceId' };

export interface Source {
  readonly id: SourceId;
  readonly status: SourceStatus;
  readonly adapter: AdapterType;
  readonly url: string;
  readonly cadenceMinutes: number;
  readonly authority: SourceAuthority;
  readonly roleTitlesApply: boolean;
  readonly activeFrom?: string; // 'YYYY-MM-DD', inclusive
  readonly activeUntil?: string; // 'YYYY-MM-DD', inclusive
  readonly credentialEnv?: string; // the NAME of an environment variable
}

export interface SourcesConfig {
  readonly tickMinutes: number;
  readonly timeZone: string;
  readonly sources: ReadonlyArray<Source>;
}

export type ConfigIssueCode =
  | 'missing'
  | 'wrong_type'
  | 'unknown_key'
  | 'invalid_value'
  | 'duplicate_id'
  | 'not_http_url'
  | 'url_has_credentials'
  | 'not_env_var_name'
  | 'invalid_date'
  | 'date_range_reversed'
  | 'invalid_time_zone'
  | 'cadence_not_multiple_of_tick';

export interface ConfigIssue {
  readonly path: string; // for example 'sources[2].active_until' or 'tick_minutes'
  readonly code: ConfigIssueCode;
}

export interface ConfigError {
  readonly _tag: 'ConfigError';
  readonly issues: ReadonlyArray<ConfigIssue>; // never empty; sorted by path, then code
}

/** Decodes the parsed JSON of a sources file. Never throws. */
export declare const decodeSourcesConfig: (
  input: unknown,
) => Result.Result<SourcesConfig, ConfigError>;

/** True when the source may be fetched at this instant: active, and inside its dates. */
export declare const isFetchable: (
  source: Source,
  config: SourcesConfig,
  nowMillis: number,
) => boolean;

/** True when the source's cadence falls on the tick that contains this instant. */
// Replaced by 0009: isDue(source, nowMillis, checkedMillis), and selectSources takes the
// stored check times as a third argument.
export declare const isDue: (source: Source, config: SourcesConfig, nowMillis: number) => boolean;

/** The sources to fetch on this tick: fetchable and due, in configuration order. */
export declare const selectSources: (
  config: SourcesConfig,
  nowMillis: number,
) => ReadonlyArray<Source>;
```

`Result` is Effect 4's: `Result.isSuccess(r)` narrows to `r.success`, `Result.isFailure(r)` narrows to `r.failure`.

## File format

JSON with snake_case keys. The decoded value uses the camelCase names above.

```json
{
  "tick_minutes": 30,
  "time_zone": "Etc/UTC",
  "sources": [
    {
      "id": "src-001",
      "status": "active",
      "adapter": "feed",
      "url": "https://news.harborvale.example/feed.xml",
      "cadence_minutes": 30,
      "authority": "major_news",
      "role_titles_apply": false
    },
    {
      "id": "src-002",
      "status": "active",
      "adapter": "json-api",
      "url": "https://office.harborvale.example/api/posts",
      "cadence_minutes": 60,
      "authority": "official_office",
      "role_titles_apply": true,
      "active_from": "2026-01-01",
      "active_until": "2026-06-30",
      "credential_env": "OFFICE_API_TOKEN",
      "json": {
        "items": "",
        "key": "id",
        "url": "link",
        "title": "title.rendered",
        "text": "content.rendered",
        "published_at": "date_gmt",
        "published_at_is_utc": true
      }
    },
    {
      "id": "src-003",
      "status": "candidate",
      "adapter": "feed",
      "url": "https://club.harborvale.example/events.atom",
      "cadence_minutes": 1440,
      "authority": "organizer_first_party",
      "role_titles_apply": false
    }
  ]
}
```

This exact content is committed as `config/sources.example.json`. Every value in it is invented.

## Rules

**Top level.** `tick_minutes` is an integer from 1 to 1440. `time_zone` is an IANA time zone name the runtime accepts. `sources` is an array and may be empty. All three keys are required.

**Each source.**

- `id`: required. Lowercase letters, digits and single hyphens, 2 to 32 characters, starting and ending with a letter or digit (`^[a-z0-9]+(-[a-z0-9]+)*$`). Unique in the file. It appears in public logs, so it must not be a name; the schema can only enforce the shape.
- `status`, `adapter`, `authority`: required, one of the listed values.
- `url`: required. An absolute `http` or `https` URL, kept exactly as written (no normalization). It must not contain a user name or password, a fragment, or a credential-like query parameter. A parameter name is credential-like when one of its words is `key`, `apikey`, `token`, `secret`, `password`, `passwd`, `pwd`, `auth`, `authorization`, `sig`, `signature`, `credential` or `credentials`, in any letter case. Words are the parts of the name between `_`, `-` and `.`, and at each change from a lowercase letter to an uppercase one. So `api_key`, `apiKey`, `X-Auth` and `access_token` are rejected, and `author`, `keyword` and `design` are accepted.
- `cadence_minutes`: required. A positive integer multiple of `tick_minutes`, at most 10080.
- `role_titles_apply`: required boolean.
- `active_from`, `active_until`: optional. A real calendar date written `YYYY-MM-DD`. When both are present, `active_from` is not after `active_until`.
- `credential_env`: optional. The name of an environment variable: `^[A-Z][A-Z0-9_]{1,63}$`. Never the credential itself.
- `json`: required on a `json-api` source and refused on a `feed` source. Its keys and rules are in 0008.
- Any other key is rejected, at the top level and inside a source. A misspelled `active_until` must not silently mean "no end date".

**Errors.**

- Decoding reports every issue it finds, not only the first.
- An issue holds a path and a code and nothing else. No part of the error may contain a value taken from the input, in any form. `JSON.stringify(error)` and `String(error)` of a failed decode never contain the rejected URL, its password, a rejected `credential_env` value, or any other input string. Key names in a path are allowed; an unknown key's own name is reported as `<unknown>`, because a key can hold a pasted secret too.
- Code by case: absent required key `missing`; wrong JSON type `wrong_type`; a key the schema does not know `unknown_key`; a value of the right type outside its allowed set, shape or range `invalid_value`; a repeated `id` `duplicate_id` on the later source; a URL that is not absolute `http`/`https` `not_http_url`; user name, password or a credential-like query parameter `url_has_credentials`; `credential_env` that is not an environment-variable name `not_env_var_name`; a date that is not a real `YYYY-MM-DD` date `invalid_date`; `active_from` after `active_until` `date_range_reversed` on `active_from`; an unusable `time_zone` `invalid_time_zone`; a cadence that is not a multiple of the tick `cadence_not_multiple_of_tick`.
- Input that is not an object (`null`, an array, a string, `undefined`) fails with one issue: path `` (empty string), code `wrong_type`.

**Decisions on edge cases.**

- Issues are unique by path and code, and sorted by plain string comparison of the path, then of the code. `sources[10]` therefore sorts before `sources[2]`.
- An unknown key is reported at `<unknown>` at the top level and `sources[i].<unknown>` inside a source. Several unknown keys in one object give one issue.
- `null` for an optional key is `wrong_type`, not "absent". An absent optional key is absent in the decoded value, not present as `undefined`.
- One defect, one code. A URL that is not `http`/`https` reports `not_http_url` only, even if it also carries credentials. A fragment reports `invalid_value`. A cadence that is not a positive integer reports `invalid_value` only; `cadence_not_multiple_of_tick` is reported only for a valid integer cadence against a valid tick.
- Query parameter names: the name is percent-decoded before the check, and a parameter without `=` still has a name. Besides the separators in the `url` rule, a digit separates words (`key2` has the word `key`), and a run of capitals followed by a capital and a lowercase letter splits before that capital (`APIKey` is `API` and `Key`).
- Query parameters are separated by `&` and by `;`. In a name, after percent-decoding, `+`, any whitespace, `[` and `]` also separate words: `+` means a space in a query string, and `auth[token]` is read by many servers as `auth.token`.
- A name is also credential-like when one of its words, lowercased, contains `password`, `passwd`, `secret`, `apikey`, `accesstoken`, `authtoken`, `apitoken`, `sessiontoken`, `privatekey`, `oauth` or `credential`. This catches names written as one word, such as `accesstoken` and `clientsecret`. The check is made inside each word, never across a separator, so `demo_author` is accepted even though its letters run together as `…oauth…`. `token` on its own is not in this list, so `tokenizer` stays accepted. A harmless word that contains one of these, such as `secretary`, is rejected; that is accepted as the cost of failing closed.
- `time_zone` must be a zone name, not a numeric offset: a value starting with `+` or `-` is `invalid_time_zone` even where the runtime accepts it.
- Only ids with a valid shape are compared for duplicates.
- `isFetchable` is false when the local date cannot be computed (a hand-built configuration with an unusable zone, or an instant that is not a finite number). This holds for a source without dates too: the date is computed first. It is also false when a date on a hand-built source is not a real `YYYY-MM-DD` date. "Fetchable at any instant" in criterion 6 means any finite instant with a usable zone.
- `decodeSourcesConfig` is written for the output of `JSON.parse`. Given anything else that makes it fail internally (a revoked proxy, a getter that throws), it returns the single issue for input that is not an object, and nothing from the thrown error.
- An empty fragment (a URL ending in `#`) is a fragment. The scheme is compared without regard to letter case.
- Different defects in one value each report their own code: a URL with both a fragment and a credential-like parameter reports `invalid_value` and `url_has_credentials`. The exception is the scheme: when the URL is not `http`/`https`, nothing else about it is reported.
- `isDue` looks at cadence only and ignores `status` and dates.
- ~~By the formula below, a 1440-minute source is due on the tick that starts at 00:00 UTC, whatever `time_zone` is.~~ Replaced by 0009: it is due once in each UTC day, on the first run of that day.
- Known limits of C23. The URL rule is a guard against the common mistakes, not a proof: a credential in a path segment (`/token/…/feed`) or under an unusual parameter name is not detected. A credential made only of capital letters, digits and underscores has the shape of an environment-variable name and cannot be told apart from one. The scan of the private repository is the control for these cases.

**Source ids are branded.** `Source.id` has the type `SourceId`, a string with a compile-time brand. One function in `src/` casts a string to it, after the shape check; only the decoders of the configuration and of the stored state files call it. The logger accepts only a `SourceId` as its `source` field (0002), so the type checker stops pipeline code from logging any other string. Tests that build a `Source` by hand use one cast helper in `tests/support/`.

**Lifecycle (C17).**

- `isFetchable` is true only when `status` is `active` and the calendar date of `nowMillis` in the configuration's `time_zone` is on or after `active_from` (when set) and on or before `active_until` (when set). Both ends are inclusive. A `candidate` or `retired` source is never fetchable, whatever its dates.
- ~~`isDue`: let `tick = floor(nowMillis / (tick_minutes × 60 000))` and `every = cadence_minutes / tick_minutes`. The source is due when `tick mod every` is 0. No stored "last checked" time is involved.~~ Replaced by 0009: due when never checked, or when the instant is in a later slot of the cadence than the stored `checked`.
- `selectSources` returns the sources that are both fetchable and due, in the order of the file.

~~Known limitation, accepted: if the scheduler skips the one tick on which a long-cadence source is due, that source waits a full cadence.~~ Replaced by 0009, which removes the limitation.

## Acceptance criteria

1. The example file above decodes, and the decoded value equals a hand-written expected value with every field.
2. Each rule under "Each source" and "Top level" has at least one rejected input with the exact path and code, and a neighbouring accepted input.
3. One input with several independent defects reports all of them.
4. Credential cases (C23): a URL with `user:password@`; a URL with `?api_key=…`; a `credential_env` holding a token-like value. Each is rejected with the code above, and neither `JSON.stringify` nor `String` of the failure contains the planted value. Build planted values at run time from invented fragments, as `scripts/secret-scan.selftest.mjs` does, so the test file itself holds no credential-shaped literal.
5. Generated invalid inputs (seeded property): for arbitrary JSON values, `decodeSourcesConfig` never throws, and any failure it returns contains no string of 8 or more characters taken from the input's string values.
6. Lifecycle table (C17), with fixed instants:
   - `candidate` and `retired` are not fetchable, with and without dates.
   - `active` without dates is fetchable at any instant.
   - `active_from` and `active_until` are inclusive, tested at the last millisecond before and the first millisecond of each boundary day.
   - The boundary follows `time_zone`: with a zone that is ahead of UTC and one that is behind, the same instant falls on different sides of the boundary.
   - Daylight saving: in a zone that changes its clocks, the boundary day is correct on both sides of a change. Use `Pacific/Auckland`; an IANA zone identifier is a technical constant, and this one has no connection to any configured source.
7. ~~Cadence table: with a 30-minute tick, a 30-minute source is due on every tick; a 60-minute source on every second tick; a 1440-minute source on exactly one tick in 48. Two instants inside the same tick give the same answer.~~ Replaced by 0009, criteria 1 to 3.
8. `selectSources` returns only fetchable and due sources, in file order, and returns nothing for a file whose sources are all `candidate` or `retired` (seeded property over generated configurations and instants).
