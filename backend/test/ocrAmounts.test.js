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

test('Zahlungsbeleg trennt Zahlungsdatum vom Belegdatum', () => {
  const data = parseExtractedData(`Zahlungsbeleg
Rechnungsnummer TEST-2026-41
Belegnummer 1234-5678
Bezahlt am 22. Juli 2026
Northstar AI PTE. LTD. Rechnungsempfänger
Account Top-up 1 10,00 $ 0% 10,00 $
Summe 10,00 $
Abgebucht 9,12 € mit 1 USD = 0,912 EUR`);
  assert.equal(data.vendorName, 'Northstar AI PTE. LTD.');
  assert.equal(data.documentDate, undefined);
  assert.equal(data.documentNumber, 'TEST-2026-41');
  assert.equal(data.suggestedCategory, 'software');
  assert.equal(data.grossAmount, undefined);
  assert.equal(data.currency, undefined);
  assert.match(data.warnings.join(' '), /Mehrere Währungen/);
});

test('Mahnschreiben erkennt Absender, einzelne Rechnungsnummer und Gesamtforderung mit Hinweis', () => {
  const data = parseExtractedData(`The Global Language of Business
Barcode Germany GmbH, Postfach 123, 12345 Musterstadt Mahnschreiben 2
Nummer MS-26-123456
Datum 04.05.2026
Rechnungskonto D123456
Rechnung stufe Datum Fällig Währung Forderung Zahlung Saldo
RG-26-123456 2 06.03.2026 20.03.2026 EUR 71,40 0,00 71,40
Saldo fällig EUR 71,40 0,00 71,40
Währung Restforderung Mahngebühren Gesamtforderung
EUR 71,40 10,00 81,40
Musterstadt Telefon 01234 5678
Inkassobüro
Barcode %"$&`);
  assert.equal(data.vendorName, 'Barcode Germany GmbH');
  assert.equal(data.documentNumber, 'RG-26-123456');
  assert.equal(data.documentDate, '2026-05-04');
  assert.equal(data.grossAmount, 81.4);
  assert.equal(data.netAmount, undefined);
  assert.equal(data.taxAmount, undefined);
  assert.equal(data.suggestedCategory, 'other_expense');
  assert.match(data.warnings.join(' '), /Mahngebühren/);
});

test('Bei mehreren Rechnungen einer Mahnung wird keine Nummer geraten', () => {
  const data = parseExtractedData(`Gläubiger GmbH\nRechnung Stufe Datum Fällig Währung\nRG-2026-001 2 01.03.2026 10.03.2026\nRG-2026-002 2 02.03.2026 11.03.2026`);
  assert.equal(data.documentNumber, undefined);
});

test('Ungültige ausgeschriebene Daten werden nicht übernommen', () => {
  assert.equal(parseExtractedData('Test GmbH\nBezahlt am 31. Februar 2026').documentDate, undefined);
});


test('Ein später genannter Rechnungsempfänger ersetzt den Absender nicht', () => {
  const data = parseExtractedData('Example Services\nRechnungsempfänger\nBeispiel GmbH\nGesamtbetrag 10,00 EUR');
  assert.equal(data.vendorName, 'Example Services');
});


test('Rechnungsnummer mit Raute hat Vorrang vor Fließtext', () => {
  const data = parseExtractedData('Hosting GmbH\nIhre Rechnung #1358798\nWebspace\nAngaben Ihrer Kunden- & Rechnungsnummer auf das Konto\nGesamtbetrag 12,00 EUR');
  assert.equal(data.documentNumber, '1358798');
  assert.equal(data.suggestedCategory, 'software');
  assert.equal(parseExtractedData('Anbieter\nAngaben Ihrer Rechnungsnummer auf das Konto').documentNumber, undefined);
});


test('Ausgeschriebenes Rechnungsdatum wird erkannt, Zahlungsdatum nicht als Belegdatum ausgegeben', () => {
  assert.equal(parseExtractedData('Test GmbH\nRechnungsdatum 22. Juli 2026\nBezahlt am 23. Juli 2026').documentDate, '2026-07-22');
  assert.equal(parseExtractedData('Test GmbH\nBezahlt am 22. Juli 2026').documentDate, undefined);
});

