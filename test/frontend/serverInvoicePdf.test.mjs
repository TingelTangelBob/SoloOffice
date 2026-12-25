// Rechnungs-PDF auf dem Server (SO-93): Der Server muss dasselbe Dokument
// erzeugen wie der Browser. Beide nutzen src/utils/pdf/invoiceDocument.ts; der
// Server über das eingecheckte Bundle backend/utils/pdf/invoicePdfRenderer.generated.js.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { rolldown } from 'rolldown';
import { OUTPUT, buildServerPdf, committedSourceHash } from '../../scripts/build-server-pdf.mjs';
import { calculateDocumentMoney } from '../../backend/utils/documentMoney.js';
import { embedServerFonts } from '../../backend/utils/pdf/pdfFonts.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAMgAAAAyCAYAAAAZUZThAAAAnElEQVR4nO3ToREAIAzAwO6/dFmAiwXx4n1MZmcWuJvXAfAzg0AwCASDQDAIBINAMAgEg0AwCASDQDAIBINAMAgEg0AwCASDQDAIBINAMAgEg0AwCASDQDAIBINAMAgEg0AwCASDQDAIBINAMAgEg0AwCASDQDAIBINAMAgEg0AwCASDQDAIBINAMAgEg0AwCASDQDAIBINAMAiEA1lX1mSnS824AAAAAElFTkSuQmCC';

const snapshotCompany = {
  name: 'Beispiel GbR', address: 'Musterstraße 1', postalCode: '12345', city: 'Musterstadt', country: 'Deutschland',
  email: 'info@example.test', phone: '0123 456', website: 'example.test', taxId: 'DE123456789',
  locale: 'de-DE', currency: 'EUR', dateFormat: 'DD.MM.YYYY', numberFormat: 'european', isSmallBusiness: false,
  immediatePaymentClause: 'Zahlbar sofort ohne Abzug.',
  paymentInformation: { accountHolder: 'Beispiel GbR', bankAccount: 'DE02120300000000202051', bic: 'BYLADEM1001', bankName: 'Testbank', paymentTerms: '' },
  documentTemplates: [],
};
const snapshotCustomer = {
  id: 'customer-1', customerNumber: 'K-0001', name: 'Kim Beispiel', address: 'Testweg 1', addressSupplement: 'Hinterhaus',
  postalCode: '12345', city: 'Musterstadt', country: 'Deutschland', email: 'kim@example.test',
};
// Was die Oberfläche gerade als Firma kennt. Für ausgestellte Rechnungen zählt der Snapshot.
const currentCompany = { ...snapshotCompany, name: 'Später umbenannte Firma', documentTemplates: [] };
const currentCustomer = { ...snapshotCustomer, name: 'Später geänderter Kunde' };

function item(index, overrides = {}) {
  return { id: `item-${index}`, description: `Position ${index}`, quantity: 1, unitPrice: 10, taxRate: 19, order: index, ...overrides };
}

// Beträge wie beim Speichern berechnet; der Renderer prüft sie nach.
function invoice(overrides = {}, company = snapshotCompany) {
  const draft = {
    id: 'invoice-1', invoiceNumber: 'RE-2026-014', documentType: 'invoice', origin: 'solooffice', status: 'sent',
    customerId: 'customer-1', customerName: 'Kim Beispiel',
    // So liefert die API Datumswerte aus PostgreSQL aus.
    issueDate: '2026-12-14T00:00:00.000Z', dueDate: '2026-12-28T00:00:00.000Z', serviceDate: '2026-12-12T00:00:00.000Z',
    items: [
      item(1, { description: 'Schild aus Holz, Text: Anna', quantity: 2, unitPrice: 20.59, discountAmount: 4.12, discountType: 'fixed', discountValue: 4.12 }),
      item(2, { description: 'Versand', unitPrice: 5.45 }),
    ],
    notes: 'Vielen Dank für Ihre Bestellung.',
    documentSnapshot: { version: 1, capturedAt: '2026-12-14T08:00:00.000Z', company, customer: snapshotCustomer },
    ...overrides,
  };
  const money = calculateDocumentMoney(draft, { documentType: draft.documentType });
  return { ...draft, items: money.items, subtotal: money.subtotal, taxAmount: money.taxAmount, total: money.total };
}

