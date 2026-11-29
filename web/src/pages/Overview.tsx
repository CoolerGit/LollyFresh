import { useState } from 'react';
import { Link, navigate, useData, when, type LotView } from '../lib.tsx';
import { Empty, ErrorCard, Icon, LotTicket, Skeletons } from '../ui.tsx';

export function FindLot({ compact = false }: { compact?: boolean }) {
  const [code, setCode] = useState('');
  return (
    <form className={compact ? 'row' : 'card stack'} onSubmit={(e) => {
      e.preventDefault();
      const c = code.trim().toUpperCase();
      if (c) navigate(`/lots/${c.startsWith('LF-') ? c : `LF-${c}`}`);
    }}>
      {!compact && <h2>Find a lot</h2>}
      <div className="field" style={{ flex: 1 }}>
        <label htmlFor="find-code">Lot code from the crate label</label>
        <input id="find-code" className="input num" placeholder="LF-2481" value={code} autoComplete="off" spellCheck={false}
          onChange={(e) => setCode(e.target.value)} />
      </div>
      <button className="btn primary" type="submit"><Icon name="search" />Open lot</button>
    </form>
  );
}

export function Overview() {
  const { data, error, loading, reload } = useData<LotView[]>('/api/lots', 10_000);

  if (error && !data) return <ErrorCard message={error} onRetry={reload} />;

  const lots = (data ?? []).filter((v) => v.lot.status !== 'split');
  const lastCode = localStorage.getItem('lf.lastLot');
  const handoff = lastCode ? lots.find((v) => v.lot.code === lastCode) : undefined;
  const board = [...lots].sort((a, b) => rank(a) - rank(b));
  const atRisk = lots.filter((v) => v.estimate.state === 'risk');
  const noData = lots.filter((v) => v.estimate.state === 'unknown').length;
  const count = (s: string) => lots.filter((v) => v.lot.status === s || (s === 'in_storage' && v.lot.status === 'arrived')).length;
  const events = lots
    .flatMap((v) => v.recent_events.map((e) => ({ ...e, code: v.lot.code, produce: v.lot.produce_name })))
    .sort((a, b) => b.ts - a.ts).slice(0, 6);
  // One line per lot: at risk, then overdue sensor, then the latest knock or tilt. ts 0 means "now".
  const seen = new Set<string>();
  const attention = [
    ...atRisk.map((v) => ({ code: v.lot.code, text: `${v.lot.produce_name} is at risk: ${v.estimate.days_left_low.toFixed(1)} conservative days left.`, ts: 0, icon: 'warning' as const })),
    ...lots.filter((v) => v.lot.status === 'in_transit' && (!v.last_reading || Date.now() - v.last_reading.ts > 60_000))
      .map((v) => ({ code: v.lot.code, text: 'Live sensor data is overdue. Check the stick, hotspot and power.', ts: v.last_reading?.ts ?? 0, icon: 'heartbeat' as const })),
    ...events.map((e) => ({ code: e.code, text: `${e.kind === 'tilt' ? 'Tilt' : 'Handling event'} detected for ${e.produce}.`, ts: e.ts, icon: e.kind === 'tilt' ? 'rotate-x' as const : 'flash' as const })),
  ].filter((a) => !seen.has(a.code) && seen.add(a.code)).slice(0, 6);

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Today's crates</h1>
          <p className="soft">Shelf life left in every lot on the road, in storage and at the shelf, worst first.</p>
        </div>
        <FindLot compact />
      </div>

      {loading && !data ? <Skeletons n={3} /> : (
        <>
          {handoff && ['arrived', 'in_storage'].includes(handoff.lot.status) && (
            <section className="card quiet row" aria-label="Continue latest hand-off" style={{ justifyContent: 'space-between' }}>
              <span><strong>Continue latest hand-off:</strong> {handoff.lot.code} has arrived at the warehouse.</span>
              <Link className="btn small" to={`/lots/${handoff.lot.code}`}>Receive or split lot</Link>
            </section>
          )}
          <section className="grid grid-12" aria-label="Summary">
            <div className={`card span-5 ${atRisk.length ? 'state-risk' : 'state-fresh'}`} style={{ boxShadow: 'var(--shadow-lg)' }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <h2>{atRisk.length ? 'At risk now' : 'Nothing at risk'}</h2>
                <Icon name={atRisk.length ? 'warning' : 'check'} />
              </div>
              <p className="display num" style={{ fontSize: 'var(--t-72)', lineHeight: 1 }}>{atRisk.length}</p>
              <p>{atRisk.length
                ? atRisk.map((v) => `${v.lot.code} ${v.lot.produce_name}`).join(', ')
                : noData
                  ? `No lot is below a fifth of its shelf life. ${noData} lot${noData === 1 ? ' has' : 's have'} no readings yet, so ${noData === 1 ? 'it is' : 'they are'} not counted.`
                  : 'Every tracked lot has at least a fifth of its shelf life left.'}</p>
            </div>
            <div className="span-7 grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 'var(--s-3)' }}>
              <Stat icon="truck" label="On the road" value={count('in_transit')} />
              <Stat icon="building-2" label="At the factory" value={count('in_storage')} />
              <Stat icon="store-2" label="At retailers" value={count('at_retail')} />
            </div>
          </section>

          <section className="grid grid-12">
            <div className="span-8 stack">
              <h2>Lot board</h2>
              {board.length === 0
                ? <Empty title="No lots yet" action={<Link className="btn primary" to="/new"><Icon name="add" />Create the first lot</Link>}>
                    A lot starts when a driver loads a crate and enters what is in it.
                  </Empty>
                : <div className="grid grid-2">{board.map((v, i) => <LotTicket key={v.lot.id} v={v} index={i} />)}</div>}
            </div>
            <aside className="span-4 stack" aria-labelledby="events-h">
              <div className="row" style={{ justifyContent: 'space-between' }}><h2 id="events-h">Attention needed</h2><Link className="small" to="/forecasts">Forecasts</Link></div>
              {attention.length === 0 ? <p className="soft">No active alerts. The board refreshes while this page is open.</p> : (
                <ul className="feed">
                  {attention.map((a, i) => (
                    <li key={`${a.code}-${a.ts}-${i}`}>
                      <span className="badge"><Icon name={a.icon} /></span>
                      <span>
                        <Link to={`/lots/${a.code}`}><strong>{a.code}</strong></Link>
                        <span className="small soft"> {a.text}</span>
                      </span>
                      <span className="tiny soft num">{a.ts ? when(a.ts) : 'now'}</span>
                    </li>
                  ))}
                </ul>
              )}
            </aside>
          </section>
        </>
      )}
    </div>
  );
}

const ORDER = { risk: 0, watch: 1, fresh: 2, unknown: 3 };
const rank = (v: LotView) => ORDER[v.estimate.state] * 1e4 + v.estimate.days_left_low / Math.max(1, v.profile.shelf_days);

function Stat({ icon, label, value }: { icon: 'truck' | 'building-2' | 'store-2'; label: string; value: number }) {
  return (
    <div className="card stat stack" style={{ gap: 'var(--s-2)' }}>
      <Icon name={icon} />
      <span className="big">{value}</span>
      <span className="small">{label}</span>
    </div>
  );
}

