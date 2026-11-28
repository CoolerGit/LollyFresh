# LollyFresh

A sensor "lollipop" (ESP32 plus temperature, humidity, light, shock, tap and tilt modules) rides inside a produce crate on the two transport legs of the supply chain: farm to factory, and factory to retailer. The driver's Android phone relays readings over Web Bluetooth to this dashboard, which estimates how many days of shelf life each lot has left and how much of it is likely unsellable.

## Run it

Needs Node 24 or newer (uses the built-in `node:sqlite` and runs TypeScript directly).

```bash
npm install
npm run build        # type-check and build the dashboard into dist/
npm start            # http://localhost:8787, seeds demo lots on first run
```

Development with hot reload: `npm run dev:server` in one terminal, `npm run dev:web` in another (http://localhost:5173, proxies `/api`).

Reset the demo: stop the server and delete `data/`. Set `SEED=0` to start empty.

Tests: `npm test` (engine and API, Node's test runner) and `npm run e2e` (Playwright, builds the app and runs it against an in-memory database; screenshots land in `test-results/shots/`).

## On the phone

Web Bluetooth only works in Chrome on Android, and only over HTTPS (or localhost). For the demo, expose the laptop with a tunnel, for example `cloudflared tunnel --url http://localhost:8787`, and open the HTTPS address it prints on the phone. The simulator on the Live trip screen works in any browser.

## Connecting the AI provider

Produce that is not in the reference table gets its storage profile from an LLM, and each lot gets a short handover note. Any OpenAI-compatible chat-completions endpoint works. Set three environment variables before `npm start`:

```
LLM_BASE_URL   e.g. https://api.openai.com/v1
LLM_API_KEY    your key (keep it in the OS environment, never in a file in this repo)
LLM_MODEL      the model name
```

Without them, unknown produce gets a cautious generic profile (marked "Generic", low confidence) and notes are built from the numbers. Nothing else changes.

## How the estimate works

`shared/engine.ts`, deterministic, unit-tested.

- Each produce has a profile: ideal temperature, shelf life at that temperature, Q10, chilling threshold, humidity range. Reference profiles are seeded from UC Davis and USDA Handbook 66 figures; others come from the LLM and are clamped to plausible ranges.
- Every interval between readings spends `minutes / (shelf_days × 1440) × Q10^((T − T_ideal)/10)` of shelf life, using the stem probe (near the produce). Below the chilling threshold colder buys nothing.
- The range comes from ±1 °C sensor uncertainty and from gaps: anything over 30 s without a reading is unknown time, spread between ideal and last-known temperature.
- Storage at the factory is counted at the temperature the factory enters and labelled as assumed.
- Likely unsellable = share of items past their own shelf life, assuming ±20% item-to-item spread (normal distribution).
- Knocks, tilts, light and humidity are logged and shown. They never change the days, because a switch cannot tell drop height or bruising.
- Split lots inherit their parent's history up to the split, once.

## Firmware contract

Bluetooth LE, one notify characteristic, one UTF-8 JSON object per notification:

| | UUID |
|---|---|
| Service | `4c4f4c4c-5946-5245-5348-000000000001` |
| Reading (notify) | `4c4f4c4c-5946-5245-5348-000000000002` |

Advertise with a name starting `LOLLY` (for example `LOLLY-07`, matching the ID printed on the stick).

```json
{"stem_c":4.2,"air_c":6.1,"rh_pct":91,"photo_adc":210,"shock_edge":0,"tap_edge":1,"tilt_state":0,"age_ms":0}
```

| Field | Module | Notes |
|---|---|---|
| `stem_c` | HW-503 (KY-028 style) analog out | Convert to °C on the ESP32 and apply an offset found by holding it next to the DHT11. |
| `air_c`, `rh_pct` | HW-507 DHT11 | ±2 °C, ±5% RH. |
| `photo_adc` | HW-486 photoresistor | Raw 12-bit. Bands: under 600 dark, under 2000 dim, otherwise bright (`CONFIG.light` in the engine; flip `inverted` if your wiring reads high in the dark). Turn the status LED off while sampling. |
| `shock_edge`, `tap_edge` | HW-513, HW-500 | 1 if the switch fired since the last sample. |
| `tilt_state` | HW-505 mercury tilt | 1 while tipped from upright. |
| `age_ms` | | 0 for a fresh sample. When replaying the ESP32's own buffer after a reconnect, how long ago it was taken. |

Suggested cadence: every 10 s. The ESP32 can also POST the same object (plus `"device_id"`) straight to `/api/readings` over wifi, or a batch as `{"device_id":"LOLLY-07","readings":[...]}`.

RGB LED (HW-479): green recording, amber event flagged, red sensor fault. Never use green to mean the food is safe.
