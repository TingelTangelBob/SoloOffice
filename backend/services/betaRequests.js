import { createHash } from 'node:crypto';

import { pool } from '../database.js';
import logger from '../utils/logger.js';
import { publicAppBaseUrl } from '../utils/publicAppUrl.js';
import { sendAccountEmail } from './emailService.js';
import { escapeHtml, renderSystemEmail } from './emailTemplates.js';
import { INVITE_VALID_DAYS, createInviteToken, inviteUrl } from './registrationInvites.js';

/**
 * Beta-Anfragen der Website (Einladungscode und Warteliste).
 *
 * Übertragen aus `control-plane/src/betaRequest.js` (Zweig
 * `feat/beta-anfrage-bestaetigung`, Commit 6aed936). Neu gegenüber dem
 * Control Plane: Die Fachapp speichert jede Anfrage selbst, damit das
 * BP-Dashboard sie über den Listener annehmen oder ablehnen kann (Vertrag
 * `bp-dashboard/v1`, Abschnitt 2).
 *
 * Mails:
 * - an das Betreiberpostfach (BETA_REQUEST_EMAIL) mit der Adresse des
 *   Interessenten als Reply-To,
 * - an den Interessenten eine Bestätigung mit festem Text, höchstens eine je
 *   Adresse und 24 Stunden (gezählt über `beta_requests.confirmation_sent_at`),
 * - nach „annehmen“ eine Einladung mit Registrierungslink (`?einladung=`),
 * - nach „ablehnen“ nur bei `absageMail: true` eine kurze Absage.
 * Keine Mail läuft innerhalb einer offenen Transaktion.
 */

export const BETA_REQUEST_KINDS = Object.freeze({
  einladung: 'Einladungscode für die SoloOffice-Beta',
  warteliste: 'Warteliste für das gehostete SoloOffice',
});
export const BETA_REQUEST_USAGE = Object.freeze({ allein: 'allein', team: 'im Team' });
export const BETA_STATUS = Object.freeze(['offen', 'angenommen', 'abgelehnt']);
export const BETA_PAGE_SIZE = 200;
const CONFIRMATION_WINDOW_HOURS = 24;

export class BetaRequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function betaRequestRecipient(env = process.env) {
  return String(env.BETA_REQUEST_EMAIL || 'info@solooffice.de').trim();
}

function iso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Anfrage im Format des Vertrags (`Anfrage`). */
export function anfrageView(row) {
  return {
    id: row.id,
    art: row.kind,
    email: row.email,
    nutzung: row.usage || null,
    nachricht: row.message || null,
    status: row.status,
    erstellt: iso(row.created_at),
    entschieden: iso(row.decided_at),
    entschiedenVon: row.decided_by || null,
    einladungVersendet: iso(row.invite_sent_at),
    einladungGueltigBis: iso(row.invite_expires_at),
    einladungEingeloest: iso(row.invite_redeemed_at),
  };
}

// ---------------------------------------------------------------- Mailtexte

export function betaRequestMail({ kind, email, usage, message }) {
  // Betreff ohne Adresse, damit sie nicht in Betreffzeilen-Protokollen landet.
  const subject = `Anfrage: ${BETA_REQUEST_KINDS[kind]}`;
  const rows = [
    ['Anliegen', BETA_REQUEST_KINDS[kind]],
    ['E-Mail', email],
    ['Nutzung', usage ? BETA_REQUEST_USAGE[usage] : 'keine Angabe'],
  ];
  const text = [
    'Neue Anfrage über das Formular auf solooffice.de.',
    '',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    '',
    'Nachricht:',
    message || '(keine)',
    '',
    'Annehmen oder ablehnen im BP-Dashboard. Antworten geht direkt an die Adresse oben (Reply-To).',
  ].join('\n');
  const html = `<p>Neue Anfrage über das Formular auf solooffice.de.</p>
<table cellpadding="4">${rows.map(([label, value]) => `<tr><td><strong>${escapeHtml(label)}</strong></td><td>${escapeHtml(value)}</td></tr>`).join('')}</table>
<p><strong>Nachricht:</strong><br>${message ? escapeHtml(message).replace(/\n/g, '<br>') : '(keine)'}</p>
<p style="color:#666">Annehmen oder ablehnen im BP-Dashboard. Antworten geht direkt an die Adresse oben (Reply-To).</p>`;
  return { subject, text, html };
}