function withTemplate(layout, extra = {}) {
  return {
    ...snapshotCompany,
    documentTemplates: [{ id: `t-${layout}`, documentType: 'invoice', name: layout, isDefault: true, layout, accentColor: '#b45309', ...extra }],
  };
}

const longItems = Array.from({ length: 45 }, (_, index) => item(index + 1, {
  description: `Sonderanfertigung ${index + 1}: ${'Eiche geölt, Gravur nach Vorlage, Kanten gebrochen. '.repeat(index % 3 + 1)}`,
  quantity: index % 4 + 1,
  unitPrice: 12.5 + index,
}));

const cases = [
  ['Klassisch mit Rabatt und Umsatzsteuer', invoice()],
  ['Modern', invoice({}, withTemplate('modern'))],
  ['Minimal', invoice({}, withTemplate('minimal', { fontFamily: 'times' }))],
  ['Elegant', invoice({}, withTemplate('elegant', { fontFamily: 'courier' }))],
  ['Kräftig ohne Zahlungsinformationen', invoice({}, withTemplate('bold', { showPaymentInformation: false, showFooter: false }))],
  ['Kleinunternehmer, sofort fällig', invoice({
    dueDate: '2026-12-14T00:00:00.000Z',
    items: [item(1, { taxRate: 0, quantity: 2, unitPrice: 18.53 }), item(2, { description: 'Versand', taxRate: 0, unitPrice: 5.45 })],
  }, { ...snapshotCompany, isSmallBusiness: true })],
  ['Gutschrift mit Bezug', invoice({
    id: 'credit-1', invoiceNumber: 'GS-2026-003', documentType: 'credit_note', referenceInvoiceNumber: 'RE-2026-014',
    creditNoteReason: 'Widerruf', items: [item(1, { description: 'Schild aus Holz, Text: Anna', unitPrice: 18.53 })],
  })],
  ['Viele lange Positionen über mehrere Seiten', invoice({
    items: longItems,
  })],
];

// Erstellungszeit und Datei-ID setzt jsPDF bei jedem Aufruf neu.
function normalizePdf(bytes) {
  return Buffer.from(bytes).toString('latin1')
    .replace(/\/CreationDate \(D:[^)]*\)/g, '/CreationDate ()')
    .replace(/\/ModDate \(D:[^)]*\)/g, '/ModDate ()')
    .replace(/\/ID \[ ?<[0-9A-Fa-f]*> ?<[0-9A-Fa-f]*> ?\]/g, '/ID []');
}

async function bundleBrowserGenerator(directory) {
  const bundle = await rolldown({
    input: path.resolve('src/utils/pdfGenerator.ts'),
    platform: 'node',
    plugins: [{
      name: 'solooffice-browser-pdf',
      transform(code) {
        return code.replaceAll('import.meta.env', "({ VITE_API_URL: '/api', VITE_DEMO_MODE: 'false', DEV: false, PROD: true })");
      },
      resolveId(source) {
        if (source === 'jspdf' || source === 'pdf-lib') return { id: source, external: true };
      },
    }],
  });
  const file = path.join(directory, 'pdfGenerator.mjs');
  await bundle.write({ file, format: 'esm' });
  await bundle.close();
  return import(pathToFileURL(file).href);
}

test('Server-PDF-Renderer ist aus dem aktuellen Quellstand erzeugt', async () => {
  const { sourceHash, files } = await buildServerPdf();
  assert.equal(await committedSourceHash(), sourceHash, 'Bitte `node scripts/build-server-pdf.mjs` ausführen und das Ergebnis einchecken.');
  assert.ok(files.includes('src/utils/pdf/invoiceDocument.ts'));
  assert.ok(files.includes('src/utils/pdf/documentRenderer.ts'));
  const code = await readFile(OUTPUT, 'utf8');
  assert.match(code, /^import \{ jsPDF \} from "jspdf";$/m, 'jsPDF kommt aus dem Backend-Paket, nicht aus dem Bundle');
  assert.doesNotMatch(code, /localStorage|window\.location/, 'kein Browser-Zustand im Server-Code');
});

test('Frontend und Backend verwenden dieselben Schriftdateien', async () => {
  for (const name of (await readdir('src/assets/fonts')).filter(file => file.endsWith('.ttf'))) {
    assert.ok((await readFile(`src/assets/fonts/${name}`)).equals(await readFile(`backend/assets/fonts/${name}`)), name);
  }
});

