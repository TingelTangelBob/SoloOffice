// Bildleser für PDFs auf dem Server (SO-93).
//
// Im Browser zeichnet eine Canvas jedes Logo in ein PNG um. Auf dem Server gibt
// es keine Canvas. jsPDF bettet PNG und JPEG aber unverändert ein; dafür fehlen
// nur die Pixelmaße, die hier aus dem Dateikopf gelesen werden. Andere Formate
// werden abgelehnt statt still weggelassen, damit kein Dokument ohne Logo
// verschickt wird, das im Browser eines hätte.

const MAX_BYTES = 5 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export class PdfImageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PdfImageError';
    this.code = code;
  }
}

function unsupported() {
  return new PdfImageError(
    'logo_unsupported',
    'Das Logo kann auf dem Server nicht gelesen werden. Bitte das Logo als PNG oder JPG neu hochladen.',
  );
}

function pngSize(bytes) {
  // Signatur, dann der IHDR-Block mit Breite und Höhe als erste Daten.
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (bytes.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

// Start-of-Frame-Marker aller JPEG-Varianten, ohne DHT (C4), JPG (C8) und DAC (CC).
const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function jpegSize(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1];
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2) return null;
    if (SOF_MARKERS.has(marker)) {
      if (offset + 9 > bytes.length) return null;
      return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  return null;
}

/**
 * Liest ein Bild aus einer Data-URL. Adressen im Netz werden nicht geladen:
 * Das Logo steht immer als Data-URL in den Firmendaten.
 */
export async function loadServerPdfImage(source) {
  const match = /^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/=\s]+)$/i.exec(String(source || ''));
  if (!match) throw unsupported();
  const bytes = Buffer.from(match[1], 'base64');
  if (!bytes.length || bytes.length > MAX_BYTES) throw unsupported();

  const png = pngSize(bytes);
  const jpeg = png ? null : jpegSize(bytes);
  const size = png || jpeg;
  if (!size || !(size.width > 0 && size.height > 0)) throw unsupported();
  // Der Dateiinhalt entscheidet, nicht die Angabe in der Data-URL.
  const format = png ? 'PNG' : 'JPEG';
  const normalized = `data:${format === 'PNG' ? 'image/png' : 'image/jpeg'};base64,${bytes.toString('base64')}`;
  return { source: normalized, format, width: size.width, height: size.height };
}