const FOOT = 'Du hast diese Mail bekommen, weil jemand diese Adresse auf solooffice.de eingetragen hat. Warst du das nicht, ignoriere sie einfach. Wir schreiben dir dann nicht weiter. Fragen? Antworte einfach auf diese Mail.';

function simpleMail(subject, paragraphs, foot = FOOT) {
  return {
    subject,
    text: `${paragraphs.join('\n\n')}\n\n${foot}\n\nSoloOffice\nhttps://solooffice.de`,
    html: `${paragraphs.map(line => `<p>${escapeHtml(line)}</p>`).join('')}<p style="color:#666">${escapeHtml(foot)}</p><p>SoloOffice<br><a href="https://solooffice.de">solooffice.de</a></p>`,
  };
}

/** Fester Text, nichts aus dem Formular außer der Art der Anfrage. */
export function betaRequestConfirmationMail({ kind }) {
  return kind === 'warteliste'
    ? simpleMail('Du stehst auf der SoloOffice-Warteliste', ['Danke, wir haben dich auf die Warteliste für das gehostete SoloOffice gesetzt. Sobald es losgeht, melden wir uns bei dir.'])
    : simpleMail('Deine Anfrage für die SoloOffice-Beta ist angekommen', ['Danke, deine Anfrage für einen Einladungscode ist bei uns angekommen. Wir prüfen sie und melden uns per E-Mail bei dir.']);
}

/** Einladung im Stil der übrigen Systemmails (Bestätigung, Zugang einrichten). */
export function betaInvitationMail({ link, validUntil, email = '' }) {
  const datum = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Berlin' }).format(validUntil);
  const body = renderSystemEmail({
    title: 'Ihre Einladung zur SoloOffice-Beta',
    preheader: 'Ihre Anfrage ist angenommen – jetzt Konto anlegen.',
    greeting: 'Guten Tag,',
    paragraphs: [
      'schön, dass Sie dabei sind: Ihre Anfrage für die SoloOffice-Beta ist angenommen.',
      'Über den folgenden Knopf legen Sie Ihr Konto an. Danach bestätigen Sie Ihre E-Mail-Adresse und legen Ihren Namen und Ihr Passwort fest.',
    ],
    cta: { label: 'Konto anlegen', url: link },
    details: [{ label: 'Gültig bis', value: `${datum}, einmal verwendbar` }],
    outro: ['Ist der Link abgelaufen, schicken wir Ihnen auf Nachfrage gern einen neuen. Fragen? Antworten Sie einfach auf diese E-Mail.'],
    reason: 'Sie erhalten diese E-Mail, weil Sie auf solooffice.de einen Einladungscode angefragt haben.',
    recipient: email,
  });
  return { subject: 'SoloOffice: Ihre Einladung zur Beta', ...body };
}

export function betaRejectionMail() {
  return simpleMail('Deine Anfrage für die SoloOffice-Beta', [
    'Danke für dein Interesse an SoloOffice. Für die aktuelle Beta können wir dir leider keinen Platz anbieten.',
    'Sobald das gehostete SoloOffice für alle offen ist, kannst du dich jederzeit selbst registrieren.',
  ], 'Du hast diese Mail bekommen, weil du auf solooffice.de einen Einladungscode angefragt hast. Fragen? Antworte einfach auf diese Mail.');
}

// ---------------------------------------------------------------- Transaktionen

async function inTransaction(db, callback) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------- Formular

/**
 * Anfrage aus dem Website-Formular. `value` ist durch
 * `validateBetaRequestInput` geprüft. Die Anfrage wird zuerst gespeichert;
 * Mails laufen danach. Scheitert die Betreibermail, bleibt die Anfrage im
 * Dashboard sichtbar.
 */
