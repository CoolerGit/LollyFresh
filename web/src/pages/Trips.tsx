import { useMemo, useRef, useState } from 'react';
import { api, f1, Link, navigate, STATE_LABEL, useData, useToast, type Location, type LotView } from '../lib.tsx';
import { Empty, ErrorCard, Field, Icon, Skeletons } from '../ui.tsx';

/** Driver home has exactly two jobs: record an active mission, or collect one that warehouse has
 * already received and stored.  It deliberately excludes inventory and forecasting controls. */
export function Trips() {
  const toast = useToast();
  const { data, error, loading, reload } = useData<LotView[]>('/api/lots', 8000);
  const { data: locations } = useData<Location[]>('/api/locations');
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<LotView | null>(null);
  const [driver, setDriver] = useState(localStorage.getItem('lf.driver') ?? '');
  const [destination, setDestination] = useState('');
  const [device, setDevice] = useState(localStorage.getItem('lf.device') ?? '');
  const [simulated, setSimulated] = useState(true);
  const [busy, setBusy] = useState(false);
  const me = (localStorage.getItem('lf.driver') ?? '').trim();
  const retailers = useMemo(() => (locations ?? []).filter((location) => location.type === 'retailer'), [locations]);
  const live = (data ?? []).filter((v) => v.lot.status === 'in_transit' && v.open_segment);
  const mine = me ? live.filter((v) => (v.open_segment!.driver_name ?? '').toLowerCase() === me.toLowerCase()) : live;
  const pickups = (data ?? []).filter((v) => v.lot.status === 'in_storage').sort((a, b) => a.estimate.days_left_low - b.estimate.days_left_low);

  function openPickup(v: LotView) {
    setSelected(v);
    setDestination(retailers[0]?.name ?? '');
    setDriver((current) => current || me);
    dialog.current?.showModal();
  }

  async function startRetailLeg(event: React.FormEvent) {
    event.preventDefault();
    if (!selected || busy) return;
    if (!driver.trim() || !destination || (!simulated && !device.trim())) {
      toast('Choose a retailer and enter the driver. A real sensor ID is required only outside simulation.', true);
      return;
    }
    setBusy(true);
    try {
      await api<LotView>(`/api/lots/${selected.lot.code}/leg2`, {
        body: { driver, destination, device_id: device, simulated, actor_role: 'driver', actor_name: driver.trim() },
      });
      localStorage.setItem('lf.driver', driver);
      if (!simulated) localStorage.setItem('lf.device', device);
      dialog.current?.close();
      toast(`Retail delivery for ${selected.lot.code} started.`);
      navigate(`/trip/${selected.lot.code}`);
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  }

  if (error && !data) return <ErrorCard message={error} onRetry={reload} />;
  const create = <Link className="btn primary" to="/new"><Icon name="add" />Create mission</Link>;

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <p className="small soft">Driver workspace</p>
          <h1>{me ? `${me}'s missions` : 'My missions'}</h1>
          <p className="soft">Record an active crate, or collect a lot that warehouse has made ready for delivery.</p>
        </div>
        {create}
      </div>

      {loading && !data ? <Skeletons n={3} /> : <>
        <section className="stack" aria-labelledby="active-h">
          <div className="row" style={{ justifyContent: 'space-between' }}><h2 id="active-h">Active journeys</h2><span className="small soft">{mine.length} open</span></div>
          {mine.length === 0 ? <Empty title="No active journeys" action={create}>Create a farm pickup or start one of the warehouse deliveries below.</Empty>
            : <div className="grid grid-2">{mine.map((v, index) => <TripCard key={v.lot.id} v={v} index={index} />)}</div>}
        </section>

        <section className="stack" aria-labelledby="pickup-h">
          <div className="row" style={{ justifyContent: 'space-between' }}><div><h2 id="pickup-h">Ready at the warehouse</h2><p className="small soft">Warehouse has received and stored these lots. Drivers start the next journey.</p></div><span className="small soft">{pickups.length} ready</span></div>
          {pickups.length === 0 ? <p className="soft">No lots are ready for pickup yet. They appear here after Warehouse records storage.</p>
            : <div className="grid grid-2">{pickups.map((v) => <PickupCard key={v.lot.id} v={v} onStart={() => openPickup(v)} />)}</div>}
        </section>
      </>}

      <dialog ref={dialog} aria-labelledby="retail-leg-h">
        <form className="stack" onSubmit={startRetailLeg}>
          <div className="card-head" style={{ marginBottom: 0 }}>
            <div><p className="small soft">Driver pickup</p><h2 id="retail-leg-h">Start retailer delivery</h2></div>
            <button type="button" className="btn iconbtn small" aria-label="Close" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
          </div>
          {selected && <div className="card quiet"><strong>{selected.lot.code}</strong> · {selected.lot.produce_name}, {selected.lot.quantity} {selected.lot.unit}<br /><span className="small soft">Collected from {selected.lot.origin}. Current range: {selected.estimate.state === 'unknown' ? 'awaiting data' : `${f1(selected.estimate.days_left_low)} to ${f1(selected.estimate.days_left_high)} days`}.</span></div>}
          <Field id="pickup-retailer" label="Deliver to">
            <select id="pickup-retailer" className="input" value={destination} onChange={(event) => setDestination(event.target.value)} disabled={!retailers.length}>
              {!retailers.length && <option value="">Loading retailers…</option>}
              {retailers.map((location) => <option key={location.id} value={location.name}>{location.name}</option>)}
            </select>
          </Field>
          <Field id="pickup-driver" label="Driver"><input id="pickup-driver" className="input" value={driver} onChange={(event) => setDriver(event.target.value)} autoComplete="name" required /></Field>
          <label className="row" style={{ justifyContent: 'flex-start' }}>
            <input type="checkbox" checked={simulated} onChange={(event) => setSimulated(event.target.checked)} />
            <span><strong>Use simulated conditions</strong><br /><span className="small soft">The condition record is still saved when you arrive.</span></span>
          </label>
          {!simulated && <Field id="pickup-device" label="Sensor ID"><input id="pickup-device" className="input" value={device} onChange={(event) => setDevice(event.target.value)} placeholder="LOLLY-07" spellCheck={false} required /></Field>}
          <button className="btn primary block" disabled={busy || !retailers.length}><Icon name="truck" />{busy ? 'Starting…' : 'Start retailer journey'}</button>
        </form>
      </dialog>
    </div>
  );
}

