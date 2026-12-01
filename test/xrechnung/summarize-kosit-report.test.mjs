import assert from 'node:assert/strict';
import test from 'node:test';
import { formatSummary, parseReport } from '../../scripts/summarize-kosit-report.mjs';

// Synthetischer Bericht in der Struktur des KoSIT-Validators (rep:report).
const rejected = `<?xml version="1.0"?>
<rep:report xmlns:rep="http://www.xoev.de/de/validator/varl/1">
  <rep:scenarioMatched>
    <rep:validationStepResult id="val-sch.1" valid="false">
      <rep:message level="error" code="BR-DE-15" xpathLocation="/Invoice[1]/cbc:BuyerReference[1]">[BR-DE-15] Die Käufer-Referenz &amp; Leitweg-ID fehlt.</rep:message>
      <rep:message level="warning" code="BR-CO-X">Nur eine Warnung</rep:message>
    </rep:validationStepResult>
    <rep:validationStepResult id="val-xsd" valid="false">
      <rep:message level="error" code="xsd-cvc" lineNumber="12">Element nicht erlaubt</rep:message>
    </rep:validationStepResult>
  </rep:scenarioMatched>
  <rep:assessment><rep:reject/></rep:assessment>
</rep:report>`;

test('abgelehnter Bericht nennt Regel, Stelle und Hinweis', () => {
  const { failed, text } = formatSummary('kaputt.xml', parseReport(rejected));
  assert.equal(failed, true);
  assert.match(text, /✘ kaputt\.xml: abgelehnt \(2 Fehler, 1 Warnung/);
  assert.match(text, /Regel:\s+BR-DE-15/);
  assert.match(text, /Stelle:\s+\/Invoice\[1\]\/cbc:BuyerReference\[1\]/);
  assert.match(text, /Hinweis:\s+\[BR-DE-15\] Die Käufer-Referenz & Leitweg-ID fehlt\./);
  assert.match(text, /Stelle:\s+Zeile 12/);
});

test('angenommener Bericht ist erfolgreich', () => {
  const report = parseReport('<rep:report xmlns:rep="x"><rep:scenarioMatched/><rep:assessment><rep:accept/></rep:assessment></rep:report>');
  assert.equal(formatSummary('ok.xml', report).failed, false);
});

test('Ablehnung ohne Szenario erklärt das fehlende Prüfprofil', () => {
  const { failed, text } = formatSummary('x.xml', parseReport('<rep:report xmlns:rep="x"><rep:assessment><rep:reject/></rep:assessment></rep:report>'));
  assert.equal(failed, true);
  assert.match(text, /Kein XRechnung-Szenario/);
});
