import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import { createMitteilungenRouter } from '../routes/mitteilungen.js';
import { activeAnnouncements, loadMitteilungen, releaseNotes } from '../services/mitteilungen.js';

const JETZT = new Date('2026-12-02T12:00:00Z');
const DATEI = JSON.stringify({
  announcements: [
    { id: 'wartung', title: 'Wartung', body: 'Kurze Pause am Sonntag.', starts_at: '2026-12-01T00:00:00Z', ends_at: '2026-12-08T00:00:00Z', audience: 'all' },
    { id: 'hosted', title: 'Nur gehostet', body: 'Neue Abrechnung.', starts_at: '2026-12-02T00:00:00Z', audience: 'hosted' },
    { id: 'self', title: 'Nur Self-Hosting', body: 'Update bitte einspielen.', starts_at: '2026-11-20T00:00:00Z', audience: 'selfhosted' },
    { id: 'alt', title: 'Abgelaufen', body: 'x', starts_at: '2026-10-01T00:00:00Z', ends_at: '2026-10-02T00:00:00Z' },
    { id: 'spaeter', title: 'Später', body: 'x', starts_at: '2027-01-01T00:00:00Z' },
    { id: 'kaputt', title: '', body: 'ohne Titel', starts_at: '2026-12-01T00:00:00Z' },
    { id: 'falsch', title: 'Falsch', body: 'x', starts_at: '2026-12-01T00:00:00Z', audience: 'alle' },
  ],
  releaseNotes: [
    { id: 'r1', version: '2026.11.01', title: 'November', body: 'Neu: …', released_at: '2026-11-01T10:00:00Z' },
    { id: 'r2', version: '2026.12.01', title: 'Dezember', body: 'Neu: …', released_at: '2026-12-01T10:00:00Z' },
    { id: 'r3', version: '', title: 'ohne Version', body: 'x', released_at: '2026-12-01T10:00:00Z' },
  ],
});

test('Mitteilungen: Datei im Repo ist gültig', () => {
  const data = loadMitteilungen();
  assert.ok(Array.isArray(data.announcements));
  assert.ok(Array.isArray(data.releaseNotes));
});

test('Mitteilungen: ungültige Einträge fallen weg, Zeitraum und Zielgruppe werden beachtet', () => {
  const data = loadMitteilungen({ raw: DATEI });
  assert.deepEqual(data.announcements.map(a => a.id), ['wartung', 'hosted', 'self', 'alt', 'spaeter']);
  assert.deepEqual(data.releaseNotes.map(r => r.id), ['r1', 'r2']);
  assert.deepEqual(activeAnnouncements({ data, env: { SIGNUP_ENABLED: 'true' }, now: JETZT }).map(a => a.id), ['hosted', 'wartung']);
  assert.deepEqual(activeAnnouncements({ data, env: {}, now: JETZT }).map(a => a.id), ['wartung', 'self']);
  assert.deepEqual(releaseNotes({ data }).map(r => r.version), ['2026.12.01', '2026.11.01']);
  assert.deepEqual(Object.keys(data.announcements[0]), ['id', 'title', 'body', 'starts_at', 'ends_at', 'audience']);
  assert.deepEqual(loadMitteilungen({ raw: '{kaputt' }), { announcements: [], releaseNotes: [] });
});

test('Mitteilungen: Routen liefern die Felder der Control Plane', async () => {
  const app = express();
  app.use('/api', createMitteilungenRouter({ env: {}, load: () => loadMitteilungen({ raw: DATEI }) }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const basis = `http://127.0.0.1:${server.address().port}/api`;
  try {
    const ankuendigungen = await (await fetch(`${basis}/announcements`)).json();
    assert.ok(ankuendigungen.announcements.some(a => a.id === 'wartung'));
    const notes = await fetch(`${basis}/release-notes`);
    assert.equal(notes.headers.get('cache-control'), 'private, max-age=300');
    assert.deepEqual((await notes.json()).releaseNotes.map(r => r.id), ['r2', 'r1']);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
