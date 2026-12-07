// Where the process environment may be read (docs/decisions/0015, criterion 7 and "Settled":
// "Reading the environment"). In src/, only the entry point (for its own options) and the live
// Credentials layer (for a keyed source's value) read the process environment. Every other module
// gets a value only through the Credentials service, so no adapter, domain rule, layer or
// renderer can read a credential, or any other variable, on its own.
//
// Matching every way of reading `process.env` is not possible from text (an alias such as
// `const p = process; p.env`, `Reflect.get(process, 'env')`, `globalThis['process']`), so the rule
// is stricter than the reads: outside the live Credentials layer, no line of src/ may mention
// `process` or `globalThis` at all unless it is one of the exact lines in ALLOWED_LINES below,
// each of which was reviewed. No file in src/ may name the `process` module as a specifier
// (`node:process` or `process`, in an import, a require, a dynamic import or
// `getBuiltinModule`), nor call `getBuiltinModule`. A new mention needs a new reviewed line here.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from '@effect/vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ENTRY = 'src/main.ts';
const LAYER = 'src/layers/credentials-live.ts';

/** The words whose every mention outside LAYER must be a reviewed line. */
const WATCHED = /\b(?:process|globalThis)\b/;

/** The `process` module named as a specifier, in any quotes. */
const PROCESS_MODULE = /['"`](?:node:)?process['"`]/;
const BUILTIN_LOADER = /\bgetBuiltinModule\b/;

/**
 * Every line outside LAYER that may mention a watched word, by file, exactly as written (leading
 * and trailing white space ignored). Only ENTRY reads the environment, for its own options.
 */
const ALLOWED_LINES: Readonly<Record<string, ReadonlyArray<string>>> = {
  [ENTRY]: [
    '// `program` runs one collection over the private checkout at `root` and gives the process exit',
    'process.exitCode = code;',
    "process.stdout.write('', () => process.exit(code));",
    'const options = optionsFrom(process.argv.slice(2), process.env);',
    '// Nothing may reach standard error: an error that escapes everything above ends the process',
    "process.on('uncaughtException', () => process.exit(EXIT_INTERNAL));",
    "process.on('unhandledRejection', () => process.exit(EXIT_INTERNAL));",
    "process.stdout.on('error', () => undefined);",
  ],
  'src/adapters/feed.ts': [
    '// undici for `fromURL`, and importing undici installs its own agent as the process-wide',
  ],
  'src/layers/log-stdout.ts': ['process.stdout.write(`${line}\\n`);'],
  'src/services/credentials.ts': [
    "// only the variable's name; the value exists in the process environment and in the one request",
  ],
  'src/layers/fetcher-live.ts': [
    'export type FetchFn = typeof globalThis.fetch;',
    'globalThis.fetch(input, init),',
  ],
  // An init script run in the browser page, not in this process (docs/decisions/0013).
  'src/layers/browser-launch.ts': [
    'for (const name of Object.getOwnPropertyNames(globalThis)) {',
    'delete globalThis[name];',
    'if (name in globalThis) {',
    'Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false });',
  ],
};

/** Every TypeScript and JavaScript file under `folder`, as paths relative to the root. */
const filesUnder = (folder: string): ReadonlyArray<string> =>
  readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|mts|cts|js|mjs|cjs)$/.test(entry.name))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)))
    .sort();

/** The problems of a set of files, as `path: problem` lines; empty when the rules hold. */
const problemsOf = (files: Readonly<Record<string, string>>): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  for (const [path, text] of Object.entries(files)) {
    if (!path.startsWith('src/')) continue;
    const allowed = new Set(ALLOWED_LINES[path] ?? []);
    text.split('\n').forEach((raw, index) => {
      const line = raw.trim();
      const where = `${path}:${String(index + 1)}`;
      if (PROCESS_MODULE.test(line)) problems.push(`${where}: names the process module`);
      if (BUILTIN_LOADER.test(line)) problems.push(`${where}: loads a built-in module`);
      if (path !== LAYER && WATCHED.test(line) && !allowed.has(line)) {
        problems.push(`${where}: mentions process or globalThis outside a reviewed line`);
      }
    });
  }
  return problems;
};

