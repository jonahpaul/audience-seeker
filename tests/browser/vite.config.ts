// The browser test tier (docs/decisions/0013, "Part B: the browser"): `vp run test:browser`.
//
// These tests start the real headless browser through the live renderer, so they are left out of
// the default `vp test run` and of `vp run verify` (see the root vite.config.ts) and get longer
// limits here. They never use the network: every page is an invented https address under
// .example, answered from memory through the renderer's `serve` option, and anything not served
// is aborted. The outbound block of the default suite is set up here too, for the test process.
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite-plus';

export default defineConfig({
  root: fileURLToPath(new URL('../../', import.meta.url)),
  test: {
    environment: 'node',
    include: ['tests/browser/**/*.browser.test.ts'],
    exclude: ['node_modules/**', 'dist/**'],
    setupFiles: ['tests/support/block-network.ts'],
    retry: 0,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // One browser at a time: the files share the machine, and the process checks count it.
    fileParallelism: false,
  },
});
