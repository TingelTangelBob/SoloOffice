import { pool } from '../database.js';
import { EXPORT_DAYS } from '../utils/billingConfig.js';
import logger from '../utils/logger.js';
import { RUNNING } from './billingRules.js';
import { withOperatorScope } from './supportTickets.js';

/**
 * Kennzahlen für `GET /kennzahlen` (Vertrag `bp-dashboard/v1`, Abschnitt 3).
 *
 * Format wie `dashboard-kennzahlen/v1` der Control Plane
 * (`control-plane/src/dashboardKennzahlen.js`, 110_Dashboard/docs/PROJEKT-KENNZAHLEN.md):
 * dieselben Kennzahl-IDs, damit das Dashboard nur die Quelle umschaltet.
 * Abo, Umsatz, Adminpostfach und Control-Plane-Backup liegen nicht in der
 * Fachapp und kommen als `wert: null` mit Hinweis.
 *
 * Kunde ist nach Entscheidung E1 der Workspace. Es gehen nur Summen hinaus,
 * keine Namen, Adressen oder IDs.
 */

export const KENNZAHLEN_SCHEMA = 'dashboard-kennzahlen/v1';
export const UMGEBUNGEN = Object.freeze(['prod', 'staging', 'test', 'lokal']);
const MAX_KENNZAHLEN = 30;
const MAX_WARNUNGEN = 20;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const STUFEN = { kritisch: 0, warnung: 1, info: 2 };
const NUR_CONTROL_PLANE = 'Liegt bei Tarif und Abrechnung in der Control Plane, nicht in der Fachapp.';

const clip = (value, max) => String(value ?? '').slice(0, max);
const ago = (now, ms) => new Date(now.getTime() - ms);
const anzahl = (count, einzahl, mehrzahl) => `${count} ${count === 1 ? einzahl : mehrzahl}`;

function toInt(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : null;
}

function toIso(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Umgebung: ausdrücklich per DASHBOARD_KENNZAHLEN_UMGEBUNG, sonst aus dem Host
 * von APP_BASE_URL (bzw. CORS_ORIGIN) wie in der Control Plane.
 */
export function resolveUmgebung(env = process.env) {
  const explicit = String(env.DASHBOARD_KENNZAHLEN_UMGEBUNG || '').trim().toLowerCase();
  if (UMGEBUNGEN.includes(explicit)) return explicit;
  let host = '';
  try { host = new URL(String(env.APP_BASE_URL || env.CORS_ORIGIN || '')).hostname.toLowerCase(); } catch { return 'lokal'; }
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host.startsWith('127.')) return 'lokal';
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return 'test';
  if (host.split('.').includes('staging')) return 'staging';
  return 'prod';
}

export function buildVersion(env = process.env) {
  const app = String(env.SOLOOFFICE_VERSION || env.APP_VERSION || '').trim();
  return clip(app && app !== 'dev' ? `app-${app}` : 'app-dev', 80);
}

function kennzahl(id, label, wert, format, gruppe, extra = {}) {
  const entry = { id, label: clip(label, 80), wert, format, gruppe: clip(gruppe, 40) };
  for (const [key, value] of Object.entries(extra)) if (value !== undefined) entry[key] = value;
  if (typeof entry.hinweis === 'string') entry.hinweis = clip(entry.hinweis, 200);
  return entry;
}

function warnung(id, stufe, text, { seit, pfad } = {}) {
  const entry = { id, stufe, text: clip(text, 200) };
  const seitIso = toIso(seit);
  if (seitIso) entry.seit = seitIso;
  if (pfad) entry.pfad = pfad;
  return entry;
}