export async function submitBetaRequest(value, { db = pool, env = process.env, send = sendAccountEmail } = {}) {
  const row = (await db.query(`
    INSERT INTO beta_requests (kind, email, usage, message) VALUES ($1, $2, $3, $4) RETURNING *
  `, [value.kind, value.email, value.usage || null, value.message || null])).rows[0];

  try {
    await send({ to: betaRequestRecipient(env), replyTo: value.email, ...betaRequestMail(value) });
    await db.query('UPDATE beta_requests SET operator_mail_sent_at = NOW() WHERE id = $1', [row.id]);
  } catch (error) {
    logger.warn('Beta-Anfrage: Mail an das Betreiberpostfach fehlgeschlagen', { requestId: row.id, error: error.message });
  }

  // Bestätigung ist ein Zusatz: Fehler dürfen die Anfrage nicht scheitern lassen.
  try {
    const recent = await db.query(`
      SELECT 1 FROM beta_requests
      WHERE LOWER(email) = LOWER($1) AND confirmation_sent_at > NOW() - ($2 || ' hours')::interval
      LIMIT 1
    `, [value.email, String(CONFIRMATION_WINDOW_HOURS)]);
    if (recent.rows.length === 0) {
      await send({ to: value.email, replyTo: betaRequestRecipient(env), ...betaRequestConfirmationMail(value) });
      await db.query('UPDATE beta_requests SET confirmation_sent_at = NOW() WHERE id = $1', [row.id]);
    }
  } catch (error) {
    logger.warn('Beta-Anfrage: Bestätigungsmail fehlgeschlagen', { requestId: row.id, error: error.message });
  }
  return { ok: true };
}

// ---------------------------------------------------------------- Betreiber

export async function listBetaRequests({ status = 'alle', offset = 0 } = {}, db = pool) {
  const params = [];
  let where = '';
  if (status !== 'alle') { params.push(status); where = 'WHERE status = $1'; }
  params.push(BETA_PAGE_SIZE + 1, offset);
  const { rows } = await db.query(`
    SELECT * FROM beta_requests ${where}
    ORDER BY created_at DESC, id DESC
    LIMIT $${params.length - 1} OFFSET $${params.length}
  `, params);
  return {
    anfragen: rows.slice(0, BETA_PAGE_SIZE).map(anfrageView),
    weiter: rows.length > BETA_PAGE_SIZE ? offset + BETA_PAGE_SIZE : null,
  };
}

export function operationHash(operation, requestId, input) {
  return createHash('sha256').update(JSON.stringify({ operation, requestId, ...input })).digest('hex');
}

/**
 * Prüft die Vorgangs-ID. Gleiche ID mit gleichem Inhalt: Wiederholung
 * (`replay: true`), mit anderem Inhalt: 409. Neue ID: wird gespeichert.
 */
async function claimOperation(client, { vorgangId, requestId, operation, hash }) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0::bigint))', [`beta-operation:${vorgangId}`]);
  const existing = (await client.query('SELECT * FROM beta_request_operations WHERE vorgang_id = $1', [vorgangId])).rows[0];
  if (existing) {
    if (existing.request_hash !== hash) throw new BetaRequestError(409, 'OPERATION_CONFLICT', 'Die Vorgangs-ID wurde für andere Daten verwendet.');
    return { replay: true };
  }
  await client.query(
    'INSERT INTO beta_request_operations (vorgang_id, request_id, operation, request_hash) VALUES ($1, $2, $3, $4)',
    [vorgangId, requestId, operation, hash],
  );
  return { replay: false };
}

async function lockRequest(client, requestId) {
  const row = (await client.query('SELECT * FROM beta_requests WHERE id = $1 FOR UPDATE', [requestId])).rows[0];
  if (!row) throw new BetaRequestError(404, 'NOT_FOUND', 'Anfrage nicht gefunden.');
  return row;
}

/** Neuer Einladungscode für eine Anfrage; ein vorheriger Code wird ungültig. */
async function issueInvite(client, request, akteur) {
  if (request.invite_id) await client.query('UPDATE registration_invites SET revoked_at = COALESCE(revoked_at, NOW()) WHERE id = $1', [request.invite_id]);
  const { token, tokenHash } = createInviteToken();
  const invite = (await client.query(`
    INSERT INTO registration_invites (token_hash, max_uses, expires_at, note, created_by)
    VALUES ($1, 1, NOW() + ($2 || ' days')::interval, $3, $4) RETURNING id, expires_at
  `, [tokenHash, String(INVITE_VALID_DAYS), `Beta-Anfrage ${request.id}`, akteur])).rows[0];
  await client.query(`
    UPDATE beta_requests SET invite_id = $2, invite_expires_at = $3, invite_sent_at = NULL, updated_at = NOW() WHERE id = $1
  `, [request.id, invite.id, invite.expires_at]);
  return { token, expiresAt: new Date(invite.expires_at) };
}

