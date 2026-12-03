import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPost, displayUrl, MAX_GRAPHEMES } from '../src/bluesky.ts';
import type { Story } from '../src/hn.ts';

const story = (over: Partial<Story> = {}): Story => ({
  id: 1,
  title: 'A title',
  url: 'https://example.com/article',
  hnUrl: 'https://news.ycombinator.com/item?id=1',
  points: 100,
  publishedAt: new Date(),
  ...over,
});

const enc = new TextEncoder();
const dec = new TextDecoder();
const sliceBytes = (text: string, start: number, end: number) => dec.decode(enc.encode(text).slice(start, end));
const graphemeCount = (s: string) => [...new Intl.Segmenter().segment(s)].length;

test('formats post with link facets on URL and "Discuss on HN"', () => {
  const s = story({ title: 'Ünïcödé 🎉 title' });
  const { text, facets } = buildPost(s);

  assert.equal(text, `📰 Ünïcödé 🎉 title\n\n🔗 https://example.com/article\n\n💬 Discuss on HN`);
  assert.equal(facets.length, 2);

  const [url, discuss] = facets;
  assert.equal(sliceBytes(text, url.index.byteStart, url.index.byteEnd), 'https://example.com/article');
  assert.equal(url.features[0].uri, s.url);
  assert.equal(sliceBytes(text, discuss.index.byteStart, discuss.index.byteEnd), 'Discuss on HN');
  assert.equal(discuss.features[0].uri, s.hnUrl);
});

test('shortens displayed URL when over the limit, facet keeps full URL', () => {
  const longUrl = 'https://example.com/' + 'a'.repeat(300);
  const { text, facets } = buildPost(story({ url: longUrl }));

  assert.ok(graphemeCount(text) <= MAX_GRAPHEMES);
  const shown = sliceBytes(text, facets[0].index.byteStart, facets[0].index.byteEnd);
  assert.equal(shown, displayUrl(longUrl));
  assert.ok(shown.endsWith('…'));
  assert.equal(facets[0].features[0].uri, longUrl);
});

test('truncates title when still over the limit', () => {
  const { text, facets } = buildPost(story({ title: '🎉'.repeat(400) }));
  assert.equal(graphemeCount(text), MAX_GRAPHEMES);
  assert.match(text, /…\n\n🔗 /);
  assert.equal(sliceBytes(text, facets[1].index.byteStart, facets[1].index.byteEnd), 'Discuss on HN');
});

test('URL facet targets the URL, not a matching substring in the title', () => {
  const s = story({ title: 'example.com/article is great', url: 'example.com/article' });
  const { text, facets } = buildPost(s);
  const linkLineStart = enc.encode(text.slice(0, text.indexOf('🔗'))).length;
  assert.ok(facets[0].index.byteStart > linkLineStart);
});

test('displayUrl strips scheme and www', () => {
  assert.equal(displayUrl('https://www.example.com/x'), 'example.com/x');
});
