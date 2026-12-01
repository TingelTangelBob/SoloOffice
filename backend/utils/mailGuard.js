// Schutzregeln für den Kundenversand (Rechnung, Angebot, Mahnung).
//
// Der Client liefert Empfänger, Freitext, PDF und Anhänge. Damit der Versand
// kein offenes Relay wird, prüft der Server hier: Empfänger begrenzt und
// einzeln gültig, Freitext ohne HTML, Dokumentdaten aus der Datenbank,
// Anhänge nur als PDF, Rasterbild oder XML und ein Mengenlimit je Workspace.
import { isSingleEmailAddress } from './smtpSettings.js';
import { escapeHtml } from '../services/emailTemplates.js';

export const MAX_RECIPIENTS = 10;
export const MAX_CUSTOM_TEXT = 5000;
export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const WORKSPACE_MAILS_PER_HOUR = 60;

export class MailGuardError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Liefert eine bereinigte, eindeutige Empfängerliste oder wirft. */
export function normaliseRecipients(input, { max = MAX_RECIPIENTS } = {}) {
  const list = Array.isArray(input) ? input : [input];
  const seen = new Set();
  const result = [];
  for (const raw of list) {
    if (!isSingleEmailAddress(raw)) throw new MailGuardError('Mindestens eine Empfängeradresse ist ungültig.');
    const email = raw.trim();
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(email);
  }
  if (result.length === 0) throw new MailGuardError('Bitte mindestens eine Empfängeradresse angeben.');
  if (result.length > max) throw new MailGuardError(`Höchstens ${max} Empfänger pro Versand.`);
  return result;
}

/**
 * Freitext wird als reiner Text behandelt. Die Vorlagen setzen ihn mit
 * `.replace(/\n/g, '<br>')` ein, deshalb wird hier vorher escaped.
 */
export function safeCustomText(input) {
  if (input == null || input === '') return null;
  if (typeof input !== 'string') throw new MailGuardError('Der Nachrichtentext ist ungültig.');
  if (input.length > MAX_CUSTOM_TEXT) throw new MailGuardError(`Der Nachrichtentext darf höchstens ${MAX_CUSTOM_TEXT} Zeichen lang sein.`);
  return escapeHtml(input.replace(/\r\n?/g, '\n'));
}

const startsWith = (buffer, bytes) => buffer.length >= bytes.length && bytes.every((byte, index) => buffer[index] === byte);

const XML_ROOT = /^<([A-Za-z_][\w.-]*:)?(Invoice|CreditNote|CrossIndustryInvoice)[\s>]/u;

/**
 * Bestimmt den Typ aus den ersten Bytes, nie aus der Angabe des Clients.
 * `name` dient nur dazu, Office-Formate (ZIP bzw. OLE) zu benennen.
 */
