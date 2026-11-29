import { useState } from 'react';
import { duration, f1, Link, STATE_LABEL, useData, type LotView } from '../lib.tsx';
import { Empty, ErrorCard, Icon, Skeletons } from '../ui.tsx';

/** Driver home: only the crates on the road, one big action each. */
export function Trips() {
  const { data, error, loading, reload } = useData<LotView[]>('/api/lots', 8000);
  const me = (localStorage.getItem('lf.driver') ?? '').trim();
  const [all, setAll] = useState(false);
  if (error && !data) return <ErrorCard message={error} onRetry={reload} />;

  const live = (data ?? []).filter((v) => v.lot.status === 'in_transit' && v.open_segment);
  const mine = me ? live.filter((v) => (v.open_segment!.driver_name ?? '').toLowerCase() === me.toLowerCase()) : live;
  const shown = all || !mine.length ? live : mine;
  const pickup = <Link className="btn primary" to="/new"><Icon name="add" />New pickup</Link>;

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>{me && mine.length ? `${me}'s trips` : 'Trips on the road'}</h1>
          <p className="soft">Keep the phone near the crate. Open a trip to connect the sensor, and end it when you arrive.</p>
        </div>
        {pickup}
      </div>
      {me && mine.length > 0 && mine.length < live.length && (
        <div className="seg" role="group" aria-label="Which trips">
          <button aria-pressed={!all} onClick={() => setAll(false)}>Mine ({mine.length})</button>
          <button aria-pressed={all} onClick={() => setAll(true)}>Everyone ({live.length})</button>
        </div>
      )}
      {loading && !data ? <Skeletons n={2} /> : shown.length === 0 ? (
        <Empty title="No trips on the road" action={pickup}>When you load a crate, enter what is in it and the trip starts.</Empty>
      ) : (
        <div className="grid grid-2">{shown.map((v, i) => <TripCard key={v.lot.id} v={v} index={i} />)}</div>
      )}
    </div>
  );
}

function TripCard({ v, index }: { v: LotView; index: number }) {
  const { lot, estimate: e } = v;
  const age = v.last_reading ? (Date.now() - v.last_reading.ts) / 60_000 : null;
  const signal = age === null ? 'No readings yet' : age < 1 ? 'Sensor live' : `Last reading ${duration(age)} ago`;
  return (
    <Link to={`/trip/${lot.code}`} className={`ticket state-${e.state} lot-enter`} style={{ animationDelay: `${Math.min(index, 10) * 40}ms` }}
      aria-label={`${lot.code}, ${lot.produce_name} to ${lot.destination}, ${STATE_LABEL[e.state]}. Open live trip.`}>
      <div className="top">
        <span className="code" translate="no">{lot.code}</span>
        <span className="chip plain">{STATE_LABEL[e.state]}</span>
      </div>
      <div className="produce">{lot.produce_name}, {lot.quantity} {lot.unit}</div>
      <div className="route"><span>{lot.origin}</span><span aria-hidden="true">→</span><strong>{lot.destination}</strong></div>
      <div className="days">
        {e.state === 'unknown' ? '–' : f1(e.days_left_low)}
        <small>{e.state === 'unknown' ? 'waiting for readings' : 'days left'}</small>
      </div>
      <div className="perf" aria-hidden="true" />
      <div className="meta">
        <span>{signal}</span>
        {v.open_segment?.device_id && <span translate="no">Sensor {v.open_segment.device_id}</span>}
        {v.shared_with?.length ? <span>Shared environment</span> : null}
      </div>
      <span className="btn small live" aria-hidden="true"><Icon name="bluetooth" />Open live trip</span>
    </Link>
  );
}
