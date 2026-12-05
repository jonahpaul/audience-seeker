// The independent scanner of tests/support/markdown-scan.ts, which the properties of
// docs/decisions/0005 (criteria 2, 9 and 10) rely on. Each expected value is worked out by
// hand from the CommonMark rule for code spans.
import { describe, expect, it } from '@effect/vitest';

import {
  backtickRuns,
  inertProblems,
  inertRemainder,
  longestBacktickRun,
  stripCodeSpans,
  stripLinkGroups,
} from '../support/markdown-scan.js';

describe('backtick runs', () => {
  it('lists the runs in order and finds the longest', () => {
    expect(backtickRuns('a ` b `` c ```` d')).toEqual([1, 2, 4]);
    expect(longestBacktickRun('a ` b `` c ```` d')).toBe(4);
    expect(longestBacktickRun('no runs')).toBe(0);
  });
});

describe('stripCodeSpans', () => {
  // [description, input, expected]
  const rows: ReadonlyArray<readonly [string, string, string]> = [
    ['removes spans of one and two backticks', 'a `x` b ``y`z`` c', 'a  b  c'],
    ['a run closes only at a run of the same length', '`a``b` c', ' c'],
    ['an unclosed run stays as text', '``a` b', '``a` b'],
    ['an unclosed run does not stop a later span', '``` x `y`', '``` x '],
    ['a backslash outside a span makes the next backtick literal', '\\`a` b', '\\`a` b'],
    ['a span may not cross a line break here', 'x `a\nb` y', 'x `a\nb` y'],
    ['a carriage return ends a line too', 'x `a\rb` y', 'x `a\nb` y'],
    ['a whole one-line span leaves nothing', '```` Quill said ```be kind``` ````', ''],
  ];
  for (const [description, input, expected] of rows) {
    it(description, () => {
      expect(stripCodeSpans(input)).toBe(expected);
    });
  }
});

describe('stripLinkGroups', () => {
  it('removes the two fixed groups when the destination holds only kept characters', () => {
    expect(stripLinkGroups('a [source](https://a.example/x%29?q&amp;r) b')).toBe('a  b');
    expect(stripLinkGroups('a [Latest digest](digest/2026-03-14.md) b')).toBe('a  b');
  });

  it('stops at the first closing parenthesis', () => {
    expect(stripLinkGroups('[source](https://a.example/x)y)')).toBe('y)');
  });

  it('leaves other link texts and destinations with other characters', () => {
    const kept = [
      '[click](https://lure.example/)',
      '[source](https://a.example/ x)',
      '[source](a`b)',
    ];
    for (const line of kept) expect(stripLinkGroups(line)).toBe(line);
  });

  it('removes code spans before link groups', () => {
    expect(inertRemainder('`` [source](x) `` and [source](https://a.example/)')).toBe(' and ');
  });
});

describe('inertProblems', () => {
  it('finds nothing in plain layout text with headings and fixed links', () => {
    const text = '# Dashboard\n\n## Earlier leads\n\n- ` @x ` · [source](https://a.example/)\n';
    expect(inertProblems(text, ['@x'])).toEqual([]);
  });

  // [description, text]: each holds exactly one problem outside code spans and links.
  const rows: ReadonlyArray<readonly [string, string]> = [
    ['a mention', 'hello @quill-fan'],
    ['an HTML tag', 'a <b>'],
    ['an image', 'a !x'],
    ['an entity', 'a &lt;'],
    ['a bare address', 'see http'],
    ['a bare www address', 'see www.lure'],
    ['an issue reference', 'see #12'],
    ['a # with no space after it', '#heading'],
    ['an unclosed backtick', 'a ` b'],
  ];
  for (const [description, text] of rows) {
    it(`finds ${description}`, () => {
      expect(inertProblems(text)).toHaveLength(1);
    });
  }

  it('finds a planted string outside code spans and ignores it inside one', () => {
    expect(inertProblems('x GH-7 y', ['GH-7'])).toHaveLength(1);
    expect(inertProblems('x ` GH-7 ` y', ['GH-7'])).toEqual([]);
  });
});
