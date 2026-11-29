// LollyFresh sensor stick firmware for the ESP32-S3.
//
// Every SAMPLE_MS it reads all sensors, adds one reading to a RAM buffer, and uploads the
// buffer over wifi to the dashboard (POST /api/readings). If wifi drops, readings wait in
// the buffer (about 1 hour) and upload later with their real timing (age_ms). The reply
// tells the stick which colour to show on the RGB LED.
//
// Before flashing:
//   1. Copy secrets.example.h to secrets.h and fill in the wifi name, password and server.
//      secrets.h is gitignored: never commit it.
//   2. Set DEVICE_ID to the label on the stick. The driver must create the lot with the same ID.
//   3. Set the pins below to match the wiring. Use -1 for anything not wired yet.
//   4. Power the stick on standing upright: that position is remembered as "upright" for tilt.
//
// Needs: Arduino-ESP32 core (built and checked on 4.0.0), "DHT sensor library" and "Adafruit Unified Sensor".

#include <WiFi.h>
#include <HTTPClient.h>
#include <DHT.h>
#include <math.h>
#include "secrets.h"  // WIFI_SSID, WIFI_PASS, SERVER_URL

// ---------- identity ----------
const char* DEVICE_ID = "LOLLY-01";

// ---------- pins (change as you wire; -1 = not connected) ----------
// Analog sensors must be on ADC1 pins (GPIO 1 to 10 on the ESP32-S3): ADC2 stops working with wifi on.
const int PIN_STEM_AO = -1;   // HW-503 thermistor analog out. Bottom of the stick, near the produce.
const int PIN_STEM_DO = -1;  // HW-503 digital out (threshold set on its potentiometer). Optional.
const int PIN_DHT = 15;       // HW-507 DHT11 signal. Top of the stick: crate air temperature and humidity.
const int PIN_LIGHT = 8;    // HW-486 photoresistor signal (analog, ADC1 pin).
const int PIN_SHOCK = 16;     // HW-513 shock switch signal.
const int PIN_TAP = 17;       // HW-500 tap switch signal.
const int PIN_TILT = 7;     // HW-505 mercury tilt switch signal.
const int PIN_LED_R = 4;    // HW-479 RGB LED pins.
const int PIN_LED_G = 5;
const int PIN_LED_B = 6;

// ---------- behaviour switches (check on the bench) ----------
const bool LED_COMMON_ANODE = false;  // true if the LED lights when its pin goes LOW
const int STEM_DO_ALARM_LEVEL = HIGH; // pin level of HW-503 DO when above its threshold
// Bench-checked with this kit: both modules report the opposite logical direction from the
// dashboard convention. Keep the server contract stable: higher photo_adc = brighter and
// tilt_state 1 = tipped away from the upright position.
const bool LIGHT_INVERTED = true;     // this LDR's raw number goes DOWN as it gets brighter
const bool TILT_INVERTED = true;      // this tilt module's current upright/tipped output is reversed

// ---------- calibration ----------
// Same conversion as the hardware team's test sketch: 10 kOhm divider, thermistor wired to +,
// standard 10 kOhm NTC Steinhart-Hart coefficients.
const float SERIES_RESISTOR = 10000.0;
const float SH_A = 0.001129148, SH_B = 0.000234125, SH_C = 0.0000000876741;
const float STEM_OFFSET_C = 0.0;      // add after comparing with a real thermometer (ice water, room)

// ---------- timing ----------
const uint32_t SAMPLE_MS = 10000;     // one reading every 10 s (the dashboard treats gaps over 30 s as unknown)
const int BUFFER_SIZE = 360;          // 360 x 10 s = 1 hour of readings kept while offline
const int BATCH_SIZE = 40;            // readings per upload
const uint16_t HTTP_TIMEOUT_MS = 4000;

// ---------- state ----------
struct Sample {
  uint32_t at;        // millis() when taken
  float stem, air, rh; // NAN = no valid value
  int photo;          // -1 = no value
  uint8_t shock, tap, tilt, alarm;
};

