// Points of docs/decisions/0006 (feed adapter) that the first test pass left open and the note
// now settles, and the implementer's own edge cases: what is not well-formed XML, the Atom
// link rule, trimming, the root without a namespace, `&nbsp;`, xhtml text, the entry limit
// and deep nesting. Every name, place and address is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';
import { Result } from 'effect';

import { parseFeed, toPlainText } from '../../src/adapters/feed.js';
import type { FeedItem } from '../../src/domain/records.js';

const itemsOf = (body: string): ReadonlyArray<FeedItem> => {
  const result = parseFeed(body);
  if (Result.isFailure(result)) throw new Error('expected a parsed feed, got Malformed');
  return result.success;
};

const isMalformed = (body: string): boolean => {
  const result = parseFeed(body);
  return Result.isFailure(result) && result.failure._tag === 'Malformed';
};

const rssDoc = (items: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Harborvale Ledger</title>${items}</channel></rss>`;

const atomDoc = (entries: string): string =>
  `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Saltmarsh Bulletin</title>${entries}</feed>`;

describe('parseFeed: the Atom link rule', () => {
  it('skips an entry with no id whose only link is rel="self"', () => {
    const body = atomDoc(
      '<entry><title>Mara Quill</title><link rel="self" href="https://bulletin.saltmarsh.example/api/1"/></entry>' +
        '<entry><id>tag:bulletin.saltmarsh.example,2026:2</id></entry>',
    );
    expect(itemsOf(body).map((item) => item.key)).toEqual([
      'tag:bulletin.saltmarsh.example,2026:2',
    ]);
  });

  it('skips an entry with no id whose links are all of other kinds', () => {
    const body = atomDoc(
      '<entry><link rel="enclosure" href="https://bulletin.saltmarsh.example/a.pdf"/>' +
        '<link rel="related" href="https://bulletin.saltmarsh.example/b"/></entry>',
    );
    expect(itemsOf(body)).toEqual([]);
  });

  it('an entry with an id and only a rel="self" link has no url', () => {
    const body = atomDoc(
      '<entry><id>tag:x.example,2026:3</id><link rel="self" href="https://bulletin.saltmarsh.example/api/3"/></entry>',
    );
    expect(itemsOf(body)).toEqual([
      { key: 'tag:x.example,2026:3', url: null, title: '', text: '', publishedAt: null },
    ]);
  });

  it('passes over an alternate link with an empty href for the next one', () => {
    const body = atomDoc(
      '<entry><id>tag:x.example,2026:4</id><link href="  "/>' +
        '<link rel="alternate" href="https://bulletin.saltmarsh.example/n/4"/></entry>',
    );
    expect(itemsOf(body)[0]?.url).toBe('https://bulletin.saltmarsh.example/n/4');
  });
});

describe('parseFeed: links and dates are trimmed', () => {
  it('RSS link, guid and pubDate', () => {
    const body = rssDoc(
      '<item><guid>\n  g-1 \t</guid><link>\n   https://news.harborvale.example/a?x=1&amp;y=2  \n</link>' +
        '<pubDate>\n  Fri, 13 Mar 2026 18:30:00 GMT \n</pubDate></item>',
    );
    expect(itemsOf(body)).toEqual([
      {
        key: 'g-1',
        url: 'https://news.harborvale.example/a?x=1&y=2',
        title: '',
        text: '',
        publishedAt: 'Fri, 13 Mar 2026 18:30:00 GMT',
      },
    ]);
  });

  it('Atom link href, id and dates', () => {
    const body = atomDoc(
      '<entry><link href="  https://bulletin.saltmarsh.example/n/5\n"/>' +
        '<updated>\n 2026-03-14T09:00:00Z  </updated></entry>',
    );
    expect(itemsOf(body)).toEqual([
      {
        key: 'https://bulletin.saltmarsh.example/n/5',
        url: 'https://bulletin.saltmarsh.example/n/5',
        title: '',
        text: '',
        publishedAt: '2026-03-14T09:00:00Z',
      },
    ]);
  });

  it('a link that is white space only counts as no link', () => {
    const body = rssDoc('<item><guid>g-2</guid><link> \n </link></item>');
    expect(itemsOf(body)[0]?.url).toBeNull();
  });

  it('an empty published falls back to updated; an empty pubDate is null', () => {
    const atom = atomDoc(
      '<entry><id>tag:x.example,2026:6</id><published> </published><updated>2026-03-15T10:00:00Z</updated></entry>',
    );
    expect(itemsOf(atom)[0]?.publishedAt).toBe('2026-03-15T10:00:00Z');
    expect(
      itemsOf(rssDoc('<item><guid>g-3</guid><pubDate>  </pubDate></item>'))[0]?.publishedAt,
    ).toBeNull();
  });
});

describe('parseFeed: the root is recognized by its name, not its namespace', () => {
  it('reads a feed root without the Atom namespace', () => {
    const body =
      '<feed><entry><id>tag:x.example,2026:7</id><title>Mara Quill</title></entry></feed>';
    expect(itemsOf(body)).toEqual([
      { key: 'tag:x.example,2026:7', url: null, title: 'Mara Quill', text: '', publishedAt: null },
    ]);
  });

  it('reads a feed root in another namespace', () => {
    const body = '<feed xmlns="urn:example:other"><entry><id>e-8</id></entry></feed>';
    expect(itemsOf(body).map((item) => item.key)).toEqual(['e-8']);
  });
});

describe('parseFeed: text is never read as a number or a boolean', () => {
  it('keeps titles, guids and dates as the exact text', () => {
    const body = rssDoc(
      '<item><guid>0x1F</guid><title>true</title><description>1e3</description><pubDate>2026</pubDate></item>' +
        '<item><guid>-0.50</guid><title>00731</title><description>false</description></item>',
    );
    expect(itemsOf(body)).toEqual([
      { key: '0x1F', url: null, title: 'true', text: '1e3', publishedAt: '2026' },
      { key: '-0.50', url: null, title: '00731', text: 'false', publishedAt: null },
    ]);
  });
});

describe('parseFeed: HTML in content', () => {
  it('&nbsp; in escaped HTML becomes an ordinary space', () => {
    const body = rssDoc(
      '<item><guid>n-1</guid><description>Mara&amp;nbsp;Quill at&amp;nbsp;&amp;nbsp;Oakmere</description></item>',
    );
    expect(itemsOf(body)[0]?.text).toBe('Mara Quill at Oakmere');
  });

  it('&nbsp; in CDATA becomes an ordinary space', () => {
    const body = rssDoc(
      '<item><guid>n-2</guid><description><![CDATA[<p>Mara&nbsp;Quill</p>]]></description></item>',
    );
    expect(itemsOf(body)[0]?.text).toBe('Mara Quill');
  });

  it('CDATA is taken as written: its references are decoded once, as HTML', () => {
    const body = rssDoc(
      '<item><guid>n-3</guid><title><![CDATA[Fish &amp;lt; chips]]></title></item>',
    );
    expect(itemsOf(body)[0]?.title).toBe('Fish &lt; chips');
  });

  it('text and CDATA in one element are joined in document order', () => {
    const body = rssDoc(
      '<item><guid>n-4</guid><title>Mara <![CDATA[<b>Qu</b>]]>ill &amp; Fenwick</title></item>',
    );
    expect(itemsOf(body)[0]?.title).toBe('Mara Quill & Fenwick');
  });

  it('content with only markup falls back to the summary', () => {
    const body = atomDoc(
      '<entry><id>tag:x.example,2026:9</id><content type="html">&lt;p&gt; &lt;/p&gt;&lt;br&gt;</content>' +
        '<summary>Oakmere market.</summary></entry>',
    );
    expect(itemsOf(body)[0]?.text).toBe('Oakmere market.');
  });

  it('out-of-line Atom content (src, no text) falls back to the summary', () => {
    const body = atomDoc(
      '<entry><id>tag:x.example,2026:10</id><content type="text/html" src="https://bulletin.saltmarsh.example/c"/>' +
        '<summary>Lantern Hall notice.</summary></entry>',
    );
    expect(itemsOf(body)[0]?.text).toBe('Lantern Hall notice.');
  });
});

describe('parseFeed: Atom xhtml content', () => {
  it('escaped characters in xhtml text stay text and are not read as tags', () => {
    const body = atomDoc(
      '<entry><id>tag:x.example,2026:11</id><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">' +
        '<p>Use &lt;b&gt; for Mara &amp; Quill</p><p>2 &lt; 3</p></div></content></entry>',
    );
    expect(itemsOf(body)[0]?.text).toBe('Use <b> for Mara & Quill 2 < 3');
  });

  it('prefixed xhtml elements follow the same block and inline rules', () => {
    const body =
      '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:xhtml="http://www.w3.org/1999/xhtml">' +
      '<entry><id>e-12</id><title type="xhtml"><xhtml:div>Mara Qu<xhtml:em>ill</xhtml:em></xhtml:div></title>' +
      '<content type="xhtml"><xhtml:div><xhtml:p>One</xhtml:p><xhtml:p>Two<xhtml:br/>Three</xhtml:p>' +
      '<xhtml:script>var who = "Fenwick";</xhtml:script></xhtml:div></content></entry></feed>';
    expect(itemsOf(body)).toEqual([
      { key: 'e-12', url: null, title: 'Mara Quill', text: 'One Two Three', publishedAt: null },
    ]);
  });
});

describe('parseFeed: the entry limit', () => {
  it('reads the first 500 entry elements, so entries after them are not read', () => {
    const skipped = '<item><title>no key</title></item>'.repeat(500);
    expect(itemsOf(rssDoc(`${skipped}<item><guid>late</guid></item>`))).toEqual([]);
  });

  it('applies to Atom entries too', () => {
    const entries: string[] = [];
    for (let i = 1; i <= 502; i += 1) entries.push(`<entry><id>a-${i}</id></entry>`);
    const keys = itemsOf(atomDoc(entries.join(''))).map((item) => item.key);
    expect(keys).toHaveLength(500);
    expect(keys.at(-1)).toBe('a-500');
  });
});

describe('parseFeed: well-formed documents that are read', () => {
  it('a byte order mark, CRLF line ends, comments and processing instructions', () => {
    const body =
      '\u{FEFF}<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\r\n' +
      '<?xml-stylesheet type="text/xsl" href="/s.xsl"?>\r\n<!-- note -->\r\n' +
      '<rss version="2.0"><channel><!-- c --><item><?pi don\'t?><guid>w-1</guid>' +
      '<title>Mara <!-- hidden -->Quill</title></item></channel></rss>\r\n<!-- after -->\r\n';
    expect(itemsOf(body)).toEqual([
      { key: 'w-1', url: null, title: 'Mara Quill', text: '', publishedAt: null },
    ]);
  });

  it('single-quoted attributes, and > and quotes inside attribute values', () => {
    const body = atomDoc(
      `<entry><link rel='alternate' title='a > b "c"' href='https://bulletin.saltmarsh.example/q?a=1&amp;b=2'/></entry>`,
    );
    expect(itemsOf(body)[0]?.url).toBe('https://bulletin.saltmarsh.example/q?a=1&b=2');
  });

  it('a character reference outside the Basic Multilingual Plane', () => {
    const body = rssDoc('<item><guid>w-2</guid><title>Hall &#x1F3DB; &#127963;</title></item>');
    expect(itemsOf(body)[0]?.title).toBe('Hall \u{1F3DB} \u{1F3DB}');
  });

  it('takes the first guid when an item has two', () => {
    const body = rssDoc('<item><guid>first</guid><guid>second</guid></item>');
    expect(itemsOf(body)[0]?.key).toBe('first');
  });
});

describe('parseFeed: what is not well-formed is Malformed', () => {
  const cases: ReadonlyArray<{ readonly name: string; readonly body: string }> = [
    {
      name: 'a bare & in an attribute value',
      body: atomDoc('<entry><link href="https://x.example/?a=1&b=2"/></entry>'),
    },
    {
      name: 'an undeclared entity in an attribute value',
      body: atomDoc('<entry><link href="&eacute;"/></entry>'),
    },
    { name: 'a < in an attribute value', body: atomDoc('<entry><link href="a<b"/></entry>') },
    { name: 'an unquoted attribute value', body: atomDoc('<entry><link href=x/></entry>') },
    { name: 'a repeated attribute', body: atomDoc('<entry><link href="a" href="b"/></entry>') },
    {
      name: 'attributes without white space between them',
      body: atomDoc('<entry><link rel="a"href="b"/></entry>'),
    },
    {
      name: 'a numeric reference to a character XML forbids',
      body: rssDoc('<item><guid>x&#0;</guid></item>'),
    },
    {
      name: 'a numeric reference to a surrogate',
      body: rssDoc('<item><guid>x&#xD800;</guid></item>'),
    },
    {
      name: 'a numeric reference beyond Unicode',
      body: rssDoc('<item><guid>x&#x110000;</guid></item>'),
    },
    {
      name: 'a reference without its semicolon',
      body: rssDoc('<item><guid>Salt &amp Pepper</guid></item>'),
    },
    { name: 'a control character in text', body: rssDoc('<item><guid>x\u{8}y</guid></item>') },
    { name: ']]> in text', body: rssDoc('<item><guid>a]]>b</guid></item>') },
    { name: 'an unterminated CDATA section', body: rssDoc('<item><guid><![CDATA[x</guid></item>') },
    { name: 'an unterminated comment after the root', body: `${rssDoc('')}<!-- open` },
    { name: '-- inside a comment', body: `<!-- a -- b -->${rssDoc('')}` },
    { name: 'text after the root', body: `${rssDoc('')} trailing` },
    { name: 'CDATA outside the root', body: `<![CDATA[x]]>${rssDoc('')}` },
    { name: 'white space before the XML declaration', body: `\n${rssDoc('')}` },
    { name: 'a second XML declaration', body: `<?xml version="1.0"?>${rssDoc('')}` },
    { name: 'an XML declaration without a version', body: '<?xml encoding="UTF-8"?><feed/>' },
    {
      name: 'a DOCTYPE inside the root element',
      body: rssDoc('<!DOCTYPE x><item><guid>d</guid></item>'),
    },
    { name: 'a DOCTYPE after the root element', body: `${rssDoc('')}<!DOCTYPE rss>` },
    { name: 'a lower-case doctype', body: '<!doctype feed><feed/>' },
    { name: 'a space before an empty-element close', body: '<feed><entry/ ></feed>' },
    { name: 'an end tag that was never opened', body: '<feed></entry></feed>' },
    { name: 'a tag name that starts with a digit', body: '<feed><1entry/></feed>' },
    { name: 'an empty-element root that is not a feed', body: '<urlset/>' },
    { name: 'a prefixed rss root', body: '<x:rss xmlns:x="urn:example:x"><channel/></x:rss>' },
    {
      name: 'elements nested deeper than the parser allows',
      body: `<feed>${'<a>'.repeat(120)}${'</a>'.repeat(120)}</feed>`,
    },
    {
      // An XML name may hold U+FEFF, but the parser would split it there and read `entry`.
      name: 'an element name holding U+FEFF',
      body: '<feed><entry\u{FEFF}x><id>e-13</id></entry\u{FEFF}x></feed>',
    },
  ];
  for (const c of cases) {
    it(c.name, () => {
      expect(isMalformed(c.body)).toBe(true);
    });
  }
});

describe('toPlainText: further cases', () => {
  it('&nbsp; and a literal no-break space become ordinary spaces', () => {
    expect(toPlainText('Mara&nbsp;Quill\u{A0}at&nbsp;&nbsp;Oakmere')).toBe('Mara Quill at Oakmere');
  });

  it('other White_Space characters collapse too, but not U+200B or U+FEFF', () => {
    expect(toPlainText('Mara\u{2003}\u{3000}Quill\u{2028}x')).toBe('Mara Quill x');
    expect(toPlainText('Mara\u{200B}Quill')).toBe('Mara\u{200B}Quill');
  });

  it('a < inside a tag-free run of text keeps its neighbours', () => {
    expect(toPlainText('<p>2 < 3</p><p>Quill</p>')).toBe('2 < 3 Quill');
  });

  it('deeply nested markup does not exhaust the call stack', () => {
    const depth = 20000;
    const markup = `${'<span>'.repeat(depth)}Mara Quill${'</span>'.repeat(depth)}`;
    expect(toPlainText(markup)).toBe('Mara Quill');
  });

  it('an image or a link is never followed: only its text remains', () => {
    expect(
      toPlainText(
        '<img src="https://img.harborvale.example/a.png" alt="Fenwick">Mara <a href="https://x.example/">Quill</a>',
      ),
    ).toBe('Mara Quill');
  });
});

describe('the adapter loads no HTTP client', () => {
  it('importing it installs no process-wide HTTP dispatcher', () => {
    // The adapter is imported at the top of this file. cheerio's main entry imports undici,
    // which installs its agent under this symbol, where the platform fetch looks for it.
    const dispatcher: unknown = Reflect.get(globalThis, Symbol.for('undici.globalDispatcher.1'));
    expect(dispatcher).toBeUndefined();
  });
});

describe('parseFeed: a long white-space run inside a field is read in linear time', () => {
  // About a million spaces between two words. A trim written as one regular expression with
  // a trailing-anchored branch retries that branch at every position of the run, which is
  // quadratic: such a test runs far past the test timeout.
  const run = ' '.repeat(1_000_000);

  it('in an RSS guid', () => {
    const body = rssDoc(`<item><guid> \n w${run}x \t</guid></item>`);
    expect(itemsOf(body)[0]?.key).toBe(`w${run}x`);
  });

  it('in an Atom link href', () => {
    const body = atomDoc(
      `<entry><link href=" https://bulletin.saltmarsh.example/w${run}x "/></entry>`,
    );
    const item = itemsOf(body)[0];
    expect(item?.url).toBe(`https://bulletin.saltmarsh.example/w${run}x`);
    expect(item?.key).toBe(`https://bulletin.saltmarsh.example/w${run}x`);
  });

  it('in an HTML description', () => {
    const body = rssDoc(
      `<item><guid>long-1</guid><description>&lt;p&gt;Mara${run}Quill&lt;/p&gt;${run}</description></item>`,
    );
    expect(itemsOf(body)[0]?.text).toBe('Mara Quill');
  });
});

