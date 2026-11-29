// Deterministic shelf-life engine. Same inputs always give the same numbers.
// Model: each minute at temperature T spends 1/(shelf_days*1440) of shelf life,
// scaled by Q10^((T - T_ref)/10). Temperature comes from the stem probe (HW-503, near the produce).
// The head's DHT11 reads crate air beside the ESP32, which runs warm, so it is only a fallback for a
// missing stem reading and a diagnostic for crate gradients (FreshTrace brief: "diagnostic only").
import type { Estimate, HandlingEvent, Profile, Reading, Segment, SegmentResult, FreshState } from './types.ts';

// Calibration knobs. Demo settings from the teammate brief, not biological cutoffs.
export const CONFIG = {
  gapMs: 30_000, // gaps longer than this are unknown, not measured
  knockGroupMs: 250, // shock + tap edges this close are one event
  tiltMinS: 2, // tilt held this long counts
  chillFlagMin: 30, // chilling minutes before the lot is flagged at risk
  spoilCv: 0.2, // item-to-item spread of shelf life (coefficient of variation)
  light: { dimAdc: 600, brightAdc: 2000 }, // HW-486 raw 12-bit bands; firmware flips direction (LIGHT_INVERTED)
  tempClamp: [-5, 45] as [number, number],
  rhTolerancePct: 5, // DHT11 accuracy: only flag humidity clearly outside the ideal range
  tempUncertaintyC: 1, // HW-503 thermistor after a one-point offset check; widens the range honestly
  airUncertaintyC: 2, // DHT11 datasheet accuracy, used when the stem probe is missing
  gradientFlagC: 3, // head air vs stem difference worth flagging (diagnostic, never a decay input)
  gradientMinMin: 2, // ...only when it holds this many minutes
  dispatchBufferShare: 0.1, // dispatch-by keeps 10% of shelf life in hand, clamped to 0.5 to 3 days
  signalCap: .25, // non-temperature signals reserve at most one quarter of the configured window per leg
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
  return adc >= CONFIG.light.brightAdc ? 'bright' : adc >= CONFIG.light.dimAdc ? 'dim' : 'dark';
}

export function rhBand(p: Profile, rh: number): 'low' | 'normal' | 'high' {
  if (p.rh_min !== null && rh < p.rh_min - CONFIG.rhTolerancePct) return 'low';
  if (p.rh_max !== null && rh > p.rh_max + CONFIG.rhTolerancePct) return 'high';
  return 'normal';
}

/** Temperature near the produce and the uncertainty that goes with it. */
const tempOf = (r: Reading): { t: number; u: number } | null =>
  r.stem_c !== null ? { t: r.stem_c, u: CONFIG.tempUncertaintyC }
    : r.air_c !== null ? { t: r.air_c, u: CONFIG.airUncertaintyC } : null;

/** Folva study (Larsen and Molteberg 2022): unacceptable greening after about 32 lit hours at 20 °C
 *  and 144 at 6 °C. Between those two points the budget is interpolated, and that is labelled. */
export function folvaBudgetHours(tempC: number): number {
  return clamp(144 - (tempC - 6) * (112 / 14), 32, 144);
}

/** Folva potatoes only. Dim light is reported but not counted toward greening: the brief gives
 *  no validated dim-to-bright factor. */
export const isFolva = (p: Profile) => /potato/i.test(p.name) && /folva/i.test(p.name);
const crop = (p: Profile) => /potato/i.test(p.name) ? 'potato' : /onion/i.test(p.name) ? 'onion' : 'tomato';

/** Kit-calibration defaults, expressed as fractions of the crop's configured life.
 * These are visible risk adjustments, not food-safety facts; tune them with crate trials. */