Sample buffer[BUFFER_SIZE];
int head = 0, count = 0;              // ring buffer: oldest at head
volatile bool shockFlag = false, tapFlag = false;
int uprightLevel = HIGH;
uint32_t lastSample = 0;
DHT dht(PIN_DHT >= 0 ? PIN_DHT : 0, DHT11);

void IRAM_ATTR onShock() { shockFlag = true; }
void IRAM_ATTR onTap() { tapFlag = true; }

// ---------- LED ----------
void ledPin(int pin, bool on) {
  if (pin < 0) return;
  digitalWrite(pin, (on != LED_COMMON_ANODE) ? HIGH : LOW);
}

void setLed(bool r, bool g, bool b) {
  ledPin(PIN_LED_R, r);
  ledPin(PIN_LED_G, g);
  ledPin(PIN_LED_B, b);
}

bool ledR = false, ledG = false, ledB = false;

void showLed(const char* colour) {
  ledR = ledG = ledB = false;
  if (strcmp(colour, "green") == 0) ledG = true;
  else if (strcmp(colour, "amber") == 0) { ledR = true; ledG = true; }
  else if (strcmp(colour, "red") == 0) ledR = true;
  setLed(ledR, ledG, ledB);  // "off" leaves all three off
}

// ---------- sensors ----------
float readStemC() {
  if (PIN_STEM_AO < 0) return NAN;
  long sum = 0;
  for (int i = 0; i < 16; i++) sum += analogRead(PIN_STEM_AO);  // average out ADC noise
  float raw = sum / 16.0;
  if (raw <= 0 || raw >= 4095) return NAN;                      // open or shorted probe
  float resistance = SERIES_RESISTOR / (4095.0 / raw - 1.0);
  float lnR = log(resistance);
  float kelvin = 1.0 / (SH_A + SH_B * lnR + SH_C * lnR * lnR * lnR);
  float c = kelvin - 273.15 + STEM_OFFSET_C;
  return (c < -30 || c > 70) ? NAN : c;                         // outside the sensor's sensible range
}

int readLight() {
  if (PIN_LIGHT < 0) return -1;
  setLed(false, false, false);  // our own LED must not light the photoresistor
  delay(5);
  long sum = 0;
  for (int i = 0; i < 8; i++) sum += analogRead(PIN_LIGHT);
  setLed(ledR, ledG, ledB);
  int v = sum / 8;
  return LIGHT_INVERTED ? 4095 - v : v;
}

void takeSample() {
  Sample s;
  s.at = millis();
  s.stem = readStemC();
  s.air = PIN_DHT >= 0 ? dht.readTemperature() : NAN;  // NAN on a failed read
  s.rh = PIN_DHT >= 0 ? dht.readHumidity() : NAN;
  s.photo = readLight();
  noInterrupts();
  s.shock = shockFlag; shockFlag = false;
  s.tap = tapFlag; tapFlag = false;
  interrupts();
  const bool tipped = PIN_TILT >= 0 && digitalRead(PIN_TILT) != uprightLevel;
  s.tilt = TILT_INVERTED ? !tipped : tipped;
  s.alarm = (PIN_STEM_DO >= 0 && digitalRead(PIN_STEM_DO) == STEM_DO_ALARM_LEVEL) ? 1 : 0;

  if (count == BUFFER_SIZE) { head = (head + 1) % BUFFER_SIZE; count--; }  // full: drop the oldest
  buffer[(head + count) % BUFFER_SIZE] = s;
  count++;

  Serial.printf("stem %.2f C | air %.1f C | rh %.0f%% | light %d | shock %d tap %d tilt %d | buffered %d\n",
                s.stem, s.air, s.rh, s.photo, s.shock, s.tap, s.tilt, count);
}

// ---------- upload ----------
void addNumber(String& out, const char* key, float v, int decimals) {
  out += ",\""; out += key; out += "\":";
  if (isnan(v)) out += "null"; else out += String(v, decimals);
}