const realFiles = (): Readonly<Record<string, string>> =>
  Object.fromEntries(
    filesUnder('src').map((path) => [path, readFileSync(join(ROOT, path), 'utf8')]),
  );

describe('0015: only the entry point and the live Credentials layer read the environment', () => {
  it('the repository keeps the rule', () => {
    const files = realFiles();
    expect(Object.keys(files)).toContain(ENTRY);
    expect(Object.keys(files)).toContain(LAYER);
    expect(problemsOf(files)).toEqual([]);
  });

  it('both allowed files do read it, and every reviewed line still exists', () => {
    const files = realFiles();
    expect(files[LAYER] ?? '').toMatch(/\bprocess\.env\b/);
    expect(files[ENTRY] ?? '').toMatch(/\bprocess\.env\b/);
    for (const [path, lines] of Object.entries(ALLOWED_LINES)) {
      const present = new Set((files[path] ?? '').split('\n').map((line) => line.trim()));
      for (const line of lines) expect(present.has(line), `${path}: ${line}`).toBe(true);
    }
  });

  const compliant: Readonly<Record<string, string>> = {
    [ENTRY]: '  const options = optionsFrom(process.argv.slice(2), process.env);\n',
    [LAYER]: 'const env = process.env;\n',
    'src/pipeline/run.ts': "import { Effect } from 'effect';\n",
    'tests/unit/sample.test.ts': "process.env['SOURCE_KEY_1'] = value;\n",
  };

  it('the invented files keep the rule', () => {
    expect(problemsOf(compliant)).toEqual([]);
  });

  const breaks: ReadonlyArray<readonly [label: string, text: string]> = [
    ['process.env', 'const value = process.env[name];\n'],
    ['process.env with spaces', 'const value = process . env;\n'],
    ['optional chaining', 'const value = globalThis.process?.env;\n'],
    ['a bracketed name', "const value = process['env'];\n"],
    ['destructuring', 'const { env } = process;\n'],
    ['an alias', 'const p = process;\nconst value = p.env;\n'],
    ['globalThis with a bracketed name', "const value = globalThis['process'].env;\n"],
    ['globalThis with a built name', "const value = globalThis['pro' + 'cess'].env;\n"],
    ['Reflect.get', "const value = Reflect.get(process, 'env');\n"],
    ['getBuiltinModule', "const value = process.getBuiltinModule('node:process').env;\n"],
    ['getBuiltinModule through an alias', "const m = loader.getBuiltinModule('node:process');\n"],
    ['an import from node:process', "import { env } from 'node:process';\n"],
    ['an import from process', "import p from 'process';\n"],
    ['a require', "const p = require('node:process');\n"],
    ['a dynamic import', "const p = await import('node:process');\n"],
    ['process.argv, in a file with no reviewed line', 'const args = process.argv;\n'],
  ];
  for (const [label, text] of breaks) {
    it(`caught: another src module reads it through ${label}`, () => {
      expect(problemsOf({ ...compliant, 'src/adapters/json-api.ts': text })).not.toEqual([]);
    });
  }

  it('caught: the entry point reads the environment on a line that was not reviewed', () => {
    const text = `${compliant[ENTRY] ?? ''}const extra = process.env['SOURCE_KEY_1'];\n`;
    expect(problemsOf({ ...compliant, [ENTRY]: text })).toEqual([
      `${ENTRY}:2: mentions process or globalThis outside a reviewed line`,
    ]);
  });

  it('caught: the live layer imports the process module', () => {
    const text = "import { env } from 'node:process';\n";
    expect(problemsOf({ ...compliant, [LAYER]: text })).not.toEqual([]);
  });
});
