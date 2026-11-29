import { useEffect, useRef, useState } from 'react';
import type { HandlingEvent, Reading } from '../../shared/types.ts';
import { clock, f1 } from './lib.tsx';

const L = 40, R = 12, T = 24, B = 28;

/** Temperature near the produce (solid) and crate air (dashed), ideal band shaded, gaps and knocks marked. */
export function TempChart(props: { readings: Reading[]; events: HandlingEvent[]; refTemp: number; gapMs?: number; label: string }) {
  // Draw at the real pixel width so axis text stays 12px on a phone.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(720);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <div ref={box}><Chart {...props} W={W} H={W < 500 ? 220 : 260} /></div>;
}

/** Shelf-life window left during one leg, drawn from the engine's own cumulative figures,
 *  so its last point always matches the headline number. */
export function QualityChart({ trace, priorUsed }: { trace: [number, number][]; priorUsed: number }) {
  if (trace.length < 2) return <p className="soft">Not enough readings to show the shelf-life window yet.</p>;
  const t0 = trace[0][0], t1 = trace[trace.length - 1][0];
  const left = (used: number) => Math.max(0, Math.min(1, 1 - priorUsed - used));
  const W = 720, H = 160;
  const x = (t: number) => 40 + ((t - t0) / Math.max(1, t1 - t0)) * (W - 52);
  const y = (v: number) => 18 + (1 - v) * 112;
  const d = trace.map(([t, u], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(left(u)).toFixed(1)}`).join('');
  const start = left(0), end = left(trace[trace.length - 1][1]);
  return (
    <figure className="chart" style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Shelf-life window left fell from ${Math.round(start * 100)}% to ${Math.round(end * 100)}% between ${clock(t0)} and ${clock(t1)}.`}>
        <line className="grid-line" x1="40" x2={W - 12} y1={y(.5)} y2={y(.5)} />
        <path className="series draw" pathLength={1} d={d} />
        <text className="axis" x="2" y="22">100%</text>
        <text className="axis" x="12" y={y(.5) + 4}>50%</text>
        <text className="axis" x="17" y="134">0%</text>
      </svg>
      <figcaption className="legend"><span><i style={{ background: 'var(--ink)' }} />Window left, worst case: {Math.round(start * 100)}% at {clock(t0).slice(0, 5)}, {Math.round(end * 100)}% at {clock(t1).slice(0, 5)}</span></figcaption>
    </figure>
  );
}

function Chart({ readings, events, refTemp, gapMs = 30_000, label, W, H }: { readings: Reading[]; events: HandlingEvent[]; refTemp: number; gapMs?: number; label: string; W: number; H: number }) {
  const rs = readings.filter((r) => r.stem_c !== null || r.air_c !== null);
  if (rs.length < 2) return <p className="soft">Not enough readings to draw this leg yet.</p>;
  const t0 = rs[0].ts, t1 = rs.at(-1)!.ts;
  const vals = rs.flatMap((r) => [r.stem_c, r.air_c]).filter((v): v is number => v !== null).concat([refTemp - 2, refTemp + 2]);
  const lo = Math.floor(Math.min(...vals) - 1), hi = Math.ceil(Math.max(...vals) + 1);
  const x = (ts: number) => L + ((ts - t0) / Math.max(1, t1 - t0)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);

  const path = (key: 'stem_c' | 'air_c') => {
    let d = '', prev: Reading | null = null;
    for (const r of rs) {
      const v = r[key];
      if (v === null) { prev = null; continue; }
      d += `${!prev || r.ts - prev.ts > gapMs ? 'M' : 'L'}${x(r.ts).toFixed(1)},${y(v).toFixed(1)}`;
      prev = r;
    }
    return d;
  };
  const gaps = rs.slice(1).map((r, i) => [rs[i].ts, r.ts]).filter(([a, b]) => b - a > gapMs);
  const yTicks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);
  const xTicks = Array.from({ length: 4 }, (_, i) => t0 + ((t1 - t0) * i) / 3);
  const stem = rs.map((r) => r.stem_c).filter((v): v is number => v !== null);
  const summary = stem.length
    ? `${label}: temperature near the produce ranged from ${f1(Math.min(...stem))} to ${f1(Math.max(...stem))} °C between ${clock(t0)} and ${clock(t1)}, against an ideal of ${refTemp} °C. ${events.length} handling events.`
    : `${label}: no produce temperature readings.`;

  return (
    <figure className="chart" style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary}>
        {gaps.map(([a, b]) => <rect key={a} className="gap" x={x(a)} y={T} width={Math.max(2, x(b) - x(a))} height={H - T - B} />)}
        <rect className="band" x={L} width={W - L - R} y={y(refTemp + 1.5)} height={y(refTemp - 1.5) - y(refTemp + 1.5)} />
        {yTicks.map((v) => (
          <g key={v}>
            <line className="grid-line" x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
            <text className="axis" x={L - 8} y={y(v) + 4} textAnchor="end">{Math.round(v)}°</text>
          </g>
        ))}
        {xTicks.map((t, i) => <text key={t} className="axis" x={x(t)} y={H - 8} textAnchor={i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}>{clock(t).slice(0, 5)}</text>)}
        <path className="series air" d={path('air_c')} />
        <path className="series draw" pathLength={1} d={path('stem_c')} />
        {events.filter((e) => e.ts >= t0 && e.ts <= t1).map((e) => {
          const cx = x(e.ts);
          return <path key={`${e.ts}${e.kind}`} className="ev" d={`M${cx},${T - 14} l6,6 l-6,6 l-6,-6z`}><title>{e.kind === 'tilt' ? `Tipped ${e.duration_s} s` : 'Knock'} at {clock(e.ts)}</title></path>;
        })}
      </svg>
      <figcaption className="legend">
        <span><i style={{ background: 'var(--ink)' }} />Near produce</span>
        <span><i style={{ background: 'var(--cobalt)' }} />Crate air</span>
        <span><i style={{ background: 'var(--fresh)', opacity: .5 }} />Within 1.5 °C of ideal</span>
        <span><i style={{ background: 'var(--watch)' }} />Knock or tilt</span>
        {gaps.length > 0 && <span><i style={{ background: 'var(--blush)' }} />No readings</span>}
      </figcaption>
    </figure>
  );
}
