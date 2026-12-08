const c = require("./cold.js");

let fails = 0;
function eq(got, want, name) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { fails++; console.error(`✗ ${name}\n  kutilgan: ${JSON.stringify(want)}\n  chiqdi:   ${JSON.stringify(got)}`); }
  else console.log(`✓ ${name}`);
}

// --- level: where the lines fall ---
eq(c.level(35), null, "35°F — kerak emas");
eq(c.level(32), "watch", "32°F — ehtiyot");
eq(c.level(21), "watch", "21°F — ehtiyot");
eq(c.level(20), "treat", "20°F — treat");
eq(c.level(-5), "treat", "-5°F — treat");
eq(c.level(undefined), null, "harorat yo'q — hech narsa");
eq(c.level(25, { treatF: 25 }), "treat", "chegara sozlanadi");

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

// --- makeForecaster: one call per place, cached, survives a failure ---
(async () => {
  let calls = 0, fail = false;
  const fakeFetch = async (url) => {
    calls++;
    if (fail) return { ok: false, json: async () => ({}) };
    eq(url.includes("temperature_unit=fahrenheit"), true, "Fahrenheit so'raladi");
    return { ok: true, json: async () => ({ hourly: { time: ["2026-12-08T18:00", "2026-12-09T08:00"], temperature_2m: [25, 8] } }) };
  };
  let t = now;
  const at = c.makeForecaster(fakeFetch, { now: () => t });
  const a = await at(46.8, -100.8);
  eq(a, { minF: 8, minC: -13, at: "2026-12-09T08:00:00.000Z", level: "treat" }, "prognoz → treat");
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
  eq(all.every((x) => x && x.minF === 30 && x.level === "watch"), true, "hammasi bir xil javob oladi");

  if (fails) { console.error(`\n${fails} ta test o'tmadi`); process.exit(1); }
  console.log("\ncold.js: hammasi o'tdi");
})();
