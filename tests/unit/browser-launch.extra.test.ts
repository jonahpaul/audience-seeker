// The live renderer's launch settings, address checks and init script (docs/decisions/0013, "Part B: the
// browser", "No other host, below the page as well"), checked as pure values. No browser starts
// here: src/layers/browser-launch.ts holds no browser library. The browser tier
// (tests/browser/) observes the same arguments on the running browser in test mode.
//
// Chromium's `--host-resolver-rules` takes comma-separated rules; `MAP * ~NOTFOUND` makes every
// name fail to resolve and `EXCLUDE <host>` leaves that one name resolving. A `*` in a pattern
// is a wildcard and a comma starts a new rule, so only a plain host name may go into the rule.
import { createContext, runInContext } from 'node:vm';

import { describe, expect, it } from '@effect/vitest';

import {
  chainAllowed,
  isPlainHost,
  launchSettings,
  PEER_TO_PEER_OFF,
  requestAllowed,
  socketAllowed,
} from '../../src/layers/browser-launch.js';

const HOST = 'notices.brackenford.example';
const BLOCKS = [
  '--block-new-web-contents',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
];

describe('0013 part B: the launch settings', () => {
  it('live: nothing resolves but the configured host and port; no new window, no UDP, sandbox on', () => {
    expect(launchSettings(HOST, 443, 'live')).toEqual({
      args: [`--host-resolver-rules=MAP ${HOST}:443 ${HOST}:443, MAP * ~NOTFOUND`, ...BLOCKS],
      ignoreDefaultArgs: ['--disable-popup-blocking'],
      chromiumSandbox: true,
    });
  });

  it('served (tests): no name resolves at all, the configured host included', () => {
    expect(launchSettings(HOST, 443, 'served')).toEqual({
      args: ['--host-resolver-rules=MAP * ~NOTFOUND', ...BLOCKS],
      ignoreDefaultArgs: ['--disable-popup-blocking'],
      chromiumSandbox: true,
    });
  });

  it('accepts plain host names, as the URL parser gives them', () => {
    for (const host of [
      HOST,
      'xn--brcken-cua.example', // an international name, as the parser encodes it
      'a-b.c-d.example',
      '203.0.113.7',
      'example.',
      'x'.repeat(253),
    ]) {
      expect(isPlainHost(host), host).toBe(true);
      expect(launchSettings(host, 443, 'live'), host).not.toBeNull();
    }
  });

  it('names the configured port in the live rule, and refuses a port that is not one', () => {
    expect(launchSettings(HOST, 8443, 'live')?.args[0]).toBe(
      `--host-resolver-rules=MAP ${HOST}:8443 ${HOST}:8443, MAP * ~NOTFOUND`,
    );
    expect(launchSettings(HOST, 65_535, 'live')).not.toBeNull();
    for (const port of [0, -1, 65_536, 443.5, Number.NaN]) {
      expect(launchSettings(HOST, port, 'live'), String(port)).toBeNull();
      expect(launchSettings(HOST, port, 'served'), String(port)).toBeNull();
    }
  });

  it('refuses anything else, in both modes', () => {
    for (const host of [
      '',
      'a,b.example', // a second rule
      `${HOST}, EXCLUDE *`,
      '*.example', // a wildcard
      'a*b.example',
      'a_b.example',
      '[::1]',
      'a b.example',
      `${HOST}\n`,
      'x'.repeat(254),
    ]) {
      expect(isPlainHost(host), JSON.stringify(host)).toBe(false);
      expect(launchSettings(host, 443, 'live'), JSON.stringify(host)).toBeNull();
      expect(launchSettings(host, 443, 'served'), JSON.stringify(host)).toBeNull();
    }
  });
});

describe('0013 part B: the addresses the page may use', () => {
  it('a request: https on the configured host and port only', () => {
    expect(requestAllowed(`https://${HOST}/x.js`, HOST)).toBe(true);
    expect(requestAllowed(`https://${HOST}:443/x.js`, HOST)).toBe(true); // the default port
    expect(requestAllowed(`https://${HOST}:8443/x.js`, HOST)).toBe(false);
    expect(requestAllowed(`http://${HOST}/x.js`, HOST)).toBe(false);
    expect(requestAllowed(`wss://${HOST}/live`, HOST)).toBe(false);
    expect(requestAllowed('https://cdn.otherplace.example/x.js', HOST)).toBe(false);
    expect(requestAllowed(`https://cdn.${HOST}/x.js`, HOST)).toBe(false);
    expect(requestAllowed('not an address', HOST)).toBe(false);
    // A configured port is part of the host.
    expect(requestAllowed(`https://${HOST}:8443/x.js`, `${HOST}:8443`)).toBe(true);
    expect(requestAllowed(`https://${HOST}/x.js`, `${HOST}:8443`)).toBe(false);
  });

  it('a web socket (live mode): wss on the configured host and port only', () => {
    expect(socketAllowed(`wss://${HOST}/live`, HOST)).toBe(true);
    expect(socketAllowed(`ws://${HOST}/live`, HOST)).toBe(false);
    expect(socketAllowed(`wss://${HOST}:8443/live`, HOST)).toBe(false);
    expect(socketAllowed('wss://socket.otherplace.example/live', HOST)).toBe(false);
    expect(socketAllowed(`https://${HOST}/live`, HOST)).toBe(false);
  });

  it('a redirect chain: every address https on the configured host and port', () => {
    const list = `https://${HOST}/list`;
    expect(chainAllowed([list], HOST)).toBe(true);
    expect(chainAllowed([list, `https://${HOST}/moved`, `https://${HOST}/old`], HOST)).toBe(true);
    expect(chainAllowed([`http://${HOST}/list`, list], HOST)).toBe(false);
    expect(chainAllowed([`https://${HOST}:8443/list`, list], HOST)).toBe(false);
    expect(chainAllowed(['https://mirror.otherplace.example/list', list], HOST)).toBe(false);
    expect(chainAllowed([list, `http://${HOST}/moved`, list], HOST)).toBe(false);
    expect(chainAllowed([], HOST)).toBe(false);
  });
});

describe('0013 part B: the init script that switches peer-to-peer off', () => {
  /** Runs the script against a stand-in global object and gives the names left on it. */
  const remaining = (names: ReadonlyArray<string>): ReadonlyArray<string> => {
    const global: Record<string, unknown> = {};
    for (const name of names) {
      Object.defineProperty(global, name, {
        value: function stand() {},
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
    // The stand-in is the global object of a fresh script context, as a frame's window is.
    runInContext(PEER_TO_PEER_OFF, createContext(global));
    return Object.getOwnPropertyNames(global).filter((name) => global[name] !== undefined);
  };

  it('removes every WebRTC interface, prefixed forms included, and nothing else', () => {
    expect(
      remaining([
        'RTCPeerConnection',
        'webkitRTCPeerConnection',
        'mozRTCPeerConnection',
        'RTCDataChannel',
        'RTCSessionDescription',
        'RTCIceCandidate',
        'fetch',
        'WebSocket',
        'URL',
        'ArtRTC',
      ]),
    ).toEqual(['fetch', 'WebSocket', 'URL', 'ArtRTC']);
  });

  it('leaves a name it cannot delete without a value', () => {
    const global: Record<string, unknown> = {};
    Object.defineProperty(global, 'RTCPeerConnection', {
      value: function stand() {},
      writable: true,
      configurable: false,
    });
    runInContext(PEER_TO_PEER_OFF, createContext(global));
    expect(global['RTCPeerConnection']).toBeUndefined();
  });
});
