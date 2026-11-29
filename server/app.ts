import type { IncomingMessage, ServerResponse } from 'node:http';
import { estimate } from '../shared/engine.ts';
import { REFERENCE_PROFILES, genericProfile, sameProduce } from '../shared/profiles.ts';
import type { JourneySnapshot, Leg, LocationType, Lot, Profile, Reading, Segment } from '../shared/types.ts';
import {
  type Actor, type Db, addCustody, getLocation, getLot, getLotByCode, getProfile, insertProfile, insertReadings, latestJourneySnapshot, listLocations, listProfiles, lotHistory, openSegment, saveJourneySnapshot, updateProfile,
} from './db.ts';
import { aiProfile, aiSummary, llmConfigured, validateProfile } from './llm.ts';
import { deviceStatus, ledFor, listDevices, notePackets } from './devices.ts';

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const bad = (msg: string) => new HttpError(400, msg);
/** URL path parameter, decoded. A malformed escape is the caller's mistake, so it is a 400. */
const param = (v: string) => { try { return decodeURIComponent(v); } catch { throw bad('The address contains an invalid % escape.'); } };

// ---------- input validation (trust boundary) ----------
const str = (v: unknown, field: string, max = 80, required = true): string => {
  if (v == null || v === '') { if (required) throw bad(`${field} is required.`); return ''; }
  if (typeof v !== 'string') throw bad(`${field} must be text.`);
  const s = v.trim();
  if (required && !s) throw bad(`${field} is required.`);
  if (s.length > max) throw bad(`${field} must be ${max} characters or fewer.`);
  return s;
};
const numIn = (v: unknown, field: string, lo: number, hi: number, required = true): number | null => {
  if (v == null || v === '') { if (required) throw bad(`${field} is required.`); return null; }
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < lo || n > hi) throw bad(`${field} must be a number from ${lo} to ${hi}.`);
  return n;
};
const optReading = (v: unknown, lo: number, hi: number) => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null; // out-of-range sensor values become unknown
};
const bit = (v: unknown) => (v === 1 || v === true || v === '1' ? 1 : 0);
const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

/** `fallbackTs` is used when the device sent no usable clock; callers keep it distinct per reading. */
export function parseReading(raw: any, now: number, fallbackTs = now): Reading {
  const ts = Number(raw?.ts);
  // age_ms: how long ago a clock-less device (the ESP32) took the sample, so a buffered
  // backlog uploaded after a hotspot drop keeps its real timing.
  const age = Number(raw?.age_ms);
  const time = Number.isFinite(ts) && ts > now - 7 * 864e5 && ts < now + 5 * 60e3 ? Math.round(ts)
    : Number.isFinite(age) && age >= 0 && age < 7 * 864e5 ? Math.round(now - age)
      : fallbackTs;
  const approx = !(Number.isFinite(ts) && time === Math.round(ts)) && Number.isFinite(age) && age >= 0;
  return {
    ts: time,
    ...(approx ? { approx_ts: true } : {}),
    stem_c: optReading(raw?.stem_c, -30, 70), air_c: optReading(raw?.air_c, -30, 70),
    rh_pct: optReading(raw?.rh_pct, 0, 100), photo_adc: optReading(raw?.photo_adc, 0, 4095),
    shock_edge: bit(raw?.shock_edge), tap_edge: bit(raw?.tap_edge), tilt_state: bit(raw?.tilt_state), stem_alarm: bit(raw?.stem_alarm),
    source: raw?.source === 'sim' ? 'sim' : 'live',
  };
}

/** Who is acting. Demo only: there is no sign-in, so this is what the person says, not proof. */
function actorOf(body: any, fallback: Actor['role']): Actor {
  const role = ['driver', 'warehouse', 'retailer'].includes(body?.actor_role) ? body.actor_role : fallback;
  return { role, name: str(body?.actor_name, 'Name', 60, false) };
}

