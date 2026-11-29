import { useEffect, useRef, useState } from 'react';
import { lightBand, rhBand } from '../../../shared/engine.ts';
import type { Reading } from '../../../shared/types.ts';
import { actor, api, clock, daysText, f1, Link, navigate, STATE_LABEL, useData, useRole, useToast, LEG_LABEL, duration, when, type LotView } from '../lib.tsx';
import { bleSupported, useRelay } from '../relay.ts';
import { ErrorCard, Icon, Skeletons } from '../ui.tsx';

export function LiveTrip({ code }: { code: string }) {
  const { data: v, error, reload } = useData<LotView>(`/api/lots/${code}`, 4000);
  if (error && !v) return <ErrorCard message={error} onRetry={reload} />;
  if (!v) return <Skeletons n={2} />;
  if (!v.open_segment) {
    return (
      <div className="card quiet empty">
        <h1>{v.lot.code} is not on a trip</h1>
        <p>This lot has no open transport leg, so there is nothing to record.</p>
        <Link className="btn primary" to={`/lots/${v.lot.code}`}>Open the lot</Link>
      </div>
    );
  }
  return <Trip v={v} reload={reload} />;
}

function Trip({ v, reload }: { v: LotView; reload: () => void }) {
  const toast = useToast();
  const seg = v.open_segment!;
  const { role } = useRole();
  const relay = useRelay(seg.device_id ?? 'unknown', v.profile.ref_temp_c);
  const { data: device } = useData<DeviceStatus>(seg.device_id ? `/api/devices/${encodeURIComponent(seg.device_id)}` : null, 4000);
  // The stick can post straight to the server over wifi; then the phone has nothing to relay.
  const wifiLive = relay.mode === 'idle' && device?.seconds_since_last_packet != null && device.seconds_since_last_packet < 60;
  const confirm = useRef<HTMLDialogElement>(null);
  const [ending, setEnding] = useState(false);
  const startedSimulation = useRef(false);
  const e = v.estimate;
  const r: Reading | null = relay.latest ?? v.last_reading;
  // Closing the tab drops the Bluetooth link and stops recording: warn first.
  useEffect(() => {
    if (relay.mode === 'idle' && relay.queued === 0) return;
    const warn = (ev: BeforeUnloadEvent) => { ev.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [relay.mode, relay.queued]);
  const events = (v.recent_events ?? []).filter((x) => x.ts >= seg.started_at).slice().reverse();

  // Simulated missions start producing a real server-side reading as soon as their trip page
  // opens. Hardware missions stay idle until the driver connects the calibrated stick.
  useEffect(() => {
    if (seg.simulated && relay.mode === 'idle' && !startedSimulation.current) {
      startedSimulation.current = true;
      relay.startSim();
    }
  }, [seg.simulated, relay.mode, relay.startSim]);

  async function endTrip() {
    setEnding(true);
    try {
      relay.stop();
      const stuck = await relay.drain();
      if (stuck > 0) throw new Error(`${stuck} readings did not reach this trip (no signal, or the server could not match them). They are kept on this phone. Get signal and try again.`);
      await api(`/api/lots/${v.lot.code}/end-trip`, { body: actor(role) });
       // Lets the next demo view continue the same hand-off without searching the seeded board.
       localStorage.setItem('lf.lastLot', v.lot.code);
      toast(`Trip ended. ${v.lot.code} is waiting at ${v.lot.destination}. Continue in the Warehouse view.`);
      navigate(role === 'driver' ? '/' : `/lots/${v.lot.code}`);
    } catch (err) {
      toast((err as Error).message, true);
      setEnding(false);
      reload();
    }
  }

  const rh = r?.rh_pct ?? null;
  const rhLabel = rh === null ? '–' : { low: 'too dry', high: 'too wet', normal: 'in range' }[rhBand(v.profile, rh)];

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <p className="small">{role === 'driver' ? <><Link to="/">My trips</Link> / {v.lot.code}</> : <Link to={`/lots/${v.lot.code}`}>{v.lot.code}</Link>}, {seg.leg ? LEG_LABEL[seg.leg] : 'Trip'}</p>
          <h1>{v.lot.produce_name}, {v.lot.quantity} {v.lot.unit}</h1>
          <p className="soft">{v.lot.origin} → {v.lot.destination}. Started {when(seg.started_at)} by {seg.driver_name?.replace(/\.$/, '')}.</p>
        </div>
      </div>

      <div className="grid grid-12">
        <div className="span-7 stack">
          <section className={`hero-figure state-${e.state}`} aria-live="polite" aria-label="Shelf life left">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="chip plain">{STATE_LABEL[e.state]}</span>
              <span className="small num">{duration(e.measured_min)} measured</span>
            </div>
            <span className="value">{e.state === 'unknown' ? '–' : f1(e.days_left_low)}</span>
            <p style={{ fontWeight: 500 }}>
              {e.state === 'unknown'
                ? 'Connect the sensor to start the estimate.'
                : `${daysText(e)} left if stored at ${v.profile.ref_temp_c} °C from here.`}
            </p>
          </section>

          <section className="card stack" aria-labelledby="conn-h">
            <div className="card-head" style={{ marginBottom: 0 }}>
              <h2 id="conn-h">{seg.simulated ? 'Simulated conditions' : `Sensor ${seg.device_id}`}</h2>
              <span className="row small">
                <span key={relay.pulse} className={`dotlive${relay.mode === 'idle' && !wifiLive ? ' off' : ' pulse'}`} aria-hidden="true" />
                {relay.mode === 'ble' ? 'Bluetooth connected' : relay.mode === 'sim' ? 'Simulated stream running' : wifiLive ? 'Receiving over wifi' : 'Not connected'}
              </span>
            </div>
            {relay.mode === 'idle' ? (
              <div className="row">
                <button className="btn live" onClick={relay.connectBle} disabled={!bleSupported()}><Icon name="bluetooth" />Connect sensor</button>
                <button className="btn" onClick={relay.startSim}><Icon name="heartbeat" />Run simulator</button>
              </div>
            ) : (
              <div className="row">
                <button className="btn small" onClick={relay.stop}>Disconnect</button>
                {relay.mode === 'sim' && (
                  <>
                    <button className="btn small" onClick={relay.simControls.warm}><Icon name="sun" />Warm up</button>
                    <button className="btn small" onClick={relay.simControls.cool}><Icon name="moon" />Cool down</button>
                    <button className="btn small" onClick={relay.simControls.knock}><Icon name="flash" />Knock</button>
                    <button className="btn small" onClick={relay.simControls.tip}><Icon name="rotate-x" />Tip over</button>
                    <button className="btn small" onClick={relay.simControls.light}><Icon name="sun" />Open lid</button>
                  </>
                )}
              </div>
            )}
            {!bleSupported() && relay.mode === 'idle' && <p className="small soft">Bluetooth needs Chrome on Android over HTTPS. The simulator works anywhere.</p>}
            {relay.error && <p className="small" role="alert"><strong>{relay.error}</strong></p>}
            <p className="small num">
              {relay.packets} readings this session. {relay.queued ? `${relay.queued} waiting to upload` : 'All uploaded'}.
              {!relay.online && ' No signal: readings are saved on this phone and upload when signal returns.'}
              {relay.rejected > 0 && ` ${relay.rejected} readings were outside any trip window for this sensor and are kept on this phone.`}
            </p>
          </section>
        </div>

        <div className="span-5 stack">
          <div className="tiles">
            <Tile icon="thermometer" label="Near produce" value={r?.stem_c != null ? `${f1(r.stem_c)}°` : '–'} k={r?.ts} />
            <Tile icon="thermometer" label="Crate air" value={r?.air_c != null ? `${f1(r.air_c)}°` : '–'} k={r?.ts} />
            <Tile icon="drop" label={`Humidity, ${rhLabel}`} value={rh !== null ? `${Math.round(rh)}%` : '–'} k={r?.ts} />
            <Tile icon="sun" label="Light" value={r?.photo_adc != null ? cap(lightBand(r.photo_adc)) : '–'} k={r?.ts} />
          </div>
          <SensorCheck data={device} />
          <section className="card stack" aria-labelledby="ev-h">
            <h2 id="ev-h">Knocks and tilts</h2>
            {events.length === 0 ? <p className="soft">Nothing logged on this trip.</p> : (
              <ul className="feed">
                {events.map((x) => (
                  <li key={`${x.ts}-${x.kind}`}>
                    <span className="badge"><Icon name={x.kind === 'tilt' ? 'rotate-x' : 'flash'} /></span>
                    <span>{x.kind === 'tilt' ? `Tipped for ${x.duration_s} s` : `Knock (${x.triggers.join(' + ')})`}</span>
                    <span className="tiny soft num">{clock(x.ts)}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="small soft">Logged for whoever unloads the crate. They do not change the days left: the switches report events, not force or bruising.</p>
          </section>
          <div className="endbar">
            <button className="btn primary block" onClick={() => confirm.current?.showModal()} disabled={ending}>
              <Icon name="check" />{ending ? 'Ending trip…' : 'End trip'}
            </button>
          </div>
        </div>
      </div>

      <dialog ref={confirm} aria-labelledby="end-h">
        <div className="stack">
          <h2 id="end-h">End this trip?</h2>
          <p>Recording stops and {[v.lot.code, ...(v.shared_with ?? [])].join(', ')} {v.shared_with?.length ? 'are' : 'is'} marked as arrived at {v.lot.destination}.{v.shared_with?.length ? ' They share this sensor, so they end together.' : ''} {relay.queued > 0 && `${relay.queued} saved readings upload first.`}</p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => confirm.current?.close()}>Keep recording</button>
            <button className="btn primary" onClick={() => { confirm.current?.close(); endTrip(); }}>End trip</button>
          </div>
        </div>
      </dialog>
    </div>
  );
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

type SensorStatus = 'ok' | 'missing' | 'waiting' | 'not_seen' | 'not_wired';
interface DeviceStatus {
  led: 'green' | 'amber' | 'red' | 'off';
  seconds_since_last_packet: number | null;
  sensors: Record<string, { module: string; status: SensorStatus }>;
}
const STATUS_TEXT: Record<SensorStatus, [string, string]> = {
  ok: ['Reporting', 'state-fresh'], missing: ['No value', 'state-risk'], waiting: ['No event yet', 'plain'], not_seen: ['Not heard', 'plain'], not_wired: ['Not wired', 'plain'],
};
const LED_TEXT = { green: ['Green: recording', 'state-fresh'], amber: ['Amber: event flagged', 'state-watch'], red: ['Red: sensor fault', 'state-risk'], off: ['Off: no trip', 'plain'] } as const;
const SENSOR_ORDER: [string, string][] = [
  ['stem_probe', 'Produce temperature'], ['stem_alarm', 'Probe too-warm alarm'], ['air_temperature', 'Crate air temperature'],
  ['humidity', 'Humidity'], ['light', 'Light'], ['shock', 'Shock'], ['tap', 'Tap'], ['tilt', 'Tilt'],
];

/** One row per module on the lollipop, from the server's view of the last packet. */
function SensorCheck({ data }: { data: DeviceStatus | null }) {
  if (!data) return null;
  const [ledText, ledClass] = LED_TEXT[data.led];
  return (
    <section className="card stack" aria-labelledby="sc-h">
      <div className="card-head" style={{ marginBottom: 0 }}>
        <h2 id="sc-h">Sensor check</h2>
        <span className={`chip ${ledClass}`}>LED {ledText}</span>
      </div>
      <ul className="sensor-list">
        {SENSOR_ORDER.map(([key, label]) => {
          const sensor = data.sensors[key];
          if (!sensor) return null;
          const [text, cls] = STATUS_TEXT[sensor.status];
          return (
            <li key={key} title={sensor.module}>
              <span><strong>{label}</strong> <span className="tiny soft">{sensor.module.split(' ')[0]}</span></span>
              <span className={`chip ${cls}`}>{text}</span>
            </li>
          );
        })}
      </ul>
      <p className="small soft">
        {data.seconds_since_last_packet === null ? 'No packet from this sensor yet.' : `Last packet ${data.seconds_since_last_packet} s ago.`} Shock and tap show as reporting once they fire.
      </p>
    </section>
  );
}

function Tile({ icon, label, value, k }: { icon: 'thermometer' | 'drop' | 'sun'; label: string; value: string; k?: number }) {
  return (
    <div className="tile">
      <span className="label"><Icon name={icon} />{label}</span>
      <span key={k} className="v fade-swap">{value}</span>
    </div>
  );
}
