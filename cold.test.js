const c = require("./cold.js");

let fails = 0;
function eq(got, want, name) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { fails++; console.error(`✗ ${name}\n  kutilgan: ${JSON.stringify(want)}\n  chiqdi:   ${JSON.stringify(got)}`); }
  else console.log(`✓ ${name}`);
}

// --- level: where the lines fall ---
// Company rule: treat at 0 °F (−18 °C) and below, nothing above it.
eq(c.TREAT_F, 0, "standart chegara 0°F");
eq(c.level(35), null, "35°F — kerak emas");
eq(c.level(20), null, "20°F — kerak emas (qoida 0°F)");
eq(c.level(1), null, "1°F — kerak emas");
eq(c.level(0), "treat", "0°F — treat");
eq(c.level(-5), "treat", "-5°F — treat");
eq(c.level(-20), "treat", "-20°F — treat");
eq(c.level(undefined), null, "harorat yo'q — hech narsa");
// Thresholds can still be moved, and a heads-up band added, from the env.
eq(c.level(25, { treatF: 25 }), "treat", "chegara sozlanadi");
eq(c.level(28, { treatF: 20, watchF: 32 }), "watch", "ehtiyot oralig'i yoqilsa ishlaydi");

// --- coldestAhead: only the hours still to come, inside the window ---
const now = Date.parse("2026-12-08T12:00:00Z");
const times = ["2026-12-08T09:00", "2026-12-08T12:00", "2026-12-09T06:00", "2026-12-10T06:00"];
const temps = [-10, 30, 14, -20];
eq(c.coldestAhead(times, temps, now, 36),
  { minF: 14, minC: -10, at: "2026-12-09T06:00:00.000Z" },
  "o'tgan soat va 36 soatdan keyingisi hisobga olinmaydi");
eq(c.coldestAhead([], [], now), null, "ma'lumot yo'q");
eq(c.coldestAhead(["2026-12-08T13:00"], [null], now), null, "bo'sh harorat o'tkaziladi");

// --- tgLine ---
eq(c.tgLine(null), "", "prognoz yo'q — xabarga hech narsa qo'shilmaydi");
eq(c.tgLine({ minF: 40, minC: 4, level: null }), "", "issiq — jim");
eq(c.tgLine({ minF: 10, minC: -12, level: "treat" }).includes("DIESEL TREAT"), true, "sovuq — treat qatori");
eq(c.tgLine({ minF: 10, minC: -12, level: "treat" }).includes("OLDIN"), true, "yoqilg'idan oldin deyiladi");
eq(c.tgLine({ minF: 28, minC: -2, level: "watch" }).includes("ehtiyot"), true, "salqin — ehtiyot qatori");

// --- keyOf: nearby stops share one forecast ---
eq(c.keyOf(41.80, -87.70), c.keyOf(41.82, -87.68), "yaqin joylar bitta prognoz");

// --- dueAlerts: who to name now ---
{
  const T = Date.parse("2026-12-08T12:00:00Z");
  const map = {
    "101": { minF: -8, minC: -22, level: "treat", where: "truck" },
    "102": { minF: -2, minC: -19, level: "treat", where: "stop" },
    "103": { minF: 15, minC: -9, level: null, where: "truck" },
    "104": { minF: -12, minC: -24, level: "treat", where: "truck" },
  };
  const seen = {
    "104": { at: "2026-12-08T06:00:00Z" },   // told 6h ago — still quiet
    "999": { at: "2026-12-07T20:00:00Z" },   // 16h ago — drops out
  };
  const r = c.dueAlerts(map, seen, T, 12);
  eq(r.due.map((d) => d.unit), ["101", "102"], "faqat treat va hali aytilmaganlar, eng sovug'i birinchi");
  eq(Object.keys(r.seen), ["104"], "12 soatdan eskisi o'chadi");
  const r2 = c.dueAlerts(map, { "104": { at: "2026-12-07T23:00:00Z" } }, T, 12);
  eq(r2.due.map((d) => d.unit), ["104", "101", "102"], "12 soat o'tgach yana aytiladi");
  eq(c.dueAlerts({}, {}, T).due, [], "sovuq yo'q — xabar yo'q");

  const text = c.alertText([
    { unit: "104", driver: "John <Doe>", location: "Fargo, ND", minF: -12, minC: -24, where: "truck" },
    { unit: "102", driver: "Unassigned", location: "", minF: -2, minC: -19, where: "stop" },
  ]);
  eq(text.includes("DIESEL TREAT kerak"), true, "sarlavha");
  eq(text.includes("Unit 104</b> (John &lt;Doe&gt;) — Fargo, ND · <b>-12°F</b> (-24°C)"), true, "qator va HTML himoyasi");
  eq(text.includes("Unit 102</b> · <b>-2°F</b> (-19°C) · fuel stopda"), true, "driver yo'q, stop harorati");
  eq(text.includes("OLDIN"), true, "yoqilg'idan oldin");
  const many = Array.from({ length: 35 }, (_, i) => ({ unit: String(i), minF: -1, minC: -18 }));
  eq(c.alertText(many).includes("yana 5 ta unit"), true, "30 tadan ortig'i qisqartiriladi");
}