export function sniffMailAttachmentType(buffer, name = '') {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  if (startsWith(buffer, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(buffer, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  const extension = String(name).toLowerCase().match(/\.([a-z0-9]{1,5})$/u)?.[1] || '';
  if (startsWith(buffer, [0x50, 0x4b, 0x03, 0x04])) {
    if (extension === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (extension === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    return null;
  }
  if (startsWith(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    if (extension === 'doc') return 'application/msword';
    if (extension === 'xls') return 'application/vnd.ms-excel';
    return null;
  }
  const full = buffer.toString('utf8');
  if (full.includes('\u0000') || full.includes('\uFFFD')) return null;
  const head = full.slice(0, 512).replace(/^\uFEFF/u, '').trimStart();
  if (head.startsWith('<?xml') || XML_ROOT.test(head)) {
    // E-Rechnungen sind XML. Dokumente mit DOCTYPE, Skript oder SVG-/HTML-
    // Inhalt werden nicht verschickt.
    if (/<!DOCTYPE|<svg[\s>]|<script[\s>]|<html[\s>]|xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/iu.test(full)) return null;
    return 'application/xml';
  }
  // Reiner Text, aber nichts, was wie Markup aussieht.
  if (extension === 'txt' && !head.startsWith('<')) return 'text/plain';
  return null;
}

const EXTENSION_FOR = {
  'application/pdf': '.pdf',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'application/xml': '.xml',
  'text/plain': '.txt',
  'application/msword': '.doc',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
};

function safeFilename(name, type) {
  const base = String(name || 'Anhang')
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]/gu, '_')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 120) || 'Anhang';
  const extension = EXTENSION_FOR[type];
  if (base.toLowerCase().endsWith(extension) || (type === 'image/jpeg' && base.toLowerCase().endsWith('.jpeg'))) return base;
  return `${base.replace(/\.[^.]{1,8}$/u, '')}${extension}`;
}

export function decodeBase64(value, label) {
  if (Buffer.isBuffer(value)) return value;
  if (typeof value !== 'string' || value.length === 0) throw new MailGuardError(`${label} fehlt.`);
  const cleaned = value.replace(/^data:[^,]*,/u, '');
  if (cleaned.length > Math.ceil(MAX_TOTAL_ATTACHMENT_BYTES * 4 / 3) + 8) throw new MailGuardError(`${label} ist zu groß.`);
  if (!/^[A-Za-z0-9+/=\s]+$/u.test(cleaned)) throw new MailGuardError(`${label} ist nicht korrekt kodiert.`);
  return Buffer.from(cleaned, 'base64');
}

/** Prüft das Hauptdokument (PDF bzw. XRechnung-XML). */
export function checkDocumentContent(buffer, { allowXml = false } = {}) {
  const type = sniffMailAttachmentType(buffer);
  if (type === 'application/pdf' || (allowXml && type === 'application/xml')) return buffer;
  throw new MailGuardError('Das Dokument ist kein gültiges PDF.');
}

/**
 * Bereinigt Zusatzanhänge. Rückgabe im Format der Mail-Vorlagen
 * ({ name, content (base64), contentType }).
 */
export function safeAttachments(input) {
  if (input == null) return [];
  if (!Array.isArray(input)) throw new MailGuardError('Anhänge sind ungültig.');
  if (input.length > MAX_ATTACHMENTS) throw new MailGuardError(`Höchstens ${MAX_ATTACHMENTS} Zusatzanhänge pro Versand.`);
  let total = 0;
  return input.map(attachment => {
    const buffer = decodeBase64(attachment?.content, 'Ein Anhang');
    if (buffer.length > MAX_ATTACHMENT_BYTES) throw new MailGuardError('Ein Anhang ist größer als 10 MB.');
    total += buffer.length;
    if (total > MAX_TOTAL_ATTACHMENT_BYTES) throw new MailGuardError('Die Anhänge sind zusammen größer als 25 MB.');
    const contentType = sniffMailAttachmentType(buffer, attachment?.name);
    if (!contentType) throw new MailGuardError('Anhänge sind nur als PDF, Bild (PNG, JPEG, GIF), Word, Excel, Text oder XML erlaubt.');
    return { name: safeFilename(attachment?.name, contentType), content: buffer.toString('base64'), contentType };
  });
}

/**
 * Lädt die Rechnung im aktuellen Workspace (RLS) und ersetzt alle Felder, die
 * in Betreff und Text landen, durch die gespeicherten Werte.
 */
export async function invoiceMailData(query, invoiceData) {
  const id = invoiceData && typeof invoiceData === 'object' ? invoiceData.id : null;
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/iu.test(id)) throw new MailGuardError('Die Rechnung fehlt.');
  const result = await query(
    'SELECT id, invoice_number, customer_id, customer_name, issue_date, due_date, total FROM invoices WHERE id = $1',
    [id],
  );
  const row = result.rows[0];
  if (!row) throw new MailGuardError('Die Rechnung wurde nicht gefunden.', 404);
  const total = Number(row.total) || 0;
  const clientOutstanding = Number(invoiceData.outstandingAmount);
  return {
    id: row.id,
    invoiceNumber: escapeHtml(row.invoice_number),
    customerId: row.customer_id,
    customerName: escapeHtml(row.customer_name),
    issueDate: row.issue_date,
    dueDate: row.due_date,
    total,
    // Offener Betrag kommt aus Zahlungen im Client, darf aber nie über der
    // Rechnungssumme liegen.
    outstandingAmount: Number.isFinite(clientOutstanding) && clientOutstanding >= 0
      ? Math.min(clientOutstanding, total)
      : total,
  };
}

const usage = new Map();

/** Einfaches Mengenlimit pro Workspace und Stunde (im Speicher des Prozesses). */
export function takeWorkspaceMailQuota(workspaceId, count = 1, { now = Date.now(), limit = WORKSPACE_MAILS_PER_HOUR } = {}) {
  const key = workspaceId || 'ohne-workspace';
  const windowStart = now - 60 * 60 * 1000;
  const entries = (usage.get(key) || []).filter(timestamp => timestamp > windowStart);
  if (entries.length + count > limit) {
    usage.set(key, entries);
    throw new MailGuardError('Zu viele E-Mails in kurzer Zeit. Bitte in einer Stunde erneut versuchen.', 429);
  }
  for (let index = 0; index < count; index += 1) entries.push(now);
  usage.set(key, entries);
}

export function resetMailQuotaForTests() {
  usage.clear();
}
