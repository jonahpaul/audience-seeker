// Criterion 1 of docs/decisions/0006 (feed adapter): parseFeed turns RSS 2.0 or Atom text
// into FeedItems, and anything that is not such a feed into Malformed (C08). A document that
// declares a DOCTYPE is Malformed, and no entity beyond the five XML ones and numeric
// character references is expanded: the parser never reads a file or makes a request (C12).
//
// Every expected item below is written by hand from the fixture text, field by field.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import { Result } from 'effect';

import { parseFeed } from '../../src/adapters/feed.js';
import type { FeedItem } from '../../src/domain/records.js';

const fixtureUrl = (name: string): URL => new URL(`../fixtures/feeds/${name}`, import.meta.url);
const fixture = (name: string): string => readFileSync(fixtureUrl(name), 'utf8');

// The interface from the note, written out so the expectations do not depend on inference.
type ParseResult = Result.Result<ReadonlyArray<FeedItem>, { readonly _tag: 'Malformed' }>;
const parse = (body: string): ParseResult => parseFeed(body);

const itemsOf = (body: string): ReadonlyArray<FeedItem> => {
  const result = parse(body);
  if (Result.isFailure(result)) {
    throw new Error(`expected a parsed feed, got ${result.failure._tag}`);
  }
  return result.success;
};

const failureTagOf = (body: string): string => {
  const result = parse(body);
  if (Result.isSuccess(result)) {
    throw new Error(`expected Malformed, got a success with ${result.success.length} items`);
  }
  return result.failure._tag;
};