/** Custody events for a lot and its ancestors, ancestors cut off where this lot was split off. */
function custodyOf(db: Db, lot: Lot) {
  const rows: { at: number; kind: string; actor_role: string; actor_name: string; note: string; lot_code: string }[] = [];
  let cur: Lot | null = lot, until = Infinity;
  while (cur) {
    const own = db.prepare(`SELECT at, kind, actor_role, actor_name, note FROM custody_events WHERE lot_id = ? AND at <= ? ORDER BY at, id`)
      .all(cur.id, Number.isFinite(until) ? until : Number.MAX_SAFE_INTEGER) as any[];
    rows.unshift(...own.map((r) => ({ ...r, lot_code: cur!.code })));
    until = cur.created_at;
    cur = cur.parent_lot_id ? getLot(db, cur.parent_lot_id) : null;
  }
  return rows;
}

// ---------- domain ----------
export function resolveProfile(db: Db, name: string): Profile | null {
  return listProfiles(db).find((p) => sameProduce(p.name, name)) ?? null;
}

async function findOrCreateProfile(db: Db, name: string): Promise<Profile> {
  const found = resolveProfile(db, name);
  if (found) return found;
  // Any produce: the three study-backed crops are reference profiles; everything else comes from
  // the LLM (validated and clamped), or a cautious generic profile when no provider is configured.
  const ai = await aiProfile(name);
  // Another request may have created it while the LLM was answering.
  return resolveProfile(db, name) ?? insertProfile(db, ai ?? genericProfile(name));
}

function newCode(db: Db): string {
  for (;;) {
    const code = `LF-${Math.floor(1000 + Math.random() * 9000)}`;
    if (!getLotByCode(db, code)) return code;
  }
}

/** Resolve a named master-data location and return its canonical spelling.  The UI gets these
 * values from GET /api/locations, so route fields are dropdowns rather than arbitrary strings. */
const locationLabel: Record<LocationType, string> = { farm: 'farm', factory: 'warehouse', retailer: 'retailer' };
function routeLocation(db: Db, raw: unknown, type: LocationType, field: string) {
  const name = str(raw, field);
  const location = getLocation(db, name, type);
  if (!location) throw bad(`${field} must be a ${locationLabel[type]} from the location list.`);
  return location.name;
}

function singleLocation(db: Db, type: LocationType) {
  const location = listLocations(db, type)[0];
  if (!location) throw new HttpError(500, `No ${type} location is configured.`);
  return location.name;
}

const deviceBusy = (db: Db, deviceId: string) =>
  db.prepare(`SELECT l.code FROM segments s JOIN lots l ON l.id = s.lot_id WHERE s.device_id = ? AND s.ended_at IS NULL AND s.kind = 'transit'`).get(deviceId) as { code: string } | undefined;

function startTransit(db: Db, lotId: number, leg: Leg, deviceId: string, driver: string, at: number, shared = false, simulated = false) {
  const busy = deviceBusy(db, deviceId);
  if (busy && !shared) throw new HttpError(409, `Crate sensor ${deviceId} is already recording lot ${busy.code}. End that trip first, or create a shared-sensor shipment.`);
  db.prepare(`INSERT INTO segments (lot_id, kind, leg, device_id, driver_name, shared_sensor, simulated, started_at) VALUES (?, 'transit', ?, ?, ?, ?, ?, ?)`)
    .run(lotId, leg, deviceId, driver, shared ? 1 : 0, simulated ? 1 : 0, at);
}

const endOpen = (db: Db, lotId: number, at: number) =>
  db.prepare('UPDATE segments SET ended_at = ? WHERE lot_id = ? AND ended_at IS NULL').run(at, lotId);
const setStatus = (db: Db, lotId: number, status: Lot['status']) => db.prepare('UPDATE lots SET status = ? WHERE id = ?').run(status, lotId);

function downsample<T>(xs: T[], max: number): T[] {
  if (xs.length <= max) return xs;
  const step = xs.length / max;
  return Array.from({ length: max }, (_, i) => xs[Math.floor(i * step)]);
}

