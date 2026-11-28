import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimate, handlingEvents, lightBand, normCdf, ratePerMin, segmentResult, spoiledFraction } from './engine.ts';
import { folvaLitHoursLeft, onionMassLossRate, tomatoFirmnessRate } from './studies.ts';
import { REFERENCE_PROFILES, genericProfile, sameProduce } from './profiles.ts';
import type { Reading, Segment } from './types.ts';

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const lettuce = REFERENCE_PROFILES.find((p) => p.name.startsWith('Onion'))!;
const tomato = REFERENCE_PROFILES.find((p) => p.name.startsWith('Tomato'))!;

const r = (ts: number, stem: number | null, extra: Partial<Reading> = {}): Reading => ({
  ts, stem_c: stem, air_c: null, rh_pct: null, photo_adc: null, shock_edge: 0, tap_edge: 0, tilt_state: 0, ...extra,
});
const transit = (readings: Reading[], start = 0, end: number | null = null): Segment => ({
  id: 1, lot_id: 1, kind: 'transit', leg: 'farm_factory', device_id: 'LF-01', driver_name: null,
  assumed_temp_c: null, started_at: start, ended_at: end, readings,
});
const every10s = (n: number, temp: number, start = 0) => Array.from({ length: n }, (_, i) => r(start + i * 10_000, temp));

test('rate at reference temperature spends exactly one shelf life over shelf_days', () => {
  close(ratePerMin(lettuce, 0) * lettuce.shelf_days * 1440, 1);
});

test('10 °C warmer multiplies the rate by Q10', () => {
  close(ratePerMin(lettuce, 10) / ratePerMin(lettuce, 0), lettuce.q10);
});

test('chilling-sensitive produce gains nothing below its threshold', () => {
  close(ratePerMin(tomato, 2), ratePerMin(tomato, tomato.ref_temp_c));
});

test('one hour of 10 s readings at reference temp is all measured, no unknown', () => {
  const res = segmentResult(lettuce, transit(every10s(361, 0), 0, 3_600_000), 3_600_000);
  close(res.measured_min, 60);
  close(res.unknown_min, 0);
  const exact = 60 / (lettuce.shelf_days * 1440);
  assert.ok(res.consumed_low < exact && exact < res.consumed_high, 'sensor uncertainty brackets the exact value');
  close(Math.sqrt(res.consumed_low * res.consumed_high), exact, 1e-9); // ±1 °C is symmetric in log space
});

test('a gap over 30 s counts as unknown and widens the range', () => {
  const rs = [...every10s(10, 20), ...every10s(10, 20, 600_000)];
  const res = segmentResult(lettuce, transit(rs, 0, 690_000), 690_000);
  assert.ok(res.unknown_min > 8);
  assert.ok(res.consumed_high > res.consumed_low);
});

test('segment with no readings is entirely unknown, never zero-consumed', () => {
  const res = segmentResult(lettuce, transit([], 0, 3_600_000), 3_600_000);
  close(res.unknown_min, 60);
  assert.ok(res.consumed_low > 0);
});

test('storage segments are assumed minutes at the entered temperature', () => {
  const seg: Segment = { ...transit([]), kind: 'storage', assumed_temp_c: 10, started_at: 0, ended_at: 86_400_000 };
  const res = segmentResult(lettuce, seg, 0);
  close(res.assumed_min, 1440);
  close(res.consumed_low, ratePerMin(lettuce, 10) * 1440);
});

test('shock and tap within 250 ms group into one event; tilt needs 2 s', () => {
  const ev = handlingEvents([
    r(0, 5, { shock_edge: 1 }), r(100, 5, { tap_edge: 1 }), r(5000, 5, { tap_edge: 1 }),
    r(6000, 5, { tilt_state: 1 }), r(7000, 5, { tilt_state: 1 }), r(9000, 5),
    r(10000, 5, { tilt_state: 1 }), r(11000, 5),
  ]);
  assert.equal(ev.filter((e) => e.kind === 'knock').length, 2);
  assert.deepEqual(ev[0].triggers, ['shock', 'tap']);
  assert.equal(ev.filter((e) => e.kind === 'tilt').length, 1);
});

test('light bands from raw ADC', () => {
  assert.equal(lightBand(100), 'dark');
  assert.equal(lightBand(1000), 'dim');
  assert.equal(lightBand(3000), 'bright');
});

