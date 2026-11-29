export type ProfileSource = 'reference' | 'ai' | 'generic';
export type Confidence = 'high' | 'medium' | 'low';

export interface Profile {
  id?: number;
  name: string;
  ref_temp_c: number;
  shelf_days: number;
  q10: number;
  chill_below_c: number | null;
  rh_min: number | null;
  rh_max: number | null;
  light_sensitive: boolean;
  ethylene_sensitive: boolean;
  source: ProfileSource;
  confidence: Confidence;
  note: string;
}

export interface Reading {
  ts: number; // epoch ms
  stem_c: number | null; // HW-503 thermistor, near the produce
  air_c: number | null; // DHT11, crate air
  rh_pct: number | null; // DHT11
  photo_adc: number | null; // HW-486, raw 12-bit
  shock_edge: number; // 0/1 within the sample window
  tap_edge: number;
  tilt_state?: number; // 1 = tipped from upright; absent when the tilt switch is not wired
  stem_alarm?: number; // HW-503 digital out: 1 while above its potentiometer threshold; absent when not wired
  approx_ts?: boolean; // server-internal: ts was derived from age_ms, so a resend can land a few hundred ms off
  source?: 'live' | 'sim';
}

export type SegmentKind = 'transit' | 'storage';
export type Leg = 'farm_factory' | 'factory_retail';
export type LocationType = 'farm' | 'factory' | 'retailer';

/** A named place in the deliberately small demo network.  The UI reads these from the API; it
 * never carries its own list of farms, factories or retailers. */
export interface Location {
  id: number;
  name: string;
  type: LocationType;
}

export interface Segment {
  id: number;
  lot_id: number;
  kind: SegmentKind;
  leg: Leg | null;
  device_id: string | null;
  driver_name: string | null;
  assumed_temp_c: number | null;
  /** True when this lot shares a physical sensor with other co-located lots. */
  shared_sensor?: boolean | number;
  /** True for a browser-generated condition stream.  Real ESP readings use false. */
  simulated?: boolean | number;
  started_at: number;
  ended_at: number | null;
  readings: Reading[];
}

export type LotStatus = 'in_transit' | 'arrived' | 'in_storage' | 'split' | 'at_retail';
export type FreshState = 'fresh' | 'watch' | 'risk' | 'unknown';

export interface Lot {
  id: number;
  code: string;
  profile_id: number;
  produce_name: string;
  quantity: number;
  unit: string;
  origin: string;
  destination: string;
  parent_lot_id: number | null;
  initial_age_days: number;
  status: LotStatus;
  created_at: number;
}

/** Immutable record captured when a transport leg is ended.  Later readings or profile edits do
 * not rewrite what the next role was told at hand-off. */
export interface JourneySnapshot {
  segment_id: number;
  lot_id: number;
  recorded_at: number;
  state: FreshState;
  days_left_low: number | null;
  days_left_high: number | null;
  dispatch_by_ts: number | null;
  stem_c: number | null;
  air_c: number | null;
  rh_pct: number | null;
  photo_adc: number | null;
  events: number;
  source: 'simulated' | 'sensor';
}

export interface HandlingEvent {
  ts: number;
  kind: 'knock' | 'tilt';
  triggers: string[]; // e.g. ['shock','tap']
  duration_s?: number;
}

export interface SegmentResult {
  segment_id: number;
  kind: SegmentKind;
  leg: Leg | null;
  started_at: number;
  ended_at: number | null;
  consumed_low: number; // fraction of reference shelf life
  consumed_high: number;
  measured_min: number;
  unknown_min: number;
  assumed_min: number;
  chill_min: number;
  temp: { min: number; max: number; mean: number } | null;
  light_min: { dark: number; dim: number; bright: number };
  rh_min_by_band: { low: number; normal: number; high: number };
  /** Minutes where crate air and the stem probe differed by 3 °C or more for at least 2 minutes. Diagnostic only. */
  gradient_min: number;
  /** Folva potatoes only: share of the study's greening benchmark used. Never added to shelf life. */
  greening_used: number | null;
  events: HandlingEvent[];
  /** [timestamp, cumulative conservative shelf life used within this segment], thinned for charting. */
  trace: [number, number][];
}

export interface Estimate {
  state: FreshState;
  days_left_low: number;
  days_left_high: number;
  consumed_low: number;
  consumed_high: number;
  spoiled_fraction_low: number;
  spoiled_fraction_high: number;
  spoiled_qty_low: number;
  spoiled_qty_high: number;
  measured_min: number;
  unknown_min: number;
  assumed_min: number;
  chill_min: number;
  events: number;
  gradient_min: number;
  greening_used: number | null;
  /** A conservative operational date, never a food-safety or expiry date. */
  dispatch_by_ts: number | null;
  segments: SegmentResult[];
  assumptions: string[];
  unsupported: string[];
}
