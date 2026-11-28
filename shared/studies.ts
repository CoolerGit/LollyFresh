// Study-matched evidence scenarios from the teammate brief (FreshTrace Model).
// Each returns a quantity in its own units. Never summed with each other or with days left.
// Sources: Kathimba et al. 2022 AJPS 16(10) (tomato firmness), Larsen and Molteberg 2022
// Potato Research (Folva greening), Australian J. Crop Science 16(2) (Red Creole mass loss).

const DAY_MIN = 1440;

// Pooled firmness loss over 35 days at 4, 16, 25 °C (percentage points of initial firmness).
const TOMATO_ANCHORS: [number, number][] = [[4, 61.11], [16, 58.19], [25, 73.34]];

/** Firmness loss rate in percentage points per minute, or null outside 4–25 °C. */
export function tomatoFirmnessRate(tempC: number): { rate: number; interpolated: boolean } | null {
  const rates = TOMATO_ANCHORS.map(([t, loss]) => [t, loss / (35 * DAY_MIN)] as const);
  for (const [t, r] of rates) if (Math.abs(tempC - t) < 1e-9) return { rate: r, interpolated: false };
  for (let i = 0; i < rates.length - 1; i++) {
    const [t0, r0] = rates[i], [t1, r1] = rates[i + 1];
    if (tempC > t0 && tempC < t1) return { rate: r0 + ((r1 - r0) * (tempC - t0)) / (t1 - t0), interpolated: true };
  }
  return null;
}

// Folva: unacceptable visual greening after 32 lit hours at 20 °C, 144 at 6 °C (16 h light/day).
const FOLVA_BUDGET_MIN: Record<number, number> = { 20: 32 * 60, 6: 144 * 60 };

/** Lit hours left before the study's greening benchmark. Only for a study-matched temperature. */
export function folvaLitHoursLeft(tempC: 6 | 20, litMinutesSoFar: number): number {
  return Math.max(0, FOLVA_BUDGET_MIN[tempC] - litMinutesSoFar) / 60;
}

// Red Creole cumulative mass loss % at day 0/50/100/150 under 2 ± 1 °C, 75 ± 1 % RH.
const ONION_POINTS: [number, number][] = [[0, 0], [50, 2.99], [100, 3.94], [150, 8.65]];

/** Mass-loss slope (percentage points of original mass per minute) for the interval containing ageDays. */
export function onionMassLossRate(ageDays: number): number | null {
  for (let i = 0; i < ONION_POINTS.length - 1; i++) {
    const [d0, m0] = ONION_POINTS[i], [d1, m1] = ONION_POINTS[i + 1];
    if (ageDays >= d0 && ageDays < d1) return (m1 - m0) / ((d1 - d0) * DAY_MIN);
  }
  return null; // beyond day 150: no extrapolation
}

export type StudyKey = 'tomato' | 'potato' | 'onion';

export function studyFor(produce: string): StudyKey | null {
  const n = produce.toLowerCase();
  if (n.includes('tomato')) return 'tomato';
  if (n.includes('potato')) return 'potato';
  if (n.includes('onion')) return 'onion';
  return null;
}
