import type { ReactNode } from 'react';
import { ICONS, type IconName } from './icons.ts';
import type { Estimate, FreshState, Profile } from '../../shared/types.ts';
import { Link, STATE_LABEL, f1, LEG_LABEL, STATUS_LABEL, useData, when, type CustodyEvent, type LotView } from './lib.tsx';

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
        {e.state === 'unknown' ? '–' : f1(e.days_left_low)}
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

export function Summary({ code, stamp }: { code: string; stamp: string }) {
  const { data, loading } = useData<{ text: string; ai: boolean }>(`/api/lots/${code}/summary?s=${stamp}`);
  return (
    <div className="card stack">
      <div className="card-head" style={{ marginBottom: 0 }}>
        <h3>Handover note</h3>
        {data && <span className={`chip ${data.ai ? 'cobalt' : 'plain'}`}>{data.ai ? 'Written by AI' : 'From the numbers'}</span>}
      </div>
      {loading && !data ? <div className="skeleton" style={{ minHeight: 80 }} /> : <p>{data?.text ?? 'Could not write a note for this lot.'}</p>}
    </div>
  );
}

const CUSTODY: Record<string, [string, IconName]> = {
  created: ['Lot created', 'add'], arrived: ['Arrived', 'truck'], stored: ['Into cold store', 'building-2'], split: ['Split', 'git-branch'],
  dispatched: ['Sent out', 'truck'], received: ['Received by retailer', 'store-2'], problem: ['Problem reported', 'warning'],
};
const WHO: Record<string, string> = { driver: 'Driver', warehouse: 'Warehouse', retailer: 'Retailer' };

/** Append-only chain of custody, oldest first. Events from a parent lot are marked with its code. */
export function CustodyTrail({ events }: { events?: CustodyEvent[] }) {
  if (!events?.length) return <p className="small soft">No hand-overs recorded yet.</p>;
  const own = events[events.length - 1].lot_code;
  return (
    <ol className="timeline">
      {events.map((e, i) => {
        const [title, icon] = CUSTODY[e.kind] ?? [e.kind, 'check'];
        return (
          <li key={i}>
            <span className={`dot ${e.kind === 'problem' ? 'warn' : 'done'}`}><Icon name={icon} /></span>
            <div>
              <strong>{title}</strong> <span className="tiny soft num">{when(e.at)}</span>
              <p className="small soft">{WHO[e.actor_role] ?? e.actor_role}{e.actor_name ? `, ${e.actor_name}` : ''}. {e.note}{e.lot_code !== own ? ` (${e.lot_code})` : ''}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
