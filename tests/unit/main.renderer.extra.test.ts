// When the entry point provides the live renderer (docs/decisions/0013, "Part B: the browser",
// "Dependency"): only when the run's selection names rendered-page. The entry point loads the
// renderer's module behind this decision; tests/tooling/renderer-imports.extra.test.ts checks
// that the load sits behind it.
import { describe, expect, it } from '@effect/vitest';

import { rendererWanted } from '../../src/main.js';

const ROOT = '/srv/invented-checkout';

describe('0013 part B: rendererWanted', () => {
  it('is false for the default selection and for any selection without rendered-page', () => {
    expect(rendererWanted({ root: ROOT, dryRun: false })).toBe(false);
    expect(rendererWanted({ root: ROOT, dryRun: true, adapters: [] })).toBe(false);
    expect(rendererWanted({ root: ROOT, dryRun: false, adapters: ['feed', 'page'] })).toBe(false);
    expect(rendererWanted({ root: ROOT, dryRun: false, adapters: ['json-api'] })).toBe(false);
  });

  it('is true when the selection names rendered-page, alone or with others', () => {
    expect(rendererWanted({ root: ROOT, dryRun: false, adapters: ['rendered-page'] })).toBe(true);
    expect(rendererWanted({ root: ROOT, dryRun: true, adapters: ['page', 'rendered-page'] })).toBe(
      true,
    );
  });
});
