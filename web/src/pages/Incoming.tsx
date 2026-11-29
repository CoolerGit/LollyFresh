import { useRef, useState } from 'react';
import { actor, api, day, daysText, f0, f1, Link, sellBy, STATE_LABEL, useData, useToast, when, type LotView } from '../lib.tsx';
import { CustodyTrail, Empty, ErrorCard, Field, Icon, Skeletons, Summary } from '../ui.tsx';

const isIncoming = (v: LotView) => v.lot.status === 'in_transit' && v.open_segment?.leg === 'factory_retail';

/** Retailer home: what is coming, what is on the shelf, and the date to sell each lot by. */
export function Incoming() {
  const { data, error, loading, reload } = useData<LotView[]>('/api/lots', 10_000);
  if (error && !data) return <ErrorCard message={error} onRetry={reload} />;
  const byDays = (a: LotView, b: LotView) => a.estimate.days_left_low - b.estimate.days_left_low;
  const onWay = (data ?? []).filter(isIncoming).sort(byDays);
  const inStore = (data ?? []).filter((v) => v.lot.status === 'at_retail').sort(byDays);
  const lastCode = localStorage.getItem('lf.lastLot');
  const handoff = lastCode ? [...onWay, ...inStore].find((v) => v.lot.code === lastCode) : undefined;

  const group = (title: string, lots: LotView[], empty: string) => (
    <section className="stack" aria-label={title}>
      <h2>{title} <span className="soft num">({lots.length})</span></h2>
      {lots.length === 0 ? <p className="soft">{empty}</p>
        : <div className="grid grid-2">{lots.map((v, i) => <RetailCard key={v.lot.id} v={v} index={i} />)}</div>}
    </section>
  );

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Incoming produce</h1>
          <p className="soft">What is on its way to you and what you have in store, with the date to sell each lot by.</p>
        </div>
      </div>
      {handoff && <section className="card quiet row" aria-label="Continue latest hand-off" style={{ justifyContent: 'space-between' }}>
        <span><strong>Latest hand-off:</strong> {handoff.lot.code} is {isIncoming(handoff) ? 'on the way to you' : 'in store'}.</span>
        <Link className="btn small" to={`/lots/${handoff.lot.code}`}>{isIncoming(handoff) ? 'Receive delivery' : 'Open lot'}</Link>
      </section>}
      {loading && !data ? <Skeletons n={4} /> : (onWay.length + inStore.length === 0) ? (
        <Empty title="Nothing addressed to you yet">Lots appear here as soon as the warehouse sends them.</Empty>
      ) : (
        <>
          {group('On the way', onWay, 'Nothing on the road to you right now.')}
          {group('In store', inStore, 'Nothing delivered yet.')}
        </>
      )}
    </div>
  );
}

function RetailCard({ v, index }: { v: LotView; index: number }) {
  const { lot, estimate: e } = v;
  const sb = sellBy(e);
  return (
    <Link to={`/lots/${lot.code}`} className={`ticket state-${e.state} lot-enter`} style={{ animationDelay: `${Math.min(index, 10) * 40}ms` }}
      aria-label={`${lot.produce_name}, ${lot.quantity} ${lot.unit}, ${sb ? `sell by ${day(sb)}` : 'no estimate yet'}`}>
      <div className="top">
        <span className="code" translate="no">{lot.code}</span>
        <span className="chip plain">{STATE_LABEL[e.state]}</span>
      </div>
      <div className="produce">{lot.produce_name}, {lot.quantity} {lot.unit}</div>
      <div className="days date">
        <small style={{ marginTop: 0, marginBottom: 'var(--s-1)' }}>Sell by</small>
        {sb ? day(sb) : '–'}
        <small>{sb ? `${f1(e.days_left_low)} to ${f1(e.days_left_high)} days left` : 'Waiting for readings'}</small>
      </div>
      <div className="perf" aria-hidden="true" />
      <div className="meta">
        <span>{isIncoming(v) ? `On the way from ${lot.origin}` : 'In store'}</span>
        {v.shared_with?.length ? <span>Shared environment</span> : null}
      </div>
    </Link>
  );
}