function lotView(db: Db, lot: Lot, now: number, withSeries: boolean) {
  const profile = getProfile(db, lot.profile_id)!;
  const segments = lotHistory(db, lot);
  const est = estimate(profile, segments, lot.initial_age_days, lot.quantity, now);
  const open = segments.find((s) => s.ended_at === null && s.kind === 'transit' && s.lot_id === lot.id);
  const lastReading = open?.readings.at(-1) ?? null;
  const recentEvents = est.segments.flatMap((s) => s.events).slice(-5);
  const sharedWith = open?.device_id
    ? db.prepare(`SELECT l.code FROM segments s JOIN lots l ON l.id = s.lot_id WHERE s.device_id = ? AND s.kind = 'transit' AND s.ended_at IS NULL AND s.id <> ? ORDER BY l.code`).all(open.device_id, open.id).map((x: any) => x.code as string)
    : [];
  const base = { lot, profile, estimate: est, open_segment: open ? { ...open, readings: undefined } : null, shared_with: sharedWith, last_reading: lastReading, recent_events: recentEvents, latest_snapshot: latestJourneySnapshot(db, lot.id) };
  if (!withSeries) return { ...base, estimate: { ...est, segments: undefined } };
  const parent = lot.parent_lot_id ? getLot(db, lot.parent_lot_id) : null;
  const children = db.prepare('SELECT code, quantity, unit, destination, status FROM lots WHERE parent_lot_id = ?').all(lot.id);
  const segs = segments.map((s: Segment) => ({ ...s, readings: downsample(s.readings, 400) }));
  return { ...base, segments: segs, parent: parent ? { code: parent.code } : null, children, recent_readings: open?.readings.slice(-20) ?? [], custody: custodyOf(db, lot) };
}

/** Capture the exact hand-off result before a later profile edit or a delayed upload can alter
 * the live calculation.  The live estimate remains useful, but receivers can always see what
 * the driver recorded at arrival. */
function snapshotJourney(db: Db, lotId: number, segmentId: number, recordedAt: number) {
  const lot = getLot(db, lotId)!;
  const profile = getProfile(db, lot.profile_id)!;
  const segments = lotHistory(db, lot);
  const est = estimate(profile, segments, lot.initial_age_days, lot.quantity, recordedAt);
  const ended = segments.find((s) => s.id === segmentId);
  const last = ended?.readings.at(-1) ?? null;
  const snapshot: JourneySnapshot = {
    segment_id: segmentId,
    lot_id: lotId,
    recorded_at: recordedAt,
    state: est.state,
    days_left_low: est.state === 'unknown' ? null : est.days_left_low,
    days_left_high: est.state === 'unknown' ? null : est.days_left_high,
    dispatch_by_ts: est.dispatch_by_ts,
    stem_c: last?.stem_c ?? null,
    air_c: last?.air_c ?? null,
    rh_pct: last?.rh_pct ?? null,
    photo_adc: last?.photo_adc ?? null,
    events: est.events,
    source: ended?.simulated || last?.source === 'sim' ? 'simulated' : 'sensor',
  };
  saveJourneySnapshot(db, snapshot);
}

const summaryCache = new Map<string, { text: string; ai: boolean }>();

// ---------- HTTP ----------
async function body(req: IncomingMessage): Promise<any> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 1_000_000) throw new HttpError(413, 'Request body is over 1 MB.');
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw bad('Body must be valid JSON.'); }
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

type Handler = (ctx: { db: Db; req: IncomingMessage; params: string[]; body: any; now: number }) => unknown | Promise<unknown>;
const routes: [string, RegExp, Handler][] = [];
const route = (method: string, pattern: string, h: Handler) =>
  routes.push([method, new RegExp(`^${pattern.replace(/:\w+/g, '([^/]+)')}$`), h]);

route('GET', '/api/health', () => ({ ok: true, llm: llmConfigured() }));

route('GET', '/api/profiles', ({ db }) => listProfiles(db));
route('GET', '/api/locations', ({ db }) => listLocations(db));

