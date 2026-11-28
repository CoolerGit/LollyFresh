import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb } from './db.ts';
import { handleApi, seedProfiles } from './app.ts';

const db = openDb(':memory:');
seedProfiles(db);
const server = createServer((req, res) => void handleApi(db, req, res)).listen(0);
after(() => server.close());
const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(base() + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: (await res.json()) as any };
};

test('full journey: farm → factory → store → split → retail leg → delivered', async () => {
  const created = await call('POST', '/api/lots', {
    produce: 'tomatoes', quantity: 50, unit: 'kg', origin: 'Farm A', destination: 'Factory B', driver: 'Ali', device_id: 'T-1',
  });
  assert.equal(created.status, 200);
  const code = created.data.lot.code;
  assert.match(code, /^LF-\d{4}$/);
  assert.equal(created.data.profile.source, 'reference'); // "tomatoes" matched "Tomato (firm-ripe)"

  // Pretend the trip started two minutes ago so the readings fall inside it.
  db.prepare('UPDATE segments SET started_at = started_at - 120000').run();
  db.prepare('UPDATE lots SET created_at = created_at - 120000').run();
  const t0 = Date.now() - 60_000;
  const readings = Array.from({ length: 7 }, (_, i) => ({ ts: t0 + i * 10_000, stem_c: 22, air_c: 24, rh_pct: 85, photo_adc: 100, shock_edge: i === 3 ? 1 : 0 }));
  const ing = await call('POST', '/api/readings', { device_id: 'T-1', readings });
  assert.equal(ing.data.accepted, 7);
  const dup = await call('POST', '/api/readings', { device_id: 'T-1', readings });
  assert.equal(dup.data.accepted, 0, 'resending the offline queue must not double count');

  const busy = await call('POST', '/api/lots', { produce: 'Lettuce', quantity: 1, origin: 'x', destination: 'y', driver: 'z', device_id: 'T-1' });
  assert.equal(busy.status, 409);

  assert.equal((await call('POST', `/api/lots/${code}/end-trip`)).data.lot.status, 'arrived');
  assert.equal((await call('POST', `/api/lots/${code}/store`, { assumed_temp_c: 12 })).data.lot.status, 'in_storage');

  const tooMuch = await call('POST', `/api/lots/${code}/split`, { parts: [{ quantity: 40, destination: 'S1' }, { quantity: 20, destination: 'S2' }] });
  assert.equal(tooMuch.status, 400);
  const tooLittle = await call('POST', `/api/lots/${code}/split`, { parts: [{ quantity: 20, destination: 'S1' }, { quantity: 20, destination: 'S2' }] });
  assert.equal(tooLittle.status, 400, 'a partial split must not silently drop quantity');
  const split = await call('POST', `/api/lots/${code}/split`, { parts: [{ quantity: 30, destination: 'Shop 1' }, { quantity: 20, destination: 'Shop 2' }] });
  assert.equal(split.data.codes.length, 2);

  const child = split.data.codes[0];
  const childView = await call('GET', `/api/lots/${child}`);
  assert.ok(childView.data.estimate.measured_min > 0.9, 'child inherits the parent leg-1 readings');
  assert.equal(childView.data.estimate.events, 1);

  assert.equal((await call('POST', `/api/lots/${child}/leg2`, { device_id: 'T-1', driver: 'Bo' })).data.lot.status, 'in_transit');
  assert.equal((await call('POST', `/api/lots/${child}/end-trip`)).data.lot.status, 'at_retail');
  const sibling = await call('GET', `/api/lots/${split.data.codes[1]}`);
  assert.equal(sibling.data.estimate.events, 1, 'sibling is not affected by the other child\'s leg 2');
});

test('validation errors name the field', async () => {
  const r = await call('POST', '/api/lots', { produce: 'Lettuce', quantity: -3, origin: 'a', destination: 'b', driver: 'c', device_id: 'd' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Quantity/);
  assert.equal((await call('GET', '/api/lots/LF-0000')).status, 404);
});

test('unknown produce without an LLM gets a cautious generic profile', async () => {
  const r = await call('POST', '/api/profiles/resolve', { name: 'Durian', create: true });
  assert.equal(r.data.source, 'generic');
  assert.equal(r.data.confidence, 'low');
});

test('readings for a crate with no trip are not stored', async () => {
  const r = await call('POST', '/api/readings', { device_id: 'NOPE', stem_c: 5 });
  assert.equal(r.data.accepted, 0);
  assert.equal(r.data.outside_trip, 1);
});

test('a batch without device clocks keeps every reading', async () => {
  const c = await call('POST', '/api/lots', { produce: 'Lettuce', quantity: 5, origin: 'a', destination: 'b', driver: 'c', device_id: 'NOCLOCK' });
  db.prepare('UPDATE segments SET started_at = started_at - 60000 WHERE device_id = ?').run('NOCLOCK');
  const r = await call('POST', '/api/readings', { device_id: 'NOCLOCK', readings: [{ stem_c: 1 }, { stem_c: 30, shock_edge: 1 }] });
  assert.equal(r.data.accepted, 2);
  await call('POST', `/api/lots/${c.data.lot.code}/end-trip`);
});

test('a queue uploaded after the trip ended still lands in that trip', async () => {
  const c = await call('POST', '/api/lots', { produce: 'Lettuce', quantity: 5, origin: 'a', destination: 'b', driver: 'c', device_id: 'LATE' });
  const code = c.data.lot.code;
  db.prepare('UPDATE segments SET started_at = started_at - 120000 WHERE device_id = ?').run('LATE');
  const t0 = Date.now() - 100_000;
  await call('POST', `/api/lots/${code}/end-trip`);
  const late = await call('POST', '/api/readings', { device_id: 'LATE', readings: [0, 1, 2].map((i) => ({ ts: t0 + i * 10_000, stem_c: 2 })) });
  assert.equal(late.data.accepted, 3);
  const before = await call('POST', '/api/readings', { device_id: 'LATE', readings: [{ ts: Date.now() - 6 * 3600_000, stem_c: 2 }] });
  assert.equal(before.data.outside_trip, 1, 'a reading from before any trip is reported, not silently accepted');
  const v = await call('GET', `/api/lots/${code}`);
  assert.ok(v.data.estimate.measured_min > 0.3);
});
