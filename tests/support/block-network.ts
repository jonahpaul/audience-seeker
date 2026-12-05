// The outbound-network block (spec §4.4; docs/decisions/0006, "The block"). Registered as a
// setup file in vite.config.ts, so it runs before every test file.
//
// `globalThis.fetch` rejects; `request` and `get` of node:http and node:https, the
// `ClientRequest` constructor of node:http and `connect` of node:http2 throw; all with one fixed
// message. `http.get` calls the module's own `request` rather than the exported one, so both are
// replaced.
//
// `ClientRequest` is a class that other code may subclass or test with `instanceof`, so it is
// not swapped for a plain function: it becomes a Proxy of itself whose `construct` and `apply`
// traps throw. Every other operation, `prototype` included, reaches the real class, so
// `instanceof` and `class X extends ClientRequest` still work, but no instance (of it or of a
// subclass, since `super()` goes through the trap) can be made.
//
// The modules are patched through their CommonJS exports, loaded with `require`: importing
// node:http as an ES module makes Node load its HTTP client and install a process-wide
// dispatcher, which tests/unit/feed.extra.test.ts checks is absent. An ES module namespace made
// later is built from the patched exports; `syncBuiltinESMExports` updates any that already
// exist, so named imports (`import { request } from 'node:http'`) see the block too.
import { createRequire, syncBuiltinESMExports } from 'node:module';

const BLOCKED = 'outbound network access is blocked in tests';

const blockedFetch: typeof globalThis.fetch = () => Promise.reject(new Error(BLOCKED));

const refuse = (): never => {
  throw new Error(BLOCKED);
};

const require = createRequire(import.meta.url);

const loadModule = (name: string): object => {
  const loaded: unknown = require(name);
  if (typeof loaded !== 'object' || loaded === null) throw new Error(`cannot block ${name}`);
  return loaded;
};

const setExport = (module: object, name: string, value: unknown): void => {
  Object.defineProperty(module, name, {
    value,
    writable: true,
    configurable: true,
    enumerable: true,
  });
};

/** The class, with construction and calls refused and everything else passed through. */
const refuseConstruction = (target: unknown): unknown => {
  if (typeof target !== 'function') throw new Error('cannot block a class that is missing');
  return new Proxy(target, { construct: refuse, apply: refuse });
};

globalThis.fetch = blockedFetch;

const http = loadModule('node:http');
const https = loadModule('node:https');
const http2 = loadModule('node:http2');
for (const module of [http, https]) {
  setExport(module, 'request', refuse);
  setExport(module, 'get', refuse);
}
setExport(http, 'ClientRequest', refuseConstruction(Reflect.get(http, 'ClientRequest')));
setExport(http2, 'connect', refuse);

syncBuiltinESMExports();
