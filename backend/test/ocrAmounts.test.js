import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExtractedData } from '../services/ocrService.js';

// Nachbau der `pdftotext -layout`-Ausgabe einer Hetzner-Rechnung mit mehreren
// Positionen, Steuerkennzeichen-Tabelle, Detailseite und Fußzeile mit USt-IdNr.
const hetznerInvoice = `
Hetzner Online GmbH | Industriestr. 25 | 91710 Gunzenhausen
Max Beispiel                                             Rechnungsnummer: 087001346038
Musterstraße 1                                            Rechnungsdatum: 04.11.2026
12345 Musterstadt                                          Kundennummer: K0123456789
Rechnung 087001346038
Gesamtübersicht
                                      Leistungs-
Service                               zeitraum            Netto        Steuer        Brutto
Projekt "VPN"                         10/2026            5,02 €       0,96 €A1       5,98 €
Projekt "bp-digital.de"               10/2026            9,07 €       1,73 €A1      10,80 €
Webhosting                            10/2026           11,46 €       2,18 €A1      13,64 €
                                      10/2026 -
Domain                                10/2027            4,90 €       0,93 €A1       5,83 €
                             Summe                      30,45 €       5,80 €        36,25 €
Steuerkennzeichen     Steuersatz        Netto    Netto steuerbar        Steuer        Brutto
               A1          19 %       30,45 €            30,45 €        5,80 €       36,25 €
           Summe                      30,45 €            30,45 €        5,80 €       36,25 €
Der Betrag wird von nachfolgendem Konto abgebucht.
IBAN: DE92 7605 0101 0000 3051 15   BIC: SSKNDE77XXX

Domain
bp-digital.de          10/2026 - 10/2027        1        4,90 €        Gesamt 5,83 €
Hetzner Online GmbH   Geschäftsführer: Martin Hetzner   USt-IdNr.: DE 812871812   Amtsgericht Ansbach HRB 6089
`;

test('Hetzner-Mehrpositionsrechnung: Summe aus Summenzeile, nie aus USt-IdNr. oder Position', () => {
  const data = parseExtractedData(hetznerInvoice);
  assert.equal(data.vendorName, 'Hetzner Online GmbH');
  assert.equal(data.documentNumber, '087001346038');
  assert.equal(data.documentDate, '2026-11-04');
  assert.equal(data.grossAmount, 36.25);
  assert.equal(data.netAmount, 30.45);
  assert.equal(data.taxAmount, 5.8);
  assert.equal(data.taxRate, 19);
  assert.equal(data.amountCheck, 'consistent');
  assert.equal(data.warnings, undefined);
});

test('Einfacher Kassenbon mit beschrifteten Einzelzeilen', () => {
  const data = parseExtractedData(`
Bürobedarf Müller
Datum: 12.10.2026
Netto 10,00 €
MwSt. 19 % 1,90 €
Gesamtbetrag 11,90 €
`);
  assert.deepEqual(
    [data.netAmount, data.taxAmount, data.grossAmount, data.taxRate, data.amountCheck],
    [10, 1.9, 11.9, 19, 'consistent'],
  );
});

test('Fehlende Steuerzeile wird aus Brutto und Netto nur bei plausiblem Satz abgeleitet', () => {
  const data = parseExtractedData('Lieferant\nNetto 100,00 EUR\nZu zahlen 107,00 EUR\n');
  assert.equal(data.taxAmount, 7);
  assert.equal(data.taxRate, 7);
});

test('Unstimmige Netto-/Steuerwerte bleiben leer, Brutto bleibt mit Hinweis', () => {
  const data = parseExtractedData('Lieferant\nNetto 50,00 €\nMwSt. 3,33 €\nRechnungsbetrag 80,00 €\n');
  assert.equal(data.grossAmount, 80);
  assert.equal(data.netAmount, undefined);
  assert.equal(data.taxAmount, undefined);
  assert.equal(data.amountCheck, 'partial');
  assert.match(data.warnings.join(' '), /passen nicht/);
});

test('Lange Nummern ohne Cent sind nie Beträge', () => {
  const data = parseExtractedData('Lieferant\nRechnungsnummer: 087001346038\nUSt-IdNr. DE812871812\nSumme 087001346038\n');
  assert.equal(data.grossAmount, undefined);
  assert.equal(data.amountCheck, 'missing');
  assert.match(data.warnings.join(' '), /Kein Gesamtbetrag/);
});

test('Mehrere Steuersätze: Gesamtsumme stimmt, Satz bleibt leer mit Hinweis', () => {
  const data = parseExtractedData(`
Feinkost GmbH
Steuersatz        Netto      Steuer      Brutto
19 %             10,00 €      1,90 €     11,90 €
7 %              20,00 €      1,40 €     21,40 €
Summe            30,00 €      3,30 €     33,30 €
`);
  assert.equal(data.grossAmount, 33.3);
  assert.equal(data.netAmount, 30);
  assert.equal(data.taxAmount, 3.3);
  assert.equal(data.taxRate, undefined);
  assert.match(data.warnings.join(' '), /mehrere Steuersätze/);
});

test('Beleg eines Kleinunternehmers ohne Umsatzsteuer', () => {
  const data = parseExtractedData('Grafik Klein\nGemäß § 19 UStG wird keine Umsatzsteuer berechnet.\nGesamtbetrag 250,00 €\n');
  assert.deepEqual([data.netAmount, data.taxAmount, data.grossAmount, data.taxRate], [250, 0, 250, 0]);
});

test('Tausendertrennzeichen und englisches Format', () => {
  assert.equal(parseExtractedData('Firma\nGesamtbetrag 1.234,56 €\n').grossAmount, 1234.56);
  assert.equal(parseExtractedData('Company\nTotal 1,234.56 EUR\n').grossAmount, 1234.56);
});
