# 0003: Subject matching and excerpts

Work item for build step 5 (spec §11). Contracts: C19, and the pure parts of C18 and C12. Spec sections: §3 (data minimization paragraph), §3.1.

The collector keeps an item only when it mentions the configured subject, and then keeps only a short excerpt around the mention. This module decides whether an item matches and produces the excerpt. Who the subject is comes entirely from private configuration.

## Module

`src/domain/subject.ts`. Pure: no IO, no clock, no environment access.

```ts
import type { Result } from 'effect';
import type { ConfigError } from './config.js';

export interface RoleTitle {
  readonly title: string;
  readonly from?: string; // 'YYYY-MM-DD', inclusive
  readonly until?: string; // 'YYYY-MM-DD', inclusive
}

export interface SubjectConfig {
  readonly names: ReadonlyArray<string>; // the subject's name and its variants
  readonly roleTitles: ReadonlyArray<RoleTitle>; // bare titles that mean the subject only for a time
  readonly excerptChars: number;
}

export interface MatchContext {
  /** `role_titles_apply` of the source the item came from. */
  readonly roleTitlesApply: boolean;
  /** The item's date as 'YYYY-MM-DD' in the configured time zone, or null when unknown. */
  readonly referenceDate: string | null;
}

export interface SubjectHit {
  readonly kind: 'name' | 'role_title';
  readonly excerpt: string;
}

/** Decodes the parsed JSON of a subject file. Never throws. Same error shape and rules as 0001. */
export declare const decodeSubjectConfig: (
  input: unknown,
) => Result.Result<SubjectConfig, ConfigError>;

/** The cleaned form of a text: what matching runs on and what excerpts are cut from. */
export declare const cleanText: (text: string) => string;

/** Null when the text does not mention the subject under this context. Never throws. */
export declare const findSubject: (
  text: string,
  subject: SubjectConfig,
  context: MatchContext,
) => SubjectHit | null;
```

## File format

```json
{
  "names": ["Mara Quill", "Mara J. Quill", "Quill, Mara"],
  "role_titles": [{ "title": "the Harbormaster", "from": "2025-01-01", "until": "2026-06-30" }],
  "excerpt_chars": 280
}
```

- `names`: required, 1 to 50 strings. Each has 2 to 100 code points after cleaning and contains at least one letter. When the number of names is out of range, that is the only issue reported for `names`.
- `role_titles`: required, 0 to 20 objects. `title` follows the same rule as a name. `from` and `until` are optional real `YYYY-MM-DD` dates, `from` not after `until`; a reversed range is reported at `role_titles[i].from`. When the number of titles is out of range, that is the only issue reported for `role_titles`.
- `excerpt_chars`: required integer from 120 to 1000.
- An array with a missing element (a hole) reports `wrong_type` at that element's path.
- Unknown keys are rejected. Errors follow 0001 exactly: a path and a code, never an input value. Paths look like `names[2]`, `role_titles[0].until`. Codes used here: `missing`, `wrong_type`, `unknown_key`, `invalid_value`, `invalid_date`, `date_range_reversed`.

## Rules

**Cleaning.** `cleanText` applies, in order:

1. Replace every unpaired surrogate with U+FFFD, so the text is well-formed.
2. Replace each of U+115F, U+1160, U+2800, U+3164 and U+FFA0 by a space. These show as a blank on screen without being whitespace.
3. Remove every character that is in general category Cc or Cf, or has the Default_Ignorable_Code_Point property, and does not have the Unicode White_Space property. This drops zero-width characters, direction overrides, U+FEFF, variation selectors and the combining grapheme joiner: characters that show as nothing and could split or follow a name unseen.
4. Unicode NFKC normalization. It comes after the removal so that a letter and an accent that were held apart by a removed character are joined again.
5. Replace every run of White_Space characters by one space.
6. Trim.

Whitespace always means the Unicode White_Space property, not the `\s` of regular expressions. `cleanText(cleanText(x))` equals `cleanText(x)` for every string. Names and titles from configuration are cleaned the same way when they are decoded, and the decoded value holds the cleaned form.

**A mention.** A cleaned name occurs in the cleaned text at a position when, code point by code point, the text there equals the name without regard to letter case, and the occurrence is not directly preceded by a letter and not directly followed by a letter or a combining mark. Letters are Unicode general category L, except U+02BB and U+02BC, which are used as apostrophes; combining marks are category M. Digits and the underscore do not block a match. So `Mara Quill's plan`, `Mara Quillʼs plan` (U+02BC), `(Mara Quill)`, `Mara Quill_2`, `Mara Quill2030` and `Mara Quill¹` (a footnote mark, which cleaning turns into `1`) mention the name `Mara Quill`; `Mara Quillfeather` and `xMara Quill` do not. A line break or several spaces between the words of a name still match, because of cleaning.

Known limit: in a script written without spaces between words, a name directly followed by a letter of that script is not found.