const rssDoc = (items: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Harborvale Ledger</title>${items}</channel></rss>`;

describe('parseFeed: RSS 2.0 fixture (criterion 1)', () => {
  // Item 3 of the fixture has neither guid nor link and is skipped.
  const expected: ReadonlyArray<FeedItem> = [
    {
      // guid text trimmed; content:encoded preferred over description; the script is dropped.
      key: 'tag:news.harborvale.example,2026:4471',
      url: 'https://news.harborvale.example/2026/03/harbor-board',
      title: 'Mara Quill & the Harbor Board',
      text: 'Mara Quill will speak at the Lantern Hall on Friday. Doors open at six.',
      publishedAt: 'Fri, 13 Mar 2026 18:30:00 GMT',
    },
    {
      // No guid: the link is the key. Escaped markup in title and description becomes text.
      key: 'https://news.harborvale.example/2026/03/budget-hearing',
      url: 'https://news.harborvale.example/2026/03/budget-hearing',
      title: 'Budget hearing: Quill & Fenwick \u{2013} \u{201C}open\u{201D} session',
      text: 'The Saltmarsh Council met on Thursday. Mara Quill asked about the pier.',
      publishedAt: '14 Mar 2026 10:30 -0800',
    },
    {
      // A numeric-looking guid stays the exact trimmed text; no link, title or date;
      // an empty content:encoded falls back to description.
      key: '00731',
      url: null,
      title: '',
      text: 'Ferry timetable for Gull Point: caf\u{E9} stop \u{2014} moved to the north quay.',
      publishedAt: null,
    },
    {
      // guid differs from link: key is the guid, url is the link with &amp; decoded.
      key: 'https://news.harborvale.example/?p=5120',
      url: 'https://news.harborvale.example/2026/03/listening-tour?ref=feed&page=2',
      title: 'Mara Quill\'s "listening tour" reaches Thornbury',
      text: 'Stops in Thornbury and Oakmere.',
      publishedAt: 'Mon, 16 Mar 2026 07:15:00 PST',
    },
  ];

  it('gives the hand-written items, in document order, with every field', () => {
    expect(itemsOf(fixture('rss.xml.txt'))).toEqual(expected);
  });

  it('turns no channel-level element (title, image, atom:link) into an item', () => {
    const keys = itemsOf(fixture('rss.xml.txt')).map((item) => item.key);
    expect(keys).not.toContain('https://news.harborvale.example/');
    expect(keys).not.toContain('https://news.harborvale.example/feed.xml');
  });
});

describe('parseFeed: Atom fixture (criterion 1)', () => {
  // Entry 4 of the fixture has neither id nor link and is skipped.
  const expected: ReadonlyArray<FeedItem> = [
    {
      // rel="self" comes first and is passed over for rel="alternate"; published beats updated;
      // html content is unescaped markup turned into text.
      key: 'tag:bulletin.saltmarsh.example,2026:301',
      url: 'https://bulletin.saltmarsh.example/notices/lantern-hall',
      title: 'Mara Quill opens Lantern Hall & garden',
      text: 'The hall reopens on Friday. Mara Quill will cut the ribbon.',
      publishedAt: '2026-03-13T18:30:00Z',
    },
    {
      // Summary only; updated only; a link with no rel.
      key: 'tag:bulletin.saltmarsh.example,2026:302',
      url: 'https://bulletin.saltmarsh.example/notices/ferry-winter',
      title: 'Gull Point ferry \u{2014} winter timetable',
      text: 'Ferries leave the north quay every two hours.',
      publishedAt: '2026-03-14T09:00:00-08:00',
    },
    {
      // xhtml content: block elements are separated, inline ones are not; the enclosure link
      // is passed over; no date; a "<" that starts no tag is kept in the title.
      key: 'tag:bulletin.saltmarsh.example,2026:303',
      url: 'https://bulletin.saltmarsh.example/notices/agenda',
      title: 'Agenda: Thornbury council, 2 < 3 items',
      text: 'Item one: Mara Quill on the harbor wall. Item two: lighting. Oakmere Gull Point',
      publishedAt: null,
    },
    {
      // No id: the link is the key; no title; empty content falls back to the summary.
      key: 'https://bulletin.saltmarsh.example/notices/oakmere-market',
      url: 'https://bulletin.saltmarsh.example/notices/oakmere-market',
      title: '',
      text: 'Oakmere market moves to Saturday.',
      publishedAt: '2026-03-16T07:15:00.250+01:00',
    },
  ];

  it('gives the hand-written items, in document order, with every field', () => {
    expect(itemsOf(fixture('atom.xml.txt'))).toEqual(expected);
  });

  it('turns no feed-level element (title, links, id) into an item', () => {
    const keys = itemsOf(fixture('atom.xml.txt')).map((item) => item.key);
    expect(keys).not.toContain('urn:uuid:7d1c0b4e-0000-4000-8000-00000000a001');
    expect(keys).not.toContain('https://bulletin.saltmarsh.example/');
  });
});

describe('parseFeed: a feed with no entries is an empty success, not Malformed (C08)', () => {
  const cases: ReadonlyArray<{ readonly name: string; readonly body: string }> = [
    { name: 'RSS fixture with channel metadata only', body: fixture('rss-empty.xml.txt') },
    { name: 'Atom fixture with feed metadata only', body: fixture('atom-empty.xml.txt') },
    {
      name: 'RSS with an empty channel element',
      body: '<rss version="2.0"><channel></channel></rss>',
    },
    { name: 'RSS with a self-closing channel', body: '<rss version="2.0"><channel/></rss>' },
    { name: 'self-closing Atom feed', body: '<feed xmlns="http://www.w3.org/2005/Atom"/>' },
  ];
  for (const c of cases) {
    it(c.name, () => {
      expect(itemsOf(c.body)).toEqual([]);
    });
  }

  it('RSS whose only items lack both key and link is an empty success', () => {
    const body = rssDoc(
      '<item><title>Mara Quill</title><description>No address.</description></item>',
    );
    expect(itemsOf(body)).toEqual([]);
  });
});

describe('parseFeed: what is not a feed is Malformed, never an empty success (C08)', () => {
  const cases: ReadonlyArray<{ readonly name: string; readonly body: string }> = [
    { name: 'truncated RSS document', body: fixture('truncated.xml.txt') },
    { name: 'HTML page', body: fixture('html-page.html.txt') },
    { name: 'XML document of another kind (site index)', body: fixture('sitemap.xml.txt') },
    { name: 'empty body', body: '' },
    { name: 'whitespace-only body', body: ' \n\t \n' },
    { name: 'plain text', body: 'Service temporarily unavailable. Mara Quill' },
    { name: 'JSON', body: '{"items":[]}' },
    {
      name: 'well-formed XHTML page (root is html)',
      body: '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Ledger</title></head><body><p>Mara Quill</p></body></html>',
    },
    {
      name: 'rss root without a channel',
      body: '<rss version="2.0"><item><guid>x-1</guid></item></rss>',
    },
    { name: 'channel as the root', body: '<channel><item><guid>x-1</guid></item></channel>' },
    {
      name: 'a lone Atom entry as the root',
      body: '<entry xmlns="http://www.w3.org/2005/Atom"><id>tag:x.example,2026:1</id></entry>',
    },
    {
      name: 'mismatched closing tag',
      body: '<rss version="2.0"><channel><item><guid>x-1</guid></channel></item></rss>',
    },
    {
      name: 'two root elements',
      body: '<rss version="2.0"><channel></channel></rss><rss version="2.0"><channel></channel></rss>',
    },
    {
      name: 'an undeclared named entity (not well-formed without a DTD)',
      body: rssDoc('<item><guid>x-1</guid><title>Caf&eacute; Lantern</title></item>'),
    },
    {
      name: 'an unescaped ampersand in text',
      body: rssDoc('<item><guid>x-1</guid><title>Salt & Pepper</title></item>'),
    },
  ];
  for (const c of cases) {
    it(c.name, () => {
      expect(failureTagOf(c.body)).toBe('Malformed');
    });
  }
});

describe('parseFeed: entries without key or link are skipped (criterion 1)', () => {
  it('skips the RSS item with neither guid nor link and keeps its neighbours', () => {
    const body = rssDoc(
      '<item><guid>k-1</guid><title>First</title></item>' +
        '<item><title>Mara Quill</title><description>No key.</description></item>' +
        '<item><link>https://news.harborvale.example/k-3</link><title>Third</title></item>',
    );
    expect(itemsOf(body).map((item) => item.key)).toEqual([
      'k-1',
      'https://news.harborvale.example/k-3',
    ]);
  });

  it('skips an RSS item whose guid and link are whitespace only', () => {
    const body = rssDoc(
      '<item><guid>   </guid><link>  </link><title>Blank</title></item><item><guid>k-2</guid></item>',
    );
    expect(itemsOf(body).map((item) => item.key)).toEqual(['k-2']);
  });
});

describe('parseFeed: entry limit', () => {
  it('reads at most 500 entries, the first 500 in document order', () => {
    const entries: string[] = [];
    for (let i = 1; i <= 501; i += 1) {
      entries.push(`<item><guid>item-${i}</guid><title>Entry ${i}</title></item>`);
    }
    const keys = itemsOf(rssDoc(entries.join(''))).map((item) => item.key);
    expect(keys).toHaveLength(500);
    expect(keys[0]).toBe('item-1');
    expect(keys[499]).toBe('item-500');
    expect(keys).not.toContain('item-501');
  });
});

describe('parseFeed: DOCTYPE and entities (C12)', () => {
  it('a DOCTYPE with an internal entity is Malformed and the entity is not expanded', () => {
    const body = fixture('doctype-internal-entity.xml.txt');
    expect(failureTagOf(body)).toBe('Malformed');
  });

  it('a DOCTYPE with no entity declarations is Malformed', () => {
    const body =
      '<?xml version="1.0"?><!DOCTYPE rss SYSTEM "https://dtd.harborvale.example/rss.dtd">' +
      '<rss version="2.0"><channel><item><guid>d-1</guid></item></channel></rss>';
    expect(failureTagOf(body)).toBe('Malformed');
  });

  it('an Atom document with a DOCTYPE is Malformed', () => {
    const body =
      '<!DOCTYPE feed [<!ENTITY place "Oakmere">]><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>tag:x.example,2026:1</id><title>&place;</title></entry></feed>';
    expect(failureTagOf(body)).toBe('Malformed');
  });

  describe('an external entity pointing at a file', () => {
    const tokenFile = fixtureUrl('external-entity-token.txt');
    const token = readFileSync(tokenFile, 'utf8').trim();
    const template = fixture('external-entity.xml.txt');

    it('the fixtures are set up so a read would be visible', () => {
      expect(token.length).toBeGreaterThan(20);
      expect(template).not.toContain(token);
      expect(template).toContain('__TOKEN_FILE_URL__');
    });

    const variants: ReadonlyArray<{ readonly name: string; readonly body: string }> = [
      {
        name: 'general entity used in title and description',
        body: template.replace('__TOKEN_FILE_URL__', tokenFile.href),
      },
      {
        name: 'parameter entity referenced inside the DTD',
        body:
          `<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY % ext SYSTEM "${tokenFile.href}"> %ext;]>` +
          '<rss version="2.0"><channel><item><guid>p-1</guid><title>Parameter</title></item></channel></rss>',
      },
    ];
    for (const v of variants) {
      it(`${v.name}: Malformed, and the file's token appears nowhere in the result`, () => {
        expect(v.body).toContain(tokenFile.href);
        const result = parse(v.body);
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe('Malformed');
        }
        expect(JSON.stringify(result)).not.toContain(token);
      });
    }
  });

  it('an external entity pointing at a remote address is Malformed', () => {
    const body = `<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY remote SYSTEM "https://entities.harborvale.example/who.txt">]><rss version="2.0"><channel><item><guid>r-1</guid><title>&remote;</title></item></channel></rss>`;
    expect(failureTagOf(body)).toBe('Malformed');
  });

  it('nested entities (billion-laughs shape, small) are Malformed and never expanded', () => {
    // At most 8^3 * 2 copies of "laugh" if expanded: harmless, but it must not happen.
    const result = parse(fixture('nested-entities.xml.txt'));
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure._tag).toBe('Malformed');
    }
    expect(JSON.stringify(result)).not.toContain('laughlaugh');
  });
});

describe('parseFeed: the five XML entities and numeric references are decoded', () => {
  it('in an RSS title and description', () => {
    const body = rssDoc(
      '<item><guid>e-1</guid>' +
        '<title>Quill &amp; Fenwick &#8212; &quot;Oakmere&quot; &apos;26</title>' +
        '<description>1 &lt; 2 &gt; 0 &#x2192; caf&#233;</description></item>',
    );
    expect(itemsOf(body)).toEqual([
      {
        key: 'e-1',
        url: null,
        title: 'Quill & Fenwick \u{2014} "Oakmere" \'26',
        text: '1 < 2 > 0 \u{2192} caf\u{E9}',
        publishedAt: null,
      },
    ]);
  });
});

describe('parseFeed: purity', () => {
  it('gives equal results for the same body, and the same items as a fresh parse', () => {
    const body = fixture('rss.xml.txt');
    expect(parse(body)).toEqual(parse(body));
  });
});
