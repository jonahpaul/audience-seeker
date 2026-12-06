// Where the browser library may be loaded (docs/decisions/0013, "Part B: the browser",
// "Dependency"). Only the live renderer's own module imports the browser library; only the entry
// point refers to that module, and only through a dynamic import in the part that runs when the
// file is run directly; no default test imports either, so no default test can start a browser.
// The browser tests under tests/browser/ are the one exception.
//
// The entry point's load must also sit behind `rendererWanted` (unit-tested in
// tests/unit/main.renderer.extra.test.ts): either inside `if (rendererWanted(...)) {`, or right
// after `if (!rendererWanted(...)) { ... return ... }`. So an inverted or missing condition fails.
//
// The files are read as text. An import is any static `import ... from`, bare `import`,
// `export ... from`, dynamic `import(...)` or `require(...)` of a quoted specifier.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from '@effect/vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LAYER = 'src/layers/renderer-live.ts';
const ENTRY = 'src/main.ts';
const LAYER_NAME = ['renderer', 'live'].join('-');
const BROWSER_LIBRARY = /^playwright(-core)?(\/|$)/;

/** Every TypeScript and JavaScript file under `folder`, as paths relative to the root. */
const filesUnder = (folder: string): ReadonlyArray<string> =>
  readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|mts|cts|js|mjs|cjs)$/.test(entry.name))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)))
    .sort();

const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

interface Import {
  readonly specifier: string;
  readonly dynamic: boolean;
}

const STATIC_FORMS = [
  /\bimport\s+(?:type\s+)?[\w*{}\s,$]*?\s*from\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bexport\s+(?:type\s+)?[\w*{}\s,$]*?\s*from\s*['"]([^'"]+)['"]/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];
const DYNAMIC_FORM = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

/** The imports of a file's text. */
const importsOf = (text: string): ReadonlyArray<Import> => [
  ...STATIC_FORMS.flatMap((form) =>
    [...text.matchAll(form)].map((match) => ({ specifier: match[1] ?? '', dynamic: false })),
  ),
  ...[...text.matchAll(DYNAMIC_FORM)].map((match) => ({
    specifier: match[1] ?? '',
    dynamic: true,
  })),
];

const GUARD = 'rendererWanted';

/**
 * True when every dynamic load of the layer in `text` sits behind the guard: inside the block of
 * the nearest `if (rendererWanted(…))` before it, or after the block of the nearest
 * `if (!rendererWanted(…))` before it, when that block returns.
 */
const loadIsGuarded = (text: string): boolean => {
  const loads = [...text.matchAll(DYNAMIC_FORM)].filter((match) => isLayer(match[1] ?? ''));
  return (
    loads.length > 0 &&
    loads.every((load) => {
      const before = text.slice(0, load.index);
      const at = before.lastIndexOf('if (');
      if (at === -1) return false;
      const open = before.indexOf('{', at);
      if (open === -1) return false;
      const condition = before.slice(at, open);
      // The braces between the `if`'s own block and the load: open means the load is inside.
      let depth = 0;
      let closedAt = -1;
      for (let i = open; i < before.length; i++) {
        if (before[i] === '{') depth += 1;
        if (before[i] === '}') {
          depth -= 1;
          if (depth === 0) {
            closedAt = i;
            break;
          }
        }
      }
      const inside = closedAt === -1;
      if (new RegExp(`^if \\(${GUARD}\\(\\w+\\)\\)\\s*$`).test(condition.trim())) return inside;
      if (!new RegExp(`^if \\(!${GUARD}\\(\\w+\\)\\)\\s*$`).test(condition.trim())) {
        return false;
      }
      const block = before.slice(open, closedAt);
      const between = before.slice(closedAt + 1).trim();
      return !inside && /\breturn\b/.test(block) && /^const [^;]*= await$/.test(between);
    })
  );
};

const isBrowserLibrary = (specifier: string): boolean => BROWSER_LIBRARY.test(specifier);
const isLayer = (specifier: string): boolean => specifier.includes(LAYER_NAME);

/** The problems of one set of files, as `path: problem` lines; empty when the rules hold. */
const problemsOf = (files: Readonly<Record<string, string>>): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  let layerImportsLibrary = false;
  let entryLoadsLayer = false;
  for (const [path, text] of Object.entries(files)) {
    const imports = importsOf(text);
    const inSrc = path.startsWith('src/');
    const inBrowserTests = path.startsWith('tests/browser/');
    for (const { specifier, dynamic } of imports) {
      if (isBrowserLibrary(specifier)) {
        if (path === LAYER && !dynamic) layerImportsLibrary = true;
        else if (!inBrowserTests) problems.push(`${path}: imports ${specifier}`);
      }
      if (isLayer(specifier)) {
        if (path === ENTRY && dynamic) {
          entryLoadsLayer = true;
          if (!loadIsGuarded(text)) problems.push(`${ENTRY}: the load is not behind ${GUARD}`);
        } else if (!inBrowserTests) problems.push(`${path}: imports ${specifier}`);
      }
    }
    // In src/, the layer's name appears only in the entry point's dynamic import.
    if (inSrc && path !== LAYER) {
      const mentions = text.split(LAYER_NAME).length - 1;
      const loads = imports.filter((found) => found.dynamic && isLayer(found.specifier)).length;
      if (mentions > (path === ENTRY ? loads : 0)) {
        problems.push(`${path}: names the live renderer outside a dynamic import`);
      }
    }
  }
  if (!layerImportsLibrary) problems.push(`${LAYER}: does not import the browser library`);
  if (!entryLoadsLayer) problems.push(`${ENTRY}: does not load the live renderer dynamically`);
  return problems;
};

