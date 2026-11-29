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
  // Routes are selected from the location registry. Most tests exercise sensor
  // and forecast behaviour, so give those fixtures the canonical demo route.
  const payload = path === '/api/lots' && body && typeof body === 'object'
    ? { ...(body as object), origin: 'Farm', destination: 'Warehouse' }
    : body;
  const res = await fetch(base() + path, { method, headers: { 'content-type': 'application/json' }, body: payload ? JSON.stringify(payload) : undefined });
  return { status: res.status, data: (await res.json()) as any };
};

test('a fresh database has route choices but no fake operational lots', () => {
  const fresh = openDb(':memory:');
  const locations = (fresh.prepare('SELECT name, type FROM locations ORDER BY id').all() as { name: string; type: string }[])
    .map(({ name, type }) => ({ name, type }));
  assert.deepEqual(locations, [
    { name: 'Farm', type: 'farm' },
    { name: 'Warehouse', type: 'factory' },
    { name: 'Retailer', type: 'retailer' },
  ]);
  assert.equal((fresh.prepare('SELECT COUNT(*) AS n FROM lots').get() as { n: number }).n, 0);
});

test('the location endpoint supplies the dropdown registry', async () => {
  const locations = await call('GET', '/api/locations');
  assert.equal(locations.status, 200);
  assert.deepEqual(locations.data.map((location: { type: string }) => location.type), ['farm', 'factory', 'retailer']);
});

