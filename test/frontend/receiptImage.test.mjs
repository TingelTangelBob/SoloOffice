import test from 'node:test';
import assert from 'node:assert/strict';
import { fitWithinEdge } from '../../.test-dist/utils/receiptImage.js';

test('Große Fotos werden auf die längere Kante begrenzt, das Seitenverhältnis bleibt', () => {
  assert.deepEqual(fitWithinEdge(4800, 3600), { width: 2400, height: 1800 });
  assert.deepEqual(fitWithinEdge(3000, 6000), { width: 1200, height: 2400 });
});

test('Kleine Bilder bleiben unverändert', () => {
  assert.deepEqual(fitWithinEdge(1200, 800), { width: 1200, height: 800 });
  assert.deepEqual(fitWithinEdge(2400, 2400), { width: 2400, height: 2400 });
});
