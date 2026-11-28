import { useRef, useState } from 'react';
import type { Profile } from '../../../shared/types.ts';
import { api, useData, useToast, f1 } from '../lib.tsx';
import { Empty, ErrorCard, Field, Icon, Skeletons, SourceChip } from '../ui.tsx';

export function ProfileCard({ p, onEdit }: { p: Profile; onEdit?: () => void }) {
  return (
    <article className="card stack" style={{ gap: 'var(--s-3)' }}>
      <div className="card-head" style={{ marginBottom: 0 }}>
        <h3>{p.name}</h3>
        <SourceChip p={p} />
      </div>
      <div className="split2">
        <div><span className="display num" style={{ fontSize: 'var(--t-32)' }}>{f1(p.shelf_days)}</span><span className="small"> days</span>
          <p className="small soft">at {p.ref_temp_c} °C</p></div>
        <div><span className="display num" style={{ fontSize: 'var(--t-32)' }}>×{p.q10}</span>
          <p className="small soft">faster per 10 °C warmer</p></div>
      </div>
      <ul className="small" style={{ margin: 0, paddingLeft: '1.1em' }}>
        <li>{p.chill_below_c === null ? 'Not chilling sensitive' : `Chilling injury below ${p.chill_below_c} °C`}</li>
        <li>Humidity {p.rh_min ?? '?'} to {p.rh_max ?? '?'}%</li>
        {p.light_sensitive && <li>Light sensitive</li>}
        {p.ethylene_sensitive && <li>Ethylene sensitive</li>}
      </ul>
      {p.note && <p className="small soft">{p.note}</p>}
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="small">Confidence: {p.confidence}</span>
        {onEdit && <button className="btn small" onClick={onEdit}><Icon name="edit-2" />Edit</button>}
      </div>
    </article>
  );
}

export function Profiles() {
  const { data, error, loading, reload, setData } = useData<Profile[]>('/api/profiles');
  const [editing, setEditing] = useState<Profile | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const toast = useToast();
  const [q, setQ] = useState('');

  const open = (p: Profile) => { setEditing(p); requestAnimationFrame(() => dialog.current?.showModal()); };

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editing) return;
    const fd = new FormData(e.currentTarget);
    const n = (k: string) => (fd.get(k) === '' ? null : Number(fd.get(k)));
    try {
      const saved = await api<Profile>(`/api/profiles/${editing.id}`, {
        method: 'PUT',
        body: {
          name: fd.get('name'), ref_temp_c: n('ref_temp_c'), shelf_days: n('shelf_days'), q10: n('q10'),
          chill_below_c: n('chill_below_c'), rh_min: n('rh_min'), rh_max: n('rh_max'),
          light_sensitive: fd.get('light') === 'on', ethylene_sensitive: fd.get('ethylene') === 'on',
          confidence: fd.get('confidence'), note: fd.get('note'),
        },
      });
      setData((ps) => ps?.map((p) => (p.id === saved.id ? saved : p)) ?? null);
      dialog.current?.close();
      toast(`${saved.name} saved. Every lot of it now uses these values.`);
    } catch (err) { toast((err as Error).message, true); }
  }

  async function refresh() {
    if (!editing) return;
    try {
      const saved = await api<Profile>(`/api/profiles/${editing.id}/refresh`, { body: {} });
      setData((ps) => ps?.map((p) => (p.id === saved.id ? saved : p)) ?? null);
      setEditing(saved);
      toast(`${saved.name} updated from the AI provider.`);
    } catch (err) { toast((err as Error).message, true); }
  }

  if (error && !data) return <ErrorCard message={error} onRetry={reload} />;
  const list = (data ?? []).filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Produce profiles</h1>
          <p className="soft">How long each produce lasts at its ideal temperature, and how fast warmth eats into that. Reference values come from published postharvest guides; AI estimates fill in everything else.</p>
        </div>
        <div className="field" style={{ minWidth: 'min(280px, 100%)' }}>
          <label htmlFor="pq" className="sr-only">Search produce</label>
          <input id="pq" className="input" type="search" placeholder="Search produce…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      {loading && !data ? <Skeletons n={6} /> : list.length === 0 ? (
        <Empty title="No produce matches">New produce is added automatically when a driver creates a lot for it.</Empty>
      ) : (
        <div className="grid grid-3">{list.map((p) => <ProfileCard key={p.id} p={p} onEdit={() => open(p)} />)}</div>
      )}

      <dialog ref={dialog} aria-labelledby="pe-h" onClose={() => setEditing(null)}>
        {editing && (
          <form className="stack" onSubmit={save} key={editing.id + editing.source + editing.shelf_days}>
            <div className="card-head" style={{ marginBottom: 0 }}>
              <h2 id="pe-h">Edit {editing.name}</h2>
              <button type="button" className="btn iconbtn small" onClick={() => dialog.current?.close()} aria-label="Close"><Icon name="close" /></button>
            </div>
            <Field id="pe-name" label="Name"><input id="pe-name" name="name" className="input" defaultValue={editing.name} required /></Field>
            <div className="split2">
              <Field id="pe-shelf" label="Shelf life (days)"><input id="pe-shelf" name="shelf_days" className="input" inputMode="decimal" defaultValue={editing.shelf_days} required /></Field>
              <Field id="pe-ref" label="Ideal temperature (°C)"><input id="pe-ref" name="ref_temp_c" className="input" inputMode="decimal" defaultValue={editing.ref_temp_c} required /></Field>
              <Field id="pe-q10" label="Q10" help="Usually 2 to 4."><input id="pe-q10" name="q10" className="input" inputMode="decimal" defaultValue={editing.q10} required /></Field>
              <Field id="pe-chill" label="Chilling below (°C)" help="Blank if not sensitive."><input id="pe-chill" name="chill_below_c" className="input" inputMode="decimal" defaultValue={editing.chill_below_c ?? ''} /></Field>
              <Field id="pe-rhmin" label="Humidity min (%)"><input id="pe-rhmin" name="rh_min" className="input" inputMode="decimal" defaultValue={editing.rh_min ?? ''} /></Field>
              <Field id="pe-rhmax" label="Humidity max (%)"><input id="pe-rhmax" name="rh_max" className="input" inputMode="decimal" defaultValue={editing.rh_max ?? ''} /></Field>
            </div>
            <div className="row">
              <label className="row small"><input type="checkbox" name="light" defaultChecked={editing.light_sensitive} /> Light sensitive</label>
              <label className="row small"><input type="checkbox" name="ethylene" defaultChecked={editing.ethylene_sensitive} /> Ethylene sensitive</label>
            </div>
            <Field id="pe-conf" label="Confidence">
              <select id="pe-conf" name="confidence" className="input" defaultValue={editing.confidence}>
                <option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>
              </select>
            </Field>
            <Field id="pe-note" label="Source note"><input id="pe-note" name="note" className="input" defaultValue={editing.note} maxLength={240} /></Field>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <button type="button" className="btn small live" onClick={refresh}><Icon name="ai" />Ask AI again</button>
              <button type="submit" className="btn primary">Save profile</button>
            </div>
          </form>
        )}
      </dialog>
    </div>
  );
}
