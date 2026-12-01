/**
 * Gemeinsame Typprüfung für gespeicherte Dateien (Anhänge, Belege,
 * Originaldokumente, E-Rechnungen, Restore).
 *
 * Der gespeicherte Content-Type wird aus dem Dateiinhalt bestimmt (Magic
 * Bytes), nie aus der Angabe des Clients. Die Angabe des Clients dient nur
 * dazu, zwischen gleich aussehenden Containerformaten zu wählen (z. B. DOCX
 * oder XLSX, beide ZIP) und auch dann nur innerhalb der Allowlist.
 *
 * SVG, HTML und andere aktive Inhalte erhalten nie einen eigenen Typ. Sie
 * werden je nach Richtlinie als application/octet-stream gespeichert oder
 * abgelehnt.
 */

export const OCTET_STREAM = 'application/octet-stream';

export const PDF = 'application/pdf';
export const PNG = 'image/png';
export const JPEG = 'image/jpeg';
export const GIF = 'image/gif';
export const WEBP = 'image/webp';
export const XML = 'application/xml';
export const TEXT = 'text/plain';
export const CSV = 'text/csv';
export const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const DOC = 'application/msword';
export const XLS = 'application/vnd.ms-excel';

/** Typen, die der Browser direkt anzeigen darf (Vorschau, neuer Tab). */
export const INLINE_SAFE_TYPES = new Set([PDF, PNG, JPEG, GIF, WEBP]);

const ZIP_OFFICE_TYPES = new Set([DOCX, XLSX]);
const CFB_OFFICE_TYPES = new Set([DOC, XLS]);
const DETECTED_MARKUP = 'markup';
const DETECTED_ZIP = 'application/zip';
const DETECTED_CFB = 'application/x-cfb';

/**
 * Richtlinien je Speicherort. `onUnknown: 'octet-stream'` erhält bestehende
 * Abläufe (Anhang wird gespeichert, ist aber nur noch herunterladbar),
 * `onUnknown: 'reject'` lehnt die Datei ab.
 */
export const FILE_POLICIES = Object.freeze({
  attachment: Object.freeze({
    allowed: new Set([PDF, PNG, JPEG, GIF, WEBP, TEXT, CSV, DOCX, XLSX, DOC, XLS]),
    onUnknown: 'octet-stream',
  }),
  receipt: Object.freeze({
    allowed: new Set([PDF, PNG, JPEG, WEBP]),
    onUnknown: 'reject',
  }),
  originalDocument: Object.freeze({
    allowed: new Set([PDF, XML, PNG, JPEG]),
    onUnknown: 'reject',
  }),
  eInvoice: Object.freeze({
    allowed: new Set([XML]),
    onUnknown: 'reject',
  }),
});

// Restore darf nichts ablehnen, was früher gespeichert werden durfte. Daher
// gelten dieselben Allowlists, Unbekanntes wird aber zu octet-stream.
const RESTORE_POLICY_BY_TABLE = Object.freeze({
  job_attachments: 'attachment',
  quote_attachments: 'attachment',
  invoice_attachments: 'attachment',
  receipts: 'receipt',
  invoice_original_documents: 'originalDocument',
  incoming_e_invoices: 'eInvoice',
});

export const FILE_TABLES = new Set(Object.keys(RESTORE_POLICY_BY_TABLE));

const DECLARED_ALIASES = new Map([
  ['image/jpg', JPEG],
  ['image/pjpeg', JPEG],
  ['text/xml', XML],
  ['application/csv', CSV],
  ['text/comma-separated-values', CSV],
]);

/** Schnüffelt höchstens so viele Bytes; reicht für Magic Bytes und Textprüfung. */
const SNIFF_BYTES = 64 * 1024;

export function normalizeDeclaredType(value) {
  const base = String(value || '').split(';')[0].trim().toLowerCase();
  return DECLARED_ALIASES.get(base) || base;
}

/**
 * Wandelt Base64 (mit oder ohne data:-Präfix) oder einen Buffer in einen
 * Buffer. Bei Base64 wird nur der Anfang dekodiert, wenn `maxBytes` gesetzt
 * ist. Ungültige Inhalte ergeben einen leeren Buffer.
 */
export function fileContentBuffer(content, maxBytes) {
  if (Buffer.isBuffer(content)) return maxBytes ? content.subarray(0, maxBytes) : content;
  if (content instanceof Uint8Array) {
    const buffer = Buffer.from(content.buffer, content.byteOffset, content.byteLength);
    return maxBytes ? buffer.subarray(0, maxBytes) : buffer;
  }
  if (typeof content !== 'string' || !content) return Buffer.alloc(0);
  let encoded = content.replace(/^data:[^,]*,/, '');
  if (maxBytes) {
    // Nur den Anfang dekodieren: genug Zeichen für maxBytes, plus Reserve für Zeilenumbrüche.
    const neededChars = Math.ceil(maxBytes / 3) * 4;
    encoded = encoded.slice(0, neededChars + 4096).replace(/\s/g, '').slice(0, neededChars);
  } else {
    encoded = encoded.replace(/\s/g, '');
  }
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(encoded)) return Buffer.alloc(0);
  const buffer = Buffer.from(encoded, 'base64');
  return maxBytes ? buffer.subarray(0, maxBytes) : buffer;
}

