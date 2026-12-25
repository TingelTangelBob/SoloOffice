import { readFile } from 'node:fs/promises';

// Dieselben Liberation-Schriften wie im Browser (src/assets/fonts). Sie liegen doppelt,
// weil das Backend-Image nur den Ordner backend/ enthält.
const FILES = { helvetica: 'LiberationSans', times: 'LiberationSerif', courier: 'LiberationMono' };
const WEIGHTS = { normal: 'Regular', bold: 'Bold' };
const cache = new Map();

function loadFont(name) {
  if (!cache.has(name)) {
    const pending = readFile(new URL(`../../assets/fonts/${name}.ttf`, import.meta.url), 'latin1');
    pending.catch(() => cache.delete(name));
    cache.set(name, pending);
  }
  return cache.get(name);
}

/** Bettet die Dokumentschrift ein, damit auch Namen wie „Łukasz“ richtig erscheinen. */
export async function embedServerFonts(pdf, family = 'helvetica') {
  const used = FILES[family] ? family : 'helvetica';
  for (const [weight, suffix] of Object.entries(WEIGHTS)) {
    const fileName = `solooffice-${used}-${weight}.ttf`;
    pdf.addFileToVFS(fileName, await loadFont(`${FILES[used]}-${suffix}`));
    pdf.addFont(fileName, used, weight);
  }
  pdf.setFont(used, 'normal');
}
