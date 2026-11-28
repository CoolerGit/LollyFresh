// Phone relay: readings arrive from the lollipop over Web Bluetooth (or the simulator),
// are queued in localStorage so a dead zone loses nothing, and upload whenever online.
// The server ignores duplicates (segment, ts), so resending the queue is always safe.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Reading } from '../../shared/types.ts';

/** BLE contract for the ESP32 firmware. Each notification is one UTF-8 JSON reading:
 *  {"stem_c":4.2,"air_c":6.1,"rh_pct":91,"photo_adc":210,"shock_edge":0,"tap_edge":0,"tilt_state":0,"age_ms":0}
 *  age_ms = how long ago the sample was taken (non-zero when replaying its own buffer after a reconnect). */
export const BLE = {
  service: '4c4f4c4c-5946-5245-5348-000000000001',
  reading: '4c4f4c4c-5946-5245-5348-000000000002',
  namePrefix: 'LOLLY',
};

const qKey = (device: string) => `lf.queue.${device}`;
const readQueue = (device: string): Reading[] => { try { return JSON.parse(localStorage.getItem(qKey(device)) ?? '[]'); } catch { return []; } };
const writeQueue = (device: string, q: Reading[]) => localStorage.setItem(qKey(device), JSON.stringify(q.slice(-5000)));

export function parsePacket(text: string, now = Date.now()): Reading | null {
  try {
    const j = JSON.parse(text);
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const age = n(j.age_ms) ?? 0;
    return {
      ts: Math.round(now - Math.max(0, age)), stem_c: n(j.stem_c), air_c: n(j.air_c), rh_pct: n(j.rh_pct), photo_adc: n(j.photo_adc),
      shock_edge: j.shock_edge ? 1 : 0, tap_edge: j.tap_edge ? 1 : 0, tilt_state: j.tilt_state ? 1 : 0, source: 'live',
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
  const [pulse, setPulse] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);
  const [error, setError] = useState<string | null>(null);
  const [latest, setLatest] = useState<Reading | null>(null);
  const bleDevice = useRef<any>(null);
  const sim = useRef({ target: refTemp + 2, temp: refTemp + 2, knock: false, tiltUntil: 0, lightUntil: 0 });
  const flushing = useRef(false);

  const push = useCallback((r: Reading) => {
    const q = readQueue(device);
    q.push(r);
    writeQueue(device, q);
    setQueued(q.length);
    setPackets((p) => p + 1);
    setPulse((p) => p + 1);
    setLatest(r);
  }, [device]);

  const flush = useCallback(async () => {
    if (flushing.current || !navigator.onLine) return;
    const q = readQueue(device);
    if (!q.length) return;
    flushing.current = true;
    try {
      const batch = q.slice(0, 200);
      const res = await fetch('/api/readings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ device_id: device, readings: batch }) });
      if (res.ok) {
        const rest = readQueue(device).slice(batch.length);
        writeQueue(device, rest);
        setQueued(rest.length);
        setError(null);
      }
    } catch { /* offline or server down: keep the queue, retry next tick */ } finally { flushing.current = false; }
  }, [device]);

  useEffect(() => {
    const t = setInterval(flush, 3000);
    const on = () => { setOnline(true); flush(); };
    const off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { clearInterval(t); window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, [flush]);

  // Simulator: one reading every 2 s, temperature eases toward a target the operator can push around.
  useEffect(() => {
    if (mode !== 'sim') return;
    const t = setInterval(() => {
      const s = sim.current, now = Date.now();
      s.temp += (s.target - s.temp) * 0.15 + (Math.random() - 0.5) * 0.2;
      push({
        ts: now, stem_c: +s.temp.toFixed(2), air_c: +(s.temp + 1.4 + (Math.random() - 0.5) * 0.4).toFixed(1),
        rh_pct: Math.round(90 + (Math.random() - 0.5) * 4), photo_adc: now < s.lightUntil ? 2800 : Math.round(150 + Math.random() * 100),
        shock_edge: s.knock ? 1 : 0, tap_edge: s.knock && Math.random() > 0.3 ? 1 : 0, tilt_state: now < s.tiltUntil ? 1 : 0, source: 'sim',
      });
      s.knock = false;
    }, 2000);
    return () => clearInterval(t);
  }, [mode, push]);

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

  return { mode, packets, queued, pulse, online, error, latest, connectBle, startSim: () => { setError(null); setMode('sim'); }, stop, flush, simControls };
}