// Jeder Abschnitt ist eine Ausfalleinheit: scheitert er, werden nur seine Kennzahlen `null`.
export const ABSCHNITTE = [
  {
    key: 'konten',
    bereich: 'Kundenkonten',
    params: now => [ago(now, 30 * DAY_MS), ago(now, 60 * DAY_MS)],
    sql: `SELECT
      COUNT(*) FILTER (WHERE suspended_at IS NULL)::int AS aktiv,
      COUNT(*) FILTER (WHERE suspended_at IS NOT NULL)::int AS gesperrt,
      COUNT(*) FILTER (WHERE created_at >= $1)::int AS neu_30t,
      COUNT(*) FILTER (WHERE created_at >= $2 AND created_at < $1)::int AS neu_vorperiode
      FROM workspaces`,
  },
  {
    key: 'nutzer',
    bereich: 'Fachapp-Nutzer',
    params: now => [ago(now, 30 * DAY_MS)],
    sql: 'SELECT COUNT(DISTINCT user_id)::int AS aktiv_30t FROM sessions WHERE last_seen_at > $1',
  },
  {
    key: 'tickets',
    bereich: 'Support',
    operator: true,
    params: now => [ago(now, 24 * HOUR_MS)],
    sql: `SELECT
      COUNT(*) FILTER (WHERE status IN ('open','pending'))::int AS offen,
      COUNT(*) FILTER (WHERE status='open')::int AS beim_betreiber,
      COUNT(*) FILTER (WHERE status='open' AND COALESCE(last_customer_message_at, created_at) < $1)::int AS wartend,
      MIN(COALESCE(last_customer_message_at, created_at)) FILTER (WHERE status='open' AND COALESCE(last_customer_message_at, created_at) < $1) AS wartend_seit
      FROM support_tickets`,
  },
  {
    key: 'anlage',
    bereich: 'Workspace-Anlage',
    params: now => [ago(now, HOUR_MS)],
    sql: `SELECT
      COUNT(*) FILTER (WHERE provisioning_state='failed')::int AS fehler,
      COUNT(*) FILTER (WHERE verified_at IS NOT NULL AND workspace_id IS NULL AND provisioning_state='pending' AND verified_at < $1)::int AS haengend,
      MIN(updated_at) FILTER (WHERE provisioning_state='failed' OR (verified_at IS NOT NULL AND workspace_id IS NULL AND provisioning_state='pending' AND verified_at < $1)) AS seit
      FROM signup_registrations`,
  },
  {
    key: 'beta',
    bereich: 'Beta-Anfragen',
    params: () => [],
    sql: `SELECT COUNT(*) FILTER (WHERE status='offen')::int AS offen,
      MIN(created_at) FILTER (WHERE status='offen') AS offen_seit
      FROM beta_requests`,
  },
  {
    key: 'loeschungen',
    bereich: 'Löschliste',
    params: now => [ago(now, EXPORT_DAYS * DAY_MS), [...RUNNING]],
    sql: `SELECT COUNT(*)::int AS faellig, MIN(GREATEST(b.locked_at, w.suspended_at)) + INTERVAL '30 days' AS faellig_seit
      FROM workspace_billing b JOIN workspaces w ON w.id = b.workspace_id
      WHERE b.stripe_subscription_id IS NOT NULL AND b.locked_at <= $1 AND w.suspended_at <= $1 AND b.checkout_session_id IS NULL
        AND (b.status IS NULL OR NOT (b.status = ANY($2::text[])))`,
  },
];

/**
 * Reiner Zusammenbau aus den Abfrageergebnissen (ohne Datenbank testbar).
 * @param data   erste Zeile je Abschnitt (`key` → Objekt)
 * @param failed Set der ausgefallenen Abschnitte
 */
