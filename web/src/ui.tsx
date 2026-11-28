import type { ReactNode } from 'react';
import { ICONS, type IconName } from './icons.ts';
import type { Estimate, FreshState, Profile } from '../../shared/types.ts';
import { Link, STATE_LABEL, f1, LEG_LABEL, STATUS_LABEL, type LotView } from './lib.tsx';

export function Icon({ name, label }: { name: IconName; label?: string }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}
      dangerouslySetInnerHTML={{ __html: ICONS[name] }} />
  );
}

export function StateChip({ state }: { state: FreshState }) {
  return <span className={`chip state-${state}`}>{STATE_LABEL[state]}</span>;
}

export function SourceChip({ p }: { p: Profile }) {
  const label = p.source === 'reference' ? 'Reference' : p.source === 'ai' ? 'AI estimate' : 'Generic';
  return <span className={`chip ${p.source === 'ai' ? 'cobalt' : 'plain'}`}>{label}</span>;
}

export function Field({ id, label, help, error, children }: { id: string; label: string; help?: string; error?: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error ? <p className="err" id={`${id}-err`} role="alert">{error}</p> : help ? <p className="help" id={`${id}-help`}>{help}</p> : null}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="card quiet empty">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function ErrorCard({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="card state-risk empty" role="alert">
      <h3>Could not load this</h3>
      <p>{message}</p>
      {onRetry && <button className="btn small" onClick={onRetry}><Icon name="refresh-2" />Try again</button>}
    </div>
  );
}

export function Skeletons({ n = 3 }: { n?: number }) {
  return <div className="grid grid-3" aria-busy="true" aria-label="Loading">{Array.from({ length: n }, (_, i) => <div key={i} className="skeleton" />)}</div>;
}

export function Days({ e, unit = true }: { e: Estimate; unit?: boolean }) {
  if (e.state === 'unknown') return <>–</>;
  return <>{f1(e.days_left_low)}{unit && <span className="sr-only"> to {f1(e.days_left_high)} days</span>}</>;
}

export function LotTicket({ v, index = 0 }: { v: LotView; index?: number }) {
  const { lot, estimate: e } = v;
  return (
    <Link to={`/lots/${lot.code}`} className={`ticket state-${e.state} lot-enter`} style={{ animationDelay: `${Math.min(index, 10) * 40}ms` }}
      aria-label={`${lot.code}, ${lot.produce_name}, ${STATE_LABEL[e.state]}, ${e.state === 'unknown' ? 'no readings yet' : `${f1(e.days_left_low)} to ${f1(e.days_left_high)} days left`}`}>
      <div className="top">
        <span className="code" translate="no">{lot.code}</span>
        <span className="chip plain">{STATE_LABEL[e.state]}</span>
      </div>
      <div className="produce">{lot.produce_name}</div>
      <div className="days">
        <Days e={e} unit={false} />
        <small>{e.state === 'unknown' ? 'waiting for readings' : f1(e.days_left_low) === f1(e.days_left_high) ? 'days left' : `to ${f1(e.days_left_high)} days left`}</small>
      </div>
      <div className="perf" aria-hidden="true" />
      <div className="meta">
        <span className="num">{lot.quantity} {lot.unit}</span>
        <span>{STATUS_LABEL[lot.status]}</span>
        {v.open_segment?.leg && <span>{LEG_LABEL[v.open_segment.leg]}</span>}
        {e.events > 0 && <span>{e.events} knock{e.events === 1 ? '' : 's'}</span>}
      </div>
    </Link>
  );
}

export function Logo() {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true">
      <rect x="26" y="30" width="12" height="30" rx="3" fill="var(--card)" stroke="var(--ink)" strokeWidth="4" />
      <circle cx="32" cy="22" r="18" fill="var(--fresh)" stroke="var(--ink)" strokeWidth="4" />
      <path d="M32 8a14 14 0 0 1 0 28" fill="var(--watch)" stroke="var(--ink)" strokeWidth="4" />
    </svg>
  );
}