// Sends up to BATCH_SIZE of the oldest readings. Returns true if the server accepted the request.
bool uploadBatch() {
  int n = min(count, BATCH_SIZE);
  uint32_t now = millis();
  String body;
  body.reserve(n * 150 + 64);
  body += "{\"device_id\":\""; body += DEVICE_ID; body += "\",\"readings\":[";
  for (int i = 0; i < n; i++) {
    const Sample& s = buffer[(head + i) % BUFFER_SIZE];
    if (i) body += ",";
    body += "{\"age_ms\":"; body += String(now - s.at);
    addNumber(body, "stem_c", s.stem, 2);
    addNumber(body, "air_c", s.air, 1);
    addNumber(body, "rh_pct", s.rh, 0);
    if (s.photo >= 0) { body += ",\"photo_adc\":"; body += String(s.photo); }
    body += ",\"shock_edge\":"; body += String(s.shock);
    body += ",\"tap_edge\":"; body += String(s.tap);
    if (PIN_TILT >= 0) { body += ",\"tilt_state\":"; body += String(s.tilt); }
    if (PIN_STEM_DO >= 0) { body += ",\"stem_alarm\":"; body += String(s.alarm); }
    body += "}";
  }
  body += "]}";

  HTTPClient http;
  http.setTimeout(HTTP_TIMEOUT_MS);
  if (!http.begin(SERVER_URL)) return false;
  http.addHeader("Content-Type", "application/json");
  int code = http.POST(body);
  if (code != 200) {
    // If only the reply was lost, the server already stored this batch; it skips the resend's near-duplicates.
    Serial.printf("Upload failed: HTTP %d\n", code);
    http.end();
    return false;
  }
  String reply = http.getString();
  http.end();

  head = (head + n) % BUFFER_SIZE;  // the server stored them (or already had them)
  count -= n;

  int at = reply.indexOf("\"led\":\"");
  if (at >= 0) {
    String colour = reply.substring(at + 7, reply.indexOf('"', at + 7));
    showLed(colour.c_str());
  }
  if (reply.indexOf("\"outside_trip\":0") < 0) {
    Serial.println("Some readings matched no open trip. Create the lot with this DEVICE_ID first.");
  }
  return true;
}

// ---------- setup / loop ----------
void setup() {
  Serial.begin(115200);
  analogReadResolution(12);

  for (int pin : {PIN_LED_R, PIN_LED_G, PIN_LED_B}) if (pin >= 0) pinMode(pin, OUTPUT);
  setLed(false, false, false);
  if (PIN_DHT >= 0) dht.begin();
  if (PIN_STEM_DO >= 0) pinMode(PIN_STEM_DO, INPUT);
  if (PIN_TILT >= 0) { pinMode(PIN_TILT, INPUT); uprightLevel = digitalRead(PIN_TILT); }
  if (PIN_SHOCK >= 0) { pinMode(PIN_SHOCK, INPUT); attachInterrupt(digitalPinToInterrupt(PIN_SHOCK), onShock, CHANGE); }
  if (PIN_TAP >= 0) { pinMode(PIN_TAP, INPUT); attachInterrupt(digitalPinToInterrupt(PIN_TAP), onTap, CHANGE); }

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.printf("LollyFresh %s starting. Connecting to wifi...\n", DEVICE_ID);
  lastSample = millis() - SAMPLE_MS;  // take the first reading straight away
}

void loop() {
  if (millis() - lastSample >= SAMPLE_MS) {
    lastSample = millis();  // a slow upload delays the next sample instead of causing a burst
    takeSample();

    if (WiFi.status() == WL_CONNECTED) {
      // Drain the backlog a few batches at a time so sampling never stalls for long.
      for (int i = 0; i < 3 && count > 0; i++) {
        if (!uploadBatch()) { showLed("red"); break; }  // server unreachable or erroring: nothing is being recorded
      }
    } else {
      showLed("red");  // not reaching the dashboard: nothing is being recorded there
      Serial.printf("No wifi. %d readings waiting.\n", count);
    }
  }
  delay(20);
}
