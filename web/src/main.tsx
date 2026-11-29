import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { Link, navigate, RoleProvider, ROLE_LABEL, ToastProvider, usePath, useRole, type Role } from './lib.tsx';
import { Icon, Logo } from './ui.tsx';
import type { IconName } from './icons.ts';
import { Overview } from './pages/Overview.tsx';
import { Lots } from './pages/Lots.tsx';
import { NewLot } from './pages/NewLot.tsx';
import { LiveTrip } from './pages/LiveTrip.tsx';
import { LotDetail } from './pages/LotDetail.tsx';
import { Profiles } from './pages/Profiles.tsx';
import { Forecasts } from './pages/Forecasts.tsx';
import { Trips } from './pages/Trips.tsx';
import { Incoming } from './pages/Incoming.tsx';
import { startBackgroundUpload } from './relay.ts';

type NavItem = { to: string; label: string; icon: IconName };
/** Each role sees only the screens its job needs (ARCHITECTURE.md, role-specific surfaces). */
const NAV: Record<Role, NavItem[]> = {
  driver: [{ to: '/', label: 'My missions', icon: 'truck' }, { to: '/new', label: 'New mission', icon: 'add' }],
  factory: [
    { to: '/', label: 'Overview', icon: 'home-4' }, { to: '/lots', label: 'Lots', icon: 'list-check' },
    { to: '/forecasts', label: 'Forecasts', icon: 'heartbeat' }, { to: '/profiles', label: 'Produce', icon: 'leaf' },
  ],
  retailer: [{ to: '/', label: 'Incoming', icon: 'store-2' }],
};
/** Preview roles deliberately expose only the work each person needs during the demo.  The server
 * remains hardware-compatible and has no real sign-in system yet. */
const ALLOWED: Partial<Record<Role, RegExp>> = {
  driver: /^\/(new|trip\/[\w-]+)$/,
  factory: /^\/(lots(?:\/[\w-]+)?|forecasts|profiles)$/,
  retailer: /^\/lots\/[\w-]+$/,
};

function RoleSwitch() {
  const { role, setRole } = useRole();
  return (
    <div className="seg role" role="group" aria-label="Preview role">
      {(['driver', 'factory', 'retailer'] as Role[]).map((r) => <button key={r} aria-pressed={role === r} onClick={() => setRole(r)}>{ROLE_LABEL[r]}</button>)}
    </div>
  );
}

function route(path: string, role: Role): { el?: React.ReactNode; nav?: string; trip?: boolean; redirect?: boolean } {
  const p = path.split('?')[0];
  let m: RegExpMatchArray | null;
  if (p === '/') return { el: role === 'driver' ? <Trips /> : role === 'retailer' ? <Incoming /> : <Overview />, nav: '/' };
  const allowed = ALLOWED[role];
  if (allowed && !allowed.test(p)) return { redirect: true };
  if (p === '/lots') return { el: <Lots />, nav: '/lots' };
  if (p === '/new') return { el: <NewLot />, nav: '/new' };
  if (p === '/profiles') return { el: <Profiles />, nav: '/profiles' };
  if (p === '/forecasts') return { el: <Forecasts />, nav: '/forecasts' };
  if ((m = p.match(/^\/trip\/([\w-]+)$/))) return { el: <LiveTrip code={m[1]} />, nav: '/', trip: true };
  if ((m = p.match(/^\/lots\/([\w-]+)$/))) return { el: <LotDetail code={m[1]} />, nav: role === 'retailer' ? '/' : '/lots' };
  return {
    el: <div className="card quiet empty"><h1>Page not found</h1><p>That address does not match a screen.</p><Link className="btn" to="/">Go home</Link></div>,
    nav: '',
  };
}

function App() {
  const path = usePath();
  const { role } = useRole();
  const { el, nav, trip, redirect } = route(path, role);
  useEffect(() => { if (redirect) navigate('/', true); }, [redirect, path]);
  const items = NAV[role];
  const navLinks = items.map((n) => (
    <Link key={n.to} to={n.to} aria-current={nav === n.to ? 'page' : undefined}><Icon name={n.icon} />{n.label}</Link>
  ));
  return (
    <div className="app">
      <a className="skip" href="#main">Skip to content</a>
      <aside className="sidebar">
        <Link to="/" className="brand" translate="no"><Logo />LollyFresh</Link>
        <nav aria-label="Main">{navLinks}</nav>
        <div className="foot">
          <span className="small soft">Preview role</span>
          <RoleSwitch />
        </div>
      </aside>
      <header className="topbar">
        <Link to="/" className="brand" translate="no"><Logo />LollyFresh</Link>
        <RoleSwitch />
      </header>
      <main id="main" tabIndex={-1} className={`main${trip || items.length < 2 ? ' no-tabbar' : ''}`}><div key={path.split('?')[0]} className="page">{el}</div></main>
      {!trip && items.length > 1 && <nav className="tabbar" aria-label="Main" style={{ gridTemplateColumns: `repeat(${items.length}, 1fr)` }}>{navLinks}</nav>}
    </div>
  );
}

startBackgroundUpload();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RoleProvider><ToastProvider><App /></ToastProvider></RoleProvider>
  </StrictMode>,
);
