// The results table can be sorted by several columns at once.
//   A text column groups the rows and the next column orders each group.
//   Number columns picked together are blended into one ranking: a business high on both comes first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { C, now } from '../store.js';
import { queryBusinesses } from '../businesses.js';
import { sortLevels } from '../../shared/constants.js';

const uid = 'sort-user';
const firms = [
  // id, score, reviews, city
  ['a', 70, 12, 'Austin'], ['b', 70, 310, 'Austin'], ['c', 81, 5, 'Austin'], ['d', 70, null, 'Dallas'], ['e', 64, 310, 'Dallas'], ['f', 81, 40, 'Dallas'],
];

test('sort levels: measures next to each other share a level, other columns take one each', () => {
  assert.deepEqual(sortLevels(['reviews', 'score']), [{ blend: true, names: ['reviews', 'score'] }]);
  assert.deepEqual(sortLevels(['location', 'score', 'reviews']).map((l) => l.names), [['location'], ['score', 'reviews']]);
  assert.deepEqual(sortLevels(['score', 'name', 'reviews']).map((l) => l.names), [['score'], ['name'], ['reviews']]);
});

test('table sort: one column, a text column grouping a number, and numbers blended into one ranking', async () => {
  for (const [id, score, reviews, city] of firms) {
    await C.businesses(uid).set(id, { name: `Firm ${id.toUpperCase()}`, score, review_count: reviews, city, has_website: 1, social: '{}', tags: '[]', first_seen_at: now() });
  }
  const order = async (sort, dir) => (await queryBusinesses(uid, { sort, dir })).rows.map((r) => r.id).join('');

  assert.equal(await order('score', 'desc'), 'cfabde', 'one column: ties keep the order they were found in');
  assert.equal(await order('reviews', 'desc'), 'befacd', 'no reviews is last');
  assert.equal(await order('nonsense,reviews', 'asc,desc'), 'befacd', 'an unknown column is skipped, and the next keeps its own direction');
  assert.equal(await order('', ''), 'cfabde', 'nothing chosen: lead score, highest first');

  // Text first: the city groups, the score orders each city.
  assert.equal(await order('location,score', 'asc,desc'), 'cabfde');

  // Two numbers: neither is only a tie-breaker. F (2nd on score, 3rd on reviews) beats B (top reviews, middling
  // score), which beats C (top score, hardly any reviews); D, with no reviews at all, is last.
  assert.equal(await order('score,reviews', 'desc,desc'), 'fbcead');
  assert.equal(await order('reviews,score', 'desc,desc'), 'fbcead', 'the order they were clicked in does not matter');
  assert.equal(await order(['reviews', 'score'], ['desc', 'desc']), 'fbcead', 'lists work as well as comma-separated text');
  assert.equal(await order('score,reviews', 'desc,asc'), 'cfabde', 'each keeps its own direction; no reviews still counts as last');

  // Mixed: the city groups, and within a city the two numbers are blended.
  assert.equal(await order('location,score,reviews', 'asc,desc,desc'), 'bcafed');
  assert.equal(await order('score,reviews,name', 'asc,desc,asc'), 'ebafdc');
});
