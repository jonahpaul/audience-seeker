# Toolchain

Selected versions and the results of the compatibility gate in spec §2.1. Update this file in the same change as any dependency change.

## Pinned versions (resolved 2026-12-04)

| Component           | Version                                 | Where it is pinned                                           |
| ------------------- | --------------------------------------- | ------------------------------------------------------------ |
| Node.js             | 24.23.0 (LTS)                           | `.node-version`; `engines.node` is `>=24.11.0 <25`           |
| pnpm                | 12.26.0                                 | `packageManager` in `package.json`                           |
| Vite+ (`vite-plus`) | 1.9.0                                   | `devDependencies`                                            |
| Vitest              | 5.1.2 (the version Vite+ 1.9.0 bundles) | `devDependencies`, exact                                     |
| Vite alias          | `@voidzero-dev/vite-plus-core` 8.4.0    | `devDependencies.vite`                                       |
| Oxlint / Oxfmt      | 1.96.0 / 0.81.0                         | bundled with Vite+                                           |
| TypeScript          | 7.0.2                                   | `devDependencies`                                            |
| Effect              | 4.2.0                                   | `dependencies`                                               |
| fast-xml-parser     | 5.12.1                                  | `dependencies`                                               |
| cheerio             | 1.2.0                                   | `dependencies`; imported only as `cheerio/slim`              |
| `@effect/vitest`    | 4.2.0                                   | `devDependencies`                                            |
| fast-check          | 4.11.0                                  | `devDependencies`                                            |
| Coverage provider   | `@vitest/coverage-v8` 5.1.2             | `devDependencies`; diagnostic only                           |
| `@types/node`       | 24.19.4                                 | `devDependencies`                                            |
| Betterleaks         | 1.10.1                                  | standalone binary on the PATH; pinned by checksum in CI (§9) |

Every dependency is an exact version. `pnpm-lock.yaml` is committed and `vp install --frozen-lockfile` reproduces the install.

## Decisions