function TripCard({ v, index }: { v: LotView; index: number }) {
  const { lot, estimate: e } = v;
  return (
    <Link to={`/trip/${lot.code}`} className={`ticket state-${e.state} lot-enter`} style={{ animationDelay: `${Math.min(index, 10) * 40}ms` }} aria-label={`Open ${lot.code}`}>
      <div className="top"><span className="code" translate="no">{lot.code}</span><span className="chip plain">{STATE_LABEL[e.state]}</span></div>
      <div className="produce">{lot.produce_name}, {lot.quantity} {lot.unit}</div>
      <div className="route"><span>{lot.origin}</span><span aria-hidden="true">→</span><strong>{lot.destination}</strong></div>
      <div className="days">{e.state === 'unknown' ? '–' : f1(e.days_left_low)}<small>{e.state === 'unknown' ? 'waiting for conditions' : 'days left'}</small></div>
      <div className="perf" aria-hidden="true" />
      <span className="btn small live" aria-hidden="true"><Icon name="heartbeat" />Open mission</span>
    </Link>
  );
}

function PickupCard({ v, onStart }: { v: LotView; onStart: () => void }) {
  const { lot, estimate: e } = v;
  return (
    <article className={`ticket state-${e.state}`}>
      <div className="top"><span className="code" translate="no">{lot.code}</span><span className="chip plain">Ready</span></div>
      <div className="produce">{lot.produce_name}, {lot.quantity} {lot.unit}</div>
      <p className="small soft">From {lot.destination}. Warehouse has recorded storage and kept the full history.</p>
      <div className="days">{e.state === 'unknown' ? '–' : f1(e.days_left_low)}<small>{e.state === 'unknown' ? 'awaiting data' : 'days left'}</small></div>
      <button className="btn primary block" onClick={onStart}><Icon name="truck" />Start retailer delivery</button>
    </article>
  );
}
