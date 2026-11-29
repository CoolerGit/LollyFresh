import { useRef, useState } from 'react';
import type { Estimate, Segment, SegmentResult } from '../../../shared/types.ts';
import { onionMassLossRate, studyFor, tomatoFirmnessRate } from '../../../shared/studies.ts';
import { api, daysText, duration, f0, f1, Link, LEG_LABEL, navigate, pct, STATE_LABEL, STATUS_LABEL, useData, useRole, useToast, type LotView } from '../lib.tsx';
import { QualityChart, TempChart } from '../chart.tsx';
import { ErrorCard, Field, Icon, Skeletons } from '../ui.tsx';
import { ProfileCard } from './Profiles.tsx';

export function LotDetail({ code }: { code: string }) {
  const { data: v, error, reload, setData } = useData<LotView>(`/api/lots/${code}`, 8000);
  if (error && !v) return <ErrorCard message={error} onRetry={reload} />;
  if (!v) return <Skeletons n={3} />;
  return <Detail v={v} onChange={(nv) => (nv ? setData(nv) : reload())} />;
}

function Detail({ v, onChange }: { v: LotView; onChange: (v?: LotView) => void }) {
  const { lot, estimate: e, profile } = v;
  const segs = v.segments ?? [];
  const transits = segs.filter((s) => s.kind === 'transit');
  const [leg, setLeg] = useState(Math.max(0, transits.length - 1));
  const shown = transits[leg];
  const shownResult = e.segments.find((r) => r.segment_id === shown?.id);

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <p className="small"><Link to="/lots">Lots</Link> / {lot.code}{v.parent && <> (split from <Link to={`/lots/${v.parent.code}`}>{v.parent.code}</Link>)</>}</p>
          <h1>{lot.produce_name}</h1>
          <p className="soft">{lot.quantity} {lot.unit} from {lot.origin} to {lot.destination}. {STATUS_LABEL[lot.status]}.</p>
        </div>
        <Actions v={v} onChange={onChange} />
      </div>
      {v.shared_with?.length ? <div className="card quiet"><strong>Shared-sensor shipment.</strong> This lot is using the same crate-environment readings as {v.shared_with.join(', ')}. Its freshness forecast is still calculated with this lot’s own produce profile.</div> : null}

      <section className="grid grid-12" aria-label="Estimate">
        <div className={`hero-figure hero-enter span-5 state-${e.state}`}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="chip plain">{STATE_LABEL[e.state]}</span>
            <span className="display">{lot.code}</span>
          </div>
          <span className="value">{e.state === 'unknown' ? '–' : f1(e.days_left_low)}</span>
          <p style={{ fontWeight: 500 }}>{e.state === 'unknown' ? 'No readings yet.' : `${daysText(e)} left at ${profile.ref_temp_c} °C.`}</p>
          {e.dispatch_by_ts && <p className="small"><strong>Dispatch or sell by {DAY.format(e.dispatch_by_ts)}.</strong> Keeps a working buffer of shelf life in hand. Not a food-safety date.</p>}
          {e.chill_min >= 1 && <p className="small"><strong>{f0(e.chill_min)} minutes below {profile.chill_below_c} °C.</strong> Check for chilling injury.</p>}
        </div>
        <div className="span-7 grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 'var(--s-3)' }}>
          <div className="card stat stack" style={{ gap: 'var(--s-2)' }}>
            <span className="small">Likely unsellable</span>
            <span className="big">{e.state === 'unknown' ? '–' : f0(e.spoiled_qty_high)}</span>
            <span className="small soft">{e.state === 'unknown' || f0(e.spoiled_qty_low) === f0(e.spoiled_qty_high) ? lot.unit : `${f0(e.spoiled_qty_low)} to ${f0(e.spoiled_qty_high)} ${lot.unit}`}</span>
          </div>
          <div className="card stat stack" style={{ gap: 'var(--s-2)' }}>
            <span className="small">Shelf life used</span>
            <span className="big">{pct(Math.min(1, e.consumed_high))}</span>
            <span className="small soft">{pct(Math.min(1, e.consumed_low))} best case</span>
          </div>
          <div className="card stack span-12" style={{ gridColumn: '1 / -1', gap: 'var(--s-2)' }}>
            <h3>Where the shelf life went</h3>
            <Meter e={e} ageDays={lot.initial_age_days} shelfDays={profile.shelf_days} />
          </div>
        </div>
      </section>

      <section className="grid grid-12">
        <div className="card span-8 stack">
          <div className="card-head" style={{ marginBottom: 0 }}>
            <h2>Temperature on the road</h2>
            {transits.length > 1 && (
              <div className="seg" role="group" aria-label="Choose leg">
                {transits.map((s, i) => <button key={s.id} aria-pressed={i === leg} onClick={() => setLeg(i)}>{s.leg ? LEG_LABEL[s.leg] : `Leg ${i + 1}`}</button>)}
              </div>
            )}
          </div>
          {shown ? <TempChart readings={shown.readings} events={shownResult?.events ?? []} refTemp={profile.ref_temp_c} label={shown.leg ? LEG_LABEL[shown.leg] : 'Trip'} />
            : <p className="soft">No transport legs recorded yet.</p>}
          {shownResult?.temp && (
            <p className="small soft num">Near the produce: {f1(shownResult.temp.min)} to {f1(shownResult.temp.max)} °C, mean {f1(shownResult.temp.mean)} °C. Ideal is {profile.ref_temp_c} °C.</p>
          )}
          {shown && shownResult && <><h3>Conservative quality forecast</h3><QualityChart readings={shown.readings} events={shownResult.events} profile={profile} priorUsed={Math.max(0, e.consumed_high - shownResult.consumed_high)} /><p className="small soft">Each point is calculated from the timestamped sensor interval. Tap a point for its forecast quality-hours used.</p></>}
        </div>
        <aside className="card span-4 stack" aria-labelledby="journey-h">
          <h2 id="journey-h">Journey</h2>
          <Journey segs={segs} results={e.segments} status={lot.status} />
          {v.children && v.children.length > 0 && (
            <div className="stack" style={{ gap: 'var(--s-2)' }}>
              <h3>Split into</h3>
              {v.children.map((c) => <Link key={c.code} className="btn small" to={`/lots/${c.code}`}>{c.code}: {c.quantity} {c.unit} to {c.destination}</Link>)}
            </div>
          )}
        </aside>
      </section>

      <section className="grid grid-cards">
        <Conditions e={e} />
        <Summary code={lot.code} stamp={`${lot.status}-${Math.round(e.days_left_low * 10)}`} />
        <ProfileCard p={profile} />
        <div className="card stack">
          <h3>How this was worked out</h3>
          <p className="small num">Measured {duration(e.measured_min)}. No readings {duration(e.unknown_min)}. Assumed storage {duration(e.assumed_min)}.</p>
          <details className="more">
            <summary>Assumptions and limits</summary>
            <ul className="small">
              {e.assumptions.map((a) => <li key={a}>{a}</li>)}
              {e.unsupported.map((a) => <li key={a}>{a}</li>)}
            </ul>
            <Study v={v} />
          </details>
        </div>
      </section>
    </div>
  );
}