function humidityCost(p: Profile, band: 'low' | 'high', minutes: number) {
  const perDay = crop(p) === 'onion' ? (band === 'high' ? .010 : .006) : crop(p) === 'tomato' ? .005 : .003;
  return perDay * minutes / 1440;
}
function lightCost(p: Profile, band: 'dark' | 'dim' | 'bright', temp: number, minutes: number) {
  if (band === 'dark') return 0;
  const lit = minutes * (band === 'bright' ? 1 : .2); // raw photoresistor: dim is deliberately discounted
  if (isFolva(p)) return lit / (folvaBudgetHours(temp) * 60);
  return (crop(p) === 'onion' ? .0004 : .0005) * lit / 60;
}
function handlingCost(p: Profile, e: HandlingEvent) {
  const c = crop(p), knock = c === 'tomato' ? .001 : c === 'potato' ? .0007 : .0005;
  return e.kind === 'knock' ? knock : knock * 2;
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
    gradient_min: 0, greening_used: isFolva(p) ? 0 : null,
    signal_used: { humidity: 0, light: 0, handling: 0, gradient: 0 }, events: [],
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
  let gradientRun = 0, gradientCostRun = 0;
  // Minutes are summed from floats, so an exact 2-minute run can come out a hair under 2.
  const closeGradientRun = () => {
    if (gradientRun >= CONFIG.gradientMinMin - 1e-6) {
      base.gradient_min += gradientRun;
      base.signal_used.gradient += gradientCostRun;
    }
    gradientRun = 0; gradientCostRun = 0;
  };
  for (let i = 0; i < rs.length - 1; i++) {
    const a = rs[i], b = rs[i + 1];
    const dt = b.ts - a.ts;
    const ta = tempOf(a), tb = tempOf(b);
    if (ta !== null) lastKnownT = ta.t;
    if (dt > CONFIG.gapMs || ta === null) { closeGradientRun(); unknown(dt); continue; }
    const t = tb === null ? ta.t : (ta.t + tb.t) / 2;
    const u = Math.max(ta.u, tb?.u ?? 0);
    const min = dt / 60_000;
    base.measured_min += min;
    base.consumed_low += min * ratePerMin(p, t - u);
    base.consumed_high += min * ratePerMin(p, t + u);
    if (p.chill_below_c !== null && t < p.chill_below_c) base.chill_min += min;
    tMin = Math.min(tMin, t); tMax = Math.max(tMax, t); tSum += t * min; tMinutes += min;
    if (a.stem_c !== null && a.air_c !== null && Math.abs(a.air_c - a.stem_c) >= CONFIG.gradientFlagC) {
      gradientRun += min;
      // DHT11 sits near the warm ESP: this is a small airflow-risk reserve, never a produce-temperature replacement.
      gradientCostRun += (Math.abs(a.air_c - a.stem_c) - CONFIG.gradientFlagC) * min * .00005;
    }
    else closeGradientRun();
    if (a.photo_adc !== null) {
      const band = lightBand(a.photo_adc);
      base.light_min[band] += min;
      if (base.greening_used !== null && band === 'bright') base.greening_used += min / (folvaBudgetHours(t) * 60);
      base.signal_used.light += lightCost(p, band, t, min);
    }
    if (a.rh_pct !== null) {
      const band = rhBand(p, a.rh_pct);
      base.rh_min_by_band[band] += min;
      if (band !== 'normal') base.signal_used.humidity += humidityCost(p, band, min);
    }
  }
  closeGradientRun();
  const last = rs[rs.length - 1];
  const lastT = tempOf(last);
  if (lastT !== null) lastKnownT = lastT.t;
  if (end - last.ts > CONFIG.gapMs) unknown(end - last.ts);
  if (tMinutes > 0) base.temp = { min: tMin, max: tMax, mean: tSum / tMinutes };
  base.events = handlingEvents(rs);
  base.signal_used.handling = base.events.reduce((n, e) => n + handlingCost(p, e), 0);
  const signals = base.signal_used;
  const totalSignals = signals.humidity + signals.light + signals.handling + signals.gradient;
  if (totalSignals > CONFIG.signalCap) {
    const scale = CONFIG.signalCap / totalSignals;
    for (const k of Object.keys(signals) as (keyof typeof signals)[]) signals[k] *= scale;
  }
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

function stateFor(p: Profile, daysLeftLow: number, chillMin: number, hasData: boolean): FreshState {
  if (!hasData) return 'unknown';
  if (chillMin >= CONFIG.chillFlagMin) return 'risk';
  const share = daysLeftLow / p.shelf_days;
  return share >= 0.5 ? 'fresh' : share >= 0.2 ? 'watch' : 'risk';
}

export function estimate(p: Profile, segments: Segment[], initialAgeDays: number, quantity: number, now = Date.now()): Estimate {
  const results = segments.map((s) => segmentResult(p, s, now));
  const age = Math.max(0, initialAgeDays) / p.shelf_days;
  const sum = (k: keyof SegmentResult) => results.reduce((a, r) => a + (r[k] as number), 0);
  const signalUsed = results.reduce((a, r) => ({
    humidity: a.humidity + r.signal_used.humidity, light: a.light + r.signal_used.light,
    handling: a.handling + r.signal_used.handling, gradient: a.gradient + r.signal_used.gradient,
  }), { humidity: 0, light: 0, handling: 0, gradient: 0 });
  const cLow = age + sum('consumed_low');
  const cHigh = age + sum('consumed_high') + Math.min(CONFIG.signalCap, signalUsed.humidity + signalUsed.light + signalUsed.handling + signalUsed.gradient);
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
  if (sum('measured_min') > 0) assumptions.push(`Readings are taken as accurate to ±${CONFIG.tempUncertaintyC} °C (stem probe), or ±${CONFIG.airUncertaintyC} °C where only the air probe reported. That sets the range.`);
  if (sum('unknown_min') > 0) assumptions.push('Gaps without readings are spread between ideal and last-known temperature.');
  if (sum('gradient_min') > 0) assumptions.push(`Crate air and the stem probe differed by ${CONFIG.gradientFlagC} °C or more for ${Math.round(sum('gradient_min'))} minutes. Check airflow; the estimate still uses the stem probe.`);
  const greening = results.some((r) => r.greening_used !== null) ? results.reduce((a, r) => a + (r.greening_used ?? 0), 0) : null;
  if (greening !== null && greening > 0) assumptions.push("Folva greening counts bright minutes only, against a budget interpolated between the study's 6 °C and 20 °C results.");
  if (signalUsed.humidity + signalUsed.light + signalUsed.handling + signalUsed.gradient > 0)
    assumptions.push('Humidity, light, handling and sustained crate gradients add visible, capped kit-calibration risk adjustments to the conservative forecast.');
  const bufferDays = clamp(p.shelf_days * CONFIG.dispatchBufferShare, 0.5, 3);
  const dispatchBy = hasData ? now + Math.max(0, daysLow - bufferDays) * 864e5 : null;

  return {
    state: stateFor(p, daysLow, chill, hasData),
    days_left_low: daysLow, days_left_high: daysHigh,
    consumed_low: cLow, consumed_high: cHigh,
    spoiled_fraction_low: fLow, spoiled_fraction_high: fHigh,
    spoiled_qty_low: quantity * fLow, spoiled_qty_high: quantity * fHigh,
    measured_min: sum('measured_min'), unknown_min: sum('unknown_min'), assumed_min: sum('assumed_min'),
    chill_min: chill, events: results.reduce((a, r) => a + r.events.length, 0), gradient_min: sum('gradient_min'),
    greening_used: greening, signal_used: signalUsed, dispatch_by_ts: dispatchBy,
    segments: results, assumptions,
    unsupported: [
      'Switch events and raw brightness are not calibrated force or lux measurements. Their visible quality adjustments must be tuned with real crate trials.',
    ],
  };
}