- **One Vitest instance.** `@effect/vitest` has a required `vitest` peer, so `vitest` is a direct dependency at exactly the bundled version. Without more, pnpm gave that copy the upstream `vite` as its peer and installed a second Vitest next to the one `vp test` runs. Declaring `vite` as the Vite+ core alias (the form the Vite+ migration guide documents) makes both resolve to the same copy. This is a direct dependency, not an override; there are no `overrides` or `resolutions` in this repository. When Vite+ is upgraded, the `vitest` and `vite` entries move with it.
- **Test imports.** Tests import `describe`, `it`, `expect` and `layer` from `@effect/vitest`, which re-exports Vitest.
- **No platform package yet.** `@effect/platform-node` 4.2.0 matches Effect 4.2.0 but has a required `redis` peer, which pnpm installs. It is left out until a work item needs it, and that item decides whether the HTTP and file modules in `effect` itself are enough.
- **No `@effect/cli`.** It supports Effect 3 only. The entry point is plain Node (spec §2).
- **Formatting.** Oxfmt with single quotes (`fmt` block in `vite.config.ts`). Markdown and JSON are formatted too.
- **Feed parsing (added 2026-12-04, build step 6).** `fast-xml-parser` 5.12.1 and `cheerio` 1.2.0, the `latest` dist-tag of each on that date, added with `vp add -E`. They bring 29 transitive packages. From `fast-xml-parser`: `strnum` 2.5.1, `anynum` 1.0.1, `is-unsafe` 2.0.3, `xml-naming` 0.3.1, `fast-xml-builder` 1.3.2, `@nodable/entities` 3.1.0, `path-expression-matcher` 1.6.2. From `cheerio`: `htmlparser2` 10.1.0, `domhandler` 5.0.3, `domutils` 3.2.2, `domelementtype` 2.3.0, `dom-serializer` 2.0.0, `entities` 4.5.0, 6.0.1 and 7.0.1, `cheerio-select` 2.1.0, `css-select` 5.2.2, `css-what` 6.2.2, `nth-check` 2.1.1, `boolbase` 1.0.0, `parse5` 7.3.0, `parse5-htmlparser2-tree-adapter` 7.1.0, `parse5-parser-stream` 7.1.2, `encoding-sniffer` 0.2.1, `whatwg-encoding` 3.1.1 (marked deprecated upstream), `whatwg-mimetype` 4.0.0, `iconv-lite` 0.6.3, `safer-buffer` 2.1.2 and `undici` 7.30.3. None has a `preinstall`, `install` or `postinstall` script; thirteen of the 31 new packages (`cheerio` among them) have a `prepare` script, which pnpm does not run for packages from the registry. After the install there is still one Vitest copy (the same resolved path from the project, Vite+, `@effect/vitest` and the coverage provider), and `vp install --frozen-lockfile` into an empty `node_modules` reproduces it.
- **`fast-xml-parser` is lenient, so it does not decide well-formedness.** Checked against 5.12.1: with default options a truncated document, mismatched end tags and two roots parse without an error, and plain text parses to `{}`; `00731` becomes the number 731 and `true` a boolean; a DOCTYPE's internal entities are expanded; numeric references are not decoded unless `htmlEntities` is on. Its `XMLValidator` is deprecated in 5.x (it points to a separate `fast-xml-validator` package) and accepts undeclared named entities, two self-closing roots, an `&` in an attribute value and an unterminated comment after the root. So `src/adapters/feed.ts` checks the document against the XML 1.0 grammar itself and rejects every DOCTYPE, then gives the parser a document without comments or processing instructions, with `preserveOrder`, `processEntities: false`, `parseTagValue: false` and `trimValues: false`, and decodes the five XML entities and numeric references itself. The parser throws on an element named `__proto__`, `constructor` or `prototype` and on nesting deeper than `maxNestedTags` (100); such a document is `Malformed`. After an upgrade, re-run the three `tests/unit/feed.*` files and read the option defaults in `src/fxp.d.ts` again.
- **Only `cheerio/slim`.** The main `cheerio` entry imports `undici` for `fromURL`, and importing `undici` installs its own agent under `Symbol.for('undici.globalDispatcher.1')`, the process-wide dispatcher the platform `fetch` also reads. `cheerio/slim` parses with `htmlparser2` and loads neither `undici` nor `parse5`; a test in `tests/unit/feed.extra.test.ts` checks that importing the adapter leaves the dispatcher unset. `undici` stays installed as a dependency of `cheerio`, but nothing loads it. Two `htmlparser2` behaviours to know: references inside `textarea` are not decoded, and parsing time grows faster than linearly with nesting depth (about 3.5 s for 100,000 nested inline elements on the bootstrap machine; the fetcher's 2 MB limit bounds the input).
- **Global and local CLI.** The globally installed `vp` (1.6.0 on the bootstrap machine) delegates to the project's `vite-plus` 1.9.0 and runs Node 24.23.0 from `.node-version`, whatever Node the machine has.

## Compatibility gate results (2026-12-04, macOS arm64)

| Check                                                                                | Command                                                 | Result                                          |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------- | ----------------------------------------------- |
| Frozen install into an empty `node_modules`                                          | `vp install --frozen-lockfile`                          | passed                                          |
| One shared Vitest for the project, Vite+, `@effect/vitest` and the coverage provider | resolved paths compared                                 | one copy                                        |
| Effect program, test Layer, TestClock, seeded property                               | `vp test run` (`tests/tooling/toolchain.smoke.test.ts`) | 4 passed                                        |
| A wrong assertion inside an Effect fails                                             | temporary test                                          | failed as expected, exit 1                      |
| A sleep with the TestClock not advanced does not finish                              | temporary test                                          | timed out as expected                           |
| A false property reports seed, path and counterexample                               | temporary test                                          | failed with `seed: 424242`, a path and `[1000]` |
| A run that matches no test files fails                                               | `vp test run tests/none`                                | exit 1                                          |
| Format, lint (type-aware) and type check                                             | `vp check`                                              | passed, no warnings                             |
| Authoritative type check                                                             | `vp run check:types`                                    | passed                                          |
| Coverage provider                                                                    | `vp test run <file> --coverage`                         | V8 report produced                              |

The temporary tests were removed after the demonstration.

## Core gate

`scripts/verify.mjs` is the shared gate (`vp run verify`). It removes `NODE_TEST_*` variables from the environment it gives its steps: `node --test` sets `NODE_TEST_CONTEXT` in its children, and a `node --test` step that inherits it reports to a parent runner and exits 0 even when its tests fail, so a gate started from inside a Node test runner would pass silently. The hooks in `.vite-hooks/` run the secret scan and `vp staged` on commit, the message scan on commit-msg, and on push the scan of the pushed ref names plus the full gate. Lint warnings fail: `lint.options.denyWarnings` in `vite.config.ts` applies to `vp check`, `vp lint` and the staged `vp lint`, so a bare `vp check` fails on a warning too. Without it, Oxlint reports rules such as `no-debugger` as warnings and exits 0.

`scripts/secret-scan.sh` modes, as they now behave:

- `staged`: the staged content (pre-commit).
- `message FILE`: every line of the commit message file, including lines that start with `#`, which git keeps for `git commit -m` and `-F`. A missing or unreadable file fails.
- `refs`: the local and remote ref names in the lines git gives pre-push on stdin; input that is not those lines fails.
- `branch`: the current branch name, for manual use; no hook or gate step calls it, and `all` covers every local branch name.
- `all`: the git history (file content on every ref), every commit message reachable from any ref, and every local branch and tag name; or the folder when it is not a git repository (verify, CI).

Betterleaks' own `git` scan does not read commit messages; this was checked with a term and a fake credential held only in a message, and both passed it. If git cannot supply an input, the wrapper fails and prints no clean line.

The Vite+ dispatcher passes stdin through to `.vite-hooks/pre-push`: checked in a temporary repository, where the hook received both ref lines of `git push <remote> HEAD:refs/heads/<name> main`.

`scripts/gate.selftest.mjs` proves the first four rows of spec §10. It copies the working tree's tracked and unignored files into a temporary folder, runs `git init`, `vp install --frozen-lockfile` and `vp hooks enable` there, and makes a baseline commit. It never writes to this working tree or its git config, and it registers every temporary folder when it makes it and removes them all in one `after` hook. `scripts/secret-scan.selftest.mjs` does the same; it used to leave one folder behind on every run (the scanner-not-installed check), so every gate run leaked one. Its `run()` helper throws when a program cannot start, times out or is stopped by a signal, so none of these can pass for an expected failure. It keeps `NODE_TEST_*` in the environment of what it starts, so every gate run in it takes the path of a gate started from inside a test runner. The private term in its cases is assembled at run time, so the copy's own gate passes with that term configured. It checks:

- `run()` reports a missing program and a signal instead of an exit status
- baseline: both commit hooks run and pass a clean commit; the gate passes and leaves no diff
- a strict type error fails the gate at `vp check`, which prints no passing line, and `vp run check:types` on its own fails with the error
- a badly formatted staged file fails pre-commit and is not modified
- a formatted staged file with a lint warning fails pre-commit and is not modified; with it in the tree the gate fails
- a failing assertion fails the gate at the `vp test run` step, after the earlier steps pass, and pre-push rejects a push to a local bare remote at the same step (control: the clean baseline then pushes)
- a staged fake credential fails pre-commit, and the output does not contain the value
- a commit message holding an invented private term fails commit-msg without printing the term; the same change with a clean message commits
- a fake credential that reaches history without the hooks (planted with git plumbing in the copy: added then removed in one commit pair, and in a commit message) fails the gate at the scan step, which reports both, and the output does not contain the value
- a partly staged file whose staged version is badly formatted and whose working-tree version is formatted fails pre-commit; neither version changes
- from a clean branch, a push to a remote branch name holding the private term is rejected by pre-push without printing the term; the same push to a neutral name passes the ref scan and the full gate, both with the private term configured
- `git commit -m` with the private term on a line starting with `#` (as the subject, and as a second paragraph) fails commit-msg
- a failing test added to a self-test that the gate runs fails the gate at that step, with `NODE_TEST_CONTEXT` set as a test runner sets it (precondition: with that variable the self-test on its own exits 0)

Run it on demand; it is not part of the gate, because it installs and runs the gate several times:

```sh
node --test scripts/gate.selftest.mjs
```

To check that neither self-test leaves a temporary folder behind, count before and after a run; the two numbers must match, whether the run passes or fails:

```sh
count() { find "${TMPDIR:-/tmp}" -maxdepth 1 \( -name 'secret-scan-*' -o -name 'gate-selftest-*' \) | wc -l; }
count; node --test scripts/secret-scan.selftest.mjs; count
count; node --test scripts/gate.selftest.mjs; count
```

Result on 2026-12-04 (macOS arm64): 13 passed, 0 failed, 55.4 s; `node --test scripts/secret-scan.selftest.mjs`: 29 passed, 0 failed, 3.9 s. Folder count 0 before and 0 after each, and 3 before and 3 after a copy of the scan self-test with one test forced to fail after making two folders; before the fix one run took the count from 2 to 3. Against the previous wrapper and pre-push hook, the history-scan, pushed-name and `#`-line cases failed and the others passed. With the previous `verify.mjs` and `NODE_TEST_CONTEXT` set, the failing-self-test case failed: the gate printed a passing line. The earlier seven-case version also showed that with `denyWarnings` removed the lint case fails; that was not repeated for this run.

## Not yet verified

- CI (build step 3): `ci.yml` has not run yet.
- A clean clone on a second machine, and Linux. The checks above ran on one macOS machine.
- StrykerJS with Vitest 5 (phase 4).
