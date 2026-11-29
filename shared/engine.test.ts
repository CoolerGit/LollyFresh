import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimate, folvaBudgetHours, handlingEvents, lightBand, normCdf, ratePerMin, segmentResult, spoiledFraction } from './engine.ts';
import { onionMassLossRate, tomatoFirmnessRate } from './studies.ts';
import { REFERENCE_PROFILES, genericProfile, sameProduce } from './profiles.ts';
import type { Reading, Segment } from './types.ts';

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const onion = REFERENCE_PROFILES.find((p) => p.name.startsWith('Onion'))!;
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
  close(ratePerMin(onion, 0) * onion.shelf_days * 1440, 1);
});

test('10 °C warmer multiplies the rate by Q10', () => {
  close(ratePerMin(onion, 10) / ratePerMin(onion, 0), onion.q10);
});

test('chilling-sensitive produce gains nothing below its threshold', () => {
  close(ratePerMin(tomato, 2), ratePerMin(tomato, tomato.ref_temp_c));
});

test('one hour of 10 s readings at reference temp is all measured, no unknown', () => {
  const res = segmentResult(onion, transit(every10s(361, 0), 0, 3_600_000), 3_600_000);
  close(res.measured_min, 60);
  close(res.unknown_min, 0);
  const exact = 60 / (onion.shelf_days * 1440);
  assert.ok(res.consumed_low < exact && exact < res.consumed_high, 'sensor uncertainty brackets the exact value');
  close(Math.sqrt(res.consumed_low * res.consumed_high), exact, 1e-9); // ±1 °C is symmetric in log space
});

test('a gap over 30 s counts as unknown and widens the range', () => {
  const rs = [...every10s(10, 20), ...every10s(10, 20, 600_000)];
  const res = segmentResult(onion, transit(rs, 0, 690_000), 690_000);
  assert.ok(res.unknown_min > 8);
  assert.ok(res.consumed_high > res.consumed_low);
});

test('segment with no readings is entirely unknown, never zero-consumed', () => {
  const res = segmentResult(onion, transit([], 0, 3_600_000), 3_600_000);
  close(res.unknown_min, 60);
  assert.ok(res.consumed_low > 0);
});

test('storage segments are assumed minutes at the entered temperature', () => {
  const seg: Segment = { ...transit([]), kind: 'storage', assumed_temp_c: 10, started_at: 0, ended_at: 86_400_000 };
  const res = segmentResult(onion, seg, 0);
  close(res.assumed_min, 1440);
  close(res.consumed_low, ratePerMin(onion, 10) * 1440);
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
  const e = estimate(onion, [], 0, 100, 0);
  assert.equal(e.state, 'unknown');
});

