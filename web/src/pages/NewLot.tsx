import { useEffect, useMemo, useState } from 'react';
import type { Profile } from '../../../shared/types.ts';
import { api, navigate, useData, useToast, type Location, type LotView } from '../lib.tsx';
import { Field, Icon } from '../ui.tsx';
import { ProfileCard } from './Profiles.tsx';

type Form = {
  produce: string; quantity: string; unit: string; origin: string; destination: string;
  driver: string; device_id: string; initial_age_days: string;
};
const remembered = (key: string) => localStorage.getItem(`lf.${key}`) ?? '';

/** Driver-only first leg. Route choices come from the locations table rather than a frontend list. */
export function NewLot() {
  const toast = useToast();
  const { data: profiles } = useData<Profile[]>('/api/profiles');
  const { data: locations } = useData<Location[]>('/api/locations');
  const [f, setF] = useState<Form>({
    produce: '', quantity: '', unit: 'kg', origin: remembered('origin'), destination: remembered('destination'),
    driver: remembered('driver'), device_id: remembered('device'), initial_age_days: '',
  });
  const [simulated, setSimulated] = useState(true);
  const [errors, setErrors] = useState<Partial<Record<keyof Form, string>>>({});
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Profile | null | undefined>(undefined);
  const farms = useMemo(() => (locations ?? []).filter((location) => location.type === 'farm'), [locations]);
  const warehouses = useMemo(() => (locations ?? []).filter((location) => location.type === 'factory'), [locations]);

  useEffect(() => {
    if (!locations?.length) return;
    // A saved value from an earlier demo (for example the old "Factory" name) must never
    // leave a visually blank select whose stale value then fails server validation.
    const chosen = (value: string, options: Location[]) => options.some((location) => location.name === value) ? value : options[0]?.name || '';
    setF((current) => ({ ...current, origin: chosen(current.origin, farms), destination: chosen(current.destination, warehouses) }));
  }, [locations, farms, warehouses]);

  useEffect(() => {
    const name = f.produce.trim();
    if (name.length < 2) { setPreview(undefined); return; }
    const timer = setTimeout(() => api<Profile | null>('/api/profiles/resolve', { body: { name } }).then(setPreview).catch(() => setPreview(undefined)), 300);
    return () => clearTimeout(timer);
  }, [f.produce]);

  const set = (key: keyof Form) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setF({ ...f, [key]: event.target.value });
    if (errors[key]) setErrors({ ...errors, [key]: undefined });
  };

  function validate() {
    const next: typeof errors = {};
    if (!f.produce.trim()) next.produce = 'Choose or enter the produce in this crate.';
    const quantity = Number(f.quantity);
    if (!f.quantity || !Number.isFinite(quantity) || quantity <= 0) next.quantity = 'Enter a quantity above zero.';
    if (!f.origin) next.origin = 'Choose the farm.';
    if (!f.destination) next.destination = 'Choose the warehouse.';
    if (!f.driver.trim()) next.driver = 'Enter the driver name for this mission.';
    if (!simulated && !f.device_id.trim()) next.device_id = 'Enter the ID printed on the sensor stick.';
    const age = f.initial_age_days === '' ? 0 : Number(f.initial_age_days);
    if (!Number.isFinite(age) || age < 0 || age > 365) next.initial_age_days = 'Enter 0 to 365 days, or leave it blank.';
    setErrors(next);
    const first = Object.keys(next)[0] as keyof Form | undefined;
    if (first) document.getElementById(`mission-${first}`)?.focus();
    return !first;
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !validate()) return;
    setBusy(true);
    try {
      const v = await api<LotView>('/api/lots', {
        body: {
          ...f,
          quantity: Number(f.quantity),
          initial_age_days: f.initial_age_days === '' ? 0 : Number(f.initial_age_days),
          simulated,
          // The driver's typed name is the custody name.  Preview role is deliberately
          // separate from identity, so a stale localStorage name can never be recorded here.
          actor_role: 'driver',
          actor_name: f.driver.trim(),
        },
      });
      for (const key of ['origin', 'destination', 'driver'] as const) localStorage.setItem(`lf.${key}`, f[key]);
      if (!simulated) localStorage.setItem('lf.device', f.device_id);
      toast(`Mission ${v.lot.code} started. ${simulated ? 'Simulated conditions are running.' : 'Sensor recording is ready.'}`);
      navigate(`/trip/${v.lot.code}`);
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  }

  const input = (key: keyof Form, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input id={`mission-${key}`} className="input" value={f[key]} onChange={set(key)} aria-invalid={!!errors[key]}
      aria-describedby={errors[key] ? `mission-${key}-err` : props['aria-describedby']} {...props} />
  );

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <p className="small soft">Driver workspace</p>
          <h1>Create a mission</h1>
          <p className="soft">Start one crate’s farm-to-warehouse journey. The warehouse receives the same mission when you arrive.</p>
        </div>
      </div>
      <div className="grid grid-12">
        <form className="card stack span-7" onSubmit={submit} noValidate>
          <h2>What is travelling?</h2>
          <Field id="mission-produce" label="Produce" error={errors.produce} help="Tomato, Folva potato and Red Creole onion use research-backed profiles.">
            {input('produce', { list: 'produce-list', autoComplete: 'off', placeholder: 'Tomatoes' })}
          </Field>
          <datalist id="produce-list">{profiles?.map((profile) => <option key={profile.id} value={profile.name} />)}</datalist>
          <div className="split2">
            <Field id="mission-quantity" label="Quantity" error={errors.quantity}>{input('quantity', { inputMode: 'decimal', placeholder: '120' })}</Field>
            <Field id="mission-unit" label="Unit">
              <select id="mission-unit" className="input" value={f.unit} onChange={set('unit')}>
                <option value="kg">kg</option><option value="crates">crates</option><option value="units">units</option>
              </select>
            </Field>
          </div>
          <h2>Route</h2>
          <div className="split2">
            <Field id="mission-origin" label="From" error={errors.origin}>
              <select id="mission-origin" className="input" value={f.origin} onChange={set('origin')} disabled={!farms.length}>
                {!farms.length && <option value="">Loading farms…</option>}
                {farms.map((location) => <option key={location.id} value={location.name}>{location.name}</option>)}
              </select>
            </Field>
            <Field id="mission-destination" label="To" error={errors.destination}>
              <select id="mission-destination" className="input" value={f.destination} onChange={set('destination')} disabled={!warehouses.length}>
                {!warehouses.length && <option value="">Loading warehouses…</option>}
                {warehouses.map((location) => <option key={location.id} value={location.name}>{location.name}</option>)}
              </select>
            </Field>
          </div>
          <div className="split2">
            <Field id="mission-driver" label="Driver" error={errors.driver}>{input('driver', { autoComplete: 'name', placeholder: 'Your name' })}</Field>
            <Field id="mission-initial_age_days" label="Days since harvest" error={errors.initial_age_days}>{input('initial_age_days', { inputMode: 'decimal', placeholder: '0' })}</Field>
          </div>
          <label className="row" style={{ justifyContent: 'flex-start' }}>
            <input type="checkbox" checked={simulated} onChange={(event) => setSimulated(event.target.checked)} />
            <span><strong>Use simulated conditions</strong><br /><span className="small soft">Best for the demo while the sensor stick is being connected.</span></span>
          </label>
          {!simulated && <Field id="mission-device_id" label="Sensor ID" error={errors.device_id} help="Printed on the calibrated sensor stick.">
            {input('device_id', { autoComplete: 'off', placeholder: 'LOLLY-07', spellCheck: false })}
          </Field>}
          <button className="btn primary block" type="submit" disabled={busy || !locations}>
            <Icon name="truck" />{busy ? 'Starting mission…' : 'Start farm-to-warehouse mission'}
          </button>
        </form>
        <aside className="span-5 stack" aria-live="polite">
          <div className="card quiet stack">
            <h2>What happens next</h2>
            <ol className="timeline">
              <li><span className="dot now"><Icon name="truck" /></span><div><strong>Driver records the journey</strong><p className="small soft">Conditions update on the live trip screen.</p></div></li>
              <li><span className="dot"><Icon name="building-2" /></span><div><strong>Warehouse receives it</strong><p className="small soft">Arrival freshness is saved with the mission.</p></div></li>
              <li><span className="dot"><Icon name="store-2" /></span><div><strong>Retailer sees the proof</strong><p className="small soft">The final view includes condition history and sell-by guidance.</p></div></li>
            </ol>
          </div>
          {preview ? <><h2>Freshness profile</h2><ProfileCard p={preview} /></> : preview === null ? (
            <div className="card quiet stack"><h2>New produce</h2><p>A cautious profile will be created if no reference profile exists.</p></div>
          ) : (
            <div className="card quiet stack"><h2>Freshness estimate</h2><p>Produce temperature drives the shelf-life range. Other readings explain journey conditions for the next role.</p></div>
          )}
        </aside>
      </div>
    </div>
  );
}