Two code points are equal without regard to case when they are the same, or when they give the same string after `toUpperCase()` followed by `toLowerCase()`, each applied to that one code point alone. A match therefore always covers as many code points in the text as the name has; `ß` does not match `ss` or `ẞ`, and a dotless `ı` matches `I`. These follow from the definition and are accepted.

The text is plain text. Markup is not interpreted, so markup or a character reference that splits a name (`Mara <b>Quill</b>`, `Mara&nbsp;Quill`) hides it: adapters turn markup into text before this point.

**Names.** Any configured name matches at any date and from any source. `findSubject` uses the names and titles in a `SubjectConfig` as they are: the decoder has already cleaned them, and a hand-built value must hold cleaned forms.

**Role titles (C19).** A role title matches only when all of these hold: `roleTitlesApply` is true; `referenceDate` is not null; and `referenceDate` is on or after `from` (when set) and on or before `until` (when set). An unknown date never matches a title. A `referenceDate` that is not a real `YYYY-MM-DD` date is treated as unknown. A hand-built title whose `from` or `until` is not a real date never matches, and an empty hand-built name or title is skipped. A hand-built `excerptChars` is rounded down and held to the range 120 to 1000 (120 when it is NaN; infinity is held to the nearer end), so an excerpt can never hold anything but text. Names or titles that repeat are searched once.

**Which hit.** If any name occurs, the hit is `kind: 'name'` at the earliest name occurrence (the longest name wins when two start at the same place). Otherwise, if an allowed role title occurs, the hit is `kind: 'role_title'` at the earliest such occurrence. Otherwise the result is null.

**Excerpt (C18).** Let `T` be the cleaned text as a sequence of code points, `max` be `excerptChars`, and the mention occupy `L` code points starting at index `m`.

- If `T` has at most `max` code points, the excerpt is `T`.
- Otherwise: `start = max(0, m − floor((max − L) / 2))`, `end = min(length, start + max)`, then `start = max(0, end − max)`. The excerpt is code points `start` to `end`; if `start > 0` its first code point is replaced by `…`, and if `end < length` its last code point is replaced by `…`.
- The excerpt therefore never has more than `max` code points, always contains the whole mention, and never splits a surrogate pair.

**Inert text (C12).** The text is only ever compared and cut. Markup, script, template syntax or instructions in it change nothing: they are characters like any others, and they appear in the excerpt unchanged when they fall inside the window. Escaping for display is the dashboard's job, not this module's.

**Example file.** `config/subject.example.json` holds the example above, with invented values only. A test decodes it.

**Never throws** holds for values of the declared types, including unpaired surrogates and very long text. A caller that passes a non-string past the type checker is outside the contract.

## Acceptance criteria

1. The example file decodes to a hand-written expected value. Each rule under "File format" has a rejected input with its exact path and code and an accepted neighbour. No failure repeats an input value (use the helpers in `tests/support/config-checks.ts`).
2. `cleanText` has hand-written examples for each of its six steps and for their order, including a letter and an accent held apart by a zero-width character, U+FEFF inside a word, U+0085 between words and an unpaired surrogate; and a seeded property that cleaning twice equals cleaning once. Mention table: each row is a text, a name and the expected yes or no, covering letter case, a possessive, punctuation on both sides, a longer word on each side, a digit on each side (still a mention), a footnote mark after the name, a line break and repeated spaces inside the name, a zero-width character inside the name in the text, and a full-width form of the name.
3. Role-title table (C19), each row worked out by hand: source applies or not; date unknown, before `from`, on `from`, inside, on `until`, after `until`; a title with no dates; a malformed date. A title matches only in the rows where every condition holds.
4. Search rows that a simplified search would get wrong: a name that overlaps itself (`Ana Anabel` in `Ana Ana Anabel spoke.`), a candidate that fails the boundary check and overlaps the real mention (`Ana Ana` in `xAna Ana Ana`), and the longest name winning at the same start whichever order the names are configured in. A name hit takes precedence over a title hit that occurs earlier in the text, and a text with a title but no name returns null when the title is not allowed.
5. Excerpt: for a short text the excerpt is the cleaned text; for a long text with the mention at the start, in the middle and at the end, the excerpt equals a hand-written expected string with `…` in the right places.
6. Seeded properties: for generated texts with a planted name, `findSubject` returns a hit whose excerpt has at most `excerptChars` code points, contains the planted name without regard to case, and is a run of the cleaned text apart from the `…` ends. For generated texts built only from words that are not in the configuration, it returns null.
7. Inert text: texts holding HTML tags, a script element, a Markdown link and image, template braces, and a sentence addressed to an AI assistant give the same hit or miss as the same text without them would, never throw, and the excerpt carries those characters unchanged.
8. `findSubject` never throws for arbitrary strings, including unpaired surrogates and very long input (seeded property), and takes time roughly proportional to the text length: a 1 MB text with no mention completes within the test timeout.
