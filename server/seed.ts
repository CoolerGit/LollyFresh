// Demo history so every screen has something real to show before the hardware exists.
// All seeded readings are tagged source = 'sim' and never mixed with live telemetry.
import type { Reading } from '../shared/types.ts';
import { type Db, addCustody, insertReadings } from './db.ts';
import { resolveProfile } from './app.ts';

const MIN = 60_000;

// Deterministic pseudo-random so the demo looks the same every reset.
function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

function synth(start: number, minutes: number, temp: (m: number) => number, opts: { seed: number; knocks?: number[]; tilt?: [number, number]; rh?: number; light?: (m: number) => number; airOffset?: (m: number) => number }): Reading[] {
  const rand = rng(opts.seed);
  const out: Reading[] = [];
  for (let s = 0; s <= minutes * 60; s += 10) {
    const m = s / 60;
    const t = temp(m) + (rand() - 0.5) * 0.4;
    const knock = opts.knocks?.some((k) => Math.abs(k - m) < 1 / 12) ? 1 : 0;
    out.push({
      ts: start + s * 1000,
      stem_c: +t.toFixed(2),
      air_c: +(t + (opts.airOffset ? opts.airOffset(m) : 1.5) + (rand() - 0.5) * 0.6).toFixed(1),
      rh_pct: Math.round((opts.rh ?? 88) + (rand() - 0.5) * 6),
      photo_adc: Math.round(opts.light ? opts.light(m) : 180 + rand() * 120),
      shock_edge: knock, tap_edge: knock && rand() > 0.4 ? 1 : 0,
      tilt_state: opts.tilt && m >= opts.tilt[0] && m < opts.tilt[1] ? 1 : 0,
      source: 'sim',
    });
  }
  return out;
}

function lot(db: Db, code: string, produce: string, qty: number, origin: string, dest: string, age: number, status: string, created: number, parent: number | null = null) {
  const p = resolveProfile(db, produce)!;
  const r = db.prepare(`INSERT INTO lots (code, profile_id, produce_name, quantity, unit, origin, destination, parent_lot_id, initial_age_days, status, created_at)
    VALUES (?,?,?,?, 'kg', ?,?,?,?,?,?)`).run(code, p.id!, produce, qty, origin, dest, parent, age, status, created);
  return Number(r.lastInsertRowid);
}

