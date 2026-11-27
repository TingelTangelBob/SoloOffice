#!/usr/bin/env node
// Fasst einen KoSIT-Prüfbericht (XML) verständlich auf Deutsch zusammen.
// Aufruf: node scripts/summarize-kosit-report.mjs <report.xml> [Rechnungsname]
// Exit-Code: 0 = angenommen, 1 = abgelehnt oder Bericht unlesbar.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (text) => text
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
  .replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => ENTITIES[name]);

function attributes(raw) {
  const result = {};
  for (const match of raw.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) result[match[1].replace(/^.*:/, '')] = decode(match[2]);
  return result;
}

export function parseReport(xml) {
  const messages = [];
  const steps = xml.matchAll(/<(?:[\w.-]+:)?validationStepResult\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?validationStepResult>)/g);
  for (const step of steps) {
    const stepAttributes = attributes(step[1]);
    for (const message of (step[2] || '').matchAll(/<(?:[\w.-]+:)?message\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?message>)/g)) {
      const found = attributes(message[1]);
      messages.push({
        step: stepAttributes.id || '',
        level: (found.level || 'error').toLowerCase(),
        rule: found.code || '',
        line: found.lineNumber || '',
        location: found.xpathLocation || '',
        text: decode((message[2] || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim(),
      });
    }
  }
  const rejected = /<(?:[\w.-]+:)?reject\b/.test(xml);
  const accepted = /<(?:[\w.-]+:)?accept\b/.test(xml);
  const explanation = xml.match(/<(?:[\w.-]+:)?reject\b[^>]*>[\s\S]*?<(?:[\w.-]+:)?explanation\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?explanation>/);
  const hasScenario = /<(?:[\w.-]+:)?scenarioMatched\b/.test(xml);
  return {
    verdict: rejected ? 'abgelehnt' : accepted ? 'angenommen' : 'unbekannt',
    explanation: explanation ? decode(explanation[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() : '',
    hasScenario,
    messages,
  };
}

const levelLabel = { fatal: 'FEHLER', error: 'FEHLER', warning: 'Warnung', information: 'Hinweis', info: 'Hinweis' };
const escapeAnnotation = (text) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

export function formatSummary(invoice, report) {
  const errors = report.messages.filter((m) => m.level === 'error' || m.level === 'fatal');
  const warnings = report.messages.filter((m) => m.level === 'warning');
  const failed = report.verdict !== 'angenommen' || errors.length > 0;
  const lines = [];
  if (!failed) {
    lines.push(`✔ ${invoice}: angenommen${warnings.length ? ` (${warnings.length} Warnung(en))` : ''}`);
    for (const warning of warnings) lines.push(`    Warnung [${warning.rule || 'ohne Regel-ID'}] ${warning.text}`);
    return { failed, text: lines.join('\n'), annotations: [] };
  }
  lines.push(`✘ ${invoice}: ${report.verdict === 'angenommen' ? 'Fehler trotz Annahme' : report.verdict} (${errors.length} Fehler, ${warnings.length} Warnung(en))`);
  const annotations = [];
  errors.forEach((message, index) => {
    lines.push(`  ${index + 1}. Regel:    ${message.rule || 'ohne Regel-ID'}`);
    lines.push(`     Stelle:   ${[message.line && `Zeile ${message.line}`, message.location].filter(Boolean).join(', ') || 'nicht angegeben'}`);
    if (message.step) lines.push(`     Schritt:  ${message.step}`);
    lines.push(`     Hinweis:  ${message.text || 'keine Meldung im Bericht'}`);
    annotations.push(`::error title=XRechnung ${invoice} (${message.rule || 'ohne Regel-ID'})::${escapeAnnotation(`${message.text} – Stelle: ${message.location || (message.line && `Zeile ${message.line}`) || 'nicht angegeben'}`)}`);
  });
  if (errors.length === 0) {
    const reason = report.explanation || (report.hasScenario ? 'Der Bericht nennt keine einzelne Regelverletzung.' : 'Kein XRechnung-Szenario hat zur Datei gepasst (kein Prüfprofil erkannt oder kein gültiges XML).');
    lines.push(`  Hinweis: ${reason}`);
    annotations.push(`::error title=XRechnung ${invoice}::${escapeAnnotation(reason)}`);
  }
  for (const warning of warnings) lines.push(`  Warnung [${warning.rule || 'ohne Regel-ID'}] ${warning.text}`);
  return { failed, text: lines.join('\n'), annotations };
}

if (process.argv[1] && basename(process.argv[1]) === 'summarize-kosit-report.mjs') {
  const [reportPath, name] = process.argv.slice(2);
  if (!reportPath) {
    console.error('Aufruf: node scripts/summarize-kosit-report.mjs <report.xml> [Rechnungsname]');
    process.exit(2);
  }
  let xml;
  try { xml = readFileSync(reportPath, 'utf8'); } catch (error) {
    console.error(`✘ ${name || reportPath}: Prüfbericht nicht lesbar (${error.message})`);
    process.exit(1);
  }
  const { failed, text, annotations } = formatSummary(name || basename(reportPath), parseReport(xml));
  console.log(text);
  if (failed && process.env.GITHUB_ACTIONS === 'true') annotations.forEach((line) => console.log(line));
  process.exit(failed ? 1 : 0);
}
