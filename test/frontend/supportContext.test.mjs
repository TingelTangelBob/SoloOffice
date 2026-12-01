import assert from 'node:assert/strict';
import test from 'node:test';
import { SUPPORT_AREAS, SUPPORT_ORIGIN_KEY, areaForPage, isSupportArea, rememberSupportOrigin, supportOriginArea } from '../../.test-dist/utils/supportContext.js';

function memoryStore() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), data };
}

test('Seiten werden auf feste Bereichsschlüssel abgebildet, ohne IDs oder Suchbegriffe', () => {
  assert.equal(areaForPage('invoices'), 'rechnungen');
  assert.equal(areaForPage('reminders'), 'rechnungen');
  assert.equal(areaForPage('quote-editor'), 'angebote');
  assert.equal(areaForPage('settings'), 'einstellungen');
  assert.equal(areaForPage('unbekannt'), null);
  assert.equal(areaForPage(undefined), null);
  for (const area of SUPPORT_AREAS) assert.match(area.key, /^[a-z0-9][a-z0-9._/-]{0,63}$/);
});

test('Hilfe und Support überschreiben die gemerkte Herkunft nicht', () => {
  const store = memoryStore();
  rememberSupportOrigin('euer', store);
  rememberSupportOrigin('help', store);
  rememberSupportOrigin('support', store);
  assert.equal(supportOriginArea(store), 'steuern');
  rememberSupportOrigin('customers', store);
  assert.equal(supportOriginArea(store), 'kunden');
});

test('Ungültige oder fremde Werte im Speicher werden ignoriert', () => {
  const store = memoryStore();
  store.setItem(SUPPORT_ORIGIN_KEY, 'kunde-4711');
  assert.equal(supportOriginArea(store), null);
  assert.equal(isSupportArea('rechnungen'), true);
  assert.equal(isSupportArea(''), false);
  const kaputt = { getItem() { throw new Error('gesperrt'); }, setItem() { throw new Error('voll'); } };
  assert.doesNotThrow(() => rememberSupportOrigin('invoices', kaputt));
  assert.equal(supportOriginArea(kaputt), null);
  assert.equal(supportOriginArea(null), null);
});
