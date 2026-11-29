// Per-sensor health for the lollipop, and the colour its RGB LED (HW-479) should show.
// Kept in memory: it describes the last packet each device sent, including packets that
// arrive before any trip exists (hardware bring-up), which are not stored as readings.
import type { Reading } from '../shared/types.ts';
import { lightBand } from '../shared/engine.ts';
import type { Db } from './db.ts';

export type Led = 'green' | 'amber' | 'red' | 'off';
type Status = 'ok' | 'missing' | 'waiting' | 'not_seen' | 'not_wired';

interface Seen {
  at: number; // server time of the last packet
  reading: Reading; // newest reading by device timestamp
  edges: { shock: number | null; tap: number | null; tilt: number | null; alarm: number | null };
  fields: string[] | null; // keys in the newest packet; null when rebuilt from the database
}

const seen = new Map<string, Seen>();
const MAX_DEVICES = 200;  // unauthenticated posts can invent ids; keep memory bounded
const STALE_MS = 60_000; // no packet for a minute on an open trip = fault
const AMBER_MS = 30_000; // a knock, tilt or probe alarm keeps the LED amber this long

export function notePackets(device: string, readings: Reading[], now: number, fields: string[] | null = null) {
  if (!readings.length) return;
  const prev = seen.get(device);
  const edges = prev?.edges ?? { shock: null, tap: null, tilt: null, alarm: null };
  let newest = prev?.reading ?? readings[0];
  for (const r of readings) {
    if (r.ts >= newest.ts) newest = r;
    if (r.shock_edge) edges.shock = Math.max(edges.shock ?? 0, r.ts);
    if (r.tap_edge) edges.tap = Math.max(edges.tap ?? 0, r.ts);
    if (r.tilt_state) edges.tilt = Math.max(edges.tilt ?? 0, r.ts);
    if (r.stem_alarm) edges.alarm = Math.max(edges.alarm ?? 0, r.ts);
  }
  seen.delete(device); // re-insert so Map order is least recently heard first
  seen.set(device, { at: now, reading: newest, edges, fields });
  if (seen.size > MAX_DEVICES) seen.delete(seen.keys().next().value!);
}

/** After a restart the in-memory view is empty; rebuild it from the newest stored reading. */
function lastSeen(db: Db, device: string): Seen | undefined {
  const mem = seen.get(device);
  if (mem) return mem;
  const r = db.prepare(`SELECT ts, stem_c, air_c, rh_pct, photo_adc, shock_edge, tap_edge, tilt_state, stem_alarm, source
    FROM readings WHERE device_id = ? ORDER BY ts DESC LIMIT 1`).get(device) as unknown as Reading | undefined;
  if (!r) return undefined;
  const last = (col: string) => (db.prepare(`SELECT MAX(ts) AS t FROM readings WHERE device_id = ? AND ${col} = 1`).get(device) as { t: number | null }).t;
  const s: Seen = { at: r.ts, reading: r, edges: { shock: last('shock_edge'), tap: last('tap_edge'), tilt: last('tilt_state'), alarm: last('stem_alarm') }, fields: null };
  seen.set(device, s);
  return s;
}

function openTrip(db: Db, device: string) {
  return db.prepare(`SELECT s.leg, s.started_at, l.code FROM segments s JOIN lots l ON l.id = s.lot_id
    WHERE s.device_id = ? AND s.kind = 'transit' AND s.ended_at IS NULL ORDER BY s.started_at, l.code`).all(device) as { leg: string; started_at: number; code: string }[];
}

/** LED rule from the hardware brief: green recording, amber event flagged, red sensor fault.
 *  Off when no trip is open. Green never means the food is safe. */
export function ledFor(db: Db, device: string, now: number): Led {
  if (!openTrip(db, device).length) return 'off';
  const s = lastSeen(db, device);
  if (!s || now - s.at > STALE_MS) return 'red';
  if (s.reading.stem_c === null && s.reading.air_c === null) return 'red';
  const recent = (t: number | null) => t !== null && now - t <= AMBER_MS;
  if (recent(s.edges.shock) || recent(s.edges.tap) || recent(s.edges.tilt) || s.reading.tilt_state || s.reading.stem_alarm) return 'amber';
  return 'green';
}

const val = (v: number | null): Status => (v === null ? 'missing' : 'ok');
/** Optional switch-type field: reporting, or never sent because the module is not wired. */
const optional = (s: Seen | undefined, field: string): Status =>
  !s ? 'not_seen' : s.fields && !s.fields.includes(field) ? 'not_wired' : 'ok';

export function deviceStatus(db: Db, device: string, now: number) {
  const s = lastSeen(db, device);
  const trips = openTrip(db, device);
  const trip = trips[0];
  const r = s?.reading ?? null;
  const edge = (t: number | null | undefined): Status => (!s ? 'not_seen' : t ? 'ok' : 'waiting');
  return {
    device_id: device,
    last_seen: s?.at ?? null,
    seconds_since_last_packet: s ? Math.round((now - s.at) / 1000) : null,
    recording: !!trip,
    lot_code: trip?.code ?? null,
    lot_codes: trips.map((t) => t.code),
    leg: trip?.leg ?? null,
    led: ledFor(db, device, now),
    sensors: {
      stem_probe: { module: 'HW-503 thermistor (analog out)', field: 'stem_c', status: r ? val(r.stem_c) : 'not_seen', value: r?.stem_c ?? null, unit: '°C' },
      stem_alarm: { module: 'HW-503 thermistor (digital out)', field: 'stem_alarm', status: optional(s, 'stem_alarm'), value: r ? (r.stem_alarm ? 1 : 0) : null, last_on: s?.edges.alarm ?? null },
      air_temperature: { module: 'HW-507 DHT11', field: 'air_c', status: r ? val(r.air_c) : 'not_seen', value: r?.air_c ?? null, unit: '°C' },
      humidity: { module: 'HW-507 DHT11', field: 'rh_pct', status: r ? val(r.rh_pct) : 'not_seen', value: r?.rh_pct ?? null, unit: '%' },
      light: { module: 'HW-486 photoresistor', field: 'photo_adc', status: !r ? 'not_seen' : s?.fields && !s.fields.includes('photo_adc') ? 'not_wired' : val(r.photo_adc), value: r?.photo_adc ?? null, band: r?.photo_adc != null ? lightBand(r.photo_adc) : null },
      shock: { module: 'HW-513 shock switch', field: 'shock_edge', status: edge(s?.edges.shock), last_edge: s?.edges.shock ?? null },
      tap: { module: 'HW-500 tap switch', field: 'tap_edge', status: edge(s?.edges.tap), last_edge: s?.edges.tap ?? null },
      tilt: { module: 'HW-505 mercury tilt switch', field: 'tilt_state', status: optional(s, 'tilt_state'), value: r ? (r.tilt_state ? 1 : 0) : null, last_tipped: s?.edges.tilt ?? null },
    },
  };
}

export function listDevices(db: Db, now: number) {
  const ids = new Set<string>([...seen.keys()]);
  for (const row of db.prepare('SELECT DISTINCT device_id FROM segments WHERE device_id IS NOT NULL').all() as { device_id: string }[]) ids.add(row.device_id);
  return [...ids].sort().map((id) => {
    const d = deviceStatus(db, id, now);
    return { device_id: id, recording: d.recording, lot_code: d.lot_code, led: d.led, last_seen: d.last_seen };
  });
}
