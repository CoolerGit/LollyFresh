// Phone relay: readings arrive from the lollipop over Web Bluetooth (or the simulator),
// are queued in localStorage so a dead zone loses nothing, and upload whenever online.
// The server ignores duplicates (segment, ts), so resending the queue is always safe.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Reading } from '../../shared/types.ts';

/** BLE contract for the ESP32 firmware. Each notification is one UTF-8 JSON reading:
 *  {"stem_c":4.2,"air_c":6.1,"rh_pct":91,"photo_adc":210,"shock_edge":0,"tap_edge":0,"tilt_state":0,"stem_alarm":0,"age_ms":0}
 *  age_ms = how long ago the sample was taken (non-zero when replaying its own buffer after a reconnect). */
export const BLE = {
  service: '4c4f4c4c-5946-5245-5348-000000000001',
  reading: '4c4f4c4c-5946-5245-5348-000000000002',
  namePrefix: 'LOLLY',
};

// Each queued reading carries a client-only id so removal never depends on timestamps being unique.
type Queued = Reading & { qid: string };
const qKey = (device: string) => `lf.queue.${device}`;
const rKey = (device: string) => `lf.rejected.${device}`;
const load = (key: string): Queued[] => { try { return JSON.parse(localStorage.getItem(key) ?? '[]'); } catch { return []; } };
const save = (key: string, q: Queued[]) => { if (q.length) localStorage.setItem(key, JSON.stringify(q.slice(-5000))); else localStorage.removeItem(key); };
const readQueue = (device: string) => load(qKey(device));
export const rejectedCount = (device: string) => load(rKey(device)).length;
let qidCounter = 0;
const newQid = () => `${Date.now().toString(36)}-${(qidCounter++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

function enqueue(device: string, r: Reading) {
  const q = readQueue(device);
  q.push({ ...r, qid: newQid() });
  save(qKey(device), q);
  return q.length;
}

// Keep the actual upload promise, not just a boolean.  Ending a trip must be able to await an
// upload that was already started by a just-arrived simulator/Bluetooth packet.
const inFlight = new Map<string, Promise<void>>();
const sizeListeners = new Set<(device: string, n: number) => void>();

/** Upload one batch for a device. One flusher per device at a time. Only readings the server
 *  stored (or already had) leave the queue; readings it could not place in any trip are moved to
 *  a rejected list and reported, never silently deleted. */
export async function flushDevice(device: string): Promise<void> {
  const existing = inFlight.get(device);
  if (existing) return existing;
  if (!navigator.onLine) return;
  const batch = readQueue(device).slice(0, 200);
  if (!batch.length) return;
  let task: Promise<void>;
  task = (async () => {
    const res = await fetch('/api/readings', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ device_id: device, readings: batch.map(({ qid: _q, ...r }) => r) }),
    });
    if (!res.ok) return;
    const out = await res.json().catch(() => null);
    if (!out || typeof out.accepted !== 'number') return; // unreadable answer: keep everything, retry later
    const outside = new Set<number>(Array.isArray(out.outside_ts) ? out.outside_ts : []);
    const sent = new Set(batch.map((r) => r.qid));
    const rejected = batch.filter((r) => outside.has(r.ts));
    if (rejected.length) save(rKey(device), [...load(rKey(device)), ...rejected]);
    const rest = readQueue(device).filter((r) => !sent.has(r.qid));
    save(qKey(device), rest);
    sizeListeners.forEach((l) => l(device, rest.length));
  })().catch(() => { /* offline or server down: keep the queue, retry next tick */ })
    .finally(() => { if (inFlight.get(device) === task) inFlight.delete(device); });
  inFlight.set(device, task);
  return task;
}

/** Upload everything saved for a device. Returns how many readings are still stuck on the phone
 *  (not uploaded, or rejected by the server as outside every trip). */
export async function drainDevice(device: string): Promise<number> {
  const rejectedBefore = rejectedCount(device);
  let left = readQueue(device).length, stalls = 0;
  while (left > 0 && stalls < 10) {
    await flushDevice(device);
    const now = readQueue(device).length;
    if (now >= left) { stalls++; await new Promise((r) => setTimeout(r, 300)); }
    left = now;
  }
  return left + (rejectedCount(device) - rejectedBefore);
}

/** App-wide: keep uploading every device's saved readings, whichever screen is open. */
export function startBackgroundUpload() {
  const tick = () => {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith('lf.queue.')) flushDevice(k.slice('lf.queue.'.length));
    }
  };
  setInterval(tick, 3000);
  window.addEventListener('online', tick);
  tick();
}

export function parsePacket(text: string, now = Date.now()): Reading | null {
  try {
    const j = JSON.parse(text);
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const age = n(j.age_ms) ?? 0;
    return {
      ts: Math.round(now - Math.max(0, age)), stem_c: n(j.stem_c), air_c: n(j.air_c), rh_pct: n(j.rh_pct), photo_adc: n(j.photo_adc),
      shock_edge: j.shock_edge ? 1 : 0, tap_edge: j.tap_edge ? 1 : 0, source: 'live',
      // Absent means the module is not wired: keep it absent so the sensor check can say so.
      ...(j.tilt_state != null ? { tilt_state: j.tilt_state ? 1 : 0 } : {}),
      ...(j.stem_alarm != null ? { stem_alarm: j.stem_alarm ? 1 : 0 } : {}),
    };
  } catch { return null; }
}

export type Mode = 'idle' | 'ble' | 'sim';
export interface SimControls { warm: () => void; cool: () => void; knock: () => void; tip: () => void; light: () => void }

export const bleSupported = () => typeof navigator !== 'undefined' && 'bluetooth' in navigator;

export function useRelay(device: string, refTemp: number) {
  const [mode, setMode] = useState<Mode>('idle');
  const [packets, setPackets] = useState(0);
  const [queued, setQueued] = useState(() => readQueue(device).length);
  const [rejected, setRejected] = useState(() => rejectedCount(device));
  const [pulse, setPulse] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);
  const [error, setError] = useState<string | null>(null);
  const [latest, setLatest] = useState<Reading | null>(null);
  const bleDevice = useRef<any>(null);
  const sim = useRef({ target: refTemp + 2, temp: refTemp + 2, knock: false, tiltUntil: 0, lightUntil: 0 });

  const push = useCallback((r: Reading) => {
    setQueued(enqueue(device, r));
    setPackets((p) => p + 1);
    setPulse((p) => p + 1);
    setLatest(r);
    // Do not wait for the three-second background timer before showing a live mission update.
    // `drain()` will await this exact request if the driver ends the trip immediately.
    void flushDevice(device).then(() => {
      setQueued(readQueue(device).length);
      setRejected(rejectedCount(device));
    });
  }, [device]);

  const drain = useCallback(() => drainDevice(device), [device]);

  useEffect(() => {
    const onSize = (d: string, n: number) => { if (d === device) { setQueued(n); setRejected(rejectedCount(device)); } };
    const on = () => setOnline(true), off = () => setOnline(false);
    sizeListeners.add(onSize);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { sizeListeners.delete(onSize); window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, [device]);

  const emitSimReading = useCallback(() => {
    const s = sim.current, now = Date.now();
    s.temp += (s.target - s.temp) * 0.15 + (Math.random() - 0.5) * 0.2;
    push({
      ts: now, stem_c: +s.temp.toFixed(2), air_c: +(s.temp + 1.4 + (Math.random() - 0.5) * 0.4).toFixed(1),
      rh_pct: Math.round(90 + (Math.random() - 0.5) * 4), photo_adc: now < s.lightUntil ? 2800 : Math.round(150 + Math.random() * 100),
      shock_edge: s.knock ? 1 : 0, tap_edge: s.knock && Math.random() > 0.3 ? 1 : 0, tilt_state: now < s.tiltUntil ? 1 : 0, source: 'sim',
    });
    s.knock = false;
  }, [push]);

  // Simulator: emit immediately, then every 2 s.  A new demo mission can therefore be ended
  // straight away and still leave a truthful recorded condition snapshot.
  useEffect(() => {
    if (mode !== 'sim') return;
    emitSimReading();
    const t = setInterval(emitSimReading, 2000);
    return () => clearInterval(t);
  }, [mode, emitSimReading]);

  const simControls: SimControls = {
    warm: () => { sim.current.target = 28; },
    cool: () => { sim.current.target = refTemp; },
    knock: () => { sim.current.knock = true; },
    tip: () => { sim.current.tiltUntil = Date.now() + 5000; },
    light: () => { sim.current.lightUntil = Date.now() + 6000; },
  };

  async function connectBle() {
    setError(null);
    if (!bleSupported()) { setError('This browser has no Bluetooth access. Use Chrome on Android, or the simulator.'); return; }
    try {
      const dev = await (navigator as any).bluetooth.requestDevice({ filters: [{ namePrefix: BLE.namePrefix }, { services: [BLE.service] }], optionalServices: [BLE.service] });
      bleDevice.current = dev;
      const subscribe = async () => {
        const server = await dev.gatt.connect();
        const svc = await server.getPrimaryService(BLE.service);
        const ch = await svc.getCharacteristic(BLE.reading);
        ch.addEventListener('characteristicvaluechanged', (e: any) => {
          const r = parsePacket(new TextDecoder().decode(e.target.value));
          if (r) push(r);
        });
        await ch.startNotifications();
      };
      dev.addEventListener('gattserverdisconnected', async () => {
        // Crates bounce: try to reconnect a few times before giving up.
        for (let i = 0; i < 5 && bleDevice.current === dev; i++) {
          await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
          try { await subscribe(); return; } catch { /* keep trying */ }
        }
        if (bleDevice.current === dev) { setError('Lost the sensor. Move the phone closer to the crate and connect again.'); setMode('idle'); }
      });
      await subscribe();
      setMode('ble');
    } catch (e) {
      const msg = (e as Error).message ?? '';
      if (!/cancel/i.test(msg)) setError(`Could not connect to the sensor: ${msg}`);
    }
  }

  function stop() {
    const dev = bleDevice.current;
    bleDevice.current = null;
    try { dev?.gatt?.disconnect(); } catch { /* already gone */ }
    setMode('idle');
  }

  useEffect(() => () => { const d = bleDevice.current; bleDevice.current = null; try { d?.gatt?.disconnect(); } catch { /* noop */ } }, []);

  return { mode, packets, queued, rejected, pulse, online, error, latest, connectBle, startSim: () => { setError(null); setMode('sim'); }, stop, drain, simControls };
}
