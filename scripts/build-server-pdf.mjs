// Baut den PDF-Renderer für das Backend aus dem Frontend-Code (SO-93).
//
// Das Backend-Image sieht nur den Ordner backend/. Damit Server und Browser
// Rechnungen mit demselben Code zeichnen, wird src/utils/pdf/serverInvoicePdf.ts
// hier zu einer ES-Modul-Datei unter backend/utils/pdf/ gebündelt.
//
//   node scripts/build-server-pdf.mjs          Datei neu schreiben
//   node scripts/build-server-pdf.mjs --check  nur prüfen, ob sie aktuell ist
//
// Der Kopf der Datei enthält eine Prüfsumme über alle eingelesenen Quellen.
// test/frontend/serverInvoicePdf.test.mjs vergleicht sie mit dem aktuellen
// Stand, unabhängig von der Version des Bundlers.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ENTRY = path.join(root, 'src/utils/pdf/serverInvoicePdf.ts');
export const OUTPUT = path.join(root, 'backend/utils/pdf/invoicePdfRenderer.generated.js');
const LOGGER = path.join(root, 'src/utils/logger.ts');
const BACKEND = path.join(root, 'backend') + path.sep;
const LOGGER_SHIM = '\0server-pdf-logger';

// Der Frontend-Logger liest localStorage und window. Auf dem Server reicht die Konsole.
const loggerShim = `
const write = level => (message, meta) => console[level]('[pdf]', message, meta ?? '');
export default { error: write('error'), warn: write('warn'), info: write('info'), debug: () => {} };
`;

function relativeImport(file) {
  const relative = path.relative(path.dirname(OUTPUT), file).split(path.sep).join('/');
  return relative.startsWith('.') ? relative : `./${relative}`;
}

/** Bündelt den Renderer und liefert Code, Quellen und deren Prüfsumme. */
export async function buildServerPdf() {
  const sources = new Set();
  const bundle = await rolldown({
    input: ENTRY,
    platform: 'node',
    treeshake: true,
    plugins: [{
      name: 'solooffice-server-pdf',
      async resolveId(source, importer) {
        if (source === 'jspdf') return { id: 'jspdf', external: true };
        if (!importer || !source.startsWith('.')) return null;
        const resolved = await this.resolve(source, importer, { skipSelf: true });
        if (!resolved) return null;
        if (resolved.id === LOGGER) return LOGGER_SHIM;
        // Backend-Code (etwa die Betragsrechnung) bleibt eine Quelle und wird nur importiert.
        if (resolved.id.startsWith(BACKEND)) {
          sources.add(resolved.id);
          return { id: relativeImport(resolved.id), external: true };
        }
        return null;
      },
      load(id) {
        if (id === LOGGER_SHIM) return loggerShim;
        return null;
      },
      transform(code, id) {
        if (!id.startsWith(root)) return null;
        sources.add(id);
        return code.replaceAll('import.meta.env', "({ DEV: false, PROD: true, MODE: 'production' })");
      },
    }],
  });
  try {
    const { output } = await bundle.generate({ format: 'esm' });
    const files = [...sources].sort();
    const hash = createHash('sha256');
    for (const file of files) {
      hash.update(path.relative(root, file).split(path.sep).join('/'));
      hash.update('\0');
      hash.update(await readFile(file));
      hash.update('\0');
    }
    const sourceHash = hash.digest('hex');
    const header = [
      '// @generated – nicht von Hand ändern.',
      '// Quelle: src/utils/pdf/serverInvoicePdf.ts, erzeugt mit `node scripts/build-server-pdf.mjs`.',
      `// Quellen-Prüfsumme: ${sourceHash}`,
      '/* eslint-disable */',
      '',
    ].join('\n');
    return { code: header + output[0].code, sourceHash, files: files.map(file => path.relative(root, file)) };
  } finally {
    await bundle.close();
  }
}

/** Prüfsumme, die im Kopf der eingecheckten Datei steht. */
export async function committedSourceHash() {
  const text = await readFile(OUTPUT, 'utf8').catch(() => '');
  return text.match(/^\/\/ Quellen-Prüfsumme: ([0-9a-f]{64})$/m)?.[1] || null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await buildServerPdf();
  if (process.argv.includes('--check')) {
    if (await committedSourceHash() !== result.sourceHash) {
      console.error('backend/utils/pdf/invoicePdfRenderer.generated.js ist veraltet. Bitte `node scripts/build-server-pdf.mjs` ausführen.');
      process.exit(1);
    }
    console.log('Server-PDF-Renderer ist aktuell.');
  } else {
    await writeFile(OUTPUT, result.code);
    console.log(`Geschrieben: ${path.relative(root, OUTPUT)} (${result.files.length} Quellen)`);
  }
}