test('Zahlungsziel wird weder als Belegdatum noch als Belegnummer übernommen', () => {
  const data = parseExtractedData('Preisheft Verlag GmbH\nRechnungsnummer 92026-114140 Zahlungsziel 14 Tage\nRechnungsdatum 01.05.2026\nZahlungsziel 15.05.2026\nGesamtbetrag 12,00 EUR');
  assert.equal(data.documentNumber, '92026-114140');
  assert.equal(data.documentDate, '2026-05-01');
});

test('Ein Zahlungsziel ohne Rechnungsdatum ergibt kein Belegdatum', () => {
  const data = parseExtractedData('Preisheft Verlag GmbH\nZahlungsziel 15.05.2026\nGesamtbetrag 12,00 EUR');
  assert.equal(data.documentDate, undefined);
});

test('Parkett ist keine Fahrzeugkosten-Kategorie', () => {
  const data = parseExtractedData('Parkett Meister GmbH\nRechnungsnummer 1001\nParkettversiegelung\nGesamtbetrag 120,00 EUR');
  assert.notEqual(data.suggestedCategory, 'vehicle');
});


test('Tabellenkopf trennt Rechnungsdatum und Zahlungsziel', () => {
  const data = parseExtractedData(`Dienstleister GmbH
Rechnungsnummer     Zahlungsziel     Leistungszeitraum          Kundennummer     Rechnungsdatum
92026-123456        26.09.2026       25.09.2026 - 25.10.2026   1234567         25.09.2026
Gesamtbetrag 22,37 EUR`);
  assert.equal(data.documentNumber, '92026-123456');
  assert.equal(data.documentDate, '2026-09-25');
});

test('Unklare Tabellenwerte werden nicht als Belegdatum geraten', () => {
  const data = parseExtractedData('Dienstleister GmbH\nRechnungsnummer Zahlungsziel Leistungszeitraum Rechnungsdatum\n92026-123456 26.09.2026 25.09.2026 - 25.10.2026 25.09.2026');
  assert.equal(data.documentDate, undefined);
});

test('Englische Rechnung: Ausstellungsdatum und Nummer werden erkannt, Fälligkeit nicht als Belegdatum', () => {
  const data = parseExtractedData(`Safdesk Inc.
Invoice
Invoice number  ABC123-0004
Date of issue   March 3, 2026
Date due        April 2, 2026
Subtotal  €4.90
VAT - Germany (19% on €4.90)  €0.93
Total  €5.83`);
  assert.equal(data.documentDate, '2026-03-03');
  assert.equal(data.documentNumber, 'ABC123-0004');
  assert.equal(data.grossAmount, 5.83);
});

test('Englische Rechnung mit Raute und kurzem Monatsnamen', () => {
  const data = parseExtractedData('Safdesk\nInvoice #INV-00042\nIssued: 5 Mar 2026\nTotal: 5.83 EUR');
  assert.equal(data.documentNumber, 'INV-00042');
  assert.equal(data.documentDate, '2026-03-05');
});

test('Englisches Zahlungsdatum ist kein Belegdatum, ungültige Tage werden verworfen', () => {
  assert.equal(parseExtractedData('Safdesk\nDate paid March 3, 2026\nTotal 5.83 EUR').documentDate, undefined);
  assert.equal(parseExtractedData('Safdesk\nDate due March 3, 2026\nTotal 5.83 EUR').documentDate, undefined);
  assert.equal(parseExtractedData('Safdesk\nDate of issue February 31, 2026\nTotal 5.83 EUR').documentDate, undefined);
});

test('Schrägstrich-Datum: eindeutige Reihenfolge ergibt sich aus der Zahl über 12', () => {
  assert.equal(parseExtractedData('Safdesk\nInvoice date 25/03/2026\nTotal 5.83 EUR').documentDate, '2026-03-25');
  assert.equal(parseExtractedData('Safdesk\nInvoice date 03/25/2026\nTotal 5.83 EUR').documentDate, '2026-03-25');
  assert.equal(parseExtractedData('Safdesk\nInvoice date 03/25/2026\nTotal 5.83 EUR').warnings?.some(note => /Tag und Monat/.test(note)), false);
});

