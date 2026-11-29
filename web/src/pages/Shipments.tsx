import { useMemo, useState } from 'react';
import { actor, api, navigate, useData, useToast, type LotView } from '../lib.tsx';
import { Empty, ErrorCard, Field, Icon, Skeletons } from '../ui.tsx';

/** Starts a retail journey for co-located lots while preserving every lot's own profile/history. */
export function Shipments() {
  const toast = useToast();
  const { data, error, loading, reload } = useData<LotView[]>('/api/lots', 10_000);
  const available = useMemo(() => (data ?? []).filter((v) => ['arrived', 'in_storage'].includes(v.lot.status)), [data]);
  const [selected, setSelected] = useState<string[]>([]);
  const [device, setDevice] = useState(localStorage.getItem('lf.device') ?? '');
  const [driver, setDriver] = useState(localStorage.getItem('lf.driver') ?? '');
  const [destination, setDestination] = useState(localStorage.getItem('lf.destination') ?? '');
  const [busy, setBusy] = useState(false);
  const toggle = (code: string) => setSelected((xs) => xs.includes(code) ? xs.filter((x) => x !== code) : [...xs, code]);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (selected.length < 2) return toast('Choose at least two lots to share one sensor.', true);
    if (!device.trim() || !driver.trim()) return toast('Enter the sensor ID and driver.', true);
    setBusy(true);
    try {
      await api('/api/shipments', { body: { lot_codes: selected, device_id: device, driver, destination, ...actor('factory') } });
      localStorage.setItem('lf.device', device); localStorage.setItem('lf.driver', driver); localStorage.setItem('lf.destination', destination);
      toast(`${selected.length} lots are now being tracked in one shared environment.`);
      navigate(`/lots/${selected[0]}`);
    } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); }
  }
  if (error && !data) return <ErrorCard message={error} onRetry={reload} />;
  return <div className="stack-lg"><div className="page-head"><div><h1>Shared-sensor shipment</h1><p className="soft">Select co-located lots. One sensor’s readings are applied to every selected lot; crop-specific forecasts remain separate.</p></div></div>
    {loading && !data ? <Skeletons n={4} /> : available.length < 2 ? <Empty title="Need two warehouse lots">Receive or store at least two lots first. Normal single-lot trips still start from each lot page.</Empty> : <form className="grid grid-12" onSubmit={submit}>
      <section className="card stack span-7"><h2>Lots travelling together</h2>{available.map((v) => <label key={v.lot.code} className="row" style={{ justifyContent: 'flex-start' }}><input type="checkbox" checked={selected.includes(v.lot.code)} onChange={() => toggle(v.lot.code)} /><span><strong>{v.lot.produce_name}</strong> <span className="soft">{v.lot.code} · {v.lot.quantity} {v.lot.unit}</span></span></label>)}</section>
      <section className="card stack span-5"><h2>Journey</h2><Field id="shipment-device" label="Sensor ID" help="The stick must physically travel with every selected lot."><input id="shipment-device" className="input" value={device} onChange={(e) => setDevice(e.target.value)} placeholder="LOLLY-07" /></Field><Field id="shipment-driver" label="Driver"><input id="shipment-driver" className="input" value={driver} onChange={(e) => setDriver(e.target.value)} /></Field><Field id="shipment-destination" label="Destination (optional)"><input id="shipment-destination" className="input" value={destination} onChange={(e) => setDestination(e.target.value)} /></Field><button className="btn primary block" disabled={busy}><Icon name="truck" />{busy ? 'Starting…' : `Start shared trip (${selected.length})`}</button><p className="small soft">End the trip from any participating lot; all lots in this shared journey will arrive together.</p></section>
    </form>}
  </div>;
}