test('spoiled fraction is half at exactly one shelf life, near zero when fresh', () => {
  close(normCdf(0), 0.5);
  close(spoiledFraction(1), 0.5);
  assert.ok(spoiledFraction(0.3) < 0.001);
});

test('estimate: unobserved lot has unknown state and no precise date', () => {
  const e = estimate(lettuce, [], 0, 100, 0);
  assert.equal(e.state, 'unknown');
});

test('estimate: a warm trip moves lettuce from fresh toward watch', () => {
  const cold = estimate(lettuce, [transit(every10s(361, 0), 0, 3_600_000)], 2, 100, 3_600_000);
  const hot = estimate(lettuce, [transit(every10s(361, 30), 0, 3_600_000)], 2, 100, 3_600_000);
  assert.equal(cold.state, 'fresh');
  assert.ok(hot.days_left_low < cold.days_left_low);
  assert.ok(cold.days_left_high >= cold.days_left_low);
});

// Teammate brief acceptance checks (FreshTrace Model, page 3)
test('tomato study: 120 min at 25 °C returns 0.175 points firmness loss', () => {
  const s = tomatoFirmnessRate(25)!;
  assert.equal(s.interpolated, false);
  close(s.rate * 120, 0.1746, 1e-3);
  assert.equal(tomatoFirmnessRate(30), null);
  assert.equal(tomatoFirmnessRate(10)!.interpolated, true);
});

test('Folva: 20 °C with 30 lit hours logged leaves 2 benchmark lit hours', () => {
  close(folvaLitHoursLeft(20, 30 * 60), 2);
});

test('Red Creole: day 60 uses the day 50–100 slope', () => {
  close(onionMassLossRate(60)!, (3.94 - 2.99) / (50 * 1440));
  assert.equal(onionMassLossRate(151), null);
});

test('produce names match across plurals and qualifiers', () => {
  assert.ok(sameProduce('Tomatoes', 'Tomato (firm-ripe)'));
  assert.ok(sameProduce('apples', 'Apple'));
  assert.ok(!sameProduce('pineapple', 'Apple'));
  assert.equal(genericProfile('durian').source, 'generic');
});

// Regressions from the Codex adversarial review
const banana = REFERENCE_PROFILES.find((p) => p.name.startsWith('Tomato'))!;

test('below the chilling threshold the range never inverts (low <= high)', () => {
  const res = segmentResult(banana, transit([r(0, 8), r(10_000, 8)], 0, 10_000), 10_000);
  assert.ok(res.consumed_low <= res.consumed_high, `${res.consumed_low} > ${res.consumed_high}`);
  assert.ok(res.chill_min > 0);
});

test('assumed storage below the chilling threshold records chilling minutes and flags risk', () => {
  const seg: Segment = { ...transit([]), kind: 'storage', assumed_temp_c: 5, started_at: 0, ended_at: 86_400_000 };
  const e = estimate(banana, [seg], 0, 100, 86_400_000);
  close(e.chill_min, 1440);
  assert.equal(e.state, 'risk');
});

test('a short segment with no readings is unknown, not free', () => {
  const res = segmentResult(lettuce, transit([], 0, 20_000), 20_000);
  assert.ok(res.unknown_min > 0.3);
  assert.ok(res.consumed_low > 0);
});

test('a single hot reading then silence charges the worst case at the hot temperature', () => {
  const res = segmentResult(lettuce, transit([r(0, 30)], 0, 3_600_000), 3_600_000);
  assert.ok(res.consumed_high > res.consumed_low * 10, 'high bound should use 30 °C, not the ideal');
});

test('a top-to-bottom temperature gradient uses the warm side for the conservative forecast', () => {
  const flat = segmentResult(tomato, transit([r(0, 10), r(10_000, 10)], 0, 10_000), 10_000);
  const gradient = segmentResult(tomato, transit([
    r(0, 10, { air_c: 14 }), r(10_000, 10, { air_c: 14 }),
  ], 0, 10_000), 10_000);
  assert.ok(gradient.gradient_min > 0);
  assert.ok(gradient.consumed_high > flat.consumed_high);
});

test('Folva light exposure adds a separate, visible quality reserve', () => {
  const potato = REFERENCE_PROFILES.find((p) => p.name.startsWith('Potato'))!;
  const res = segmentResult(potato, transit([
    r(0, 20, { photo_adc: 3000 }), r(10_000, 20, { photo_adc: 3000 }), r(20_000, 20, { photo_adc: 3000 }),
  ], 0, 20_000), 20_000);
  assert.ok(res.sensor_penalties.light > 0);
});