const realFiles = (): Readonly<Record<string, string>> =>
  Object.fromEntries(
    [...filesUnder('src'), ...filesUnder('tests'), 'vite.config.ts'].map((path) => [
      path,
      read(path),
    ]),
  );

describe('0013 part B: where the browser library is loaded', () => {
  it('the repository keeps the rules', () => {
    const files = realFiles();
    expect(Object.keys(files)).toContain(LAYER);
    expect(Object.keys(files)).toContain(ENTRY);
    expect(problemsOf(files)).toEqual([]);
  });

  // The rules on invented files: compliant, then each broken once.
  const LIBRARY = ['play', 'wright'].join('');
  const compliant: Readonly<Record<string, string>> = {
    [LAYER]: `import { chromium } from '${LIBRARY}';\n`,
    [ENTRY]:
      `const run = async (options) => {\n` +
      `  if (!${GUARD}(options)) {\n    return await without();\n  }\n` +
      `  const { RendererLive } = await import('./layers/${LAYER_NAME}.js');\n` +
      `  return await withRenderer(RendererLive());\n};\n`,
    'src/pipeline/run.ts': "import { Effect } from 'effect';\n",
    'tests/browser/sample.browser.test.ts':
      `import { RendererLive } from '../../src/layers/${LAYER_NAME}.js';\n` +
      `import { errors } from '${LIBRARY}';\n`,
    'tests/unit/sample.test.ts': "import { describe } from '@effect/vitest';\n",
  };

  it('the invented files keep the rules', () => {
    expect(problemsOf(compliant)).toEqual([]);
  });

  it('a load inside the guarded block keeps the rules too', () => {
    const inside =
      `const run = async (options) => {\n` +
      `  if (${GUARD}(options)) {\n` +
      `    const { RendererLive } = await import('./layers/${LAYER_NAME}.js');\n` +
      `    return await withRenderer(RendererLive());\n  }\n  return await without();\n};\n`;
    expect(problemsOf({ ...compliant, [ENTRY]: inside })).toEqual([]);
  });

  const breaks: ReadonlyArray<readonly [label: string, path: string, text: string]> = [
    ['another src module imports the library', 'src/pipeline/run.ts', `import '${LIBRARY}';\n`],
    [
      'another src module imports the library core',
      'src/pipeline/run.ts',
      `import type { Page } from '${LIBRARY}-core';\n`,
    ],
    [
      'another src module loads the library dynamically',
      'src/pipeline/run.ts',
      `const m = await import('${LIBRARY}');\n`,
    ],
    [
      'the entry point imports the layer statically',
      ENTRY,
      `import { RendererLive } from './layers/${LAYER_NAME}.js';\n`,
    ],
    [
      'the entry point re-exports the layer',
      ENTRY,
      `export { RendererLive } from './layers/${LAYER_NAME}.js';\n`,
    ],
    [
      'another src module loads the layer dynamically',
      'src/pipeline/run.ts',
      `const m = await import('../layers/${LAYER_NAME}.js');\n`,
    ],
    [
      'another src module names the layer',
      'src/pipeline/run.ts',
      `const name = '${LAYER_NAME}';\n`,
    ],
    [
      'the entry point imports the library',
      ENTRY,
      `const load = () => import('./layers/${LAYER_NAME}.js');\nimport '${LIBRARY}';\n`,
    ],
    [
      'a default test imports the layer',
      'tests/unit/sample.test.ts',
      `import { RendererLive } from '../../src/layers/${LAYER_NAME}.js';\n`,
    ],
    [
      'a default test requires the library',
      'tests/unit/sample.test.ts',
      `const pw = require('${LIBRARY}');\n`,
    ],
    ['the entry point does not load the layer', ENTRY, 'export const nothing = 1;\n'],
    [
      'the entry point loads the layer without the guard',
      ENTRY,
      `const run = async () => {\n  const { RendererLive } = await import('./layers/${LAYER_NAME}.js');\n};\n`,
    ],
    [
      'the entry point loads the layer behind an inverted guard',
      ENTRY,
      `const run = async (options) => {\n` +
        `  if (${GUARD}(options)) {\n    return await without();\n  }\n` +
        `  const { RendererLive } = await import('./layers/${LAYER_NAME}.js');\n};\n`,
    ],
    [
      'the entry point loads the layer inside a negated guard',
      ENTRY,
      `const run = async (options) => {\n` +
        `  if (!${GUARD}(options)) {\n` +
        `    const { RendererLive } = await import('./layers/${LAYER_NAME}.js');\n  }\n};\n`,
    ],
    [
      'the entry point loads the layer behind another condition',
      ENTRY,
      `const run = async (options) => {\n` +
        `  if (!options.dryRun) {\n    return await without();\n  }\n` +
        `  const { RendererLive } = await import('./layers/${LAYER_NAME}.js');\n};\n`,
    ],
    [
      'the entry point loads the layer after a guard block that does not return',
      ENTRY,
      `const run = async (options) => {\n` +
        `  if (!${GUARD}(options)) {\n    note();\n  }\n` +
        `  const { RendererLive } = await import('./layers/${LAYER_NAME}.js');\n};\n`,
    ],
    ['the layer does not import the library', LAYER, "import { Effect } from 'effect';\n"],
  ];
  for (const [label, path, text] of breaks) {
    it(`caught: ${label}`, () => {
      expect(problemsOf({ ...compliant, [path]: text })).not.toEqual([]);
    });
  }
});