// --- makeForecaster: one call per place, cached, survives a failure ---
(async () => {
  let calls = 0, fail = false;
  const fakeFetch = async (url) => {
    calls++;
    if (fail) return { ok: false, json: async () => ({}) };
    eq(url.includes("temperature_unit=fahrenheit"), true, "Fahrenheit so'raladi");
    return { ok: true, json: async () => ({ hourly: { time: ["2026-12-08T18:00", "2026-12-09T08:00"], temperature_2m: [25, -3] } }) };
  };
  let t = now;
  const at = c.makeForecaster(fakeFetch, { now: () => t });
  const a = await at(46.8, -100.8);
  eq(a, { minF: -3, minC: -19, at: "2026-12-09T08:00:00.000Z", level: "treat" }, "prognoz → treat");
  await at(46.82, -100.79);
  eq(calls, 1, "yaqin stop keshdan oladi");
  t += 2 * 3600000; fail = true;
  const b = await at(46.8, -100.8);
  eq(b && b.level, "treat", "xizmat ishlamasa oxirgi prognoz qoladi");
  eq(await at(null, null), null, "koordinata yo'q — null");

  // Ten trucks at one truck stop at the same moment: one call, not ten.
  let n2 = 0;
  const slow = async () => { n2++; await new Promise((r) => setTimeout(r, 20));
    return { ok: true, json: async () => ({ hourly: { time: ["2026-12-08T18:00"], temperature_2m: [30] } }) }; };
  const at2 = c.makeForecaster(slow, { now: () => now });
  const all = await Promise.all(Array.from({ length: 10 }, () => at2(44.0, -103.2)));
  eq(n2, 1, "bir vaqtda so'ralsa bitta chaqiruv");
  eq(all.every((x) => x && x.minF === 30 && x.level === null), true, "hammasi bir xil javob oladi");

  // A whole fleet in one Open-Meteo call; what it refuses goes to weather.gov.
  const urls = [];
  const fleetFetch = async (url) => {
    urls.push(url);
    if (url.includes("open-meteo")) {
      const n = (new URL(url).searchParams.get("latitude") || "").split(",").length;
      if (n === 1) return { ok: false, status: 429, json: async () => ({}) };
      // Answers all but the last place.
      return { ok: true, json: async () => Array.from({ length: n - 1 }, () => ({ hourly: { time: ["2026-12-08T20:00"], temperature_2m: [5] } })) };
    }
    if (url.includes("/points/")) return { ok: true, json: async () => ({ properties: { forecastHourly: "https://api.weather.gov/gridpoints/X/1,1/forecast/hourly" } }) };
    if (url.includes("/forecast/hourly")) return { ok: true, json: async () => ({ properties: { periods: [
      { startTime: "2026-12-08T14:00:00-06:00", temperature: 18, temperatureUnit: "F" },
      { startTime: "2026-12-08T15:00:00-06:00", temperature: 22, temperatureUnit: "F" },
    ] } }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const at3 = c.makeForecaster(fleetFetch, { now: () => now, log: () => {} });
  await at3.prefetch([[46.8, -100.8], [41.8, -87.7], [33.0, -97.0], [46.81, -100.79], [null, 5]]);
  eq(urls.filter((u) => u.includes("open-meteo")).length, 1, "uch joy bitta Open-Meteo chaqiruvida");
  eq((await at3(46.8, -100.8)).minF, 5, "Open-Meteo javobi");
  const fromNws = await at3(33.0, -97.0);
  eq(fromNws && fromNws.minF, 18, "javob berilmagan joy weather.gov dan");
  eq(fromNws && fromNws.at, "2026-12-08T20:00:00.000Z", "weather.gov vaqt mintaqasi to'g'ri o'qiladi");
  const before = urls.length;
  await at3(41.8, -87.7);
  eq(urls.length, before, "prefetchdan keyin qayta so'ralmaydi");

  // A single place that Open-Meteo refuses falls back the same way.
  const at4 = c.makeForecaster(fleetFetch, { now: () => now, log: () => {} });
  eq((await at4(35.0, -90.0)).minF, 18, "bitta joy ham weather.gov ga o'tadi");

  if (fails) { console.error(`\n${fails} ta test o'tmadi`); process.exit(1); }
  console.log("\ncold.js: hammasi o'tdi");
})();
