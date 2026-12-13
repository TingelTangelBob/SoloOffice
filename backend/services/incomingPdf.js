import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const invoiceName = /^(factur-x|zugferd-invoice|zugferd|xrechnung)\.xml$/i;

// Poppler runs locally in the backend image. Use only a numeric attachment
// index and fixed output names. Limit decompressed writes before extraction.
export async function extractInvoiceXml(pdf) {
  const cwd = await mkdtemp(join(tmpdir(), 'e-invoice-'));
  const options = { cwd, timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 65536, env: { PATH: process.env.PATH, LC_ALL: 'C' } };
  try {
    await writeFile(join(cwd, 'input.pdf'), pdf, { mode: 0o600 });
    const { stdout } = await run('pdfdetach', ['-list', '-enc', 'UTF-8', 'input.pdf'], options);
    const [header, ...lines] = stdout.trimEnd().split('\n');
    const names = lines.map((line, i) => line.startsWith((i + 1) + ': ') ? line.slice(line.indexOf(': ') + 2) : '');
    if (Number.parseInt(header, 10) !== names.length || names.some(name => !name)) {
      return { error: 'Die PDF-Anhänge konnten nicht eindeutig gelesen werden.' };
    }
    const candidates = names.map((name, i) => ({ name, index: i + 1 })).filter(file => /\.xml$/i.test(file.name));
    const known = candidates.filter(file => invoiceName.test(file.name));
    const matches = known.length ? known : candidates;
    if (!matches.length) return { error: 'Keine eingebettete Rechnungs-XML gefunden. Laden Sie normale PDFs unter „Belege“ hoch.' };
    if (matches.length > 1) return { error: 'Mehrere mögliche Rechnungs-XML-Dateien im PDF. Bitte die passende XML-Datei einzeln hochladen.' };
    // Alpine ash uses 512-byte blocks for ulimit -f.
    await run('/bin/sh', ['-c', 'ulimit -f 20480 && exec pdfdetach -save "$1" -o invoice.xml input.pdf', 'extract', String(matches[0].index)], options);
    return { xml: await readFile(join(cwd, 'invoice.xml')) };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 127) throw error;
    return { error: 'Das PDF oder seine Rechnungs-XML konnte nicht gelesen werden. Bitte eine unverschlüsselte Datei mit höchstens 10 MB verwenden.' };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
