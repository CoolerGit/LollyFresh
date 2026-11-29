import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Lot, Profile, Reading, Segment } from '../shared/types.ts';

export function openDb(file: string) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS profiles (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      ref_temp_c REAL NOT NULL, shelf_days REAL NOT NULL, q10 REAL NOT NULL,
      chill_below_c REAL, rh_min REAL, rh_max REAL,
      light_sensitive INTEGER NOT NULL DEFAULT 0, ethylene_sensitive INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL CHECK (source IN ('reference','ai','generic')),
      confidence TEXT NOT NULL CHECK (confidence IN ('high','medium','low')),
      note TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS lots (
      id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE,
      profile_id INTEGER NOT NULL REFERENCES profiles(id),
      produce_name TEXT NOT NULL, quantity REAL NOT NULL CHECK (quantity > 0), unit TEXT NOT NULL,
      origin TEXT NOT NULL, destination TEXT NOT NULL,
      parent_lot_id INTEGER REFERENCES lots(id),
      initial_age_days REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK (status IN ('in_transit','arrived','in_storage','split','at_retail')),
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS segments (
      id INTEGER PRIMARY KEY, lot_id INTEGER NOT NULL REFERENCES lots(id),
      kind TEXT NOT NULL CHECK (kind IN ('transit','storage')),
      leg TEXT CHECK (leg IN ('farm_factory','factory_retail')),
      device_id TEXT, driver_name TEXT, assumed_temp_c REAL,
      shared_sensor INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER NOT NULL, ended_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS seg_device_open ON segments(device_id) WHERE ended_at IS NULL;
    CREATE TABLE IF NOT EXISTS readings (
      id INTEGER PRIMARY KEY, segment_id INTEGER NOT NULL REFERENCES segments(id),
      device_id TEXT NOT NULL, ts INTEGER NOT NULL,
      stem_c REAL, air_c REAL, rh_pct REAL, photo_adc REAL,
      shock_edge INTEGER NOT NULL DEFAULT 0, tap_edge INTEGER NOT NULL DEFAULT 0, tilt_state INTEGER NOT NULL DEFAULT 0,
      stem_alarm INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'live' CHECK (source IN ('live','sim')),
      UNIQUE (segment_id, ts)
    );
    -- Append-only chain of custody: who did what to a lot, and when. Never updated or deleted.
    CREATE TABLE IF NOT EXISTS custody_events (
      id INTEGER PRIMARY KEY, lot_id INTEGER NOT NULL REFERENCES lots(id), at INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('created','arrived','stored','split','dispatched','received','problem')),
      actor_role TEXT NOT NULL CHECK (actor_role IN ('driver','warehouse','retailer')),
      actor_name TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS custody_lot ON custody_events(lot_id, at);
  `);
  db.exec('CREATE INDEX IF NOT EXISTS readings_device_ts ON readings(device_id, ts)');
  // Databases created before stem_alarm existed get the column added in place.
  const cols = db.prepare('PRAGMA table_info(readings)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'stem_alarm')) db.exec('ALTER TABLE readings ADD COLUMN stem_alarm INTEGER NOT NULL DEFAULT 0');
  const segmentCols = db.prepare('PRAGMA table_info(segments)').all() as { name: string }[];
  // A shared sensor is deliberately explicit: readings can then be fanned out to every
  // lot travelling beside that sensor without changing the normal one-lot workflow.
  if (!segmentCols.some((c) => c.name === 'shared_sensor')) db.exec('ALTER TABLE segments ADD COLUMN shared_sensor INTEGER NOT NULL DEFAULT 0');
  return db;
}

export type Db = DatabaseSync;

const rowToProfile = (r: any): Profile => ({
  id: r.id, name: r.name, ref_temp_c: r.ref_temp_c, shelf_days: r.shelf_days, q10: r.q10,
  chill_below_c: r.chill_below_c, rh_min: r.rh_min, rh_max: r.rh_max,
  light_sensitive: !!r.light_sensitive, ethylene_sensitive: !!r.ethylene_sensitive,
  source: r.source, confidence: r.confidence, note: r.note,
});

export function insertProfile(db: Db, p: Profile): Profile {
  const res = db.prepare(`INSERT INTO profiles (name, ref_temp_c, shelf_days, q10, chill_below_c, rh_min, rh_max,
    light_sensitive, ethylene_sensitive, source, confidence, note, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    p.name, p.ref_temp_c, p.shelf_days, p.q10, p.chill_below_c, p.rh_min, p.rh_max,
    p.light_sensitive ? 1 : 0, p.ethylene_sensitive ? 1 : 0, p.source, p.confidence, p.note, Date.now());
  return { ...p, id: Number(res.lastInsertRowid) };
}

export function updateProfile(db: Db, id: number, p: Profile) {
  db.prepare(`UPDATE profiles SET name=?, ref_temp_c=?, shelf_days=?, q10=?, chill_below_c=?, rh_min=?, rh_max=?,
    light_sensitive=?, ethylene_sensitive=?, source=?, confidence=?, note=?, updated_at=? WHERE id=?`).run(
    p.name, p.ref_temp_c, p.shelf_days, p.q10, p.chill_below_c, p.rh_min, p.rh_max,
    p.light_sensitive ? 1 : 0, p.ethylene_sensitive ? 1 : 0, p.source, p.confidence, p.note, Date.now(), id);
}

export const getProfile = (db: Db, id: number) => {
  const r = db.prepare('SELECT * FROM profiles WHERE id = ?').get(id);
  return r ? rowToProfile(r) : null;
};
export const listProfiles = (db: Db) => db.prepare('SELECT * FROM profiles ORDER BY name').all().map(rowToProfile);

export const getLotByCode = (db: Db, code: string) => (db.prepare('SELECT * FROM lots WHERE code = ?').get(code) as Lot | undefined) ?? null;
export const getLot = (db: Db, id: number) => (db.prepare('SELECT * FROM lots WHERE id = ?').get(id) as Lot | undefined) ?? null;

const readingCols = 'ts, stem_c, air_c, rh_pct, photo_adc, shock_edge, tap_edge, tilt_state, stem_alarm, source';

/** Segments of this lot plus every ancestor's segments up to the moment it was split off. */
export function lotHistory(db: Db, lot: Lot): Segment[] {
  const chain: { lot: Lot; until: number | null }[] = [{ lot, until: null }];
  let cur = lot;
  while (cur.parent_lot_id) {
    const parent = getLot(db, cur.parent_lot_id);
    if (!parent) break;
    chain.push({ lot: parent, until: cur.created_at });
    cur = parent;
  }
  const out: Segment[] = [];
  for (const { lot: l, until } of chain.reverse()) {
    const segs = db.prepare('SELECT * FROM segments WHERE lot_id = ? ORDER BY started_at').all(l.id) as any[];
    for (const s of segs) {
      if (until !== null && s.started_at >= until) continue;
      const ended = until !== null && (s.ended_at === null || s.ended_at > until) ? until : s.ended_at;
      const readings = db.prepare(`SELECT ${readingCols} FROM readings WHERE segment_id = ? ORDER BY ts`).all(s.id) as unknown as Reading[];
      out.push({ ...s, ended_at: ended, readings });
    }
  }
  return out;
}

export type Actor = { role: 'driver' | 'warehouse' | 'retailer'; name: string };

export function addCustody(db: Db, lotId: number, at: number, kind: string, actor: Actor, note = '') {
  db.prepare('INSERT INTO custody_events (lot_id, at, kind, actor_role, actor_name, note) VALUES (?,?,?,?,?,?)')
    .run(lotId, at, kind, actor.role, actor.name, note);
}

export const openSegment = (db: Db, lotId: number) =>
  (db.prepare('SELECT * FROM segments WHERE lot_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1').get(lotId) as any) ?? null;

export function insertReadings(db: Db, segmentId: number, deviceId: string, rs: Reading[]) {
  const stmt = db.prepare(`INSERT OR IGNORE INTO readings (segment_id, device_id, ${readingCols}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  // Readings timed from age_ms can come back a few hundred ms off when a batch is resent after a lost reply.
  // Sensors sample every 2 s (simulator) or 10 s, so anything within 1 s of an existing reading is that reading.
  const near = db.prepare('SELECT 1 FROM readings WHERE segment_id = ? AND ts BETWEEN ? AND ? LIMIT 1');
  let n = 0;
  db.exec('BEGIN');
  try {
    for (const r of rs) {
      if (r.approx_ts && near.get(segmentId, r.ts - 999, r.ts + 999)) continue;
      n += Number(stmt.run(segmentId, deviceId, r.ts, r.stem_c, r.air_c, r.rh_pct, r.photo_adc,
        r.shock_edge, r.tap_edge, r.tilt_state ?? 0, r.stem_alarm ?? 0, r.source ?? 'live').changes);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return n;
}