function Meter({ e, ageDays, shelfDays }: { e: Estimate; ageDays: number; shelfDays: number }) {
  const mid = (r: SegmentResult) => (r.consumed_low + r.consumed_high) / 2;
  const parts = [{ key: 'age', w: ageDays / shelfDays, cls: 'm-age', label: 'Before pickup' }]
    .concat(e.segments.map((r, i) => ({ key: String(r.segment_id ?? i), w: mid(r), cls: r.kind === 'transit' ? 'm-transit' : 'm-storage', label: r.kind === 'transit' ? 'Transport' : 'Storage' })));
  const used = parts.reduce((a, p) => a + p.w, 0);
  const scale = Math.max(1, used);
  return (
    <>
      <div className="meter meter-enter" role="img" aria-label={`${pct(Math.min(1, used))} of shelf life used: ${parts.filter((p) => p.w > 0).map((p) => `${p.label} ${pct(p.w)}`).join(', ')}.`}>
        {parts.filter((p) => p.w > 0.001).map((p) => <span key={p.key} className={p.cls} style={{ width: `${(p.w / scale) * 100}%` }} />)}
      </div>
      <div className="legend">
        <span><i style={{ background: 'var(--blush)' }} />Before pickup</span>
        <span><i style={{ background: 'var(--risk)' }} />Transport</span>
        <span><i style={{ background: 'var(--watch)' }} />Storage</span>
        <span><i style={{ background: 'var(--card)' }} />Left</span>
      </div>
    </>
  );
}

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });

