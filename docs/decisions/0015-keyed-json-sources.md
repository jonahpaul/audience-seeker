# 0015: JSON sources that need a key

Work item for contracts C22 and C23. It extends 0001 (source configuration), 0006 (services, fetcher, run) and 0010 (JSON sources). The owner agreed on 2026-12-07 to create the keys.

## Why

Two kinds of public search service answer a question the current sources cannot: "is anything on sale, or scheduled to be shown, that names the subject?" Each is a JSON API that needs a free key, passed as a query parameter. One of them returns entries that carry no address of their own, only an id.

## Interface

```ts
// src/domain/config.ts
// Source: credentialEnv (exists) and the new credentialParam, both only on a json-api source.
//   "credential_env": "SOURCE_KEY_1", "credential_param": "apikey"
// JsonMapping gains: readonly urlTemplate?: string;   "url_template": "https://video.example/watch?v={key}"

// src/services/credentials.ts (new)
export class Credentials extends Context.Service<
  Credentials,
  {
    /** The value of the named environment variable; null when it is unset or unusable. */
    readonly get: (name: string) => Effect.Effect<string | null>;
  }
>()('services/Credentials') {}

// src/layers/credentials-live.ts (new): reads the process environment at the time of the call.

// src/services/fetcher.ts
export interface FetchRequest {
  readonly url: string;
  readonly etag: string | null;
  readonly lastModified: string | null;
  /** Added to the query by the fetcher at the moment of the request, and nowhere else. */
  readonly credential?: { readonly param: string; readonly value: string };
}

// src/services/logger.ts: ErrorClass gains 'credential_missing'.
```

## Rules

1. **Named, never held.** Configuration names the environment variable (`credential_env`) and the query parameter (`credential_param`). The value exists only in the process environment and in the one request. It is never written to a file, a log line, an error, the stored state, the dashboard or the digest (C22, C23).
2. **Where the two keys are allowed.** Only on a `json-api` source, and only together. `credential_param` is 1 to 32 characters: a letter, then letters, digits, `_` or `-`. The source's `url` must be `https` and must not already carry a parameter of that name. A source with a credential has no `next` paging. Each breach is a configuration issue; none repeats a value.
3. **Asking for the value.** The run asks the `Credentials` service once per source per run. Null means the source fails with `credential_missing`, makes no request, keeps its stored state and does not move `checked`, so the next run tries again. A value is unusable, and so null, when it is empty, longer than 512 characters, or holds anything but printable ASCII without spaces. With no `Credentials` service provided the source fails `internal`.
4. **The request.** The fetcher adds the parameter, percent-encoded, to the address at the moment of the request. A request that carries a credential follows no redirect: a redirect answer is `network`. The address with the credential is never returned, logged or thrown.
5. **An answer that repeats the credential is refused.** If the body of a successful answer contains the value, the source fails `malformed` and nothing of that answer is stored.
6. **Entries without an address.** `url_template` builds an entry's address from its key: an `https` address that contains `{key}` exactly once, replaced by the percent-encoded key. It excludes `url`. An entry whose built address is not a valid `https` address on the template's host is skipped like an entry with a bad address.
7. **Logs.** `credential_missing` joins the allow-listed error classes. The variable's name and the parameter's name are private configuration and are not logged.

## Acceptance criteria

