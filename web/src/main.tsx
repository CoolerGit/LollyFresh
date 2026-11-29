import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { Link, RoleProvider, ToastProvider, usePath, useRole, type Role } from './lib.tsx';
import { Icon, Logo } from './ui.tsx';
import type { IconName } from './icons.ts';
import { Overview } from './pages/Overview.tsx';
import { Lots } from './pages/Lots.tsx';
import { NewLot } from './pages/NewLot.tsx';
import { LiveTrip } from './pages/LiveTrip.tsx';
import { LotDetail } from './pages/LotDetail.tsx';
import { Profiles } from './pages/Profiles.tsx';
import { Forecasts } from './pages/Forecasts.tsx';
import { Shipments } from './pages/Shipments.tsx';
import { startBackgroundUpload } from './relay.ts';

const NAV: { to: string; label: string; icon: IconName }[] = [
  { to: '/', label: 'Overview', icon: 'home-4' },
  { to: '/lots', label: 'Lots', icon: 'list-check' },
  { to: '/new', label: 'New lot', icon: 'add' },
  { to: '/profiles', label: 'Produce', icon: 'leaf' },
  { to: '/forecasts', label: 'Forecasts', icon: 'heartbeat' },
];

function RoleSwitch() {
  const { role, setRole } = useRole();
  const roles: [Role, string][] = [['driver', 'Driver'], ['factory', 'Inventory manager'], ['retailer', 'Retailer']];
  return (
    <div className="seg role" role="group" aria-label="Viewing as">
      {roles.map(([r, l]) => <button key={r} aria-pressed={role === r} onClick={() => setRole(r)}>{l}</button>)}
    </div>
  );
}

function route(path: string) {
  const p = path.split('?')[0];
  let m: RegExpMatchArray | null;
  if (p === '/') return { el: <Overview />, nav: '/' };
  if (p === '/lots') return { el: <Lots />, nav: '/lots' };
  if (p === '/new') return { el: <NewLot />, nav: '/new' };
  if (p === '/profiles') return { el: <Profiles />, nav: '/profiles' };
  if (p === '/forecasts') return { el: <Forecasts />, nav: '/forecasts' };
  if (p === '/shipments') return { el: <Shipments />, nav: '/forecasts' };
  if ((m = p.match(/^\/trip\/([\w-]+)$/))) return { el: <LiveTrip code={m[1]} />, nav: '/new', trip: true };
  if ((m = p.match(/^\/lots\/([\w-]+)$/))) return { el: <LotDetail code={m[1]} />, nav: '/lots' };
  return {
    el: <div className="card quiet empty"><h1>Page not found</h1><p>That address does not match a screen.</p><Link className="btn" to="/">Go to overview</Link></div>,
    nav: '',
  };
}

function App() {
  const path = usePath();
  const { el, nav, trip } = route(path);
  const navLinks = NAV.map((n) => (
    <Link key={n.to} to={n.to} aria-current={nav === n.to ? 'page' : undefined}><Icon name={n.icon} />{n.label}</Link>
  ));
  return (
    <div className="app">
      <a className="skip" href="#main">Skip to content</a>
      <aside className="sidebar">
        <Link to="/" className="brand" translate="no"><Logo />LollyFresh</Link>
        <nav aria-label="Main">{navLinks}</nav>
        <div className="foot">
          <span className="small soft">Viewing as</span>
          <RoleSwitch />
        </div>
      </aside>
      <header className="topbar">
        <Link to="/" className="brand" translate="no"><Logo />LollyFresh</Link>
        <RoleSwitch />
      </header>
      <main id="main" tabIndex={-1} className={`main${trip ? ' no-tabbar' : ''}`}><div key={path.split('?')[0]} className="page">{el}</div></main>
      {!trip && <nav className="tabbar" aria-label="Main">{navLinks}</nav>}
    </div>
  );
}

startBackgroundUpload();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RoleProvider><ToastProvider><App /></ToastProvider></RoleProvider>
  </StrictMode>,
);