function seg(db: Db, lotId: number, kind: 'transit' | 'storage', start: number, end: number | null, o: { leg?: string; device?: string; driver?: string; temp?: number } = {}) {
  const r = db.prepare(`INSERT INTO segments (lot_id, kind, leg, device_id, driver_name, assumed_temp_c, started_at, ended_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run(lotId, kind, o.leg ?? null, o.device ?? null, o.driver ?? null, o.temp ?? null, start, end);
  return Number(r.lastInsertRowid);
}

export function seedDemo(db: Db, now = Date.now()) {
  if ((db.prepare('SELECT COUNT(*) AS n FROM lots').get() as { n: number }).n > 0) return;

  // 1. Firm-ripe tomatoes on the road now, with a warm stop.
  {
    const start = now - 95 * MIN;
    const id = lot(db, 'LF-2481', 'Tomato (firm-ripe)', 120, 'Cameron Highlands farm', 'Johor packhouse', 1, 'in_transit', start);
    const s = seg(db, id, 'transit', start, null, { leg: 'farm_factory', device: 'LOLLY-07', driver: 'Ahmad R.' });
    insertReadings(db, s, 'LOLLY-07', synth(start, 95, (m) => (m > 40 && m < 58 ? 9 + (m - 40) * 0.3 : 3.5), { seed: 7, knocks: [22, 61], rh: 94 }));
  }
  // 2. Folva potatoes in a bright, warm van.
  {
    const start = now - 200 * MIN;
    const id = lot(db, 'LF-3315', 'Potato (Folva)', 40, 'Genting farm', 'Johor packhouse', 3, 'in_transit', start);
    const s = seg(db, id, 'transit', start, null, { leg: 'farm_factory', device: 'LOLLY-12', driver: 'Mei Ling T.' });
    insertReadings(db, s, 'LOLLY-12', synth(start, 200, (m) => Math.min(27, 6 + m * 0.25), { seed: 12, knocks: [15, 16, 90, 131], tilt: [70, 72], rh: 78, light: (m) => (m > 100 && m < 104 ? 2600 : 200), airOffset: (m) => (m > 110 && m < 150 ? 4.5 : 1.5) }));
  }
  // 3. Dry Red Creole onions arrived yesterday, now in storage.
  {
    const start = now - 26 * 60 * MIN;
    const id = lot(db, 'LF-1907', 'Onion (Red Creole, dry)', 80, 'Cameron Highlands farm', 'Johor packhouse', 1, 'in_storage', start);
    const s = seg(db, id, 'transit', start, start + 240 * MIN, { leg: 'farm_factory', device: 'LOLLY-03', driver: 'Ahmad R.' });
    insertReadings(db, s, 'LOLLY-03', synth(start, 240, (m) => 14 + Math.sin(m / 30) * 3, { seed: 3, knocks: [48, 49, 180], rh: 90 }));
    seg(db, id, 'storage', start + 260 * MIN, null, { temp: 12 });
  }
  // 4. Tomatoes: stored, split, one half delivered to a grocer.
  {
    const start = now - 4 * 24 * 60 * MIN;
    const parent = lot(db, 'LF-0662', 'Tomato (firm-ripe)', 300, 'Muar plantation', 'Johor packhouse', 2, 'split', start);
    const s1 = seg(db, parent, 'transit', start, start + 300 * MIN, { leg: 'farm_factory', device: 'LOLLY-05', driver: 'Ravi K.' });
    insertReadings(db, s1, 'LOLLY-05', synth(start, 300, (m) => 15 + Math.sin(m / 50) * 1.5, { seed: 5, knocks: [200], rh: 92 }));
    const splitAt = start + 2 * 24 * 60 * MIN;
    seg(db, parent, 'storage', start + 320 * MIN, splitAt, { temp: 14 });
    const a = lot(db, 'LF-0662A', 'Tomato (firm-ripe)', 150, 'Johor packhouse', 'Tampines grocer', 2, 'at_retail', splitAt, parent);
    const s2 = seg(db, a, 'transit', splitAt + 60 * MIN, splitAt + 270 * MIN, { leg: 'factory_retail', device: 'LOLLY-05', driver: 'Ravi K.' });
    insertReadings(db, s2, 'LOLLY-05', synth(splitAt + 60 * MIN, 210, (m) => (m < 30 ? 12.2 : 15), { seed: 9, rh: 90 }));
    const b = lot(db, 'LF-0662B', 'Tomato (firm-ripe)', 150, 'Johor packhouse', 'Jurong wholesaler', 2, 'in_storage', splitAt, parent);
    seg(db, b, 'storage', splitAt, null, { temp: 14 });
  }
  // 5. Red Creole onions delivered to retail after a clean run.
  {
    const start = now - 3 * 24 * 60 * MIN;
    const id = lot(db, 'LF-5120', 'Onion (Red Creole, dry)', 60, 'Perlis orchard', 'Bedok grocer', 3, 'at_retail', start);
    const s = seg(db, id, 'transit', start, start + 360 * MIN, { leg: 'farm_factory', device: 'LOLLY-09', driver: 'Siti N.' });
    insertReadings(db, s, 'LOLLY-09', synth(start, 360, () => 13.5, { seed: 2, rh: 90 }));
    seg(db, id, 'storage', start + 380 * MIN, start + 30 * 60 * MIN, { temp: 13 });
    const s2 = seg(db, id, 'transit', start + 30 * 60 * MIN, start + 33 * 60 * MIN, { leg: 'factory_retail', device: 'LOLLY-09', driver: 'Siti N.' });
    insertReadings(db, s2, 'LOLLY-09', synth(start + 30 * 60 * MIN, 180, () => 14, { seed: 4, knocks: [95], rh: 89 }));
  }

  // Custody trail derived from the seeded segments, so the demo lots read like real ones.
  const lots = db.prepare('SELECT * FROM lots ORDER BY created_at').all() as any[];
  for (const l of lots) {
    const segs = db.prepare('SELECT * FROM segments WHERE lot_id = ? ORDER BY started_at').all(l.id) as any[];
    if (l.parent_lot_id) {
      const parent = lots.find((x) => x.id === l.parent_lot_id);
      addCustody(db, l.id, l.created_at, 'created', { role: 'warehouse', name: 'Packhouse' }, `${l.quantity} ${l.unit} split from ${parent.code}, for ${l.destination}`);
    } else {
      const first = segs.find((x) => x.kind === 'transit');
      addCustody(db, l.id, l.created_at, 'created', { role: 'driver', name: first?.driver_name ?? '' }, `${l.quantity} ${l.unit} loaded at ${l.origin}, sensor ${first?.device_id ?? ''}`);
    }
    for (const sg of segs) {
      if (sg.kind === 'storage') addCustody(db, l.id, sg.started_at, 'stored', { role: 'warehouse', name: 'Packhouse' }, `Cold store at ${sg.assumed_temp_c} °C`);
      if (sg.kind === 'transit' && sg.leg === 'factory_retail') addCustody(db, l.id, sg.started_at, 'dispatched', { role: 'warehouse', name: 'Packhouse' }, `To ${l.destination}, driver ${sg.driver_name}, sensor ${sg.device_id}`);
      if (sg.kind === 'transit' && sg.ended_at) addCustody(db, l.id, sg.ended_at, sg.leg === 'factory_retail' ? 'received' : 'arrived',
        sg.leg === 'factory_retail' ? { role: 'retailer', name: l.destination } : { role: 'driver', name: sg.driver_name ?? '' }, `At ${sg.leg === 'factory_retail' ? l.destination : 'Johor packhouse'}`);
    }
    if (l.status === 'split') {
      const kids = lots.filter((x) => x.parent_lot_id === l.id);
      addCustody(db, l.id, kids[0].created_at, 'split', { role: 'warehouse', name: 'Packhouse' }, `Into ${kids.map((k) => k.code).join(', ')}`);
    }
  }

}
