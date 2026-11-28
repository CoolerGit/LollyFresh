import type { Profile } from './types.ts';

// Seed reference profiles. Values are approximate figures from the UC Davis Postharvest
// produce fact sheets and USDA Agriculture Handbook 66 (recommended storage temperature,
// approximate storage life, RH). Q10 uses the textbook 2–4 range: about 3 for temperate
// chilled produce, 2.5 for tropical, chilling-sensitive produce. Spot-check before quoting.
type Seed = Omit<Profile, 'id' | 'source' | 'confidence' | 'note'> & { note?: string };

const seeds: Seed[] = [
  { name: 'Tomato (firm-ripe)', ref_temp_c: 10, shelf_days: 9, q10: 2.5, chill_below_c: 10, rh_min: 90, rh_max: 95, light_sensitive: false, ethylene_sensitive: true, note: 'UC Davis: firm-ripe 7–10 °C, 8–10 days. Chilling injury below 10 °C over time.' },
  { name: 'Potato (Folva)', ref_temp_c: 7, shelf_days: 35, q10: 2, chill_below_c: 4, rh_min: 95, rh_max: 98, light_sensitive: true, ethylene_sensitive: false, note: 'Folva table-potato demo profile. Keep dark; light is assessed separately using the Folva study.' },
  { name: 'Onion (Red Creole, dry)', ref_temp_c: 0, shelf_days: 150, q10: 2.5, chill_below_c: null, rh_min: 65, rh_max: 70, light_sensitive: true, ethylene_sensitive: false, note: 'Dry, cured Red Creole demo profile. At high humidity, condensation and decay risk dominate.' },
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
