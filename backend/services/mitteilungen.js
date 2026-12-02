import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import logger from '../utils/logger.js';
import { hostedInstance } from '../utils/signupConfig.js';

/**
 * Ankündigungen und Release-Notes aus `backend/content/mitteilungen.json`
 * (Plan „Control Plane ablösen“, E4). Bisher lagen sie in den Tabellen
 * `announcements` und `release_notes` der Control Plane; die Antworten von
 * `/api/announcements` und `/api/release-notes` behalten deren Felder.
 *
 * Ankündigung: `{ id, title, body, starts_at, ends_at?, audience }`, sichtbar
 * zwischen `starts_at` und `ends_at`; `audience` ist `all`, `hosted` oder
 * `selfhosted`. Release-Note: `{ id, version, title, body, released_at }`.
 * Ungültige Einträge werden mit einer Warnung im Log ausgelassen.
 */

export const MITTEILUNGEN_DATEI = fileURLToPath(new URL('../content/mitteilungen.json', import.meta.url));
const AUDIENCES = new Set(['all', 'hosted', 'selfhosted']);
const MAX_RELEASE_NOTES = 50;

const text = (value, max) => (typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : null);

function zeitpunkt(value) {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function normaliseAnnouncement(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const id = text(entry.id, 80);
  const title = text(entry.title, 200);
  const body = text(entry.body, 5000);
  const startsAt = zeitpunkt(entry.starts_at);
  const endsAt = entry.ends_at == null ? null : zeitpunkt(entry.ends_at);
  const audience = entry.audience ?? 'all';
  if (!id || !title || !body || !startsAt || (entry.ends_at != null && !endsAt) || !AUDIENCES.has(audience)) return null;
  return { id, title, body, starts_at: startsAt, ends_at: endsAt, audience };
}

export function normaliseReleaseNote(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const id = text(entry.id, 80);
  const version = text(entry.version, 40);
  const title = text(entry.title, 200);
  const body = text(entry.body, 20000);
  const releasedAt = zeitpunkt(entry.released_at);
  if (!id || !version || !title || !body || !releasedAt) return null;
  return { id, version, title, body, released_at: releasedAt };
}

function normaliseList(list, normalise, art) {
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry, index) => {
    const value = normalise(entry);
    if (!value) logger.warn('Mitteilungen: ungültiger Eintrag ausgelassen', { art, index });
    return value ? [value] : [];
  });
}

/** Datei lesen und prüfen. Reine Funktion bis auf das Lesen; `raw` ersetzt die Datei in Tests. */
export function loadMitteilungen({ raw, file = MITTEILUNGEN_DATEI } = {}) {
  try {
    const data = JSON.parse(raw ?? readFileSync(file, 'utf8'));
    return {
      announcements: normaliseList(data?.announcements, normaliseAnnouncement, 'announcements'),
      releaseNotes: normaliseList(data?.releaseNotes, normaliseReleaseNote, 'releaseNotes'),
    };
  } catch (error) {
    logger.error('Mitteilungen konnten nicht gelesen werden', { error: error.message });
    return { announcements: [], releaseNotes: [] };
  }
}

let cache = null;
function current() {
  // Die Datei kommt mit dem Release und ändert sich zur Laufzeit nicht.
  cache ??= loadMitteilungen();
  return cache;
}

/** Aktive Ankündigungen für diese Installation, neueste zuerst. */
export function activeAnnouncements({ data = current(), env = process.env, now = new Date() } = {}) {
  const audiences = new Set(['all', hostedInstance(env) ? 'hosted' : 'selfhosted']);
  return data.announcements
    .filter(entry => audiences.has(entry.audience)
      && new Date(entry.starts_at).getTime() <= now.getTime()
      && (!entry.ends_at || new Date(entry.ends_at).getTime() > now.getTime()))
    .sort((a, b) => b.starts_at.localeCompare(a.starts_at));
}

/** Release-Notes, neueste zuerst, höchstens 50. */
export function releaseNotes({ data = current() } = {}) {
  return [...data.releaseNotes].sort((a, b) => b.released_at.localeCompare(a.released_at)).slice(0, MAX_RELEASE_NOTES);
}