function startsWith(buffer, bytes, offset = 0) {
  if (buffer.length < offset + bytes.length) return false;
  for (let index = 0; index < bytes.length; index += 1) {
    if (buffer[offset + index] !== bytes[index]) return false;
  }
  return true;
}

function looksLikeText(buffer) {
  if (!buffer.length) return false;
  for (const byte of buffer) {
    // Erlaubt: Tab, LF, VT, FF, CR, SUB (alte DOS-Dateien) und alles ab 0x20.
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0b && byte !== 0x0c && byte !== 0x0d && byte !== 0x1a) {
      return false;
    }
  }
  return true;
}

// Aktive Inhalte in XML: SVG- oder XHTML-Namensraum, Skripte, HTML-Doctype
// und Stylesheet-Verweise (XSLT). E-Rechnungen (UBL/CII) enthalten nichts davon.
const ACTIVE_MARKUP_PATTERN = /<\s*([\w.-]+:)?(script|svg|html|foreignobject)\b|<\s*(iframe|object|embed)\b|<!doctype\s+html|<\?xml-stylesheet|https?:\/\/www\.w3\.org\/(1999\/xhtml|2000\/svg)/i;

function textStart(buffer) {
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
}

/**
 * Bestimmt den Typ allein aus dem Inhalt. Rückgabe ist ein MIME-Typ, ein
 * interner Marker (Markup, ZIP, CFB) oder null.
 */
export function detectContentType(content, declaredType) {
  const buffer = fileContentBuffer(content, SNIFF_BYTES);
  if (!buffer.length) return null;
  const declared = normalizeDeclaredType(declaredType);

  if (startsWith(buffer, [0x25, 0x50, 0x44, 0x46, 0x2d])) return PDF; // %PDF-
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return PNG;
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return JPEG;
  if (startsWith(buffer, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith(buffer, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) return GIF;
  if (startsWith(buffer, [0x52, 0x49, 0x46, 0x46]) && startsWith(buffer, [0x57, 0x45, 0x42, 0x50], 8)) return WEBP;
  if (startsWith(buffer, [0x50, 0x4b, 0x03, 0x04])) return ZIP_OFFICE_TYPES.has(declared) ? declared : DETECTED_ZIP;
  if (startsWith(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return CFB_OFFICE_TYPES.has(declared) ? declared : DETECTED_CFB;

  if (!looksLikeText(buffer)) return null;
  const text = textStart(buffer);
  const trimmed = text.trimStart();
  if (trimmed.startsWith('<')) {
    // XML nur ohne aktive Inhalte (kein SVG, kein XHTML, keine Skripte).
    if (ACTIVE_MARKUP_PATTERN.test(text)) return DETECTED_MARKUP;
    return /^<(\?xml\b|!--|[A-Za-z_][\w.-]*(:[A-Za-z_][\w.-]*)?[\s/>])/.test(trimmed) ? XML : DETECTED_MARKUP;
  }
  if (/<\s*(script|svg|html|iframe)\b|<!doctype\s+html/i.test(text)) return DETECTED_MARKUP;
  return declared === CSV ? CSV : TEXT;
}

function policyFor(policyName) {
  const policy = FILE_POLICIES[policyName];
  if (!policy) throw new Error(`Unbekannte Dateirichtlinie: ${policyName}`);
  return policy;
}

/**
 * Liefert den zu speichernden Content-Type. Bei `onUnknown: 'reject'` kommt
 * null zurück, wenn die Datei nicht zur Allowlist passt.
 */
export function resolveStoredContentType(content, declaredType, policyName, { onUnknown } = {}) {
  const policy = policyFor(policyName);
  const detected = detectContentType(content, declaredType);
  if (detected && policy.allowed.has(detected)) return detected;
  return (onUnknown || policy.onUnknown) === 'reject' ? null : OCTET_STREAM;
}

/** Anhangsliste mit geprüftem Content-Type; Name, Inhalt und Größe bleiben gleich. */
export function normalizeAttachment(attachment) {
  if (!attachment || typeof attachment !== 'object') return attachment;
  return { ...attachment, contentType: resolveStoredContentType(attachment.content, attachment.contentType, 'attachment') };
}

export function normalizeAttachments(attachments) {
  return Array.isArray(attachments) ? attachments.map(normalizeAttachment) : attachments;
}

/** Normalisiert content_type eines Datensatzes aus einer Sicherung. */
export function normalizeRestoredFileRecord(table, record) {
  const policyName = RESTORE_POLICY_BY_TABLE[table];
  if (!policyName || !record || typeof record !== 'object' || !('content_type' in record)) return record;
  return {
    ...record,
    content_type: resolveStoredContentType(record.content, record.content_type, policyName, { onUnknown: 'octet-stream' }),
  };
}
