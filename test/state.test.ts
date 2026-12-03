import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markPosted, parseState, pruneState, selectNext } from '../src/state.ts';
import { parseHits } from '../src/hn.ts';

const hits = [
  { objectID: '30', title: 'newest', url: 'https://c', points: 100, created_at_i: 3000 },
  { objectID: '10', title: 'oldest', url: 'https://a', points: 100, created_at_i: 1000 },
  { objectID: '20', title: 'ask hn', url: null, points: 100, created_at_i: 2000 },
  { objectID: 'x', title: 'bad id', created_at_i: 1 },
  { objectID: '40', title: '', created_at_i: 4000 },
];

test('parseHits sorts oldest first, drops invalid, falls back to HN url', () => {
  const stories = parseHits(hits);
  assert.deepEqual(stories.map(s => s.id), [10, 20, 30]);
  assert.equal(stories[1].url, 'https://news.ycombinator.com/item?id=20');
});

test('selectNext picks oldest unposted, respecting legacy floor', () => {
  const stories = parseHits(hits);
  assert.equal(selectNext(parseState(null), stories)?.id, 10);
  assert.equal(selectNext(parseState('{"lastStoryId": 10}'), stories)?.id, 20);

  const state = parseState('{"posted": {"10": "2026-01-01T00:00:00Z"}}');
  assert.equal(selectNext(state, stories)?.id, 20);

  markPosted(state, stories[1]);
  markPosted(state, stories[2]);
  assert.equal(selectNext(state, stories), undefined);
});

test('story that qualifies late is still picked up', () => {
  // 30 posted already; 10 only now crossed the threshold
  const state = parseState('{"posted": {"30": "2026-01-01T00:00:00Z"}}');
  assert.equal(selectNext(state, parseHits(hits))?.id, 10);
});

test('pruneState drops old entries', () => {
  const now = Date.parse('2026-01-03T00:00:00Z');
  const state = parseState('{"posted": {"1": "2026-01-01T00:00:00Z", "2": "2026-01-02T12:00:00Z"}}');
  pruneState(state, 24 * 3_600_000, now);
  assert.deepEqual(Object.keys(state.posted), ['2']);
});

test('parseState accepts the GitHub-era state file', () => {
  const s = parseState('{"posted": {"5": "2026-01-01T00:00:00Z"}, "lastStoryId": 3, "lastPostedAt": "2026-01-01T00:00:00Z"}');
  assert.equal(s.lastStoryId, 3);
  assert.equal(s.lastPostedAt, '2026-01-01T00:00:00Z');
});
