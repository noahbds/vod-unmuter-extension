// src/common/format.js: numbers, sizes, durations and dates as text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { agoText, clock, mb, minutes, plural, span, timeAgo } from '../../src/common/format.js';

test('clock, span, agoText and plural format times and counts', () => {
  assert.equal(clock(0), '0:00');
  assert.equal(clock(125), '2:05');
  assert.equal(clock(3661), '1:01:01');
  assert.equal(span(45), '45s');
  assert.equal(span(125), '2m 05s');
  assert.equal(span(7500), '2h 05m');
  assert.equal(agoText(10 * 60 * 1000), 'less than an hour ago');
  assert.equal(agoText(5 * 36e5), '5 hours ago');
  assert.equal(agoText(72 * 36e5), '3 days ago');
  assert.equal(plural(1, 'part'), '1 part');
  assert.equal(plural(3, 'part'), '3 parts');
});

test('mb, minutes and timeAgo', () => {
  assert.equal(mb(3.4e6), '3.4 MB');
  assert.equal(mb(42e6), '42 MB');
  assert.equal(minutes(12.4 * 6e4), '12 min');
  assert.equal(minutes(-5), '0 min');
  assert.equal(timeAgo(Date.now()), 'just now');
  assert.equal(timeAgo(Date.now() - 5 * 6e4), '5 min ago');
  assert.equal(timeAgo(Date.now() - 3 * 36e5), '3 h ago');
  assert.equal(timeAgo(Date.now() - 72 * 36e5), '3 days ago');
});