/** Everything the other sensors saw. Shown beside the estimate, never folded into the days. */
function Conditions({ e }: { e: Estimate }) {
  const total = (k: 'low' | 'high') => e.segments.reduce((a, s) => a + s.rh_min_by_band[k], 0);
  const bright = e.segments.reduce((a, s) => a + s.light_min.bright, 0);
  const dim = e.segments.reduce((a, s) => a + s.light_min.dim, 0);
  const rows: [string, string][] = [
    ['Crate air vs stem, 3 °C or more apart', duration(e.gradient_min)],
    ['Humidity too dry', duration(total('low'))],
    ['Humidity too wet', duration(total('high'))],
    ['Light: bright / dim', `${duration(bright)} / ${duration(dim)}`],
    ['Knocks and tilts', String(e.events)],
  ];
  if (e.greening_used !== null) {
    const g = Math.min(1, e.greening_used);
    rows.push(['Folva greening benchmark used', g > 0 && g < 0.1 ? `${(g * 100).toFixed(1)}%` : pct(g)]);
  }
  const cost = (v: number) => `${(v * 100).toFixed(v > 0 && v < .001 ? 2 : 1)}% (${(v * 24).toFixed(1)} quality-hours per configured shelf-life day)`;
  rows.push(['Humidity forecast adjustment', cost(e.signal_used.humidity)], ['Light forecast adjustment', cost(e.signal_used.light)], ['Handling forecast adjustment', cost(e.signal_used.handling)], ['Sustained gradient adjustment', cost(e.signal_used.gradient)]);
  return (
    <div className="card stack">
      <h3>Other conditions</h3>
      <dl className="small" style={{ margin: 0, display: 'grid', gap: 'var(--s-2)' }}>
        {rows.map(([k, v]) => <div key={k} className="row" style={{ justifyContent: 'space-between' }}><dt>{k}</dt><dd className="num" style={{ margin: 0 }}>{v}</dd></div>)}
      </dl>
      <p className="small soft">All signals now contribute to the conservative forecast. Temperature is evidence-based; the other adjustments are capped kit-calibration defaults, shown here so they can be challenged and tuned.</p>
    </div>
  );
}

function Journey({ segs, results, status }: { segs: Segment[]; results: SegmentResult[]; status: string }) {
  const steps: { title: string; detail: string; state: 'done' | 'now' | 'next'; icon: 'truck' | 'building-2' | 'store-2' }[] = segs.map((s) => {
    const r = results.find((x) => x.segment_id === s.id);
    const used = r ? pct((r.consumed_low + r.consumed_high) / 2) : '–';
    const len = duration(((s.ended_at ?? Date.now()) - s.started_at) / 60_000);
    return s.kind === 'transit'
      ? { title: s.leg ? LEG_LABEL[s.leg] : 'Transport', detail: `${len}, ${used} of shelf life. Driver ${s.driver_name ?? 'unknown'}, sensor ${s.device_id}.`, state: s.ended_at ? 'done' : 'now', icon: 'truck' }
      : { title: 'Factory storage', detail: `${len} at ${s.assumed_temp_c} °C (entered, not measured), ${used} of shelf life.`, state: s.ended_at ? 'done' : 'now', icon: 'building-2' };
  });
  const hasLeg2 = segs.some((s) => s.leg === 'factory_retail');
  if (!segs.some((s) => s.kind === 'storage') && !hasLeg2 && status !== 'at_retail') steps.push({ title: 'Factory storage', detail: 'Not yet.', state: 'next', icon: 'building-2' });
  if (!hasLeg2 && status !== 'at_retail') steps.push({ title: LEG_LABEL.factory_retail, detail: 'Not yet.', state: 'next', icon: 'truck' });
  steps.push({ title: 'At the retailer', detail: status === 'at_retail' ? 'Delivered.' : 'Not yet.', state: status === 'at_retail' ? 'done' : 'next', icon: 'store-2' });
  return (
    <ol className="timeline">
      {steps.map((s, i) => (
        <li key={i}>
          <span className={`dot ${s.state === 'next' ? '' : s.state}`}><Icon name={s.state === 'done' ? 'check' : s.icon} /></span>
          <div><strong>{s.title}</strong><p className="small soft">{s.detail}</p></div>
        </li>
      ))}
    </ol>
  );
}

