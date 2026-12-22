/**
 * Eingebettete Schriften für Dokumente. Die Liberation-Schriften (SIL Open Font License) haben
 * dieselben Zeichenbreiten wie Helvetica, Times und Courier; Umbrüche und Vorschau bleiben gleich.
 * Eingebettet sind sie Pflicht für PDF/A-3 (ZUGFeRD) und zeigen auch Zeichen wie „ł“ oder „č“,
 * die den Standardschriften eines PDF fehlen.
 */
import type jsPDF from 'jspdf';
import type { DocumentFontFamily } from '../../types';
import logger from '../logger';

type FontWeight = 'normal' | 'bold';

const FONT_URLS: Record<DocumentFontFamily, Record<FontWeight, string>> = {
  helvetica: {
    normal: new URL('../../assets/fonts/LiberationSans-Regular.ttf', import.meta.url).href,
    bold: new URL('../../assets/fonts/LiberationSans-Bold.ttf', import.meta.url).href,
  },
  times: {
    normal: new URL('../../assets/fonts/LiberationSerif-Regular.ttf', import.meta.url).href,
    bold: new URL('../../assets/fonts/LiberationSerif-Bold.ttf', import.meta.url).href,
  },
  courier: {
    normal: new URL('../../assets/fonts/LiberationMono-Regular.ttf', import.meta.url).href,
    bold: new URL('../../assets/fonts/LiberationMono-Bold.ttf', import.meta.url).href,
  },
};

/** Austauschbar für Prüfskripte und Tests, die ohne Webserver laufen. */
export const documentFontSource = {
  async load(url: string): Promise<ArrayBuffer> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Schriftdatei nicht abrufbar (${response.status}).`);
    return response.arrayBuffer();
  },
};

const cache = new Map<string, Promise<string>>();

function toBinaryString(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let result = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    result += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return result;
}

function loadFont(url: string): Promise<string> {
  let pending = cache.get(url);
  if (!pending) {
    pending = documentFontSource.load(url).then(toBinaryString);
    // Ein Netzfehler darf nicht bis zum Neuladen der Seite hängen bleiben.
    pending.catch(() => cache.delete(url));
    cache.set(url, pending);
  }
  return pending;
}

/**
 * Ersetzt die Standardschrift des Dokuments durch die eingebettete Entsprechung.
 * Ohne Schriftdatei entsteht ein gewöhnliches PDF mit Standardschrift; `required` bricht stattdessen ab.
 */
export async function embedDocumentFonts(pdf: jsPDF, family: DocumentFontFamily = 'helvetica', required = false): Promise<void> {
  const urls = FONT_URLS[family] || FONT_URLS.helvetica;
  try {
    const [normal, bold] = await Promise.all([loadFont(urls.normal), loadFont(urls.bold)]);
    for (const [weight, data] of [['normal', normal], ['bold', bold]] as const) {
      const fileName = `solooffice-${family}-${weight}.ttf`;
      pdf.addFileToVFS(fileName, data);
      pdf.addFont(fileName, family, weight);
    }
    pdf.setFont(family, 'normal');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (required) throw new Error(`Die Schrift für das Dokument konnte nicht geladen werden: ${message}`, { cause: error });
    logger.warn('Dokumentschrift nicht verfügbar, Standardschrift wird verwendet', { error: message });
  }
}
