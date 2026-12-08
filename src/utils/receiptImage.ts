/**
 * Verkleinert Belegfotos vor dem Hochladen. Handyfotos haben oft 3 bis 8 MB,
 * für Lesbarkeit und Texterkennung reichen etwa 2400 Pixel Kantenlänge. PDFs
 * bleiben unverändert. Das Ergebnis wird nur genommen, wenn es kleiner ist als
 * die Datei, die der Nutzer gewählt hat; bei jedem Fehler gilt das Original.
 */

const STORAGE_KEY = 'solooffice:receipt-image-downscale';
export const RECEIPT_IMAGE_MAX_EDGE = 2400;
const JPEG_QUALITY = 0.82;
/** Unterhalb dieser Größe lohnt das Neukodieren nicht. */
const SKIP_BELOW_BYTES = 350 * 1024;

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/** Standardmäßig an; wird je Gerät im Browser gemerkt. */
export function getReceiptDownscalePreference(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setReceiptDownscalePreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Ohne Speicher gilt beim nächsten Mal wieder der Standard.
  }
}

/** Neue Größe bei Begrenzung der längeren Kante; kleinere Bilder bleiben, wie sie sind. */
export function fitWithinEdge(width: number, height: number, maxEdge = RECEIPT_IMAGE_MAX_EDGE): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export async function downscaleReceiptImage(file: File, contentType: string): Promise<File> {
  if (!IMAGE_TYPES.has(contentType) || typeof createImageBitmap !== 'function' || typeof document === 'undefined') return file;
  let bitmap: ImageBitmap | null = null;
  try {
    // „from-image“ dreht Fotos mit EXIF-Ausrichtung richtig, bevor die Pixel kopiert werden.
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const target = fitWithinEdge(bitmap.width, bitmap.height);
    const resized = target.width !== bitmap.width || target.height !== bitmap.height;
    if (!resized && file.size < SKIP_BELOW_BYTES) return file;

    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    const context = canvas.getContext('2d');
    if (!context) return file;
    // JPEG kennt keine Transparenz: PNG-Screenshots bekommen weißen Grund statt Schwarz.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, target.width, target.height);
    context.drawImage(bitmap, 0, 0, target.width, target.height);

    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
    if (!blob || blob.size >= file.size) return file;
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'beleg';
    return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    bitmap?.close();
  }
}
