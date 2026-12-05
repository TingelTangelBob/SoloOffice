import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarToday } from '../shared/calendarToday.js';

test('calendarToday: Berlin liegt kurz nach Mitternacht schon einen Tag vor UTC', () => {
  const now = new Date('2026-12-05T23:30:00Z');
  assert.equal(calendarToday('Europe/Berlin', now), '2026-12-06');
  assert.equal(calendarToday('UTC', now), '2026-12-05');
});

test('calendarToday: Sommerzeit und ungültige Zeitzone', () => {
  assert.equal(calendarToday('Europe/Berlin', new Date('2026-07-01T22:30:00Z')), '2026-07-02');
  assert.equal(calendarToday('Kein/Ort', new Date('2026-12-05T23:30:00Z')), '2026-12-06');
  assert.equal(calendarToday(undefined, new Date('2026-12-05T10:00:00Z')), '2026-12-05');
});