test('full journey: farm → warehouse → store → split → retail leg → delivered', async () => {
  const created = await call('POST', '/api/lots', {
    produce: 'tomatoes', quantity: 50, unit: 'kg', origin: 'Farm A', destination: 'Warehouse B', driver: 'Ali', device_id: 'T-1',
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

  const busy = await call('POST', '/api/lots', { produce: 'Tomatoes', quantity: 1, origin: 'x', destination: 'y', driver: 'z', device_id: 'T-1' });
  assert.equal(busy.status, 409);

  const arrived = await call('POST', `/api/lots/${code}/end-trip`);
  assert.equal(arrived.data.lot.status, 'arrived');
  assert.equal(arrived.data.latest_snapshot.source, 'sensor');
  assert.ok(arrived.data.latest_snapshot.days_left_low > 0, 'arrival preserves an operational freshness range');
  assert.equal((await call('POST', `/api/lots/${code}/store`, { assumed_temp_c: 12 })).data.lot.status, 'in_storage');

  const tooMuch = await call('POST', `/api/lots/${code}/split`, { parts: [{ quantity: 40, destination: 'S1' }, { quantity: 20, destination: 'S2' }] });
  assert.equal(tooMuch.status, 400);
  const tooLittle = await call('POST', `/api/lots/${code}/split`, { parts: [{ quantity: 20, destination: 'S1' }, { quantity: 20, destination: 'S2' }] });
  assert.equal(tooLittle.status, 400, 'a partial split must not silently drop quantity');
  const split = await call('POST', `/api/lots/${code}/split`, { parts: [{ quantity: 30, destination: 'Retailer' }, { quantity: 20, destination: 'Retailer' }] });
  assert.equal(split.data.codes.length, 2);

  const child = split.data.codes[0];
  const childView = await call('GET', `/api/lots/${child}`);
  assert.ok(childView.data.estimate.measured_min > 0.9, 'child inherits the parent leg-1 readings');
  assert.equal(childView.data.estimate.events, 1);

  assert.equal((await call('POST', `/api/lots/${child}/leg2`, { device_id: 'T-1', driver: 'Bo', destination: 'Retailer' })).data.lot.status, 'in_transit');
  assert.equal((await call('POST', `/api/lots/${child}/end-trip`)).data.lot.status, 'at_retail');
  const sibling = await call('GET', `/api/lots/${split.data.codes[1]}`);
  assert.equal(sibling.data.estimate.events, 1, 'sibling is not affected by the other child\'s leg 2');
});

test('validation errors name the field', async () => {
  const r = await call('POST', '/api/lots', { produce: 'Tomatoes', quantity: -3, origin: 'a', destination: 'b', driver: 'c', device_id: 'd' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Quantity/);
  assert.equal((await call('GET', '/api/lots/LF-0000')).status, 404);
});

test('a shared-sensor shipment fans one environmental stream to separate lot forecasts', async () => {
  const makeFactoryLot = async (produce: string, device: string) => {
    const created = await call('POST', '/api/lots', { produce, quantity: 10, origin: 'Farm', destination: 'Hub', driver: 'Sam', device_id: device });
    assert.equal(created.status, 200);
    const code = created.data.lot.code;
    assert.equal((await call('POST', `/api/lots/${code}/end-trip`)).status, 200);
    assert.equal((await call('POST', `/api/lots/${code}/store`, { assumed_temp_c: 8 })).status, 200);
    return code as string;
  };
  const tomato = await makeFactoryLot('Tomatoes', 'SHIP-A');
  const onion = await makeFactoryLot('Onions', 'SHIP-B');
  const shipment = await call('POST', '/api/shipments', { lot_codes: [tomato, onion], device_id: 'SHIP-SHARED', driver: 'Sam', destination: 'Shop' });
  assert.equal(shipment.status, 200);
  const reading = await call('POST', '/api/readings', { device_id: 'SHIP-SHARED', stem_c: 18, air_c: 19, rh_pct: 70 });
  assert.equal(reading.data.accepted, 2, 'the one device reading is retained for each associated lot');
  assert.equal(reading.data.shared_to_lots, 1);
  const tomatoView = await call('GET', `/api/lots/${tomato}`);
  assert.deepEqual(tomatoView.data.shared_with, [onion]);
  await call('POST', `/api/lots/${onion}/end-trip`);
  assert.equal((await call('GET', `/api/lots/${tomato}`)).data.lot.status, 'at_retail', 'ending a shared journey closes its companion lots');
});

test('any produce gets a profile: the study crops are references, others fall back safely without an LLM', async () => {
  const durian = await call('POST', '/api/profiles/resolve', { name: 'Durian', create: true });
  assert.equal(durian.status, 200);
  assert.equal(durian.data.source, 'generic');
  assert.equal(durian.data.confidence, 'low');
  const tomato = await call('POST', '/api/profiles/resolve', { name: 'Tomatoes' });
  assert.equal(tomato.data.source, 'reference');
});

test('readings for a crate with no trip are not stored', async () => {
  const r = await call('POST', '/api/readings', { device_id: 'NOPE', stem_c: 5 });
  assert.equal(r.data.accepted, 0);
  assert.equal(r.data.outside_trip, 1);
});

test('a batch without device clocks keeps every reading', async () => {
  const c = await call('POST', '/api/lots', { produce: 'Tomatoes', quantity: 5, origin: 'a', destination: 'b', driver: 'c', device_id: 'NOCLOCK' });
  db.prepare('UPDATE segments SET started_at = started_at - 60000 WHERE device_id = ?').run('NOCLOCK');
  const r = await call('POST', '/api/readings', { device_id: 'NOCLOCK', readings: [{ stem_c: 1 }, { stem_c: 30, shock_edge: 1 }] });
  assert.equal(r.data.accepted, 2);
  await call('POST', `/api/lots/${c.data.lot.code}/end-trip`);
});

test('a queue uploaded after the trip ended still lands in that trip', async () => {
  const c = await call('POST', '/api/lots', { produce: 'Tomatoes', quantity: 5, origin: 'a', destination: 'b', driver: 'c', device_id: 'LATE' });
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

test('sensor check works before any trip exists (hardware bring-up)', async () => {
  const before = await call('GET', '/api/devices/BENCH-1');
  assert.equal(before.data.sensors.stem_probe.status, 'not_seen');
  const post = await call('POST', '/api/readings', { device_id: 'BENCH-1', stem_c: 21.5, air_c: 24, rh_pct: 60, photo_adc: 2500, stem_alarm: 1 });
  assert.equal(post.data.accepted, 0, 'no trip, so nothing is stored');
  assert.equal(post.data.led, 'off', 'LED is off without a trip');
  const after = await call('GET', '/api/devices/BENCH-1');
  const s = after.data.sensors;
  assert.equal(s.stem_probe.value, 21.5);
  assert.equal(s.stem_alarm.value, 1);
  assert.equal(s.humidity.status, 'ok');
  assert.equal(s.light.band, 'bright');
  assert.equal(s.shock.status, 'waiting', 'no knock seen yet');
  assert.equal(after.data.recording, false);
  const list = await call('GET', '/api/devices');
  assert.ok(list.data.some((d: any) => d.device_id === 'BENCH-1'));
});

test('LED: green while recording, amber after a knock, red when both temperatures drop out', async () => {
  const c = await call('POST', '/api/lots', { produce: 'Tomatoes', quantity: 5, origin: 'a', destination: 'b', driver: 'c', device_id: 'LED-1' });
  const ok = await call('POST', '/api/readings', { device_id: 'LED-1', stem_c: 11, air_c: 12, rh_pct: 92, photo_adc: 100 });
  assert.equal(ok.data.led, 'green');
  const knock = await call('POST', '/api/readings', { device_id: 'LED-1', stem_c: 11, air_c: 12, shock_edge: 1 });
  assert.equal(knock.data.led, 'amber');
  const status = await call('GET', '/api/devices/LED-1');
  assert.equal(status.data.recording, true);
  assert.equal(status.data.lot_code, c.data.lot.code);
  assert.equal(status.data.sensors.shock.status, 'ok');
  const fault = await call('POST', '/api/readings', { device_id: 'LED-1', rh_pct: 92 });
  assert.equal(fault.data.led, 'red');
  await call('POST', `/api/lots/${c.data.lot.code}/end-trip`);
});

test('HW-503 digital alarm is stored with the reading', async () => {
  const c = await call('POST', '/api/lots', { produce: 'Onions', quantity: 5, origin: 'a', destination: 'b', driver: 'c', device_id: 'ALARM-1' });
  db.prepare('UPDATE segments SET started_at = started_at - 60000 WHERE device_id = ?').run('ALARM-1');
  await call('POST', '/api/readings', { device_id: 'ALARM-1', readings: [{ ts: Date.now() - 20_000, stem_c: 30, stem_alarm: 1 }, { ts: Date.now() - 10_000, stem_c: 30 }] });
  const row = db.prepare('SELECT stem_alarm FROM readings r JOIN segments s ON s.id = r.segment_id WHERE s.device_id = ? ORDER BY r.ts').all('ALARM-1') as { stem_alarm: number }[];
  assert.deepEqual(row.map((x) => x.stem_alarm), [1, 0]);
  await call('POST', `/api/lots/${c.data.lot.code}/end-trip`);
});

test('a malformed escape in the address is a 400, not a crash', async () => {
  assert.equal((await call('GET', '/api/devices/%E0%A4%A')).status, 400);
  assert.equal((await call('GET', '/api/lots/%E0%A4%A')).status, 400);
});

test('wifi readings with age_ms keep their real timing (ESP32 offline backlog)', async () => {
  const c = await call('POST', '/api/lots', { produce: 'Tomatoes', quantity: 5, origin: 'a', destination: 'b', driver: 'c', device_id: 'AGE-1' });
  db.prepare('UPDATE segments SET started_at = started_at - 120000 WHERE device_id = ?').run('AGE-1');
  const r = await call('POST', '/api/readings', { device_id: 'AGE-1', readings: [{ stem_c: 9, age_ms: 60_000 }, { stem_c: 9, age_ms: 50_000 }, { stem_c: 9, age_ms: 0 }] });
  assert.equal(r.data.accepted, 3);
  const ts = (db.prepare('SELECT r.ts FROM readings r JOIN segments s ON s.id = r.segment_id WHERE s.device_id = ? ORDER BY r.ts').all('AGE-1') as { ts: number }[]).map((x) => x.ts);
  assert.ok(Math.abs((ts[1] - ts[0]) - 10_000) < 50, 'samples stay 10 s apart');
  assert.ok(Math.abs((ts[2] - ts[1]) - 50_000) < 50);
  await call('POST', `/api/lots/${c.data.lot.code}/end-trip`);
});

test('sensor check says "not wired" for optional modules the firmware leaves out', async () => {
  await call('POST', '/api/readings', { device_id: 'WIRE-1', stem_c: 20, air_c: 21, rh_pct: 60, shock_edge: 0, tap_edge: 0 });
  const s = (await call('GET', '/api/devices/WIRE-1')).data.sensors;
  assert.equal(s.tilt.status, 'not_wired');
  assert.equal(s.stem_alarm.status, 'not_wired');
  assert.equal(s.stem_probe.status, 'ok');
  await call('POST', '/api/readings', { device_id: 'WIRE-1', stem_c: 20, tilt_state: 0 });
  assert.equal((await call('GET', '/api/devices/WIRE-1')).data.sensors.tilt.status, 'ok');
});

test('a resent age_ms batch (lost reply) is not stored twice', async () => {
  const c = await call('POST', '/api/lots', { produce: 'Tomatoes', quantity: 5, origin: 'a', destination: 'b', driver: 'c', device_id: 'RESEND-1' });
  db.prepare('UPDATE segments SET started_at = started_at - 120000 WHERE device_id = ?').run('RESEND-1');
  const batch = [{ stem_c: 9, age_ms: 40_000 }, { stem_c: 9, age_ms: 30_000 }];
  assert.equal((await call('POST', '/api/readings', { device_id: 'RESEND-1', readings: batch })).data.accepted, 2);
  // Same samples 300 ms later: age grew by the device's clock, server's clock moved slightly differently.
  const again = batch.map((r) => ({ ...r, age_ms: r.age_ms + 250 }));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await call('POST', '/api/readings', { device_id: 'RESEND-1', readings: again })).data.accepted, 0);
  await call('POST', `/api/lots/${c.data.lot.code}/end-trip`);
});

test('two lots for the same busy sensor: the second is refused and leaves no orphan lot', async () => {
  const before = (db.prepare('SELECT COUNT(*) n FROM lots').get() as { n: number }).n;
  const [a, b] = await Promise.all([
    call('POST', '/api/lots', { produce: 'Kiwi', quantity: 1, origin: 'a', destination: 'b', driver: 'c', device_id: 'RACE-1' }),
    call('POST', '/api/lots', { produce: 'Kiwi', quantity: 1, origin: 'a', destination: 'b', driver: 'c', device_id: 'RACE-1' }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM lots').get() as { n: number }).n, before + 1);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM profiles WHERE name = 'Kiwi'").get() as { n: number }).n, 1);
});

test('unwired light sensor reads "not wired", not a fault', async () => {
  await call('POST', '/api/readings', { device_id: 'NOLIGHT-1', stem_c: 20, air_c: 21, rh_pct: 60, shock_edge: 0, tap_edge: 0 });
  assert.equal((await call('GET', '/api/devices/NOLIGHT-1')).data.sensors.light.status, 'not_wired');
});

test('custody trail records every hand-over with who did it, and reports are appended', async () => {
  const c = await call('POST', '/api/lots', { produce: 'Tomatoes', quantity: 12, origin: 'Farm Z', destination: 'Hub', driver: 'Ravi', device_id: 'CUST-1' });
  const code = c.data.lot.code;
  await call('POST', `/api/lots/${code}/end-trip`, { actor_role: 'driver', actor_name: 'Ravi' });
  await call('POST', `/api/lots/${code}/store`, { assumed_temp_c: 10, actor_role: 'warehouse', actor_name: 'Mei' });
  const split = await call('POST', `/api/lots/${code}/split`, { parts: [{ quantity: 6, destination: 'Retailer' }, { quantity: 6, destination: 'Retailer' }] });
  const child = split.data.codes[0];
  await call('POST', `/api/lots/${child}/leg2`, { device_id: 'CUST-2', driver: 'Bo', destination: 'Retailer' });
  await call('POST', `/api/lots/${child}/end-trip`, { actor_role: 'retailer', actor_name: 'Shop A' });
  const bad = await call('POST', `/api/lots/${child}/report`, { note: '' });
  assert.equal(bad.status, 400, 'a report needs a description');
  await call('POST', `/api/lots/${child}/report`, { note: 'Two crates crushed', actor_role: 'retailer', actor_name: 'Shop A' });
  const trail = (await call('GET', `/api/lots/${child}`)).data.custody;
  assert.deepEqual(trail.map((e: any) => e.kind), ['created', 'arrived', 'stored', 'split', 'created', 'dispatched', 'received', 'problem']);
  assert.equal(trail[1].actor_name, 'Ravi');
  assert.equal(trail[2].actor_role, 'warehouse');
  assert.equal(trail[6].actor_role, 'retailer');
  assert.equal(trail[7].note, 'Two crates crushed');
  // The sibling sees the shared history up to the split, not the other child's retail leg.
  const sib = (await call('GET', `/api/lots/${split.data.codes[1]}`)).data.custody.map((e: any) => e.kind);
  assert.deepEqual(sib, ['created', 'arrived', 'stored', 'split', 'created']);
});

test('an unknown actor role falls back to the action\'s natural role', async () => {
  const c = await call('POST', '/api/lots', { produce: 'Tomatoes', quantity: 1, origin: 'a', destination: 'b', driver: 'c', device_id: 'CUST-3' });
  await call('POST', `/api/lots/${c.data.lot.code}/end-trip`, { actor_role: 'admin' });
  const trail = (await call('GET', `/api/lots/${c.data.lot.code}`)).data.custody;
  assert.equal(trail.at(-1).actor_role, 'driver');
});
