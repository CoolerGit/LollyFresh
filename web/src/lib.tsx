import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Estimate, FreshState, HandlingEvent, JourneySnapshot, Location, Lot, Profile, Reading, Segment } from '../../shared/types.ts';

// ---------- API ----------
export interface LotView {
  lot: Lot;
  profile: Profile;
  estimate: Estimate;
  open_segment: Omit<Segment, 'readings'> | null;
  last_reading: Reading | null;
  recent_events: HandlingEvent[];
  latest_snapshot?: JourneySnapshot | null;
  segments?: Segment[];
  parent?: { code: string } | null;
  children?: { code: string; quantity: number; unit: string; destination: string; status: string }[];
  /** Other lots receiving observations from the same physical sensor right now. */
  shared_with?: string[];
  recent_readings?: Reading[];
  custody?: CustodyEvent[];
}

export type { Location };

export interface CustodyEvent { at: number; kind: string; actor_role: string; actor_name: string; note: string; lot_code: string }

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? (init?.body ? 'POST' : 'GET'),
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({ error: 'The server sent a response that could not be read.' }));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status}).`);
  return data as T;
}

/** Fetch on mount and every `pollMs`. Keeps the last good data while refreshing. */
export function useData<T>(path: string | null, pollMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    if (!path) return;
    try { setData(await api<T>(path)); setError(null); } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }, [path]);
  useEffect(() => {
    setLoading(true); setData(null); load();
    if (!pollMs) return;
    const t = setInterval(() => { if (!document.hidden) load(); }, pollMs);
    return () => clearInterval(t);
  }, [load, pollMs]);
  return { data, error, loading, reload: load, setData };
}

// ---------- router (history API, no dependency) ----------
const listeners = new Set<() => void>();
export function navigate(to: string, replace = false) {
  if (replace) history.replaceState(null, '', to); else history.pushState(null, '', to);
  listeners.forEach((l) => l());
  window.scrollTo(0, 0);
  requestAnimationFrame(() => document.getElementById('main')?.focus({ preventScroll: true }));
}
window.addEventListener('popstate', () => listeners.forEach((l) => l()));
export function usePath() {
  const [path, setPath] = useState(location.pathname + location.search);
  useEffect(() => {
    const l = () => setPath(location.pathname + location.search);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return path;
}
export function Link({ to, children, ...rest }: { to: string; children: ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a href={to} {...rest} onClick={(e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault(); navigate(to);
    }}>{children}</a>
  );
}

// ---------- role ----------
export type Role = 'driver' | 'factory' | 'retailer';
const RoleCtx = createContext<{ role: Role; setRole: (r: Role) => void }>({ role: 'driver', setRole: () => {} });
export function RoleProvider({ children }: { children: ReactNode }) {
  const [role, set] = useState<Role>(() => (localStorage.getItem('lf.role') as Role) || 'driver');
  const setRole = (r: Role) => { localStorage.setItem('lf.role', r); set(r); };
  return <RoleCtx.Provider value={{ role, setRole }}>{children}</RoleCtx.Provider>;
}
export const useRole = () => useContext(RoleCtx);
export const ROLE_LABEL: Record<Role, string> = { driver: 'Driver', factory: 'Warehouse', retailer: 'Retailer' };

/** Who is acting, for the custody trail. Demo only: what this browser says, not a signed-in identity. */
export function actor(role: Role) {
  const name = role === 'driver' ? localStorage.getItem('lf.driver') ?? '' : '';
  return { actor_role: role === 'factory' ? 'warehouse' : role, actor_name: name };
}

// ---------- toast ----------
type Toast = { id: number; text: string; error?: boolean; leaving?: boolean };
const ToastCtx = createContext<(text: string, error?: boolean) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const id = useRef(0);
  const push = useCallback((text: string, error = false) => {
    const t = { id: ++id.current, text, error };
    setToasts((ts) => [...ts.slice(-2), t]);
    const life = error ? 6000 : 3500;
    setTimeout(() => setToasts((ts) => ts.map((x) => (x.id === t.id ? { ...x, leaving: true } : x))), life);
    setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== t.id)), life + 160);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toast-wrap" aria-live="polite" role="status">
        {toasts.map((t) => <div key={t.id} className={`toast${t.error ? ' error' : ''}${t.leaving ? ' leaving' : ''}`}>{t.text}</div>)}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---------- formatting ----------
const nf1 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
export const f1 = (n: number) => nf1.format(n);
export const f0 = (n: number) => nf0.format(n);
export const pct = (n: number) => `${nf0.format(n * 100)}%`;
const dtf = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const tf = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const when = (ts: number) => dtf.format(ts);
const dayf = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
export const day = (ts: number) => dayf.format(ts);
/** Conservative sell-by moment: now plus the low end of days left. Null with no readings. */
export const sellBy = (e: Estimate, now = Date.now()) => (e.state === 'unknown' ? null : now + e.days_left_low * 864e5);
export const clock = (ts: number) => tf.format(ts);
export function duration(min: number) {
  if (min < 1) return 'under a minute';
  if (min < 60) return `${f0(min)} min`;
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  if (h < 48) return m ? `${h} h ${m} min` : `${h} h`;
  return `${f1(min / 1440)} days`;
}

export const STATE_LABEL: Record<FreshState, string> = { fresh: 'Fresh', watch: 'Watch', risk: 'At risk', unknown: 'No data' };
export const STATUS_LABEL: Record<Lot['status'], string> = {
  in_transit: 'In transit', arrived: 'Arrived at warehouse', in_storage: 'In storage', split: 'Split', at_retail: 'At retailer',
};
export const LEG_LABEL = { farm_factory: 'Farm to warehouse', factory_retail: 'Warehouse to retailer' } as const;

/** "3.8 to 4.6 days", or "About 16.9 days" when the range rounds to one number. */
export function daysText(e: Estimate) {
  if (e.state === 'unknown') return 'No readings yet';
  const lo = f1(e.days_left_low), hi = f1(e.days_left_high);
  return lo === hi ? `About ${lo} days` : `${lo} to ${hi} days`;
}
