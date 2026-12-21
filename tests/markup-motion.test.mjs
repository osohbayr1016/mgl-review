import test from 'node:test';
import assert from 'node:assert/strict';
import {markupSteps, markupFrame} from '../web/geometry.mjs';

test('a mark on this sheet gets one smooth slide, including at unchanged zoom', () => {
  for (const start of [.05, .62, 2.5, 8]) {
    const steps = markupSteps(start, 2.5, .45, 0);
    assert.deepEqual(steps.map(s => s.point), ['mark']);
    const [s] = steps;
    assert.deepEqual(markupFrame(start, s, -10), {zoom: start, progress: 0});
    assert.equal(markupFrame(start, s, s.ms / 2).progress, .5);
    assert.deepEqual(markupFrame(start, s, s.ms + 500), {zoom: 2.5, progress: 1});
    assert.ok(markupFrame(start, s, s.ms / 10).progress < .05);
    assert.ok(markupFrame(start, s, s.ms * .9).progress > .95);
  }
});

test('scroll between sheets at overview before closing in, with bounded total time', () => {
  for (const pages of [1, 4, 50, 199]) {
    const trip = markupSteps(2.5, 1.8, .6, pages);
    assert.deepEqual(trip.map(s => s.point), ['source', 'sheet', 'mark']);
    assert.deepEqual(trip.map(s => s.zoom), [.6, .6, 1.8]);
    assert.ok(trip.reduce((total, step) => total + step.ms, 0) <= 800);
    assert.equal(markupFrame(.6, trip[1], 100).zoom, .6);
    assert.deepEqual(markupSteps(.4, 2.5, .6, pages).map(s => s.point), ['sheet', 'mark']);
  }
});
