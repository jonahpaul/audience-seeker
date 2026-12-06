import { defineConfig } from 'vite-plus';

export default defineConfig({
  fmt: {
    singleQuote: true,
  },
  lint: {
    options: { typeAware: true, typeCheck: true, denyWarnings: true },
  },
  staged: {
    '*.{ts,tsx,js,mjs,cjs}': ['vp fmt --check', 'vp lint'],
    '*.{json,md,yml,yaml}': 'vp fmt --check',
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // The browser tier has its own config and command: vp run test:browser.
    exclude: ['node_modules/**', 'dist/**', 'tests/browser/**'],
    setupFiles: ['tests/support/block-network.ts'],
    retry: 0,
    testTimeout: 5000,
    hookTimeout: 5000,
  },
});
