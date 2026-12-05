# Hardening backlog

Findings from reviews that do not affect the first working collector and are deferred to phase 2 (spec §11). Each entry says where it came from and what to do. Remove an entry when it is done.

## Tests

- **Hostile-text property checks whole field values only** (`tests/support/markdown-scan.ts`, `tests/property/dashboard.property.test.ts`; review of 0005). A renderer that altered a field before writing it raw (for example by cleaning it) would pass, because only the exact planted value is searched for and tokens such as an issue shorthand or a bare hash hold no forbidden character. Check each planted token against the remainder as well.
- **The test scanner removes code spans before link groups** (`tests/support/markdown-scan.ts`; review of 0005). In CommonMark a link destination is read before any backticks inside it. Strip the fixed link groups first, or flag a backtick inside a destination.

## Rules

- **Stored item keys are not held to the rules `makeEvidence` applies** (`src/domain/records.ts`; 0004). The state-file decoder accepts a key with an unpaired surrogate or with user info in a link. Nothing the collector writes has either; a hand-edited file could.
- **Names in scripts written without spaces** (0003). A name directly followed by a letter of such a script is not found.