export function assembleKennzahlen({ data, failed, umgebung, version, now }) {
  const row = key => (failed.has(key) ? null : data[key] ?? null);
  const konten = row('konten');
  const nutzer = row('nutzer');
  const tickets = row('tickets');

  const kennzahlen = [
    kennzahl('konten_aktiv', 'Aktive Kundenkonten', konten ? toInt(konten.aktiv) : null, 'zahl', 'Nutzung', {
      hinweis: 'Ein Kundenkonto ist ein Workspace.',
    }),
    kennzahl('konten_neu_30t', 'Neue Kundenkonten (30 Tage)', konten ? toInt(konten.neu_30t) : null, 'zahl', 'Nutzung', {
      vergleich: konten && toInt(konten.neu_vorperiode) !== null ? { label: 'Vorperiode (30 Tage davor)', wert: toInt(konten.neu_vorperiode) } : undefined,
    }),
    kennzahl('fachapp_nutzer_aktiv_30t', 'Aktive Fachapp-Nutzer (30 Tage)', nutzer ? toInt(nutzer.aktiv_30t) : null, 'zahl', 'Nutzung'),
    kennzahl('workspaces_aktiv', 'Aktive Workspaces', konten ? toInt(konten.aktiv) : null, 'zahl', 'Nutzung', {
      hinweis: konten && toInt(konten.gesperrt) !== null ? `Gesperrt: ${toInt(konten.gesperrt)}` : undefined,
    }),
    kennzahl('abos_laufend', 'Laufende Abos', null, 'zahl', 'Umsatz', { hinweis: NUR_CONTROL_PLANE }),
    kennzahl('mrr_naeherung', 'MRR (Näherung)', null, 'waehrung', 'Umsatz', { hinweis: NUR_CONTROL_PLANE }),
    kennzahl('einnahmen_monat', 'Einnahmen (laufender Monat)', null, 'waehrung', 'Umsatz', { hinweis: NUR_CONTROL_PLANE }),
    kennzahl('tickets_offen', 'Offene Supporttickets', tickets ? toInt(tickets.offen) : null, 'zahl', 'Support', {
      hinweis: tickets ? `${toInt(tickets.beim_betreiber) ?? 0} davon warten auf den Betreiber.` : undefined,
    }),
    kennzahl('postfach_ungelesen', 'Ungelesene Mails im Adminpostfach', null, 'zahl', 'Support', {
      hinweis: 'Das Adminpostfach führt die Fachapp nicht.',
    }),
    kennzahl('backup_letztes', 'Letztes Datenbank-Backup (Control Plane)', null, 'zeitpunkt', 'Betrieb', {
      hinweis: 'Der Fachapp-Dump, das Offsite-Ziel und die Rücksicherungsprobe stehen im Server-Journal.',
    }),
  ];

  const warnungen = [];
  for (const abschnitt of ABSCHNITTE) {
    if (failed.has(abschnitt.key)) warnungen.push(warnung(`abfrage_${abschnitt.key}`, 'info', `${abschnitt.bereich}: Kennzahlen gerade nicht verfügbar.`));
  }

  const anlage = row('anlage');
  if (anlage && (toInt(anlage.fehler) > 0 || toInt(anlage.haengend) > 0)) {
    const teile = [];
    if (toInt(anlage.fehler) > 0) teile.push(`${anzahl(toInt(anlage.fehler), 'Workspace-Anlage', 'Workspace-Anlagen')} fehlgeschlagen`);
    if (toInt(anlage.haengend) > 0) teile.push(`${anzahl(toInt(anlage.haengend), 'Anlage hängt', 'Anlagen hängen')} seit über 1 Stunde`);
    warnungen.push(warnung('workspace_fehler', 'warnung', `${teile.join(', ')}.`, { seit: anlage.seit, pfad: '/#workspaces/open' }));
  }

  if (tickets && toInt(tickets.wartend) > 0) {
    const n = toInt(tickets.wartend);
    warnungen.push(warnung('tickets_wartend', 'warnung', `${anzahl(n, 'Ticket wartet', 'Tickets warten')} seit über 24 Stunden auf eine Antwort.`, { seit: tickets.wartend_seit, pfad: '/#support' }));
  }

  const beta = row('beta');
  if (beta && toInt(beta.offen) > 0) {
    const n = toInt(beta.offen);
    warnungen.push(warnung('beta_anfragen_offen', 'info', `${anzahl(n, 'Beta-Anfrage ist', 'Beta-Anfragen sind')} noch nicht entschieden.`, { seit: beta.offen_seit }));
  }

  const loeschungen = row('loeschungen');
  if (loeschungen && toInt(loeschungen.faellig) > 0) {
    const n = toInt(loeschungen.faellig);
    warnungen.push(warnung('loeschung_faellig', 'warnung', `${anzahl(n, 'Arbeitsbereich ist', 'Arbeitsbereiche sind')} nach Vertragsende zu löschen.`, { seit: loeschungen.faellig_seit }));
  }

  warnungen.sort((a, b) => STUFEN[a.stufe] - STUFEN[b.stufe]);
  const begrenzt = warnungen.slice(0, MAX_WARNUNGEN);
  const status = begrenzt.some(entry => entry.stufe === 'kritisch') ? 'stoerung' : begrenzt.some(entry => entry.stufe === 'warnung') ? 'warnung' : 'ok';

  return {
    schema: KENNZAHLEN_SCHEMA,
    projekt: 'SO',
    umgebung,
    version,
    erzeugtAm: now.toISOString(),
    status,
    kennzahlen: kennzahlen.slice(0, MAX_KENNZAHLEN),
    warnungen: begrenzt,
  };
}

/** Summenabfragen ausführen; ein Fehler in einem Abschnitt betrifft nur ihn. */
export async function leseKennzahlen({ db = pool, env = process.env, now = new Date() } = {}) {
  const data = {};
  const failed = new Set();
  await Promise.all(ABSCHNITTE.map(async abschnitt => {
    try {
      const params = abschnitt.params(now);
      const result = abschnitt.operator
        ? await withOperatorScope(client => client.query(abschnitt.sql, params), db)
        : await db.query(abschnitt.sql, params);
      data[abschnitt.key] = result.rows[0] ?? null;
    } catch (error) {
      failed.add(abschnitt.key);
      logger.warn('Kennzahl-Abschnitt nicht verfügbar', { abschnitt: abschnitt.key, error: error.message });
    }
  }));
  return assembleKennzahlen({ data, failed, umgebung: resolveUmgebung(env), version: buildVersion(env), now });
}