async function sendInvitation(request, { token, expiresAt }, { db, env, send }) {
  const base = publicAppBaseUrl(env);
  if (!base) {
    logger.warn('Beta-Einladung ohne öffentliche Adresse: APP_BASE_URL fehlt', { requestId: request.id });
    return false;
  }
  try {
    await send({ to: request.email, replyTo: betaRequestRecipient(env), ...betaInvitationMail({ link: inviteUrl(base, token), validUntil: expiresAt, email: request.email }) });
    await db.query('UPDATE beta_requests SET invite_sent_at = NOW(), updated_at = NOW() WHERE id = $1', [request.id]);
    return true;
  } catch (error) {
    logger.warn('Beta-Einladung konnte nicht versendet werden', { requestId: request.id, error: error.message });
    return false;
  }
}

async function current(db, requestId) {
  const row = (await db.query('SELECT * FROM beta_requests WHERE id = $1', [requestId])).rows[0];
  return { anfrage: anfrageView(row) };
}

/**
 * `annehmen` erzeugt einen Einladungscode (14 Tage, einmal nutzbar) und
 * schickt den Link. `ablehnen` schickt nur bei `absageMail: true` eine Absage.
 * Eine schon anders entschiedene Anfrage ergibt 409.
 */
export async function decideBetaRequest({ requestId, vorgangId, entscheidung, akteur, absageMail = false }, { db = pool, env = process.env, send = sendAccountEmail } = {}) {
  const target = entscheidung === 'annehmen' ? 'angenommen' : 'abgelehnt';
  const hash = operationHash('entscheidung', requestId, { entscheidung, akteur, absageMail: Boolean(absageMail) });
  const outcome = await inTransaction(db, async client => {
    const request = await lockRequest(client, requestId);
    const claim = await claimOperation(client, { vorgangId, requestId, operation: 'entscheidung', hash });
    if (claim.replay) return { request };
    if (request.status !== 'offen') {
      if (request.status !== target) throw new BetaRequestError(409, 'ALREADY_DECIDED', 'Die Anfrage ist bereits anders entschieden.');
      return { request };
    }
    await client.query(`
      UPDATE beta_requests SET status = $2, decided_at = NOW(), decided_by = $3, updated_at = NOW() WHERE id = $1
    `, [requestId, target, akteur]);
    if (target === 'angenommen') return { request, invite: await issueInvite(client, request, akteur) };
    return { request, rejectionMail: Boolean(absageMail) };
  });

  if (outcome.invite) await sendInvitation(outcome.request, outcome.invite, { db, env, send });
  if (outcome.rejectionMail) {
    try {
      await send({ to: outcome.request.email, replyTo: betaRequestRecipient(env), ...betaRejectionMail() });
    } catch (error) {
      logger.warn('Beta-Absage konnte nicht versendet werden', { requestId, error: error.message });
    }
  }
  return current(db, requestId);
}

/** Neuer Link für eine angenommene Anfrage; der alte wird ungültig. */
export async function resendBetaInvitation({ requestId, vorgangId, akteur }, { db = pool, env = process.env, send = sendAccountEmail } = {}) {
  const hash = operationHash('einladung-erneut', requestId, { akteur });
  const outcome = await inTransaction(db, async client => {
    const request = await lockRequest(client, requestId);
    const claim = await claimOperation(client, { vorgangId, requestId, operation: 'einladung-erneut', hash });
    if (claim.replay) return { request };
    if (request.status !== 'angenommen') throw new BetaRequestError(409, 'NOT_ACCEPTED', 'Nur angenommene Anfragen bekommen eine neue Einladung.');
    if (request.invite_redeemed_at) throw new BetaRequestError(409, 'ALREADY_REDEEMED', 'Die Einladung wurde bereits eingelöst.');
    return { request, invite: await issueInvite(client, request, akteur) };
  });
  if (outcome.invite) await sendInvitation(outcome.request, outcome.invite, { db, env, send });
  return current(db, requestId);
}