1. Configuration: rule 2 in full, with issue paths and codes pinned; `urlTemplate` per rule 6; no value echoed.
2. Run: a keyed source with a value makes one request whose `credential` holds the configured parameter and the value, and whose `url` holds neither; records are stored as for any JSON source. With null: `credential_missing`, no request, state and markers untouched, health `failing`, other sources unaffected.
3. Live fetcher (with a stand-in for the platform's fetch, as its existing tests use, so no socket is opened): the parameter arrives percent-encoded exactly once; a redirect answer is `network` and the second address is never requested; a failure carries only its class.
4. An answer containing the value is `malformed`, and the value is in no write and no log line.
5. `url_template`: the stored address is the built one; a key that needs encoding is encoded; `url` together with `url_template` is refused.
6. The value appears in no log line, no thrown error's text, no stored file and no dashboard or digest output, across every outcome above.
7. The live `Credentials` layer returns the environment's value at call time and null for unset, empty and unusable values; nothing else in `src/` reads the process environment for a source.

## Settled while the tests were written

- **Codes.** A template that is not `https`, is empty, or does not hold `{key}` exactly once is `invalid_value` at `json.url_template`. A template with user information or a fragment, or with `{key}` in its host, is refused the same way: the key goes in the path or the query. One of the two credential keys alone on a source that is not `json-api` is `invalid_value` at that key only.
- **A key that cannot be encoded** (a lone surrogate) has no address: the entry is skipped.
- **Who is asked.** The `Credentials` service is asked only for a source the run has selected, never for a candidate or retired one. A service that fails is that source failing `internal`.
- **The example file.** Its JSON source that names a variable gains `"credential_param": "apikey"`.
- **Stored validators.** A keyed source sends and stores `ETag` and `Last-Modified` like any other.
- **Reading the environment.** In `src/`, only the entry point and the live `Credentials` layer read the process environment. A tooling test holds this.

## Settled while the code was written

- **Rule 5 is wider than its first wording.** The source fails `malformed` when the value, or its percent-encoded form, is in the body, in either validator the answer carries, or in any field read from an entry. A validator would otherwise be stored with the value in it.
- **An empty value is no value**, whatever service returns it: `credential_missing`.
- **The live layer reads only names the configuration could hold** (the environment-variable pattern of 0001), so it cannot be used to read anything else.
- **A template is checked like an address for embedded credentials.** A template whose query names a credential-like parameter is `url_has_credentials` at `json.url_template`, as for `url` (C23).

## Added after the review

The review found no path from the value to a log line, an error or the process's output. It found ways the value could be stored or sent, closed by these rules:

- **Rule 5 looks at what would be stored, and at decoded forms.** The check also runs on every field of each record after cleaning (0003 folds full-width letters and drops invisible characters, which could turn a disguised value back into the value), and on the answer text after percent-decoding, up to three rounds, whatever the letter case of the hex digits.
- **The fetcher refuses a keyed request that is not `https`** before any request is made: `network`. The configuration already refuses it; the fetcher no longer relies on that.
- **Only four names.** The live `Credentials` layer returns a value only for `SOURCE_KEY_1` to `SOURCE_KEY_4`. Any other name, whatever the environment holds, is null. A configuration that names another variable therefore fails `credential_missing` and can send nothing.
- **A value is at least 8 characters.** A shorter one is null in the live layer and `credential_missing` in the run. A one-character value would otherwise be "repeated" by almost every answer.
- **The parameter's name is compared without regard to letter case** when checking that the address does not already carry it.
- **The template check for credential-like parameters**, settled above, was missing and is now required by a test.
- **The browser.** A rendered-page run starts a browser that inherits the process environment. Keys are therefore never given to the rendered-page workflow (part B pins this). Passing the browser a reduced environment is on the hardening list.

## Parts

**Part A** is everything above. It changes no workflow.

**Part B: the workflow.** Approved by the owner on 2026-12-07. It changes a rule of the first collection workflow. Today the step that runs the collector holds no secret at all. A keyed source needs its key in that step. That step may hold up to four secrets with fixed neutral names, `SOURCE_KEY_1` to `SOURCE_KEY_4`, and nothing else; the deploy key and the repository name stay out of it exactly as now. The rule test pins the four names, each passed under its own name, and keeps refusing every other secret there. The rendered-page workflow and CI hold none of them. The keys are free, read-only search keys: if dependency code took one, the loss is a search quota, and the key is replaced.

## First hosted runs (2026-12-07)

- One dry run and one real run of the first collection workflow read a keyed source with a key held as `SOURCE_KEY_1`. Both succeeded with no failed source. The run log showed the key's value masked, and a search of both logs found no key material and no private term.
- The entry field paths and the `url_template` worked as configured.
- The first real run stored 21 entries that were months and years old: the service's "upcoming" listing includes entries that were scheduled long ago and never took place. The owner had them removed from the stored state, and the query was given a publication-date floor. Decision 0016 adds an age limit so that a new source starts from the present.
- A later dry run and real run with the floor succeeded and stored nothing from that source.

## Out of scope

- Keys in a request header, signed requests and tokens that expire.
- Paging with a key.
- Reading an event's date out of an entry (phase 2).