route('POST', '/api/profiles/resolve', async ({ db, body }) => {
  const name = str(body.name, 'Produce');
  const existing = resolveProfile(db, name);
  if (existing) return existing;
  if (body.create !== true) return null; // preview only: do not call the LLM on every keystroke
  return findOrCreateProfile(db, name);
});

route('PUT', '/api/profiles/:id', ({ db, params, body }) => {
  const id = Number(params[0]);
  const current = getProfile(db, id);
  if (!current) throw new HttpError(404, 'Profile not found.');
  const v = validateProfile(str(body.name, 'Name'), body);
  if (!v) throw bad('Reference temperature, shelf life and Q10 are required numbers.');
  const next = { ...v, source: current.source, confidence: v.confidence, note: str(body.note, 'Note', 240, false) };
  updateProfile(db, id, next);
  return getProfile(db, id);
});

route('POST', '/api/profiles/:id/refresh', async ({ db, params }) => {
  const current = getProfile(db, Number(params[0]));
  if (!current) throw new HttpError(404, 'Profile not found.');
  const ai = await aiProfile(current.name);
  if (!ai) throw new HttpError(503, 'The AI provider is not connected. Set LLM_BASE_URL, LLM_API_KEY and LLM_MODEL, then try again.');
  updateProfile(db, current.id!, { ...ai, name: current.name });
  return getProfile(db, current.id!);
});

route('GET', '/api/lots', ({ db, now }) => {
  const lots = db.prepare('SELECT * FROM lots ORDER BY created_at DESC').all() as unknown as Lot[];
  return lots.map((l) => lotView(db, l, now, false));
});