describe('parseFeed: Atom text constructs follow their type', () => {
  const sentence = 'Seats: Oakmere&lt;Thornbury after the vote; Mara Quill to chair';
  const literal = 'Seats: Oakmere<Thornbury after the vote; Mara Quill to chair';
  const entry = (inner: string): FeedItem | undefined =>
    itemsOf(atomDoc(`<entry><id>tag:x.example,2026:t</id>${inner}</entry>`))[0];

  it('a summary with no type is literal text: a < starts no tag', () => {
    expect(entry(`<summary>${sentence}</summary>`)?.text).toBe(literal);
  });

  it('content with no type is literal text', () => {
    expect(entry(`<content>${sentence}</content>`)?.text).toBe(literal);
  });

  it('a title with no type is literal text', () => {
    expect(entry(`<title>${sentence}</title>`)?.title).toBe(literal);
  });

  it('type="text" written out is literal text in title, summary and content', () => {
    const item = entry(
      `<title type="text">${sentence}</title><summary type="text">S: a&lt;b c</summary>`,
    );
    expect(item?.title).toBe(literal);
    expect(item?.text).toBe('S: a<b c');
    expect(entry(`<content type=" text ">${sentence}</content>`)?.text).toBe(literal);
  });

  it('literal text keeps escaped markup and references as written, and collapses white space', () => {
    const item = entry(
      '<title>Use &lt;b&gt; for &amp;amp;\n   bold</title><summary><![CDATA[Mara <i>Quill</i>]]></summary>',
    );
    expect(item?.title).toBe('Use <b> for &amp; bold');
    expect(item?.text).toBe('Mara <i>Quill</i>');
  });

  it('type="html" still goes through toPlainText and loses its tags', () => {
    const item = entry(
      `<title type="html">${sentence}</title><summary type="html">&lt;p&gt;Mara &lt;b&gt;Quill&lt;/b&gt;&lt;/p&gt;</summary>`,
    );
    expect(item?.title).toBe('Seats: Oakmere');
    expect(item?.text).toBe('Mara Quill');
  });

  it('RSS is unchanged: its fields always go through toPlainText', () => {
    const body = rssDoc(`<item><guid>r-t</guid><title>${sentence}</title></item>`);
    expect(itemsOf(body)[0]?.title).toBe('Seats: Oakmere');
  });
});
