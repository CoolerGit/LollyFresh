// Deterministic shelf-life engine. Same inputs always give the same numbers.
// Model: each minute at temperature T spends 1/(shelf_days*1440) of shelf life,
// scaled by Q10^((T - T_ref)/10). Readings come from the stem probe (near the produce).
import type { Estimate, HandlingEvent, Profile, Reading, Segment, SegmentResult, FreshState } from './types.ts';

// Calibration knobs. Demo settings from the teammate brief, not biological cutoffs.
export const CONFIG = {
  gapMs: 30_000, // gaps longer than this are unknown, not measured
  knockGroupMs: 250, // shock + tap edges this close are one event
  tiltMinS: 2, // tilt held this long counts
  chillFlagMin: 30, // chilling minutes before the lot is flagged at risk
  spoilCv: 0.2, // item-to-item spread of shelf life (coefficient of variation)
  light: { dimAdc: 600, brightAdc: 2000, inverted: false }, // HW-486 raw 12-bit bands
  tempClamp: [-5, 45] as [number, number],
  rhTolerancePct: 5, // DHT11 accuracy: only flag humidity clearly outside the ideal range
  tempUncertaintyC: 1, // HW-503 thermistor after a one-point offset check; widens the range honestly
  gradientFlagC: 3, // a crate is thermally uneven above this difference; use the warm probe for the conservative bound
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Fraction of reference shelf life spent per minute at temperature t. */
export function ratePerMin(p: Profile, t: number): number {
  let temp = clamp(t, CONFIG.tempClamp[0], CONFIG.tempClamp[1]);
  // Below the chilling threshold, colder buys nothing more (chilling injury instead).
  // Clamping to the threshold keeps the rate monotonic in temperature, so low <= high always holds.
  if (p.chill_below_c !== null && temp < p.chill_below_c) temp = p.chill_below_c;
  return Math.pow(p.q10, (temp - p.ref_temp_c) / 10) / (p.shelf_days * 1440);
}

export function lightBand(adc: number): 'dark' | 'dim' | 'bright' {
  const v = CONFIG.light.inverted ? 4095 - adc : adc;
  return v >= CONFIG.light.brightAdc ? 'bright' : v >= CONFIG.light.dimAdc ? 'dim' : 'dark';
}

export function rhBand(p: Profile, rh: number): 'low' | 'normal' | 'high' {
  if (p.rh_min !== null && rh < p.rh_min - CONFIG.rhTolerancePct) return 'low';
  if (p.rh_max !== null && rh > p.rh_max + CONFIG.rhTolerancePct) return 'high';
  return 'normal';
}

const tempsOf = (r: Reading): [number, number] | null => {
  const xs = [r.stem_c, r.air_c].filter((x): x is number => x !== null);
  return xs.length ? [Math.min(...xs), Math.max(...xs)] : null;
};

const crop = (p: Profile) => p.name.toLowerCase().includes('potato') ? 'potato'
  : p.name.toLowerCase().includes('onion') ? 'onion' : 'tomato';

/** These are deliberately small, capped quality reserves, not measured damage rates.
 * Binary switches cannot report g-force, drop height, or bruise area. Calibrate them against
 * crate trials before treating them as commercial acceptance criteria. */
function handlingPenalty(p: Profile, events: HandlingEvent[]) {
  const c = crop(p);
  const knock = c === 'tomato' ? .002 : c === 'potato' ? .001 : .001;
  const tilt = c === 'tomato' ? .008 : c === 'potato' ? .005 : .004;
  return Math.min(.08, events.reduce((sum, e) => sum + (e.kind === 'knock' ? knock : tilt), 0));
}

function humidityPenaltyRate(p: Profile, band: 'low' | 'high') {
  // Fraction of the configured life reserved per minute of clearly off-range RH.
  // The high-RH onion value is intentionally highest because dry onions rely on dry skins.
  const c = crop(p);
  const perDay = c === 'onion' ? (band === 'high' ? .020 : .008) : c === 'tomato' ? .010 : .005;
  return perDay / 1440;
}

function potatoLightPenalty(temp: number, adc: number, minutes: number) {
  // Folva study: unacceptable greening around 32 lit hours at 20 C and 144 at 6 C.
  // The photo sensor has no lux calibration, so dim light is only one-quarter of a lit minute.
  const band = lightBand(adc);
  if (band === 'dark') return 0;
  const lit = minutes * (band === 'bright' ? 1 : .25);
  const budgetHours = clamp(144 - (temp - 6) * (112 / 14), 32, 144);
  return lit / (budgetHours * 60);
}

export function handlingEvents(readings: Reading[]): HandlingEvent[] {
  const out: HandlingEvent[] = [];
  let last: HandlingEvent | null = null;
  let tiltStart: number | null = null;
  for (const r of readings) {
    const triggers = [r.shock_edge ? 'shock' : '', r.tap_edge ? 'tap' : ''].filter(Boolean);
    if (triggers.length) {
      if (last && r.ts - last.ts <= CONFIG.knockGroupMs) {
        for (const t of triggers) if (!last.triggers.includes(t)) last.triggers.push(t);
      } else {
        last = { ts: r.ts, kind: 'knock', triggers };
        out.push(last);
      }
    }
    if (r.tilt_state && tiltStart === null) tiltStart = r.ts;
    if (!r.tilt_state && tiltStart !== null) {
      const s = (r.ts - tiltStart) / 1000;
      if (s >= CONFIG.tiltMinS) out.push({ ts: tiltStart, kind: 'tilt', triggers: ['tilt'], duration_s: Math.round(s) });
      tiltStart = null;
    }
  }
  const tail = readings.at(-1);
  if (tiltStart !== null && tail && (tail.ts - tiltStart) / 1000 >= CONFIG.tiltMinS)
    out.push({ ts: tiltStart, kind: 'tilt', triggers: ['tilt'], duration_s: Math.round((tail.ts - tiltStart) / 1000) });
  return out.sort((a, b) => a.ts - b.ts);
}

export function segmentResult(p: Profile, seg: Segment, now: number): SegmentResult {
  const end = seg.ended_at ?? now;
  const base: SegmentResult = {
    segment_id: seg.id, kind: seg.kind, leg: seg.leg, started_at: seg.started_at, ended_at: seg.ended_at,
    consumed_low: 0, consumed_high: 0, measured_min: 0, unknown_min: 0, assumed_min: 0, chill_min: 0,
    temp: null, light_min: { dark: 0, dim: 0, bright: 0 }, rh_min_by_band: { low: 0, normal: 0, high: 0 },
    gradient_min: 0, sensor_penalty: 0, sensor_penalties: { humidity: 0, light: 0, handling: 0 }, events: [],
  };

  if (seg.kind === 'storage') {
    const min = Math.max(0, end - seg.started_at) / 60_000;
    const t = seg.assumed_temp_c ?? p.ref_temp_c;
    const c = min * ratePerMin(p, t);
    const chill = p.chill_below_c !== null && t < p.chill_below_c ? min : 0;
    return { ...base, consumed_low: c, consumed_high: c, assumed_min: min, chill_min: chill };
  }

  const rs = seg.readings.filter((r) => r.ts >= seg.started_at && r.ts <= end).sort((a, b) => a.ts - b.ts);
  const refRate = ratePerMin(p, p.ref_temp_c);
  let lastKnownT: number | null = null;
  const unknown = (ms: number) => {
    const min = ms / 60_000;
    base.unknown_min += min;
    base.consumed_low += min * refRate;
    base.consumed_high += min * Math.max(refRate, lastKnownT === null ? refRate : ratePerMin(p, lastKnownT));
  };

  // No readings at all: the whole segment is unknown, however short.
  if (!rs.length) { unknown(Math.max(0, end - seg.started_at)); return base; }
  // Lead-in before the first reading.
  if (rs[0].ts - seg.started_at > CONFIG.gapMs) unknown(rs[0].ts - seg.started_at);

  let tMin = Infinity, tMax = -Infinity, tSum = 0, tMinutes = 0;
  for (let i = 0; i < rs.length - 1; i++) {
    const a = rs[i], b = rs[i + 1];
    const dt = b.ts - a.ts;
    const ta = tempsOf(a), tb = tempsOf(b);
    if (ta !== null) lastKnownT = ta[1];
    if (dt > CONFIG.gapMs || ta === null) { unknown(dt); continue; }
    const cool = tb === null ? ta[0] : (ta[0] + tb[0]) / 2;
    const warm = tb === null ? ta[1] : (ta[1] + tb[1]) / 2;
    const t = (cool + warm) / 2;
    const min = dt / 60_000;
    base.measured_min += min;
    // The bottom probe and top probe form an honest temperature envelope. The warm side
    // determines the conservative forecast, so a warm pocket cannot be hidden by a cool probe.
    base.consumed_low += min * ratePerMin(p, cool - CONFIG.tempUncertaintyC);
    base.consumed_high += min * ratePerMin(p, warm + CONFIG.tempUncertaintyC);
    if (p.chill_below_c !== null && cool < p.chill_below_c) base.chill_min += min;
    if (ta[1] - ta[0] >= CONFIG.gradientFlagC) base.gradient_min += min;
    tMin = Math.min(tMin, t); tMax = Math.max(tMax, t); tSum += t * min; tMinutes += min;
    if (a.photo_adc !== null) {
      base.light_min[lightBand(a.photo_adc)] += min;
      if (crop(p) === 'potato') base.sensor_penalties.light += potatoLightPenalty(warm, a.photo_adc, min);
    }
    if (a.rh_pct !== null) {
      const band = rhBand(p, a.rh_pct);
      base.rh_min_by_band[band] += min;
      if (band !== 'normal') base.sensor_penalties.humidity += min * humidityPenaltyRate(p, band);
    }
  }
  const last = rs[rs.length - 1];
  if (tempsOf(last) !== null) lastKnownT = tempsOf(last)![1];
  if (end - last.ts > CONFIG.gapMs) unknown(end - last.ts);
  if (tMinutes > 0) base.temp = { min: tMin, max: tMax, mean: tSum / tMinutes };
  base.events = handlingEvents(rs);
  base.sensor_penalties.handling = handlingPenalty(p, base.events);
  base.sensor_penalty = Math.min(.25, base.sensor_penalties.humidity + base.sensor_penalties.light + base.sensor_penalties.handling);
  return base;
}

// Standard normal CDF (Abramowitz and Stegun 7.1.26, error < 1.5e-7).
export function normCdf(x: number): number {
  const s = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * (1 + s * y);
}

/** Share of items in a lot past their own shelf life, given the lot's consumed fraction. */
export const spoiledFraction = (consumed: number) => normCdf((consumed - 1) / CONFIG.spoilCv);

export function stateFor(p: Profile, daysLeftLow: number, chillMin: number, hasData: boolean): FreshState {
  if (!hasData) return 'unknown';
  if (chillMin >= CONFIG.chillFlagMin) return 'risk';
  const share = daysLeftLow / p.shelf_days;
  return share >= 0.5 ? 'fresh' : share >= 0.2 ? 'watch' : 'risk';
}

export function estimate(p: Profile, segments: Segment[], initialAgeDays: number, quantity: number, now = Date.now()): Estimate {
  const results = segments.map((s) => segmentResult(p, s, now));
  const age = Math.max(0, initialAgeDays) / p.shelf_days;
  const sum = (k: keyof SegmentResult) => results.reduce((a, r) => a + (r[k] as number), 0);
  const sensorPenalties = results.reduce((a, r) => ({
    humidity: a.humidity + r.sensor_penalties.humidity,
    light: a.light + r.sensor_penalties.light,
    handling: a.handling + r.sensor_penalties.handling,
  }), { humidity: 0, light: 0, handling: 0 });
  const sensorPenalty = Math.min(.25, sensorPenalties.humidity + sensorPenalties.light + sensorPenalties.handling);
  const cLow = age + sum('consumed_low');
  const cHigh = age + sum('consumed_high') + sensorPenalty;
  const daysLow = Math.max(0, p.shelf_days * (1 - cHigh));
  const daysHigh = Math.max(0, p.shelf_days * (1 - cLow));
  const chill = sum('chill_min');
  const hasData = results.some((r) => r.measured_min > 0 || r.assumed_min > 0);
  const fLow = spoiledFraction(cLow), fHigh = spoiledFraction(cHigh);

  const assumptions = [
    `Q10 ${p.q10} and ${p.shelf_days} days at ${p.ref_temp_c} °C from a ${p.source} profile (${p.confidence} confidence).`,
    `Shelf life varies about ±${CONFIG.spoilCv * 100}% item to item.`,
  ];
  if (initialAgeDays > 0) assumptions.push(`${initialAgeDays} days between harvest and pickup, counted at ideal storage.`);
  if (sum('assumed_min') > 0) assumptions.push('Storage time uses the temperature the factory entered, not a measurement.');
  if (sum('measured_min') > 0) assumptions.push(`Readings are taken as accurate to ±${CONFIG.tempUncertaintyC} °C, which sets the range.`);
  if (sum('unknown_min') > 0) assumptions.push('Gaps without readings are spread between ideal and last-known temperature.');
  if (sum('gradient_min') > 0) assumptions.push(`The probes differed by ${CONFIG.gradientFlagC} °C or more for ${Math.round(sum('gradient_min'))} minutes; the warm side sets the conservative forecast.`);
  if (sensorPenalty > 0) assumptions.push('Humidity, Folva light exposure, and handling events add a provisional, capped quality reserve. It needs crate-and-cultivar validation.');
  const dispatchBufferDays = crop(p) === 'tomato' ? 1 : 3;
  const dispatchBy = hasData ? now + Math.max(0, daysLow - dispatchBufferDays) * 864e5 : null;

  return {
    state: stateFor(p, daysLow, chill, hasData),
    days_left_low: daysLow, days_left_high: daysHigh,
    consumed_low: cLow, consumed_high: cHigh,
    spoiled_fraction_low: fLow, spoiled_fraction_high: fHigh,
    spoiled_qty_low: quantity * fLow, spoiled_qty_high: quantity * fHigh,
    measured_min: sum('measured_min'), unknown_min: sum('unknown_min'), assumed_min: sum('assumed_min'),
    chill_min: chill, events: results.reduce((a, r) => a + r.events.length, 0), gradient_min: sum('gradient_min'), sensor_penalty: sensorPenalty, sensor_penalties: sensorPenalties, dispatch_by_ts: dispatchBy,
    segments: results, assumptions,
    unsupported: [
      'The mechanical modules are binary switches, not accelerometers. Their small, capped quality reserve is a calibration assumption, not measured bruise severity.',
      'Light changes the forecast only for Potato (Folva) and is based on relative brightness, not calibrated lux or sunlight dose.',
    ],
  };
}