route('POST', '/api/lots', async ({ db, body, now }) => {
  const produce = str(body.produce, 'Produce');
  const quantity = numIn(body.quantity, 'Quantity', 0.01, 1_000_000)!;
  const unit = ['kg', 'crates', 'units'].includes(body.unit) ? body.unit : 'kg';
  // A new mission always begins on the farm and arrives at the warehouse. The second leg is
  // created later by the driver from the warehouse pickup queue.
  const origin = routeLocation(db, body.origin, 'farm', 'Origin');
  const destination = routeLocation(db, body.destination, 'factory', 'Destination');
  const driver = str(body.driver, 'Driver', 60);
  const simulated = truthy(body.simulated);
  const age = numIn(body.initial_age_days, 'Days since harvest', 0, 365, false) ?? 0;
  // The profile lookup may wait on the LLM, so it happens first. Everything after it is synchronous,
  // so no other request can slip between the busy check and the insert.
  const profile = await findOrCreateProfile(db, produce);
  const code = newCode(db);
  const device = str(body.device_id, 'Crate sensor ID', 40, !simulated) || `SIM-${code}`;
  db.exec('BEGIN');
  try {
    const res = db.prepare(`INSERT INTO lots (code, profile_id, produce_name, quantity, unit, origin, destination, initial_age_days, status, created_at)
      VALUES (?,?,?,?,?,?,?,?, 'in_transit', ?)`).run(code, profile.id!, produce, quantity, unit, origin, destination, age, now);
    startTransit(db, Number(res.lastInsertRowid), 'farm_factory', device, driver, now, false, simulated); // throws 409 if the sensor is busy
    addCustody(db, Number(res.lastInsertRowid), now, 'created', { role: 'driver', name: driver }, `${quantity} ${unit} loaded at ${origin}, ${simulated ? 'simulated tracker' : `sensor ${device}`}`);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return lotView(db, getLotByCode(db, code)!, now, true);
});

const lotOr404 = (db: Db, code: string) => {
  const c = param(code);
  const lot = getLotByCode(db, c.toUpperCase());
  if (!lot) throw new HttpError(404, `No lot with code ${c}. Check the code on the crate label.`);
  return lot;
};

route('GET', '/api/lots/:code', ({ db, params, now }) => lotView(db, lotOr404(db, params[0]), now, true));

route('POST', '/api/lots/:code/end-trip', ({ db, params, body, now }) => {
  const lot = lotOr404(db, params[0]);
  const seg = openSegment(db, lot.id);
  if (!seg || seg.kind !== 'transit') throw new HttpError(409, `${lot.code} is not on a trip.`);
  // Shared shipments are one physical journey. Ending it from any of its lot pages closes
  // every co-located lot at the same timestamp, so their histories stay aligned.
  const companions = seg.device_id
    ? db.prepare(`SELECT id, lot_id FROM segments WHERE device_id = ? AND kind = 'transit' AND started_at = ? AND ended_at IS NULL`).all(seg.device_id, seg.started_at) as { id: number; lot_id: number }[]
    : [{ id: seg.id, lot_id: lot.id }];
  db.exec('BEGIN');
  try {
    const retail = seg.leg === 'factory_retail';
    const actor = actorOf(body, 'driver');
    for (const companionSegment of companions) {
      const companion = getLot(db, companionSegment.lot_id)!;
      endOpen(db, companion.id, now);
      setStatus(db, companion.id, retail ? 'at_retail' : 'arrived');
      // Shared-sensor lots can have different recipients. Their common transport ends together,
      // but the custody record must retain each lot's own destination.
      addCustody(db, companion.id, now, retail ? 'received' : 'arrived', actor, `At ${companion.destination}`);
      snapshotJourney(db, companion.id, companionSegment.id, now);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return lotView(db, getLot(db, lot.id)!, now, true);
});

route('POST', '/api/lots/:code/store', ({ db, params, body, now }) => {
  const lot = lotOr404(db, params[0]);
  if (lot.status !== 'arrived') throw new HttpError(409, `${lot.code} must arrive at the warehouse before it can be stored.`);
  const t = numIn(body.assumed_temp_c, 'Storage temperature', -5, 40)!;
  db.prepare(`INSERT INTO segments (lot_id, kind, assumed_temp_c, started_at) VALUES (?, 'storage', ?, ?)`).run(lot.id, t, now);
  setStatus(db, lot.id, 'in_storage');
  addCustody(db, lot.id, now, 'stored', actorOf(body, 'warehouse'), `Cold store at ${t} °C`);
  return lotView(db, getLot(db, lot.id)!, now, true);
});

route('POST', '/api/lots/:code/split', ({ db, params, body, now }) => {
  const lot = lotOr404(db, params[0]);
  if (!['arrived', 'in_storage'].includes(lot.status)) throw new HttpError(409, `${lot.code} can only be split at the warehouse.`);
  const parts = Array.isArray(body.parts) ? body.parts : [];
  if (parts.length < 2 || parts.length > 10) throw bad('Split into 2 to 10 parts.');
  const parsed = parts.map((p: any, i: number) => ({
    quantity: numIn(p.quantity, `Part ${i + 1} quantity`, 0.01, lot.quantity)!,
    destination: routeLocation(db, p.destination, 'retailer', `Part ${i + 1} destination`),
  }));
  const total = parsed.reduce((a: number, p: any) => a + p.quantity, 0);
  if (Math.abs(total - lot.quantity) > 1e-6)
    throw bad(`Parts add up to ${total} ${lot.unit} but the lot has ${lot.quantity}. Make them add up exactly; put any remainder in its own part.`);
  const open = openSegment(db, lot.id);
  db.exec('BEGIN');
  try {
    endOpen(db, lot.id, now);
    setStatus(db, lot.id, 'split');
    const codes = parsed.map((p: any) => {
      const code = newCode(db);
      const r = db.prepare(`INSERT INTO lots (code, profile_id, produce_name, quantity, unit, origin, destination, parent_lot_id, initial_age_days, status, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(code, lot.profile_id, lot.produce_name, p.quantity, lot.unit, lot.destination, p.destination, lot.id,
        lot.initial_age_days, open?.kind === 'storage' ? 'in_storage' : 'arrived', now);
      if (open?.kind === 'storage')
        db.prepare(`INSERT INTO segments (lot_id, kind, assumed_temp_c, started_at) VALUES (?, 'storage', ?, ?)`).run(Number(r.lastInsertRowid), open.assumed_temp_c, now);
      addCustody(db, Number(r.lastInsertRowid), now, 'created', actorOf(body, 'warehouse'), `${p.quantity} ${lot.unit} split from ${lot.code}, for ${p.destination}`);
      return code;
    });
    addCustody(db, lot.id, now, 'split', actorOf(body, 'warehouse'), `Into ${codes.join(', ')}`);
    db.exec('COMMIT');
    return { codes };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
});

route('POST', '/api/lots/:code/leg2', ({ db, params, body, now }) => {
  const lot = lotOr404(db, params[0]);
  if (lot.status !== 'in_storage') throw new HttpError(409, `${lot.code} must be received into warehouse storage before a driver can start the retail leg.`);
  const driver = str(body.driver, 'Driver', 60);
  const dest = routeLocation(db, body.destination, 'retailer', 'To');
  const simulated = truthy(body.simulated);
  const device = str(body.device_id, 'Crate sensor ID', 40, !simulated) || `SIM-${lot.code}-RETAIL`;
  const warehouse = singleLocation(db, 'factory');
  db.exec('BEGIN');
  try {
    endOpen(db, lot.id, now);
    startTransit(db, lot.id, 'factory_retail', device, driver, now, false, simulated);
    db.prepare('UPDATE lots SET origin = ?, destination = ? WHERE id = ?').run(warehouse, dest, lot.id);
    setStatus(db, lot.id, 'in_transit');
    addCustody(db, lot.id, now, 'dispatched', actorOf(body, 'driver'), `Driver ${driver} picked up at ${warehouse} for ${dest}, ${simulated ? 'simulated tracker' : `sensor ${device}`}`);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return lotView(db, getLot(db, lot.id)!, now, true);
});

/** Starts several existing warehouse lots together under one physical sensor. The sensor is
 * measuring their shared environment, so each lot keeps its own crop profile and estimate. */
route('POST', '/api/shipments', ({ db, body, now }) => {
  const codes: string[] = Array.isArray(body.lot_codes)
    ? [...new Set<string>((body.lot_codes as unknown[]).map((v) => str(v, 'Lot code', 20).toUpperCase()))]
    : [];
  if (codes.length < 2 || codes.length > 20) throw bad('Choose 2 to 20 existing lots for a shared-sensor shipment.');
  const device = str(body.device_id, 'Crate sensor ID', 40);
  const driver = str(body.driver, 'Driver', 60);
  const dest = str(body.destination, 'Destination', 80, false);
  const lots = codes.map((code) => lotOr404(db, code));
  for (const lot of lots) if (!['arrived', 'in_storage'].includes(lot.status))
    throw new HttpError(409, `${lot.code} must be at the warehouse before it can join this shipment.`);
  if (deviceBusy(db, device)) throw new HttpError(409, `Crate sensor ${device} is already on another live trip. End it before starting this shared shipment.`);
  db.exec('BEGIN');
  try {
    for (const lot of lots) {
      endOpen(db, lot.id, now); // closes an open storage segment, if present
      startTransit(db, lot.id, 'factory_retail', device, driver, now, true);
      if (dest) db.prepare('UPDATE lots SET destination = ? WHERE id = ?').run(dest, lot.id);
      setStatus(db, lot.id, 'in_transit');
      addCustody(db, lot.id, now, 'dispatched', actorOf(body, 'warehouse'),
        `To ${dest || lot.destination}, driver ${driver}, sensor ${device}. Shared environment with ${codes.filter((c) => c !== lot.code).join(', ')}`);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { device_id: device, lots: lots.map((lot) => lotView(db, getLot(db, lot.id)!, now, false)) };
});

route('POST', '/api/lots/:code/report', ({ db, params, body, now }) => {
  const lot = lotOr404(db, params[0]);
  const note = str(body.note, 'What went wrong', 300);
  addCustody(db, lot.id, now, 'problem', actorOf(body, 'retailer'), note);
  return lotView(db, getLot(db, lot.id)!, now, true);
});

route('GET', '/api/lots/:code/summary', async ({ db, params, now }) => {
  const lot = lotOr404(db, params[0]);
  const profile = getProfile(db, lot.profile_id)!;
  const segments = lotHistory(db, lot);
  const est = estimate(profile, segments, lot.initial_age_days, lot.quantity, now);
  const n = segments.reduce((a, s) => a + s.readings.length, 0);
  const key = `${lot.id}:${lot.status}:${n}:${Math.round(est.days_left_low * 10)}`;
  if (summaryCache.size > 500) summaryCache.clear();
  if (!summaryCache.has(key)) summaryCache.set(key, await aiSummary(lot, profile, est));
  return summaryCache.get(key);
});

// Readings from the phone relay (Web Bluetooth) or straight from the ESP32 over wifi.
route('POST', '/api/readings', ({ db, body, now }) => {
  const device = str(body.device_id, 'device_id', 40);
  const raw = Array.isArray(body.readings) ? body.readings : [body];
  if (raw.length > 500) throw bad('Send at most 500 readings per request.');
  // Readings without a usable clock get server time, spaced 1 ms apart so a batch never collapses.
  const readings = raw.map((r: any, i: number) => parseReading(r, now, now - (raw.length - 1 - i)));
  // Firmware leaves out tilt_state / stem_alarm when that module is not wired; remember which arrived.
  const newestRaw = raw[raw.length - 1];
  const sent = newestRaw && typeof newestRaw === 'object' ? Object.keys(newestRaw) : [];
  notePackets(device, readings, now, sent);
  // Each reading goes to the trip whose time window contains it, so a queue uploaded late
  // (after the trip ended, or during this sensor's next trip) still lands in the right place.
  const segs = db.prepare(`SELECT id, started_at, ended_at FROM segments WHERE device_id = ? AND kind = 'transit' ORDER BY started_at DESC`).all(device) as { id: number; started_at: number; ended_at: number | null }[];
  const bySeg = new Map<number, Reading[]>();
  let outside = 0;
  let assignments = 0;
  const outsideTs: number[] = [];
  for (const r of readings) {
    const matches = segs.filter((x) => r.ts >= x.started_at && (x.ended_at === null || r.ts <= x.ended_at));
    if (!matches.length) { outside++; outsideTs.push(r.ts); continue; }
    for (const s of matches) {
      assignments++;
      bySeg.set(s.id, [...(bySeg.get(s.id) ?? []), r]);
    }
  }
  let accepted = 0;
  for (const [id, rs] of bySeg) accepted += insertReadings(db, id, device, rs);
  // led tells the ESP32 which colour to show on the HW-479, so it needs no second request.
  return { accepted, duplicates: assignments - accepted, outside_trip: outside, outside_ts: outsideTs, shared_to_lots: Math.max(0, assignments - readings.length + outside), led: ledFor(db, device, now) };
});

// Hardware bring-up and the LED: every module's last value and status, with or without a trip.
route('GET', '/api/devices', ({ db, now }) => listDevices(db, now));
route('GET', '/api/devices/:id', ({ db, params, now }) => deviceStatus(db, str(param(params[0]), 'device_id', 40), now));

export async function handleApi(db: Db, req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x');
  try {
    for (const [method, re, h] of routes) {
      const m = url.pathname.match(re);
      if (!m || method !== req.method) continue;
      const b = method === 'GET' ? {} : await body(req);
      return send(res, 200, await h({ db, req, params: m.slice(1), body: b ?? {}, now: Date.now() }));
    }
    send(res, 404, { error: 'Not found.' });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    send(res, status, { error: status === 500 ? 'Something went wrong on the server. Try again.' : (e as Error).message });
  }
}

export function seedProfiles(db: Db) {
  const have = new Set(listProfiles(db).map((p) => p.name.toLowerCase()));
  for (const p of REFERENCE_PROFILES) if (!have.has(p.name.toLowerCase())) insertProfile(db, p);
}