function Summary({ code, stamp }: { code: string; stamp: string }) {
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

function Study({ v }: { v: LotView }) {
  const key = studyFor(v.lot.produce_name);
  if (!key) return null;
  const transit = v.estimate.segments.filter((s) => s.kind === 'transit');
  const mins = transit.reduce((a, s) => a + s.measured_min, 0);
  let text = '';
  if (key === 'tomato') {
    const temps = transit.flatMap((s) => (s.temp ? [s.temp.mean] : []));
    const mean = temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : null;
    const r = mean !== null ? tomatoFirmnessRate(mean) : null;
    text = r ? `Kathimba et al. (2022) pooled firmness data put ${duration(mins)} at a mean ${f1(mean!)} °C at about ${(r.rate * mins).toFixed(3)} percentage points of firmness lost${r.interpolated ? ' (interpolated)' : ''}.`
      : 'Outside the 4 to 25 °C range of the tomato firmness study, so no firmness figure.';
  } else if (key === 'potato') {
    const bright = transit.reduce((a, s) => a + s.light_min.bright, 0);
    const used = Math.min(1, v.estimate.greening_used ?? 0);
    text = `Folva potatoes in the Larsen and Molteberg (2022) study went unacceptably green after 32 lit hours at 20 °C and 144 at 6 °C. This crate logged ${duration(bright)} of bright light, about ${(used * 100).toFixed(1)}% of that benchmark at the temperatures it saw. The photoresistor is not calibrated to the study's lighting.`;
  } else {
    const r = onionMassLossRate(v.lot.initial_age_days);
    text = r !== null ? `Red Creole storage data give about ${(r * mins).toFixed(4)} percentage points of mass lost over ${duration(mins)}, under the study's 2 °C and 75% humidity, not this crate's.` : 'Beyond day 150 of the onion study, so no mass-loss figure.';
  }
  return <div className="card quiet flat small"><strong>Study reference.</strong> {text}</div>;
}

// ---------- actions by role ----------
function Actions({ v, onChange }: { v: LotView; onChange: (v?: LotView) => void }) {
  const { role } = useRole();
  const toast = useToast();
  const { lot, estimate: e } = v;
  const store = useRef<HTMLDialogElement>(null);
  const split = useRef<HTMLDialogElement>(null);
  const leg2 = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);

  async function run(path: string, body: unknown, done: string, dlg?: HTMLDialogElement | null) {
    setBusy(true);
    try {
      const res = await api<any>(`/api/lots/${lot.code}/${path}`, { body });
      dlg?.close();
      toast(done);
      if (res.codes) navigate(`/lots/${res.codes[0]}`); else onChange(res);
    } catch (err) { toast((err as Error).message, true); } finally { setBusy(false); }
  }

  const atFactory = lot.status === 'arrived' || lot.status === 'in_storage';
  const buttons = [];
  if (lot.status === 'in_transit') buttons.push(<Link key="trip" className="btn live" to={`/trip/${lot.code}`}><Icon name="bluetooth" />Open live trip</Link>);
  if (role === 'factory' && lot.status === 'arrived') buttons.push(<button key="store" className="btn primary" onClick={() => store.current?.showModal()}><Icon name="building-2" />Receive and store</button>);
  if (role === 'factory' && atFactory) {
    buttons.push(<button key="split" className="btn" onClick={() => split.current?.showModal()}><Icon name="git-branch" />Split lot</button>);
    buttons.push(<button key="leg2" className="btn" onClick={() => leg2.current?.showModal()}><Icon name="truck" />Send to retailer</button>);
  }
  if (role === 'retailer' && lot.status === 'in_transit' && v.open_segment?.leg === 'factory_retail')
    buttons.push(<button key="recv" className="btn primary" disabled={busy} onClick={() => run('end-trip', {}, `${lot.code} received.`)}><Icon name="store-2" />Mark received</button>);
  if (role === 'retailer' && lot.status === 'at_retail' && e.state !== 'unknown')
    buttons.push(<span key="sell" className={`chip state-${e.state}`} style={{ minHeight: 44, padding: '0 var(--s-4)' }}>Sell within {f0(Math.floor(e.days_left_low))} days</span>);

  const form = (dlg: React.RefObject<HTMLDialogElement | null>, title: string, children: React.ReactNode, submit: string, onSubmit: (fd: FormData) => void) => (
    <dialog ref={dlg} aria-label={title}>
      <form className="stack" onSubmit={(ev) => { ev.preventDefault(); onSubmit(new FormData(ev.currentTarget)); }}>
        <div className="card-head" style={{ marginBottom: 0 }}>
          <h2>{title}</h2>
          <button type="button" className="btn iconbtn small" aria-label="Close" onClick={() => dlg.current?.close()}><Icon name="close" /></button>
        </div>
        {children}
        <button className="btn primary" type="submit" disabled={busy}>{submit}</button>
      </form>
    </dialog>
  );

  return (
    <div className="row">
      {buttons}
      {form(store, `Store ${lot.code}`, (
        <Field id="st-temp" label="Storage temperature (°C)" help={`This produce keeps best at ${v.profile.ref_temp_c} °C. Storage time is counted at this temperature, not measured.`}>
          <input id="st-temp" name="t" className="input" inputMode="decimal" defaultValue={v.profile.ref_temp_c} required />
        </Field>
      ), 'Start storage', (fd) => run('store', { assumed_temp_c: Number(fd.get('t')) }, `${lot.code} is in storage.`, store.current))}
      {form(split, `Split ${lot.code}`, <SplitFields total={lot.quantity} unit={lot.unit} />, 'Split lot', (fd) => {
        const parts = [0, 1, 2].map((i) => ({ quantity: Number(fd.get(`q${i}`)), destination: String(fd.get(`d${i}`) ?? '') })).filter((p) => p.quantity > 0 || p.destination);
        run('split', { parts }, `${lot.code} split into ${parts.length} lots. Each keeps the journey so far.`, split.current);
      })}
      {form(leg2, `Send ${lot.code} to a retailer`, (
        <>
          <Field id="l2-dest" label="Retailer"><input id="l2-dest" name="dest" className="input" defaultValue={lot.destination.includes('packhouse') ? '' : lot.destination} required /></Field>
          <div className="split2">
            <Field id="l2-driver" label="Driver"><input id="l2-driver" name="driver" className="input" required /></Field>
            <Field id="l2-dev" label="Sensor ID"><input id="l2-dev" name="dev" className="input" required spellCheck={false} /></Field>
          </div>
        </>
      ), 'Start retail trip', (fd) => run('leg2', { destination: fd.get('dest'), driver: fd.get('driver'), device_id: fd.get('dev') }, `${lot.code} is on the way to the retailer.`, leg2.current))}
    </div>
  );
}

function SplitFields({ total, unit }: { total: number; unit: string }) {
  return (
    <>
      <p className="small soft">The lot has {total} {unit}. Parts must add up to {total} {unit}. Each part keeps the full history so far. Leave the third row empty for a two-way split.</p>
      {[0, 1, 2].map((i) => (
        <div key={i} className="split2">
          <Field id={`sp-q${i}`} label={`Part ${i + 1} quantity`}><input id={`sp-q${i}`} name={`q${i}`} className="input" inputMode="decimal" defaultValue={i < 2 ? total / 2 : ''} /></Field>
          <Field id={`sp-d${i}`} label="Going to"><input id={`sp-d${i}`} name={`d${i}`} className="input" /></Field>
        </div>
      ))}
    </>
  );
}

