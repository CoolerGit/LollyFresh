# LollyFresh demo architecture

## Scope

This version is a deliberately narrow, hardware-compatible supply-chain demo. It starts with no
preloaded lots, so every card shown in the app comes from a mission created in the current run.
The calibrated firmware under `firmware/lollyfresh/` is outside this redesign and is not changed.

```text
Driver creates mission
        │ Farm → Warehouse (simulated or real sensor)
        ▼
Driver ends first journey ──► immutable arrival snapshot
        ▼
Warehouse receives and stores
        ▼
Driver collects and starts Warehouse → Retailer journey
        ▼
Driver ends second journey ─► immutable arrival snapshot
        ▼
Retailer reads condition passport and sell-by guidance
```

## Roles and surfaces

| Preview role | Can do | Cannot do |
| --- | --- | --- |
| Driver | Create a mission, run Bluetooth/simulation, end each transport leg, collect stored lots for retailer delivery | Change warehouse storage or retailer information |
| Warehouse | See arrivals and all tracked lots, receive/store arrivals, inspect forecasts and conditions | Create or end a driver journey |
| Retailer | See deliveries addressed to the retailer, inspect sell-by guidance, custody and the recorded arrival condition, report a problem | Dispatch, receive into warehouse, or alter forecasts |

The role switch is a presentation control stored in the browser, not production login or access
control. A production deployment should replace it with authenticated accounts, organization and
location membership, and server-enforced authorization. It is intentionally marked **Preview role**
in the demo UI rather than pretending this is security.

## Data model

- **locations** — small route registry: every place has one user-facing type: Farm, Warehouse or Retailer.
  The mission forms load this table through `/api/locations`; no route list lives in React.
- **lots** — the produce identity, amount, current location and state.
- **segments** — a contiguous period of transit or entered-temperature storage. Transit segments
  have a Farm → Warehouse or Warehouse → Retailer leg, driver, sensor ID and a simulated flag.
- **readings** — append-only sensor/simulator samples tied to one transport segment.
- **custody_events** — append-only evidence of create, arrive, store, dispatch and delivery steps.
- **journey_snapshots** — an immutable condition record written the moment a driver ends a
  transport segment. It stores the estimated freshness range and final available sensor values.

## Mission state machine

```text
in_transit (farm → warehouse)
  -- driver ends --> arrived
  -- warehouse stores --> in_storage
  -- driver starts retailer leg --> in_transit (warehouse → retailer)
  -- driver ends --> at_retail
```

The API validates the stage at every transition. A retail journey cannot start until warehouse
storage exists. A driver creates and ends both transit legs, preventing the old ambiguous
“warehouse starts / retailer ends” handoff.

## Sensor and simulation boundary

Both sources produce the same reading contract and travel through `POST /api/readings`:

- **Simulation** is explicitly selected per journey, uses a generated `SIM-*` device ID, and is
  labelled throughout the UI. It starts immediately so a short demo journey has a real saved
  reading and estimate.
- **Hardware** uses the ID printed on the calibrated ESP32 stick. Wi‑Fi can post directly to the
  server; a phone browser can bridge Bluetooth notifications. No firmware pin, threshold or
  calibration code is modified here.

Freshness stays driven by temperature under the current research model. Humidity, light, motion,
tap and tilt stay visible in the condition history instead of producing invented shelf-life debits.
The produce/air temperature gradient is displayed as an airflow warning when it persists.
