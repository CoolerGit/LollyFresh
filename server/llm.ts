// External LLM, OpenAI-compatible chat completions. Configure with env vars:
//   LLM_BASE_URL (e.g. https://api.openai.com/v1), LLM_API_KEY, LLM_MODEL
// Without them every call returns null and callers fall back to deterministic defaults.
import type { Estimate, Lot, Profile } from '../shared/types.ts';

const cfg = () => {
  const base = process.env.LLM_BASE_URL, key = process.env.LLM_API_KEY, model = process.env.LLM_MODEL;
  return base && key && model ? { base: base.replace(/\/$/, ''), key, model } : null;
};
export const llmConfigured = () => cfg() !== null;

async function chat(system: string, user: string, json: boolean): Promise<string | null> {
  const c = cfg();
  if (!c) return null;
  try {
    const res = await fetch(`${c.base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${c.key}` },
      body: JSON.stringify({
        model: c.model, temperature: 0,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        ...(json ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) { console.error('LLM error', res.status, (await res.text()).slice(0, 200)); return null; }
    const data: any = await res.json();
    return data?.choices?.[0]?.message?.content ?? null;
  } catch (e) {
    console.error('LLM request failed', (e as Error).message);
    return null;
  }
}

const num = (v: unknown, lo: number, hi: number): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null;
};

/** Model output is untrusted: every field is type-checked and clamped to a plausible range. */
export function validateProfile(name: string, raw: any): Profile | null {
  if (!raw || typeof raw !== 'object') return null;
  const ref = num(raw.ref_temp_c, -2, 25), shelf = num(raw.shelf_days, 0.5, 365), q10 = num(raw.q10, 1.5, 5);
  if (ref === null || shelf === null || q10 === null) return null;
  const conf = ['high', 'medium', 'low'].includes(raw.confidence) ? raw.confidence : 'low';
  return {
    name: name.slice(0, 80), ref_temp_c: ref, shelf_days: shelf, q10,
    chill_below_c: raw.chill_below_c == null ? null : num(raw.chill_below_c, -2, 20),
    rh_min: raw.rh_min == null ? null : num(raw.rh_min, 0, 100),
    rh_max: raw.rh_max == null ? null : num(raw.rh_max, 0, 100),
    light_sensitive: raw.light_sensitive === true, ethylene_sensitive: raw.ethylene_sensitive === true,
    source: 'ai', confidence: conf, note: String(raw.note ?? '').slice(0, 240),
  };
}

const PROFILE_SYSTEM = `You are a postharvest physiologist. Given a fresh produce item, return its storage profile as JSON with exactly these keys:
ref_temp_c (recommended storage temperature, °C), shelf_days (approximate storage life in days at ref_temp_c, for produce in marketable condition at harvest),
q10 (rate increase per 10 °C, typically 2 to 4), chill_below_c (chilling-injury threshold °C, or null if not chilling sensitive),
rh_min, rh_max (recommended relative humidity %), light_sensitive (boolean), ethylene_sensitive (boolean),
confidence ("high" | "medium" | "low"), note (one sentence naming the basis, e.g. UC Davis or USDA Handbook 66 figures).
Prefer published postharvest references. If the item is not fresh produce, set confidence "low".`;

export async function aiProfile(name: string): Promise<Profile | null> {
  const out = await chat(PROFILE_SYSTEM, `Produce: ${name.slice(0, 80)}`, true);
  if (!out) return null;
  try { return validateProfile(name, JSON.parse(out)); } catch { return null; }
}

const fmt = (n: number) => n.toFixed(1);

export function templateSummary(lot: Lot, p: Profile, e: Estimate): string {
  if (e.state === 'unknown') return `${lot.code} has no sensor readings yet, so there is no estimate.`;
  const temps = e.segments.flatMap((s) => (s.temp ? [s.temp] : []));
  const max = temps.length ? Math.max(...temps.map((t) => t.max)) : null;
  const parts = [
    `${lot.quantity} ${lot.unit} of ${lot.produce_name.toLowerCase()} has about ${fmt(e.days_left_low)} to ${fmt(e.days_left_high)} days left at ${p.ref_temp_c} °C.`,
    max !== null ? `The warmest reading near the produce was ${fmt(max)} °C.` : '',
    e.events ? `${e.events} handling event${e.events === 1 ? ' was' : 's were'} logged; check the crate for bruising.` : '',
    e.chill_min >= 1 ? `It spent ${Math.round(e.chill_min)} minutes below its chilling threshold.` : '',
    e.unknown_min >= 1 ? `${Math.round(e.unknown_min)} minutes had no readings and are estimated.` : '',
  ];
  return parts.filter(Boolean).join(' ');
}

export async function aiSummary(lot: Lot, p: Profile, e: Estimate): Promise<{ text: string; ai: boolean }> {
  const facts = templateSummary(lot, p, e);
  const out = await chat(
    'You are a produce quality inspector writing a two-sentence handover note for the next person in the supply chain. Use only the facts given. Plain English, no headings, no invented numbers.',
    `${facts}\nState: ${e.state}. Estimated unsellable: ${fmt(e.spoiled_qty_low)} to ${fmt(e.spoiled_qty_high)} ${lot.unit}.`,
    false,
  );
  return out ? { text: out.trim().slice(0, 600), ai: true } : { text: facts, ai: false };
}
