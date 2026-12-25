import test from 'node:test';
import assert from 'node:assert/strict';
import { extensionAction, extensionPriceCents, extensionStatusText } from '../../.test-dist/utils/extensionDisplay.js';

const addon = (reason, { until = null, bookable = false, readOnly = false } = {}) => ({ billing: 'addon', access: { reason, until }, bookable, readOnly });
const owner = { available: true, canManage: true };

test('Preis einer Zusatzfunktion mit und ohne Beta-Rabatt', () => {
  assert.equal(extensionPriceCents({ price: { cents: 1200, discountPercent: 30 } }), 840);
  assert.equal(extensionPriceCents({ price: { cents: 1200, discountPercent: 0 } }), 1200);
  assert.equal(extensionPriceCents({ price: null }), null);
});

test('Status nennt Kündigung, Testzeit und Lesemodus', () => {
  const date = () => '30.06.2027';
  assert.match(extensionStatusText(addon('booked', { until: 'x' }), date), /Gekündigt, nutzbar bis 30\.06\.2027/);
  assert.match(extensionStatusText(addon('trial', { until: 'x' }), date), /testen bis 30\.06\.2027/);
  assert.match(extensionStatusText(addon('booking_required', { readOnly: true }), date), /weiter ansehen/);
});

test('Aktion passt zu Rolle, Tarif und Buchungsstand', () => {
  assert.equal(extensionAction(addon('booking_required', { bookable: true }), owner), 'book');
  assert.equal(extensionAction(addon('booking_required'), owner), 'choosePlan');
  assert.equal(extensionAction(addon('booking_required', { bookable: true }), { available: true, canManage: false }), 'askOwner');
  assert.equal(extensionAction(addon('booked', { bookable: true }), owner), 'cancel');
  assert.equal(extensionAction(addon('booked', { until: 'x', bookable: true }), owner), 'resume');
  assert.equal(extensionAction(addon('trial'), owner), null);
  assert.equal(extensionAction(addon('selfhosted'), { available: false, canManage: false }), null);
  assert.equal(extensionAction({ ...addon('included'), billing: 'included' }, owner), null);
});
