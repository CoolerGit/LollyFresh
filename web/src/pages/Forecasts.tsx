import { Link, daysText, useData, when, type LotView } from '../lib.tsx';
import { Empty, ErrorCard, Icon, Skeletons, StateChip } from '../ui.tsx';

/** Operations view: the next lots to dispatch are the ones with the least conservative time left. */
export function Forecasts() {
  const { data, error, loading, reload } = useData<LotView[]>('/api/lots', 15_000);
  if (error && !data) return <ErrorCard message={error} onRetry={reload} />;
  const lots = (data ?? []).filter((v) => !['split', 'at_retail'].includes(v.lot.status))
    .sort((a, b) => (a.estimate.dispatch_by_ts ?? Infinity) - (b.estimate.dispatch_by_ts ?? Infinity));
  return <div className="stack-lg">
    <div className="page-head"><div><h1>Forecasts</h1><p className="soft">Dispatch the earliest operational date first. This is a planning forecast, not a food-safety expiry date.</p></div><Link className="btn" to="/shipments"><Icon name="truck" />Plan shared shipment</Link></div>
    {loading && !data ? <Skeletons n={5} /> : lots.length === 0 ? <Empty title="Nothing to forecast">Lots at the factory or on the road will appear here.</Empty> : <div className="table-wrap"><table><thead><tr><th>Priority</th><th>Lot</th><th>Current stage</th><th>Conservative shelf life</th><th>Dispatch by</th><th>Attention</th></tr></thead><tbody>
      {lots.map((v, i) => <tr key={v.lot.id}><td className="num">{i + 1}</td><td><Link to={`/lots/${v.lot.code}`}><strong>{v.lot.produce_name}</strong><br /><span className="small soft">{v.lot.code} · {v.lot.quantity} {v.lot.unit}</span></Link></td><td>{v.lot.status.replaceAll('_', ' ')}</td><td>{daysText(v.estimate)}</td><td>{v.estimate.dispatch_by_ts ? when(v.estimate.dispatch_by_ts) : 'Waiting for readings'}</td><td><StateChip state={v.estimate.state} />{v.shared_with?.length ? <span className="small soft"> shared sensor</span> : null}</td></tr>)}
    </tbody></table></div>}
  </div>;
}
