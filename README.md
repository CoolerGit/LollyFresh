# LollyFresh

A sensor "lollipop" (ESP32 plus temperature, humidity, light, shock, tap and tilt modules) rides inside a produce crate on the two transport legs of the supply chain: farm to warehouse, and warehouse to retailer. Readings reach this dashboard over Web Bluetooth (through the driver's Android phone) or straight from the ESP32 over wifi. The dashboard estimates how many days of shelf life each lot has left and how much of it is likely unsellable.

Any produce works. Three crops have study-backed reference profiles (firm-ripe tomato, Folva potato, dry Red Creole onion); everything else gets its profile from the AI provider.

## Run it

Needs Node 24 or newer (uses the built-in `node:sqlite` and runs TypeScript directly).

```bash
npm install
npm run build        # type-check and build the dashboard into dist/
npm start            # http://localhost:8787, starts with a clean operations board
```

Development with hot reload: `npm run dev:server` in one terminal, `npm run dev:web` in another (http://localhost:5173, proxies `/api`).

Reset the demo: stop the server and delete `data/`. The app deliberately does **not** create
fake lots at startup. It only creates the three route records used by the dropdowns: Farm,
Warehouse and Retailer.

Tests: `npm test` (engine and API, Node's test runner) and `npm run e2e` (Playwright, builds the app and runs it against an in-memory database; screenshots land in `test-results/shots/`).

## Demo workflow

The landing screen is intentionally empty until somebody creates a mission. For the hardware-free
demo, leave **Use simulated conditions** enabled; it produces clearly labelled simulated readings
and saves the same arrival record as a real sensor journey.

1. **Driver** creates one Farm → Warehouse mission. Both route fields are database-backed dropdowns.
2. The driver watches the live condition screen and ends the journey. The app saves an immutable
   freshness/condition snapshot for the warehouse.
3. **Warehouse** receives the lot, enters its storage temperature, and makes it ready for pickup.
4. **Driver** starts the Warehouse → Retailer journey from their own pickup list, then ends it.
5. **Retailer** sees the delivered lot, sell-by guidance, chain of custody, and the saved arrival
   snapshot. The retailer does not manage inventory or control journeys.

Uncheck simulation and enter the printed sensor ID when the calibrated stick is ready. The firmware
and its calibration are unchanged; Wi‑Fi uploads and browser Bluetooth both use the same API.

## On the phone

Web Bluetooth only works in Chrome on Android, and only over HTTPS (or localhost). For the demo, expose the laptop with a tunnel, for example `cloudflared tunnel --url http://localhost:8787`, and open the HTTPS address it prints on the phone. The simulator on the Live trip screen works in any browser.

## Connecting the AI provider

Produce without a reference profile gets one from an LLM, and each lot gets a short handover note. Any OpenAI-compatible chat-completions endpoint works. Set three environment variables before `npm start`:

```
LLM_BASE_URL   e.g. https://api.openai.com/v1
LLM_API_KEY    your key (keep it in the OS environment, never in a file in this repo)
LLM_MODEL      the model name
```

Model output is validated and clamped to plausible ranges before it is saved. Without the variables, unknown produce gets a cautious generic profile (marked "Generic", low confidence) and notes are built from the numbers. Nothing else changes.

## How the estimate works

`shared/engine.ts`, deterministic, unit-tested.

- Each produce has a profile: ideal temperature, shelf life at that temperature, Q10, chilling threshold, humidity range.
- Every interval between readings spends `minutes / (shelf_days × 1440) × Q10^((T − T_ideal)/10)` of shelf life, using the stem probe (HW-503, near the produce). Below the chilling threshold colder buys nothing, and the minutes are flagged.
- The range comes from sensor accuracy (±1 °C for the stem probe) and from gaps: anything over 30 s without a reading is unknown time, spread between ideal and last-known temperature.
- The head's DHT11 reads crate air beside the ESP32, which runs warm. It is used for temperature only when the stem reading is missing (at its ±2 °C accuracy). A gap of 3 °C or more between air and stem, held for 2 minutes, is flagged for the receiver to check airflow; it never changes the days.
- Storage at the warehouse is counted at the temperature the warehouse enters and labelled as assumed.
- Likely unsellable = share of items past their own shelf life, assuming ±20% item-to-item spread (normal distribution).
- Knocks, tilts, humidity and light are logged and shown under "Other conditions". They never change the days: a vibration switch fires constantly on a truck and cannot tell drop height or bruising, and there is no calibrated humidity or light factor yet. Add one only with crate trial data behind it.
- Folva potatoes also get a separate greening figure: bright minutes against the study's lit-hour benchmark (32 h at 20 °C, 144 h at 6 °C, interpolated between). It is reported on its own, never added to shelf life.
- Dispatch-by date: days left (low estimate) minus a buffer of 10% of the shelf life, clamped to 0.5 to 3 days. An operational date, not a food-safety date.
- Split lots inherit their parent's history up to the split, once.
- A warehouse can start a **Shared-sensor shipment** from the Forecasts tab: select 2–20 co-located existing lots and one sensor. Every reading is retained against every selected lot, while each lot keeps its own crop profile, history and forecast. The app labels this as a shared-environment estimate. End the trip from any participating lot to end the shared journey for all of them.

## Firmware

`firmware/lollyfresh/lollyfresh.ino` is the stick's firmware for the ESP32-S3. It reads every sensor every 10 s, uploads over wifi, buffers about an hour of readings if wifi drops, and sets the RGB LED from the server's reply. It is built from the hardware team's `full_sensor_values.ino` test sketches and uses the same thermistor conversion.

To flash it:

1. Arduino IDE or `arduino-cli`, board **ESP32S3 Dev Module** (core 4.0.0 checked), libraries **DHT sensor library** and **Adafruit Unified Sensor**.
2. Copy `firmware/lollyfresh/secrets.example.h` to `secrets.h` in the same folder and fill in the hotspot name, password and the laptop's address (`http://<laptop-ip>:8787/api/readings`). `secrets.h` is gitignored.
3. Set `DEVICE_ID` (the label on the stick) and the pins at the top of the sketch. `-1` means not wired. Current wiring from the hardware team: HW-503 analog on GPIO 4 (bottom of the stick), DHT11 on GPIO 5 (top), shock on GPIO 7, tap on GPIO 8. Light, tilt, the HW-503 digital pin and the RGB LED are still `-1`.
4. Power it on standing upright: that position is stored as "upright" for the tilt switch.
5. Open the Serial Monitor at 115200 baud to see each reading, then check `http://<laptop-ip>:8787/api/devices/<DEVICE_ID>`.

Analog sensors must sit on ADC1 pins (GPIO 1 to 10 on the ESP32-S3); ADC2 pins stop working while wifi is on. On Windows, if the build fails with `'C:\Users\<first-name>' is not recognized`, the ESP32 core cannot cope with a space in the user folder: install the core under a folder without spaces (set `ARDUINO_DIRECTORIES_DATA`).

## Firmware contract

One reading per sample, every 10 s, as a JSON object. Fields:

| Field | Module | Notes |
|---|---|---|
| `stem_c` | HW-503 thermistor, analog out (AO) | Convert to °C on the ESP32 and apply an offset found by holding it next to the DHT11. This is the temperature the estimate uses. |
| `stem_alarm` | HW-503 thermistor, digital out (DO) | 1 while above the threshold set on its potentiometer, else 0. Optional. Turns the LED amber. |
| `air_c`, `rh_pct` | HW-507 DHT11 | Crate air in the head. ±2 °C, ±5% RH. Read no faster than once per 2 s. |
| `photo_adc` | HW-486 photoresistor | Raw 12-bit ADC. Bands: under 600 dark, under 2000 dim, otherwise bright (`CONFIG.light` in the engine). If your wiring reads high in the dark, set `LIGHT_INVERTED` in the firmware so the server always gets "higher = brighter". Turn the status LED off while sampling. |
| `shock_edge` | HW-513 shock switch | 1 if it fired since the last sample. Latch it in an interrupt. |
| `tap_edge` | HW-500 tap switch | 1 if it fired since the last sample. Latch it in an interrupt. |
| `tilt_state` | HW-505 mercury tilt switch | 1 while tipped from upright. |
| `age_ms` | | How long ago the sample was taken, in ms. 0 for a fresh sample. Lets a clock-less ESP32 upload a buffered backlog with its real timing, over wifi or Bluetooth. |

Send `null` (or leave a field out) when a sensor gives no valid value. Never send 0 as a stand-in: 0 °C is a real temperature.

```json
{"stem_c":4.2,"stem_alarm":0,"air_c":6.1,"rh_pct":91,"photo_adc":210,"shock_edge":0,"tap_edge":1,"tilt_state":0}
```

### Over wifi (ESP32 straight to the server)

`POST http://<server>:8787/api/readings` with the object above plus `"device_id":"LOLLY-07"`, or a batch as `{"device_id":"LOLLY-07","readings":[...]}` (up to 500). The ESP32 and the server must be on the same network (for example both on the driver's phone hotspot). Plain HTTP to the laptop's IP is fine for the ESP32; HTTPS is only needed for the phone's browser.

Send `age_ms` with every reading (the firmware does). Use `ts` only if the ESP32 has the real time from NTP. With neither, the server stamps each reading on arrival, which is wrong for a buffered backlog.

The response is `{"accepted":1,"duplicates":0,"outside_trip":0,"outside_ts":[],"shared_to_lots":0,"led":"green"}`. Readings only count when a trip is open for that `device_id`: the driver creates the lot with the same sensor ID first. For a shared-sensor shipment, one upload is copied to each selected co-located lot and `shared_to_lots` reports the additional lot assignments. Readings outside any trip are reported in `outside_trip`, not stored.

### Over Bluetooth LE (through the driver's phone)

One notify characteristic, one UTF-8 JSON reading per notification (no `device_id` needed; the phone adds it). Advertise with a name starting `LOLLY` (for example `LOLLY-07`, matching the ID printed on the stick).

| | UUID |
|---|---|
| Service | `4c4f4c4c-5946-5245-5348-000000000001` |
| Reading (notify) | `4c4f4c4c-5946-5245-5348-000000000002` |

### RGB LED (HW-479)

The colour comes from the server, in the `led` field of every wifi upload response and from `GET /api/devices/LOLLY-07`:

| `led` | Meaning |
|---|---|
| `green` | A trip is open and readings are arriving. |
| `amber` | A knock, tap or tilt in the last 30 s, the crate is tipped now, or the HW-503 alarm is on. |
| `red` | A trip is open but no packet for 60 s, or both temperature readings are missing. |
| `off` | No trip open for this sensor. |

Never use green to mean the food is safe. Over Bluetooth the phone does not relay the colour; show green while connected and red when the link drops.

### Sensor check (hardware bring-up)

`GET /api/devices/LOLLY-07` returns the last value and status of every module (`ok`, `missing`, `waiting` for switches that have not fired yet, or `not_seen`), the LED colour, and whether a trip is open. It works before any lot exists, so each module can be checked as it is wired. The Live trip screen shows the same list. `GET /api/devices` lists every sensor the server knows.
