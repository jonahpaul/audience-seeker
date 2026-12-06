// How the live renderer's browser is started and prepared, and which addresses it may use
// (docs/decisions/0013, "Part B: the browser", "No other host, below the page as well"). Pure
// values only: no browser library here, so the default tests can check them.
//
// Request routing sees only what a page asks for through the browser's request path, and only
// the first address of a redirect chain. A preconnect or DNS prefetch, a web socket opened in a
// worker, the download manager and a redirect hop go around it, so the browser is started so that
// no address resolves except the render's own host and port. The rule is Chromium's
// `--host-resolver-rules`: comma-separated `MAP <pattern> <replacement>` rules, the first that
// matches applies. A pattern matches a host name, or a `host:port`; the replacement `~NOTFOUND`
// makes the address fail to resolve, and mapping `host:port` to itself resolves it as usual. So
// `MAP host:443 host:443, MAP * ~NOTFOUND` lets only port 443 of that host through: a redirect
// hop to http (port 80) or to another port of the same host fails too. (`EXCLUDE host:port` does
// not do this: an exclusion matches the name only, every port.) `MAP *` also stops an address
// written as a number, except for peer-to-peer connections. Patterns may hold `*` wildcards, and
// a comma separates rules, so the host goes into the rule only when it is a plain host name.
//
// Peer-to-peer connections are stopped three ways: the WebRTC interfaces are removed from every
// frame before any page script runs; the page cannot open a new window (`--block-new-web-contents`,
// a headless-shell switch; Playwright's `--disable-popup-blocking` is also left out); and WebRTC
// may not send UDP except through a proxy, of which there is none
// (`--force-webrtc-ip-handling-policy=disable_non_proxied_udp`).
//
// The browser runs with its sandbox on. In test mode (pages served from memory) nothing is
// excluded from the rule: no name resolves at all.

/** A plain host name: letters, digits, dots and hyphens only, 1 to 253 characters. */
const PLAIN_HOST = /^[A-Za-z0-9.-]{1,253}$/;

export const isPlainHost = (host: string): boolean => PLAIN_HOST.test(host);

/** No host name resolves. */
const NOTHING_RESOLVES = '--host-resolver-rules=MAP * ~NOTFOUND';

/** The switches every renderer browser gets, whatever the mode. */
const ALWAYS = [
  '--block-new-web-contents',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
] as const;

export interface LaunchSettings {
  readonly args: ReadonlyArray<string>;
  /** Playwright default switches left out. */
  readonly ignoreDefaultArgs: ReadonlyArray<string>;
  readonly chromiumSandbox: true;
}

/**
 * How to start a browser that renders pages of `host` (a URL's `hostname`) on `port`: in `live`
 * mode only that host and port resolve, in `served` mode (tests) nothing does. Null when `host` is
 * not a plain host name or `port` is not a port number; such an address is never rendered.
 */
export const launchSettings = (
  host: string,
  port: number,
  mode: 'live' | 'served',
): LaunchSettings | null => {
  if (!isPlainHost(host) || !Number.isInteger(port) || port < 1 || port > 65_535) return null;
  const only = `${host}:${port}`;
  const rule =
    mode === 'served'
      ? NOTHING_RESOLVES
      : `--host-resolver-rules=MAP ${only} ${only}, MAP * ~NOTFOUND`;
  return {
    args: [rule, ...ALWAYS],
    ignoreDefaultArgs: ['--disable-popup-blocking'],
    chromiumSandbox: true,
  };
};

/** True when `text` is an address with `scheme` (`https:` or `wss:`) on exactly `host` (port included). */
const onHost = (text: string, scheme: string, host: string): boolean => {
  const url = URL.parse(text);
  return url !== null && url.protocol === scheme && url.host === host;
};

/** A request the page makes may go out: https on the configured host and port. */
export const requestAllowed = (text: string, host: string): boolean => onHost(text, 'https:', host);

/** A web socket the page opens may connect (live mode only): wss on the configured host and port. */
export const socketAllowed = (text: string, host: string): boolean => onHost(text, 'wss:', host);

/**
 * A main answer is used only when every address of its redirect chain, the final one included,
 * is https on the configured host and port. An empty chain is refused.
 */
export const chainAllowed = (chain: ReadonlyArray<string>, host: string): boolean =>
  chain.length > 0 && chain.every((text) => requestAllowed(text, host));

/**
 * An init script that removes every WebRTC interface (`RTC…`, with the `webkit` and `moz`
 * prefixed forms) from the frame's global object, so a page cannot open a peer connection.
 */
export const PEER_TO_PEER_OFF = `(() => {
  for (const name of Object.getOwnPropertyNames(globalThis)) {
    if (!/^(webkit|moz)?RTC/.test(name)) continue;
    try {
      delete globalThis[name];
    } catch {}
    if (name in globalThis) {
      try {
        Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false });
      } catch {}
    }
  }
})();`;
