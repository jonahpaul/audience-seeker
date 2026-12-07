# 0014: Extra match terms for lead sources

Work item for contracts C03 and C18. It extends 0001 (source configuration), 0003 (subject matching) and 0004 (evidence records). Approved by the owner on 2026-12-05.

## Why

A listing of permits rarely names a person. Its titles name the occasion. An entry that matters can therefore pass the subject match of 0003 unseen and be discarded (C18). The owner wants such a source to also keep entries that mention chosen terms, as leads.

## Interface

```ts
// src/domain/config.ts
// Source gains: readonly alsoMatch?: ReadonlyArray<string>;

// src/domain/subject.ts
export interface MatchContext {
  readonly roleTitlesApply: boolean;
  readonly referenceDate: string | null;
  /** The source's extra terms; absent or empty: none. */
  readonly keywords?: ReadonlyArray<string>;
}
export interface SubjectHit {
  readonly kind: 'name' | 'role_title' | 'keyword';
  readonly excerpt: string;
}
```

Configuration: `"also_match": ["term one", "term two"]` on a source.

## Rules

1. **Only on lead sources.** `also_match` is accepted only on a source whose `authority` is `permit`. On any other source it is `invalid_value`. This keeps a term from pulling in every news item that uses it.
2. **Limits.** 1 to 20 terms. Each term is cleaned and limited exactly as a subject name is (0003); a term that is empty after cleaning, or a repeated term, is refused. The terms are private configuration and never reach a log.
3. **Order.** A name wins over a role title, and a role title over a term, as today for the first two. A term matches the way a name does (0003): whole words, letter case folded, composed and decomposed forms treated alike. Accents are not stripped, so a term without an accent does not match the accented word.
4. **The record says how it matched.** A record kept only because of a term has `match: "keyword"`. The evidence file accepts that value; the dashboard and the digest label it `keyword`. Nothing else in the record changes.
5. **Still a lead.** A term never raises what a record may become: that is decided by the source's `authority` (C03).

## Settled while the tests were written

- **Where an issue points.** An issue about the list as a whole (its type, its count, the source's authority) is at `sources[i].also_match`. An issue about one term is at `sources[i].also_match[j]`.
- **A repeated term** is `invalid_value` at the later term. Two terms are a repeat when they are equal after cleaning and after the letter-case folding that matching uses, since they would match the same texts.
- **Where the excerpt is cut.** At the earliest place any term occurs, as for names.
- **Counting.** A record kept because of a term counts as matched in the run's summary.
- **A term on a source that is not a lead** is a configuration error like any other: the run stops before any request, and no term is logged.

## Added after the review

- **Rule 1 is held twice.** The configuration refuses terms on a source that is not a lead, and the place that makes a record passes a source's terms on only when its `authority` is `permit`. A source built by hand with terms and another authority therefore stores nothing because of them.
- **An older build cannot read a newer file.** A build from before this change refuses an evidence file that holds a `keyword` record. Going back to such a build means removing those records first. The file's version number is unchanged, since every older file still reads.

## Acceptance criteria

1. Configuration: accepted on a `permit` source of any adapter; refused on every other authority; the limits of rule 2; `alsoMatch` holds the cleaned terms in file order.
2. `findSubject`: with `keywords`, a text that mentions only a term gives `kind: 'keyword'` with an excerpt around it; a name or an allowed role title in the same text wins; no `keywords` behaves exactly as before (seeded property against the existing behaviour).
3. Run: on a source with `also_match`, an entry that mentions only a term is stored with `match: "keyword"`; the same entry from a source without the terms is discarded unsaved; an entry that mentions neither is discarded.
4. The evidence file round-trips a `keyword` record; a file written before this change still decodes.
5. The dashboard and the digest show the label `keyword` for such a record, escaped like every other value.
6. No term appears in any log line.

## Out of scope

- Terms on sources that are not leads.
- Scoring (phase 2).
