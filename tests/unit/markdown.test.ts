// Criteria 1 and 3 of docs/decisions/0005 (C12, C24): codeSpan and linkDestination, each
// expected value written out by hand from the rules. Every host is under .example and every
// user name is invented. Invisible and non-ASCII characters are written as \u{...} escapes.
import { describe, expect, it } from '@effect/vitest';

import { codeSpan, linkDestination } from '../../src/notify/markdown.js';
import { inventToken } from '../support/config-checks.js';
import { asUnknown } from '../support/state-checks.js';

const span = (text: string): string => {
  const value = asUnknown(codeSpan(text));
  if (typeof value !== 'string') throw new Error('codeSpan did not return a string');
  return value;
};

const destination = (url: string): string | null => {
  const value = asUnknown(linkDestination(url));
  if (value !== null && typeof value !== 'string') {
    throw new Error('linkDestination did not return a string or null');
  }
  return value;
};

describe('codeSpan (criterion 1)', () => {
  // [description, input, expected]. The fence is one backtick longer than the longest run
  // in the cleaned text, with one space between the fence and the text on each side.
  const rows: ReadonlyArray<readonly [string, string, string]> = [
    [
      'plain text',
      'Council sets date for harbor festival',
      '` Council sets date for harbor festival `',
    ],
    ['one backtick: a fence of two', 'Quill`s harbor', '`` Quill`s harbor ``'],
    ['a run of three: a fence of four', 'use ```fence``` here', '```` use ```fence``` here ````'],
    ['runs of 1, 2 and 4: a fence of five', 'a ` b `` c ```` d', '````` a ` b `` c ```` d `````'],
    ['starts and ends with a backtick', '`quoted`', '`` `quoted` ``'],
    ['a lone backtick', '`', '`` ` ``'],
    [
      'a line break, a tab and repeated spaces become single spaces',
      'Harbor\nfestival\tat   the quay ',
      '` Harbor festival at the quay `',
    ],
    [
      'a zero-width space and direction controls are removed',
      'Ma\u{200B}ra \u{202E}Quill\u{202C}',
      '` Mara Quill `',
    ],
    [
      'full-width backticks clean to backticks before the fence is chosen',
      '\u{FF40}x\u{FF40}',
      '`` `x` ``',
    ],
    [
      'mentions, references, HTML and an image stay as text',
      '@quill-fan see #12 <b>x</b> ![p](https://lure.example/p.png)',
      '` @quill-fan see #12 <b>x</b> ![p](https://lure.example/p.png) `',
    ],
    ['a pipe and a backslash stay as text', 'a | b \\ c', '` a | b \\ c `'],
    ['the word unknown as text is still a span', 'unknown', '` unknown `'],
    ['empty text', '', 'unknown'],
    ['whitespace only', ' \n\t\u{3000} ', 'unknown'],
    ['invisible characters only', '\u{200B}\u{2066}\u{FEFF}', 'unknown'],
  ];
  for (const [description, input, expected] of rows) {
    it(description, () => {
      expect(span(input)).toBe(expected);
    });
  }

  describe('the 1200 code point limit', () => {
    it('keeps a text of exactly 1200 code points whole', () => {
      expect(span('y'.repeat(1200))).toBe(`\` ${'y'.repeat(1200)} \``);
    });

    it('cuts a longer text to 1199 code points and an ellipsis', () => {
      expect(span('y'.repeat(1300))).toBe(`\` ${'y'.repeat(1199)}\u{2026} \``);
    });

    it('counts code points, not UTF-16 units', () => {
      // 1201 waves are 2402 UTF-16 units; the cut keeps 1199 of them, whole.
      const wave = '\u{1F30A}';
      expect(span(wave.repeat(1200))).toBe(`\` ${wave.repeat(1200)} \``);
      expect(span(wave.repeat(1201))).toBe(`\` ${wave.repeat(1199)}\u{2026} \``);
    });

    it('measures after cleaning', () => {
      // 1200 code points once the line breaks become single spaces.
      const raw = `${'y'.repeat(599)}\n\n\n${'y'.repeat(600)}`;
      expect(span(raw)).toBe(`\` ${'y'.repeat(599)} ${'y'.repeat(600)} \``);
    });

    it('chooses the fence from the text that is written, after the cut', () => {
      // 1198 y, two backticks and z: 1201 code points, cut to 1198 y, one backtick and the
      // ellipsis. The longest run left is 1, so the fence is two backticks.
      const raw = `${'y'.repeat(1198)}\`\`z`;
      expect(span(raw)).toBe(`\`\` ${'y'.repeat(1198)}\`\u{2026} \`\``);
    });
  });
});

