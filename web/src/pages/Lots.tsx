import { useState } from 'react';
import { Link, navigate, useData, STATUS_LABEL, f1, f0, type LotView } from '../lib.tsx';
import { Empty, ErrorCard, Icon, LotTicket, Skeletons, StateChip } from '../ui.tsx';

const FILTERS = [
  ['all', 'All'], ['in_transit', 'On the road'], ['factory', 'At factory'], ['at_retail', 'At retailers'],
] as const;
type Filter = (typeof FILTERS)[number][0];

const matches = (v: LotView, f: Filter) =>
  f === 'all' ? v.lot.status !== 'split'
    : f === 'factory' ? ['arrived', 'in_storage'].includes(v.lot.status)
      : v.lot.status === f;

export function Lots() {
  const { data, error, loading, reload } = useData<LotView[]>('/api/lots', 15_000);
  const initial = new URLSearchParams(location.search);
  const [filter, setFilter] = useState<Filter>((initial.get('f') as Filter) || 'all');
  const [q, setQ] = useState(initial.get('q') ?? '');

  const setUrl = (f: Filter, query: string) => {
    const p = new URLSearchParams();
    if (f !== 'all') p.set('f', f);
    if (query) p.set('q', query);
    history.replaceState(null, '', `/lots${p.size ? `?${p}` : ''}`);
  };

  if (error && !data) return <ErrorCard message={error} onRetry={reload} />;
  const needle = q.trim().toLowerCase();
  const rows = (data ?? [])
    .filter((v) => matches(v, filter))
    .filter((v) => !needle || v.lot.code.toLowerCase().includes(needle) || v.lot.produce_name.toLowerCase().includes(needle))
    .sort((a, b) => a.estimate.days_left_low - b.estimate.days_left_low);

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Lots</h1>
          <p className="soft">Every crate group being tracked, shortest shelf life first.</p>
        </div>
        <Link className="btn primary" to="/new"><Icon name="add" />New lot</Link>
      </div>

      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="seg" role="group" aria-label="Filter by stage">
          {FILTERS.map(([k, l]) => (
            <button key={k} aria-pressed={filter === k} onClick={() => { setFilter(k); setUrl(k, q); }}>{l}</button>
          ))}
        </div>
        <div className="field" style={{ minWidth: 'min(320px, 100%)' }}>
          <label htmlFor="lot-q" className="sr-only">Search by code or produce</label>
          <input id="lot-q" className="input" type="search" placeholder="Search code or produce…" value={q}
            onChange={(e) => { setQ(e.target.value); setUrl(filter, e.target.value); }} />
        </div>
      </div>

      {loading && !data ? <Skeletons n={6} /> : rows.length === 0 ? (
        <Empty title={needle ? `Nothing matches “${q}”` : 'No lots at this stage'}>
          {needle ? 'Check the code on the crate label, or clear the search.' : 'Lots appear here as they move through the chain.'}
        </Empty>
      ) : (
        <>
          <div className="grid grid-2 only-mobile">{rows.map((v, i) => <LotTicket key={v.lot.id} v={v} index={i} />)}</div>
          <div className="table-wrap only-desktop">
            <table>
              <thead>
                <tr><th scope="col">Lot</th><th scope="col">Produce</th><th scope="col">State</th><th scope="col">Days left</th>
                  <th scope="col">Likely unsellable</th><th scope="col">Stage</th><th scope="col">Route</th><th scope="col">Knocks</th></tr>
              </thead>
              <tbody>
                {rows.map((v) => (
                  <tr key={v.lot.id} onClick={() => navigate(`/lots/${v.lot.code}`)}>
                    <td><Link to={`/lots/${v.lot.code}`} className="num">{v.lot.code}</Link></td>
                    <td>{v.lot.produce_name}<span className="soft">, {v.lot.quantity} {v.lot.unit}</span></td>
                    <td><StateChip state={v.estimate.state} /></td>
                    <td className="num">{v.estimate.state === 'unknown' ? '–' : `${f1(v.estimate.days_left_low)} to ${f1(v.estimate.days_left_high)}`}</td>
                    <td className="num">{v.estimate.state === 'unknown' ? '–' : `${f0(v.estimate.spoiled_qty_low)} to ${f0(v.estimate.spoiled_qty_high)} ${v.lot.unit}`}</td>
                    <td>{STATUS_LABEL[v.lot.status]}</td>
                    <td>{v.lot.origin} → {v.lot.destination}</td>
                    <td className="num">{v.estimate.events}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