/** Retailer view: a completed driver hand-off, the saved arrival snapshot and sell-by guidance. */
export function RetailLot({ v, onChange }: { v: LotView; onChange: (v?: LotView) => void }) {
  const toast = useToast();
  const report = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const { lot, estimate: e, profile } = v;
  const sb = sellBy(e);
  const onWay = isIncoming(v);

  async function post(path: string, body: object, done: string) {
    setBusy(true);
    try {
      const res = await api<LotView>(`/api/lots/${lot.code}/${path}`, { body: { ...body, ...actor('retailer') } });
      report.current?.close();
      toast(done);
      onChange(res);
    } catch (err) { toast((err as Error).message, true); } finally { setBusy(false); }
  }

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <p className="small"><Link to="/">Incoming</Link> / <span translate="no">{lot.code}</span></p>
          <h1>{lot.produce_name}</h1>
          <p className="soft">{lot.quantity} {lot.unit} for {lot.destination}. {onWay ? `On the way from ${lot.origin}.` : 'In store.'}</p>
        </div>
        <div className="row"><button className="btn" onClick={() => report.current?.showModal()}><Icon name="warning" />Report a problem</button></div>
      </div>

      {v.shared_with?.length ? <div className="card quiet"><strong>Shared environment.</strong> This lot travelled with {v.shared_with.join(', ')} under one sensor. Its date still uses this produce's own profile.</div> : null}

      <section className="grid grid-12" aria-label="Sell-by estimate">
        <div className={`hero-figure hero-enter span-7 state-${e.state}`}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="chip plain">{STATE_LABEL[e.state]}</span>
            <span className="display" translate="no">{lot.code}</span>
          </div>
          <span className="small" style={{ fontWeight: 500 }}>Sell by</span>
          <span className="value date">{sb ? day(sb) : '–'}</span>
          <p style={{ fontWeight: 500 }}>{e.state === 'unknown' ? 'No readings yet, so no date.' : `${daysText(e)} left if kept at ${profile.ref_temp_c} °C.`}</p>
          {e.chill_min >= 1 && <p className="small"><strong>Spent {f0(e.chill_min)} minutes below {profile.chill_below_c} °C.</strong> Check for chilling damage before display.</p>}
        </div>
        <div className="span-5 grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 'var(--s-3)', alignContent: 'start' }}>
          <div className="card stat stack" style={{ gap: 'var(--s-2)' }}>
            <span className="small">Likely unsellable</span>
            <span className="big">{e.state === 'unknown' ? '–' : f0(e.spoiled_qty_high)}</span>
            <span className="small soft">{lot.unit} of {lot.quantity}</span>
          </div>
          <div className="card stat stack" style={{ gap: 'var(--s-2)' }}>
            <span className="small">Keep at</span>
            <span className="big">{profile.ref_temp_c}°</span>
            <span className="small soft">{profile.rh_min != null && profile.rh_max != null ? `${profile.rh_min} to ${profile.rh_max}% humidity` : 'Celsius'}</span>
          </div>
        </div>
      </section>

      {v.latest_snapshot && (
        <section className="card quiet stack" aria-label="Recorded arrival condition">
          <div className="card-head" style={{ marginBottom: 0 }}>
            <h2>Recorded at arrival</h2>
            <span className="chip plain">{v.latest_snapshot.source === 'simulated' ? 'Simulated mission' : 'Sensor mission'}</span>
          </div>
          <p className="small soft">Driver ended the transport at {when(v.latest_snapshot.recorded_at)}. This hand-off record does not change if later readings arrive.</p>
          <div className="split2 small">
            <div><strong>Freshness then</strong><br />{v.latest_snapshot.days_left_low == null ? 'No temperature reading recorded' : `${f1(v.latest_snapshot.days_left_low)} to ${f1(v.latest_snapshot.days_left_high ?? v.latest_snapshot.days_left_low)} days left`}</div>
            <div><strong>Last produce temperature</strong><br />{v.latest_snapshot.stem_c == null ? 'Not recorded' : `${f1(v.latest_snapshot.stem_c)} °C`}</div>
          </div>
        </section>
      )}

      <details className="more card">
        <summary>How we know</summary>
        <div className="grid grid-cards" style={{ marginTop: 'var(--s-3)' }}>
          <Summary code={lot.code} stamp={`${lot.status}-${Math.round(e.days_left_low * 10)}`} />
          <div className="card stack"><h3>Custody trail</h3><CustodyTrail events={v.custody} /></div>
        </div>
      </details>

      <dialog ref={report} aria-labelledby="rp-h">
        <form className="stack" onSubmit={(ev) => { ev.preventDefault(); post('report', { note: new FormData(ev.currentTarget).get('note') }, 'Problem recorded in the custody trail.'); }}>
          <div className="card-head" style={{ marginBottom: 0 }}>
            <h2 id="rp-h">Report a problem with {lot.code}</h2>
            <button type="button" className="btn iconbtn small" aria-label="Close" onClick={() => report.current?.close()}><Icon name="close" /></button>
          </div>
          <Field id="rp-note" label="What is wrong" help="For example: two crates crushed, produce warm on arrival. The warehouse sees this in the custody trail.">
            <textarea id="rp-note" name="note" className="input" rows={3} maxLength={300} required style={{ paddingTop: 'var(--s-2)' }} />
          </Field>
          <button className="btn primary" type="submit" disabled={busy}>Record problem</button>
        </form>
      </dialog>
    </div>
  );
}
