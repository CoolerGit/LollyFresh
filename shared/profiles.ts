import type { Profile } from './types.ts';

// Seed reference profiles. Values are approximate figures from the UC Davis Postharvest
// produce fact sheets and USDA Agriculture Handbook 66 (recommended storage temperature,
// approximate storage life, RH). Q10 uses the textbook 2–4 range: about 3 for temperate
// chilled produce, 2.5 for tropical, chilling-sensitive produce. Spot-check before quoting.
type Seed = Omit<Profile, 'id' | 'source' | 'confidence' | 'note'> & { note?: string };

const seeds: Seed[] = [
  { name: 'Tomato (firm-ripe)', ref_temp_c: 10, shelf_days: 9, q10: 2.5, chill_below_c: 10, rh_min: 90, rh_max: 95, light_sensitive: false, ethylene_sensitive: true, note: 'UC Davis: firm-ripe 7–10 °C, 8–10 days. Chilling injury below 10 °C over time.' },
  { name: 'Potato', ref_temp_c: 8, shelf_days: 120, q10: 2, chill_below_c: 4, rh_min: 90, rh_max: 98, light_sensitive: true, ethylene_sensitive: false, note: 'Table potatoes. Light causes greening; below 4 °C sweetens.' },
  { name: 'Onion (dry)', ref_temp_c: 0, shelf_days: 150, q10: 2.5, chill_below_c: null, rh_min: 65, rh_max: 75, light_sensitive: false, ethylene_sensitive: false, note: 'UC Davis: 0 °C, 65–70% RH, months of storage.' },
  { name: 'Banana (green)', ref_temp_c: 14, shelf_days: 21, q10: 2.5, chill_below_c: 13, rh_min: 90, rh_max: 95, light_sensitive: false, ethylene_sensitive: true, note: '13–14 °C. Chilling injury (dull, grey peel) below 13 °C.' },
  { name: 'Mango', ref_temp_c: 13, shelf_days: 18, q10: 2.5, chill_below_c: 10, rh_min: 85, rh_max: 95, light_sensitive: false, ethylene_sensitive: true, note: 'Mature-green 13 °C, 2–3 weeks.' },
  { name: 'Lettuce', ref_temp_c: 0, shelf_days: 18, q10: 3, chill_below_c: null, rh_min: 95, rh_max: 100, light_sensitive: false, ethylene_sensitive: true, note: '0 °C, 98–100% RH, 2–3 weeks. Ethylene causes russet spotting.' },
  { name: 'Spinach', ref_temp_c: 0, shelf_days: 12, q10: 3, chill_below_c: null, rh_min: 95, rh_max: 100, light_sensitive: false, ethylene_sensitive: true, note: '0 °C, 10–14 days.' },
  { name: 'Broccoli', ref_temp_c: 0, shelf_days: 21, q10: 3, chill_below_c: null, rh_min: 95, rh_max: 100, light_sensitive: false, ethylene_sensitive: true, note: '0 °C, 3–4 weeks. Yellows fast when warm.' },
  { name: 'Strawberry', ref_temp_c: 0, shelf_days: 7, q10: 3.5, chill_below_c: null, rh_min: 90, rh_max: 95, light_sensitive: false, ethylene_sensitive: false, note: '0 °C, 7–10 days. Very temperature sensitive.' },
  { name: 'Apple', ref_temp_c: 0, shelf_days: 90, q10: 2.5, chill_below_c: null, rh_min: 90, rh_max: 95, light_sensitive: false, ethylene_sensitive: true, note: '−1 to 4 °C in air, months depending on cultivar.' },
  { name: 'Carrot (topped)', ref_temp_c: 0, shelf_days: 120, q10: 3, chill_below_c: null, rh_min: 98, rh_max: 100, light_sensitive: false, ethylene_sensitive: true, note: '0 °C, 98–100% RH. Ethylene makes them bitter.' },
  { name: 'Cucumber', ref_temp_c: 11, shelf_days: 12, q10: 2.5, chill_below_c: 10, rh_min: 90, rh_max: 95, light_sensitive: false, ethylene_sensitive: true, note: '10–12.5 °C, 10–14 days. Pitting below 10 °C.' },
  { name: 'Bell pepper', ref_temp_c: 8, shelf_days: 18, q10: 2.5, chill_below_c: 7, rh_min: 90, rh_max: 95, light_sensitive: false, ethylene_sensitive: false, note: '7–10 °C, 2–3 weeks.' },
  { name: 'Pineapple', ref_temp_c: 10, shelf_days: 21, q10: 2.5, chill_below_c: 7, rh_min: 85, rh_max: 90, light_sensitive: false, ethylene_sensitive: false, note: '7–13 °C depending on ripeness, 2–4 weeks.' },
  { name: 'Orange', ref_temp_c: 5, shelf_days: 42, q10: 2.5, chill_below_c: 3, rh_min: 85, rh_max: 90, light_sensitive: false, ethylene_sensitive: false, note: '3–9 °C, 3–8 weeks depending on origin.' },
];

export const REFERENCE_PROFILES: Profile[] = seeds.map((s) => ({
  ...s,
  note: s.note ?? '',
  source: 'reference',
  confidence: 'medium',
}));

/** Used when no reference matches and no LLM is configured. Deliberately cautious. */
export function genericProfile(name: string): Profile {
  return {
    name, ref_temp_c: 5, shelf_days: 7, q10: 3, chill_below_c: null, rh_min: 85, rh_max: 95,
    light_sensitive: false, ethylene_sensitive: false, source: 'generic', confidence: 'low',
    note: 'No reference or AI profile yet. Cautious generic perishable values; edit or connect the AI provider.',
  };
}

const forms = (name: string) => {
  const n = name.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  return new Set([n, n.replace(/ies$/, 'y'), n.replace(/es$/, ''), n.replace(/s$/, '')]);
};

/** True when two produce names refer to the same thing ("Tomatoes" vs "Tomato (firm-ripe)"). */
export function sameProduce(a: string, b: string): boolean {
  const fb = forms(b);
  for (const f of forms(a)) if (f && fb.has(f)) return true;
  return false;
}