describe('linkDestination (criterion 3)', () => {
  describe('rejected addresses give null', () => {
    const long = `https://news.harborvale.example/${'a'.repeat(1969)}`;
    const rows: ReadonlyArray<readonly [string, string]> = [
      ['empty', ''],
      ['not an address', 'not an address'],
      ['a relative path', '/2026/03/harbor-festival'],
      ['no scheme', 'news.harborvale.example/2026/03'],
      ['no host', 'https://'],
      ['ftp', 'ftp://files.harborvale.example/a'],
      ['javascript', 'javascript:alert(1)'],
      ['mailto', 'mailto:desk@harborvale.example'],
      ['data', 'data:image/png;base64,AAAA'],
      ['file', 'file:///srv/notes.txt'],
      ['a user name and password', `https://reader:${inventToken(5, 12)}@news.harborvale.example/`],
      ['a user name only', 'https://reader@news.harborvale.example/'],
      ['a password only', `https://:${inventToken(6, 12)}@news.harborvale.example/`],
      ['2001 characters', long],
      // 532 UTF-16 units as written; every e-acute becomes %C3%A9 once serialized: 3032.
      [
        'short as written, over 2000 once serialized',
        `https://news.harborvale.example/${'\u{E9}'.repeat(500)}`,
      ],
    ];
    for (const [description, input] of rows) {
      it(description, () => {
        expect(destination(input)).toBeNull();
      });
    }

    it('checks the hand-counted length of the long address', () => {
      expect(long.length).toBe(2001);
    });
  });

  describe('accepted addresses give the hand-written destination', () => {
    const exactly2000 = `https://news.harborvale.example/${'a'.repeat(1968)}`;
    const rows: ReadonlyArray<readonly [string, string, string]> = [
      [
        'a plain address is kept',
        'https://news.harborvale.example/2026/03/harbor-festival',
        'https://news.harborvale.example/2026/03/harbor-festival',
      ],
      [
        'the serialized form is used: lower-case scheme and host, a trailing slash',
        'HTTP://News.Harborvale.EXAMPLE',
        'http://news.harborvale.example/',
      ],
      [
        'kept punctuation, a port and an @ in the path',
        'https://news.harborvale.example:8443/a-b.c/d;e,f+g@h~i_j?k=l:m#n',
        'https://news.harborvale.example:8443/a-b.c/d;e,f+g@h~i_j?k=l:m#n',
      ],
      [
        'parentheses',
        'https://wiki.harborvale.example/Lantern_Hall_(old)',
        'https://wiki.harborvale.example/Lantern_Hall_%28old%29',
      ],
      [
        'a backtick in the query, which the parser leaves alone',
        'https://news.harborvale.example/search?q=a`b',
        'https://news.harborvale.example/search?q=a%60b',
      ],
      [
        'an ampersand',
        'https://news.harborvale.example/search?q=quill&page=2',
        'https://news.harborvale.example/search?q=quill&amp;page=2',
      ],
      [
        'quotes',
        `https://news.harborvale.example/it's?x="hi"&y='a'`,
        'https://news.harborvale.example/it%27s?x=%22hi%22&amp;y=%27a%27',
      ],
      [
        'angle brackets',
        'https://news.harborvale.example/<b>x</b>',
        'https://news.harborvale.example/%3Cb%3Ex%3C/b%3E',
      ],
      [
        'asterisks and a pipe',
        'https://news.harborvale.example/*bold*|x',
        'https://news.harborvale.example/%2Abold%2A%7Cx',
      ],
      [
        'non-ASCII text in the path, query and fragment',
        'https://news.harborvale.example/caf\u{E9}?q=f\u{EA}te#r\u{E9}sum\u{E9}',
        'https://news.harborvale.example/caf%C3%A9?q=f%C3%AAte#r%C3%A9sum%C3%A9',
      ],
      ['a non-ASCII host', 'https://caf\u{E9}.example/', 'https://xn--caf-dma.example/'],
      [
        'a closing bracket and parenthesis followed by a second address',
        'https://news.harborvale.example/a](https://lure.example/b)',
        'https://news.harborvale.example/a%5D%28https://lure.example/b%29',
      ],
      [
        'an image inside the address',
        'https://news.harborvale.example/![x](https://lure.example/p.png)',
        'https://news.harborvale.example/%21%5Bx%5D%28https://lure.example/p.png%29',
      ],
      [
        'an existing escape is kept as written, not encoded again',
        'https://news.harborvale.example/a%2fb',
        'https://news.harborvale.example/a%2fb',
      ],
      ['exactly 2000 characters', exactly2000, exactly2000],
    ];
    for (const [description, input, expected] of rows) {
      it(description, () => {
        expect(destination(input)).toBe(expected);
      });
    }

    it('checks the hand-counted length of the 2000-character address', () => {
      expect(exactly2000.length).toBe(2000);
    });
  });
});