test('Mehrdeutiges Schrägstrich-Datum folgt dem Datumsformat der Firma und wird gekennzeichnet', () => {
  const text = 'Safdesk\nInvoice date 03/04/2026\nTotal 5.83 EUR';
  const german = parseExtractedData(text, { dateFormat: 'DD.MM.YYYY' });
  assert.equal(german.documentDate, '2026-04-03');
  assert.match(german.warnings.join(' '), /Tag\/Monat\/Jahr/);
  const american = parseExtractedData(text, { dateFormat: 'MM/DD/YYYY' });
  assert.equal(american.documentDate, '2026-03-04');
  assert.match(american.warnings.join(' '), /Monat\/Tag\/Jahr/);
});

test('Punktdatum bleibt immer Tag.Monat.Jahr, auch bei amerikanischer Einstellung', () => {
  assert.equal(parseExtractedData('Firma\nRechnungsdatum 03.04.2026\nGesamtbetrag 5,83 €', { dateFormat: 'MM/DD/YYYY' }).documentDate, '2026-04-03');
});

// Nachbau der `pdftotext -layout`-Ausgabe einer Alibaba-Bestellquittung: Verkäufer
// im Kopf („Sold by“), Bestellnummer statt Rechnungsnummer, Preise „excl. tax“
// ohne Steuerzeile, Summe in EUR plus Vergleichswert in USD und gezahlter Betrag in EUR.
const alibabaReceipt = `
Receipt Marketplace Operator:
Sold by:                                      Buyer's company address:                         Ship to:
Yangjiang Homedailys Houseware Co., Ltd.      e-commerce LG Brose & Peters GbR                 Steffen Peters
Yangjiang, Guangdong, CN                      DE,Niedersachsen,Reppenstedt,Wilhelm-Busch-      Steffen Peters +49 15784021955, 38 In den
                                              Strasse 4                                        Kämpen, 21337, Lüneburg, Niedersachsen,
                                              VAT registration number: DE 311196456            Deutschland
Order number: #241118027001025120             Order date: 3:24 AM, Feb 15th, 2025 (PST)
Order details
Item description                                               Qty        Unit price (excl. tax)     Total amount (excl. tax)
Kitchen Knife Sharpener Tool Rolling Knife Sharpener Kit       5.00             EUR 6.38                    EUR 31.87
Subtotal                                                                                                   EUR 31.87
Shipping fee                                                                                                EUR 5.93
Order total                                                                                                EUR 37.80
Order total in USD                                                                                         USD 39.14
*Currency in order contract is USD                                                          (1 USD = 0.965661 EUR)
Payment information
Order total                                                                                                EUR 37.80
Payment processing fee                                                                                      EUR 1.15
Amount paid                                                                                                EUR 38.95
                                                                                                          (USD 40.33)
Paid on February 15, 2025 (PayPal)                                                                         EUR 38.94
`;

test('erkennt eine Alibaba-Quittung mit EUR- und USD-Angaben', () => {
  const result = parseExtractedData(alibabaReceipt);
  assert.equal(result.vendorName, 'Yangjiang Homedailys Houseware Co., Ltd.');
  assert.equal(result.documentNumber, '241118027001025120');
  assert.equal(result.documentDate, '2025-02-15');
  assert.equal(result.currency, 'EUR');
  assert.equal(result.grossAmount, 38.95);
  assert.equal(result.netAmount, 38.95);
  assert.equal(result.taxAmount, 0);
  assert.equal(result.taxRate, 0);
  assert.equal(result.amountCheck, 'consistent');
  assert.ok(result.warnings?.some(warning => /USD/.test(warning)), 'Hinweis auf die ignorierten USD-Angaben fehlt');
  assert.ok(result.warnings?.some(warning => /keine Umsatzsteuer/i.test(warning)), 'Hinweis auf fehlende Umsatzsteuer fehlt');
});

test('mehrere Währungen ohne eindeutige Zahlung bleiben ungeprüft', () => {
  const result = parseExtractedData('Acme Ltd\nInvoice date: March 3, 2026\nTotal €46.00\nTotal $50.00\n');
  assert.equal(result.grossAmount, undefined);
  assert.ok(result.warnings?.some(warning => /Mehrere Währungen/.test(warning)));
});
