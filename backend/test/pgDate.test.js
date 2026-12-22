import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { parsePgDate } from '../utils/pgDate.js';

test('ein DATE bleibt in jeder Server-Zeitzone derselbe Kalendertag', () => {
  const script = `
    import { parsePgDate } from ${JSON.stringify(new URL('../utils/pgDate.js', import.meta.url).href)};
    const two = (n) => String(n).padStart(2, '0');
    const days = ['2026-12-07', '2026-01-01', '2026-03-29', '2026-10-25', '2028-02-29'];
    console.log(JSON.stringify(days.map((day) => {
      const d = parsePgDate(day);
      return [day, d.toISOString().slice(0, 10), d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate())];
    })));`;
  for (const TZ of ['UTC', 'Europe/Berlin', 'America/Los_Angeles', 'Pacific/Auckland']) {
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TZ }, encoding: 'utf8' });
    for (const [day, utc, local] of JSON.parse(output)) {
      assert.equal(utc, day, `${TZ}: UTC-Tag`);
      assert.equal(local, day, `${TZ}: lokaler Tag`);
    }
  }
});

test('besondere Datumswerte bleiben beim Standardparser', () => {
  assert.equal(parsePgDate('infinity'), null);
  assert.equal(parsePgDate('0044-03-15 BC'), null);
});