test('Frontend und Backend verwenden dieselbe jsPDF-Version', async () => {
  const frontendLock = JSON.parse(await readFile('package-lock.json', 'utf8'));
  const backendLock = JSON.parse(await readFile('backend/package-lock.json', 'utf8'));
  const backendPackage = JSON.parse(await readFile('backend/package.json', 'utf8'));
  const frontendVersion = frontendLock.packages['node_modules/jspdf'].version;
  assert.equal(backendLock.packages['node_modules/jspdf'].version, frontendVersion);
  assert.equal(backendPackage.dependencies.jspdf, frontendVersion, 'im Backend exakt festgelegt');
});

test('Browser und Server erzeugen dasselbe Rechnungs-PDF', async t => {
  await mkdir('.test-dist', { recursive: true });
  const directory = await mkdtemp(path.resolve('.test-dist', 'server-invoice-pdf-'));
  const previousStorage = globalThis.localStorage;
  const previousFetch = globalThis.fetch;
  try {
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    globalThis.fetch = async url => new Response(await readFile(path.resolve('src/assets/fonts', path.basename(new URL(url).pathname))));
    const { generateInvoicePDF } = await bundleBrowserGenerator(directory);
    const { renderInvoicePdf } = await import(pathToFileURL(OUTPUT).href);
    const noImages = () => { throw new Error('In diesen Fällen gibt es kein Bild.'); };

    for (const [name, document] of cases) {
      await t.test(name, async () => {
        const browserBlob = await generateInvoicePDF(document, { format: 'pdf', company: currentCompany, customer: currentCustomer });
        const browser = new Uint8Array(await browserBlob.arrayBuffer());
        const server = await renderInvoicePdf(document, noImages, embedServerFonts);
        assert.equal(Buffer.from(server.subarray(0, 5)).toString(), '%PDF-');
        const serverText = normalizePdf(server);
        assert.equal(serverText, normalizePdf(browser));
        assert.match(serverText, new RegExp(document.invoiceNumber));
        assert.match(serverText, /\/FontFile2/, 'Schriften sind eingebettet');
        // Der Text steht komprimiert im PDF: Gleiche Datei mit Snapshot-Daten heißt, die aktuellen Daten zählen nicht.
        const fromSnapshot = await generateInvoicePDF(document, { format: 'pdf', company: document.documentSnapshot.company, customer: snapshotCustomer });
        assert.equal(serverText, normalizePdf(new Uint8Array(await fromSnapshot.arrayBuffer())), 'Snapshot statt aktueller Daten');
      });
    }

    const pages = normalizePdf(await renderInvoicePdf(cases.at(-1)[1], noImages, embedServerFonts)).match(/\/Type \/Page\b/g).length;
    assert.ok(pages >= 3, `lange Rechnung bricht auf mehrere Seiten um (${pages})`);
  } finally {
    globalThis.localStorage = previousStorage;
    globalThis.fetch = previousFetch;
    await rm(directory, { recursive: true, force: true });
  }
});

test('Server-PDF: Logo, fehlender Snapshot und übernommene Rechnungen', async () => {
  const { renderInvoicePdf } = await import(pathToFileURL(OUTPUT).href);
  const withLogo = invoice({}, { ...snapshotCompany, logo: PNG });
  const loads = [];
  const pdf = normalizePdf(await renderInvoicePdf(withLogo, async source => {
    loads.push(source);
    return { source, format: 'PNG', width: 200, height: 50 };
  }, embedServerFonts));
  assert.deepEqual(loads, [PNG]);
  assert.match(pdf, /\/Subtype \/Image/);

  // Kein stilles Weglassen: Ein unlesbares Logo bricht ab.
  await assert.rejects(
    renderInvoicePdf(withLogo, async () => { throw Object.assign(new Error('Logo unlesbar'), { code: 'logo_unsupported' }); }, embedServerFonts),
    error => error.code === 'logo_unsupported',
  );
  await assert.rejects(renderInvoicePdf(invoice({ documentSnapshot: undefined }), async () => null, embedServerFonts), error => error.code === 'snapshot_missing');
  await assert.rejects(renderInvoicePdf(invoice({ origin: 'imported' }), async () => null, embedServerFonts), error => error.code === 'imported_invoice');
});
