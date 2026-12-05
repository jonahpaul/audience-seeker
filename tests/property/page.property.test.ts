// The nesting pass of the page adapter against the parser it mirrors (docs/decisions/0011,
// "Nesting limit"). The pass must never give less than the depth of the tree that cheerio/slim
// (htmlparser2) builds, or a body could pass the limit and still be expensive to parse.
// Documents are built from fragments that exercise the parser's rules: unclosed and
// mis-nested tags, void elements, implied closes, lone closing tags, comments, CDATA,
// declarations, raw-text elements, attributes holding `<` and `>`, and svg and math with
// self-closed tags. Seed and run count come from tests/support/pbt.ts.
//
// The count of svg and math contexts cannot be compared here: the parser keeps that stack to
// itself, and cheerio exposes only the tree.
import { describe, expect, it } from '@effect/vitest';
import { load } from 'cheerio/slim';
import fc from 'fast-check';

import { nestingOf } from '../../src/adapters/page.js';
import { pbtParams } from '../support/pbt.js';

/** Elements without content in htmlparser2: leaves, and not part of the nesting count. */
const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'basefont',
  'br',
  'col',
  'command',
  'embed',
  'frame',
  'hr',
  'image',
  'img',
  'input',
  'isindex',
  'keygen',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

interface TreeNode {
  readonly type: string;
  readonly name?: string;
  readonly children?: ReadonlyArray<TreeNode>;
}

const isElement = (node: TreeNode): boolean =>
  node.type === 'tag' || node.type === 'script' || node.type === 'style';

/** The deepest nesting of elements with content in the tree cheerio/slim builds. */
const treeDepth = (body: string): number => {
  const root: TreeNode | undefined = load(body).root()[0];
  if (root === undefined) return 0;
  let deepest = 0;
  const pending: Array<readonly [TreeNode, number]> = [[root, 0]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [node, depth] = next;
    for (const child of node.children ?? []) {
      if (!isElement(child) || VOID_ELEMENTS.has((child.name ?? '').toLowerCase())) continue;
      deepest = Math.max(deepest, depth + 1);
      pending.push([child, depth + 1]);
    }
  }
  return deepest;
};

const FRAGMENTS: ReadonlyArray<string> = [
  // Elements opened and closed, in any order and letter case.
  '<div>',
  '</div>',
  '<DIV>',
  '</Div>',
  '<div\n>',
  '<span>',
  '</span>',
  '<b>',
  '</b>',
  '<i a=b>',
  '<i a = "q">',
  '<i/ >',
  '<div/>',
  // Implied closes.
  '<p>',
  '</p>',
  '</p >',
  '<P>',
  '<p/>',
  '<li>',
  '<li/>',
  '<ul>',
  '</ul>',
  '<h1>',
  '<dd>',
  '<dt>',
  '<rt>',
  '<table>',
  '<tbody>',
  '<thead>',
  '<tr>',
  '<td>',
  '<select>',
  '<option>',
  '<body>',
  '<head>',
  // Void elements and closing tags of void elements.
  '<br>',
  '</br>',
  '<input>',
  '<link>',
  // Comments, CDATA, declarations and processing instructions, whole and broken.
  '<!--',
  '-->',
  '<!-->',
  '<!--->',
  '<!-',
  '<![CDATA[',
  ']]>',
  '<![CDAT',
  '<!x>',
  '<?pi?>',
  '</ >',
  '</>',
  // Raw-text elements and their ends.
  '<script>',
  '</script>',
  '</SCRIPT >',
  '<script/>',
  '<scripts>',
  '<style>',
  '</style>',
  '<title>',
  '</title>',
  '<textarea>',
  '</textarea>',
  '<xmp>',
  '</xmp>',
  '\u001c/script>',
  // Attributes holding markup.
  '<a href="x>y">',
  "<a b='<div>'>",
  '</div x="</span>">',
  // svg and math, self-closed tags inside them, and integration elements.
  '<svg>',
  '</svg>',
  '<svg/>',
  '<path/>',
  '<math>',
  '</math>',
  '<math/>',
  '<mi>',
  '</mi>',
  '<mtext>',
  '<desc>',
  '<foreignObject>',
  '</foreignObject>',
  // Text and loose characters.
  'text',
  '&amp;',
  '&lt;',
  '<',
  '>',
  '/',
  '"',
  "'",
  ' ',
  '\t',
  '-',
  '!',
  '<s>',
  '<t>',
  '<x>',
];

const documents: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...FRAGMENTS), { maxLength: 80 })
  .map((parts) => parts.join(''));

describe('the nesting pass and the parser', () => {
  it('the pass never gives less than the depth of the tree the parser builds', () => {
    fc.assert(
      fc.property(documents, (body) => {
        expect(nestingOf(body).depth).toBeGreaterThanOrEqual(treeDepth(body));
      }),
      pbtParams(),
    );
  });

  it('on these documents the pass gives exactly that depth, so it refuses no more than it must', () => {
    // Not required by the rule, which allows more; a difference here means the parser and
    // the pass have drifted apart and the pass should be checked against the parser again.
    fc.assert(
      fc.property(documents, (body) => {
        expect(nestingOf(body).depth).toBe(treeDepth(body));
      }),
      pbtParams(),
    );
  });
});
