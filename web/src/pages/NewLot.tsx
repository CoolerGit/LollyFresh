import { useEffect, useState } from 'react';
import type { Profile } from '../../../shared/types.ts';
import { api, navigate, useData, useToast, type LotView } from '../lib.tsx';
import { Field, Icon } from '../ui.tsx';
import { ProfileCard } from './Profiles.tsx';

type Form = { produce: string; quantity: string; unit: string; origin: string; destination: string; driver: string; device_id: string; initial_age_days: string };
const remembered = (k: string) => localStorage.getItem(`lf.${k}`) ?? '';

export function NewLot() {
  const toast = useToast();
  const { data: profiles } = useData<Profile[]>('/api/profiles');
  const [f, setF] = useState<Form>({
    produce: '', quantity: '', unit: 'kg', origin: remembered('origin'), destination: remembered('destination'),
    driver: remembered('driver'), device_id: remembered('device'), initial_age_days: '',
  });
  const [errors, setErrors] = useState<Partial<Record<keyof Form, string>>>({});
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Profile | null | undefined>(undefined);

  // Preview the matched profile without creating one (the AI lookup happens on submit).
  useEffect(() => {
    const name = f.produce.trim();
    if (name.length < 2) { setPreview(undefined); return; }
    const t = setTimeout(() => api<Profile | null>('/api/profiles/resolve', { body: { name } }).then(setPreview).catch(() => setPreview(undefined)), 300);
    return () => clearTimeout(t);
  }, [f.produce]);

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setF({ ...f, [k]: e.target.value });
    if (errors[k]) setErrors({ ...errors, [k]: undefined });
  };

  function validate() {
    const e: typeof errors = {};
    if (!f.produce.trim()) e.produce = 'Enter what is in the crate, for example "Tomatoes".';
    const q = Number(f.quantity);
    if (!f.quantity || !Number.isFinite(q) || q <= 0) e.quantity = 'Enter a quantity above zero.';
    if (!f.origin.trim()) e.origin = 'Enter where you are picking up from.';
    if (!f.destination.trim()) e.destination = 'Enter where the lot is going.';
    if (!f.driver.trim()) e.driver = 'Enter your name so the next stage knows who carried it.';
    if (!f.device_id.trim()) e.device_id = 'Enter the ID printed on the lollipop sensor.';
    const a = f.initial_age_days === '' ? 0 : Number(f.initial_age_days);
    if (!Number.isFinite(a) || a < 0 || a > 365) e.initial_age_days = 'Enter 0 to 365 days, or leave it blank.';
    setErrors(e);
    const first = Object.keys(e)[0];
    if (first) document.getElementById(`nl-${first}`)?.focus();
    return !first;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !validate()) return;
    setBusy(true);
    try {
      const v = await api<LotView>('/api/lots', { body: { ...f, quantity: Number(f.quantity), initial_age_days: f.initial_age_days === '' ? 0 : Number(f.initial_age_days) } });
      for (const k of ['origin', 'destination', 'driver'] as const) localStorage.setItem(`lf.${k}`, f[k]);
      localStorage.setItem('lf.device', f.device_id);
      toast(`Lot ${v.lot.code} created. Recording has started.`);
      navigate(`/trip/${v.lot.code}`);
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  }

  const input = (k: keyof Form, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input id={`nl-${k}`} className="input" value={f[k]} onChange={set(k)} aria-invalid={!!errors[k]}
      aria-describedby={errors[k] ? `nl-${k}-err` : props['aria-describedby']} {...props} />
  );

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>New lot</h1>
          <p className="soft">Load the crate, push the lollipop sensor in, then tell us what you are carrying.</p>
        </div>
      </div>
      <div className="grid grid-12">
        <form className="card stack span-7" onSubmit={submit} noValidate>
          <Field id="nl-produce" label="Produce" error={errors.produce} help="Pick from the list or type anything. New produce gets a profile automatically.">
            {input('produce', { list: 'produce-list', autoComplete: 'off', placeholder: 'Tomatoes', 'aria-describedby': 'nl-produce-help' })}
          </Field>
          <datalist id="produce-list">{profiles?.map((p) => <option key={p.id} value={p.name} />)}</datalist>
          <div className="split2">
            <Field id="nl-quantity" label="Quantity" error={errors.quantity}>
              {input('quantity', { inputMode: 'decimal', placeholder: '120' })}
            </Field>
            <Field id="nl-unit" label="Unit">
              <select id="nl-unit" className="input" value={f.unit} onChange={set('unit')}>
                <option value="kg">kg</option><option value="crates">crates</option><option value="units">units</option>
              </select>
            </Field>
          </div>
          <Field id="nl-origin" label="Picking up from" error={errors.origin}>{input('origin', { autoComplete: 'off', placeholder: 'Cameron Highlands farm' })}</Field>
          <Field id="nl-destination" label="Delivering to" error={errors.destination}>{input('destination', { autoComplete: 'off', placeholder: 'Johor packhouse' })}</Field>
          <div className="split2">
            <Field id="nl-driver" label="Driver" error={errors.driver}>{input('driver', { autoComplete: 'name' })}</Field>
            <Field id="nl-device_id" label="Sensor ID" error={errors.device_id} help="Printed on the stick.">
              {input('device_id', { autoComplete: 'off', placeholder: 'LOLLY-07', spellCheck: false, 'aria-describedby': 'nl-device_id-help' })}
            </Field>
          </div>
          <Field id="nl-initial_age_days" label="Days since harvest (optional)" error={errors.initial_age_days} help="Leave blank if it was picked today.">
            {input('initial_age_days', { inputMode: 'decimal', placeholder: '0', 'aria-describedby': 'nl-initial_age_days-help' })}
          </Field>
          <button className="btn primary block" type="submit" disabled={busy}>
            <Icon name="truck" />{busy ? 'Creating lot…' : 'Create lot and start trip'}
          </button>
        </form>
        <aside className="span-5 stack" aria-live="polite">
          {preview ? (
            <>
              <h2>Profile we will use</h2>
              <ProfileCard p={preview} />
            </>
          ) : preview === null ? (
            <div className="card quiet stack">
              <h2>New produce</h2>
              <p>No profile for "{f.produce.trim()}" yet. When you create the lot we will ask the AI provider for one, or fall back to cautious generic values you can edit later.</p>
            </div>
          ) : (
            <div className="card quiet stack">
              <h2>How the estimate works</h2>
              <p>Every reading from the stick spends shelf life faster when it is warm and slower when it is cold, using this produce's storage profile.</p>
              <p className="small soft">Knocks and tilts are logged for the next stage to inspect. They do not change the days, because a switch cannot tell whether anything bruised.</p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
