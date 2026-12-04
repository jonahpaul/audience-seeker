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

## Not yet verified

- Git hooks, the shared gate script and CI (build step 3).
- A clean clone on a second machine, and Linux. The checks above ran on one macOS machine.
- StrykerJS with Vitest 5 (phase 4).