test('estimate: a warm trip shortens the days left', () => {
  const cold = estimate(onion, [transit(every10s(361, 0), 0, 3_600_000)], 2, 100, 3_600_000);
  const hot = estimate(onion, [transit(every10s(361, 30), 0, 3_600_000)], 2, 100, 3_600_000);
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
  close(folvaBudgetHours(20) - 30, 2); // 32 lit hours at 20 °C, 30 used
  close(folvaBudgetHours(6), 144);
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

test('below the chilling threshold the range never inverts (low <= high)', () => {
  const res = segmentResult(tomato, transit([r(0, 8), r(10_000, 8)], 0, 10_000), 10_000);
  assert.ok(res.consumed_low <= res.consumed_high, `${res.consumed_low} > ${res.consumed_high}`);
  assert.ok(res.chill_min > 0);
});

test('assumed storage below the chilling threshold records chilling minutes and flags risk', () => {
  const seg: Segment = { ...transit([]), kind: 'storage', assumed_temp_c: 5, started_at: 0, ended_at: 86_400_000 };
  const e = estimate(tomato, [seg], 0, 100, 86_400_000);
  close(e.chill_min, 1440);
  assert.equal(e.state, 'risk');
});

test('a short segment with no readings is unknown, not free', () => {
  const res = segmentResult(onion, transit([], 0, 20_000), 20_000);
  assert.ok(res.unknown_min > 0.3);
  assert.ok(res.consumed_low > 0);
});

test('a single hot reading then silence charges the worst case at the hot temperature', () => {
  const res = segmentResult(onion, transit([r(0, 30)], 0, 3_600_000), 3_600_000);
  assert.ok(res.consumed_high > res.consumed_low * 10, 'high bound should use 30 °C, not the ideal');
});

test('crate air vs stem gap is flagged only when sustained, and never changes the estimate', () => {
  const steady = (n: number, air: number) => Array.from({ length: n }, (_, i) => r(i * 10_000, 10, { air_c: air }));
  const flat = segmentResult(tomato, transit(steady(13, 10), 0, 120_000), 120_000);
  const brief = segmentResult(tomato, transit(steady(7, 15), 0, 60_000), 60_000); // 1 min, under the 2 min rule
  const held = segmentResult(tomato, transit(steady(13, 15), 0, 120_000), 120_000); // 2 min
  close(brief.gradient_min, 0);
  close(held.gradient_min, 2);
  close(held.consumed_high, flat.consumed_high); // the warm head reading is diagnostic only
});

test('with no stem reading the air probe is used at its wider ±2 °C accuracy', () => {
  const stem = segmentResult(tomato, transit([r(0, 20), r(10_000, 20)], 0, 10_000), 10_000);
  const airOnly = segmentResult(tomato, transit([r(0, null, { air_c: 20 }), r(10_000, null, { air_c: 20 })], 0, 10_000), 10_000);
  assert.ok(airOnly.measured_min > 0);
  assert.ok(airOnly.consumed_high > stem.consumed_high && airOnly.consumed_low < stem.consumed_low);
});

test('Folva greening is tracked separately and never added to shelf life', () => {
  const potato = REFERENCE_PROFILES.find((p) => p.name.startsWith('Potato'))!;
  const lit = (adc: number) => [0, 10_000, 20_000].map((t) => r(t, 20, { photo_adc: adc }));
  const bright = segmentResult(potato, transit(lit(3000), 0, 20_000), 20_000);
  const dark = segmentResult(potato, transit(lit(100), 0, 20_000), 20_000);
  assert.ok(bright.greening_used! > 0);
  close(dark.greening_used!, 0);
  close(bright.consumed_high, dark.consumed_high);
  assert.equal(segmentResult(tomato, transit(lit(3000), 0, 20_000), 20_000).greening_used, null);
});

test('knocks, tilts and off-range humidity never change the days left', () => {
  const calm = [0, 10_000, 20_000, 30_000].map((t) => r(t, 10, { rh_pct: 92 }));
  const rough = calm.map((x, i) => ({ ...x, rh_pct: 40, shock_edge: i % 2, tap_edge: i % 2, tilt_state: i > 0 ? 1 : 0 }));
  const a = estimate(tomato, [transit(calm, 0, 30_000)], 0, 100, 30_000);
  const b = estimate(tomato, [transit(rough, 0, 30_000)], 0, 100, 30_000);
  assert.ok(b.events > 0);
  close(a.days_left_low, b.days_left_low);
  close(a.days_left_high, b.days_left_high);
});

test('constant vibration on a bumpy road does not eat into shelf life', () => {
  const calm = Array.from({ length: 1081 }, (_, i) => r(i * 10_000, 10));
  const bumpy = calm.map((x) => ({ ...x, shock_edge: 1 }));
  close(estimate(tomato, [transit(calm, 0, 10_800_000)], 0, 100, 10_800_000).days_left_low,
    estimate(tomato, [transit(bumpy, 0, 10_800_000)], 0, 100, 10_800_000).days_left_low);
});

test('bright light on Folva potatoes is reported as greening, never subtracted from shelf life', () => {
  const potato = REFERENCE_PROFILES.find((p) => p.name.startsWith('Potato'))!;
  const lit = (adc: number) => Array.from({ length: 361 }, (_, i) => r(i * 10_000, 20, { photo_adc: adc }));
  const dark = estimate(potato, [transit(lit(100), 0, 3_600_000)], 0, 10, 3_600_000);
  const bright = estimate(potato, [transit(lit(3000), 0, 3_600_000)], 0, 10, 3_600_000);
  assert.ok(bright.greening_used! > 0);
  close(dark.days_left_low, bright.days_left_low);
});

test('chart trace ends exactly at the segment total, gaps included', () => {
  const rs = [...every10s(30, 20), ...every10s(30, 20, 900_000)];
  const res = segmentResult(tomato, transit(rs, 0, 1_500_000), 1_500_000);
  const last = res.trace[res.trace.length - 1];
  close(last[1], res.consumed_high, 1e-12);
  assert.ok(res.trace.length <= 240);
  for (let i = 1; i < res.trace.length; i++) assert.ok(res.trace[i][1] >= res.trace[i - 1][1]);
});

test('dispatch-by keeps a buffer of shelf life in hand and is null without data', () => {
  const e = estimate(tomato, [transit(every10s(13, 10), 0, 120_000)], 0, 10, 120_000);
  const days = (e.dispatch_by_ts! - 120_000) / 864e5;
  close(days, Math.max(0, e.days_left_low - 0.9), 1e-6); // 10% of a 9-day shelf life
  assert.equal(estimate(tomato, [], 0, 10, 0).dispatch_by_ts, null);
});

test('a gap held exactly 2 minutes at 5 s spacing is flagged despite float rounding', () => {
  const rs = Array.from({ length: 25 }, (_, i) => r(i * 5000, 10, { air_c: 15 }));
  close(segmentResult(tomato, transit(rs, 0, 120_000), 120_000).gradient_min, 2, 1e-6);
});
