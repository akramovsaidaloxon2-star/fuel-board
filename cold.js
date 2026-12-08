"use strict";
// Does this fuel stop need diesel treat (anti-gel) poured in before the pump.
//
// #2 diesel starts to cloud and gel somewhere around 20 °F, and a gelled tank
// is a tow, a heated bay and a lost day — while a bottle of treat costs a few
// dollars. The treat only mixes properly when it goes in *before* the fuel, so
// the moment to say it is when the truck is pulling into the stop, and the
// temperature that matters is not this minute's but the coldest the truck
// will sit through on the fuel it is about to take: tonight, tomorrow morning.
//
// The forecast comes from Open-Meteo: free, no key, one call per place, and it
// answers in Fahrenheit directly. Kept apart from the server so the judgement
// can be tested against fixed numbers instead of against today's weather.

const TREAT_F = Number.isFinite(+process.env.COLD_TREAT_F) && process.env.COLD_TREAT_F !== ""
  ? +process.env.COLD_TREAT_F : 20;   // at or below: treat, no question
const WATCH_F = Number.isFinite(+process.env.COLD_WATCH_F) && process.env.COLD_WATCH_F !== ""
  ? +process.env.COLD_WATCH_F : 32;   // at or below: worth a word
const HOURS = 36;                     // tonight and tomorrow morning, whatever the time now
const CACHE_MS = 60 * 60000;          // forecasts move hourly at best

const fToC = (f) => Math.round(((f - 32) * 5) / 9);

// The coldest hour from now through the window. Hours already past are left
// out: the board asks again every few minutes, and last night's low says
// nothing about the fuel going in now.
function coldestAhead(times, temps, nowMs, hours) {
  const end = nowMs + (hours || HOURS) * 3600000;
  let min = null, at = null;
  for (let i = 0; i < (times || []).length; i++) {
    const t = Date.parse(times[i].endsWith("Z") ? times[i] : times[i] + "Z");
    const f = temps && temps[i];
    if (!Number.isFinite(t) || typeof f !== "number") continue;
    if (t < nowMs - 3600000 || t > end) continue;      // the current hour still counts
    if (min == null || f < min) { min = f; at = new Date(t).toISOString(); }
  }
  return min == null ? null : { minF: Math.round(min), minC: fToC(min), at };
}

// "treat" | "watch" | null
function level(minF, opts) {
  const o = { treatF: TREAT_F, watchF: WATCH_F, ...(opts || {}) };
  if (typeof minF !== "number") return null;
  if (minF <= o.treatF) return "treat";
  if (minF <= o.watchF) return "watch";
  return null;
}

// One line for the arrival message, or "" when it is warm enough not to say.
function tgLine(c) {
  if (!c || !c.level) return "";
  const t = `<b>${c.minF}°F</b> (${c.minC}°C)`;
  return c.level === "treat"
    ? `\n❄️ <b>DIESEL TREAT qo'shsin</b> — ${HOURS} soat ichida eng past ${t}.\nTreat <b>yoqilg'idan OLDIN</b> bakka quyilsin.`
    : `\n🌡 Sovuq: eng past ${t} — treat ehtiyot uchun qo'shsa yaxshi.`;
}

// Nearby stops share a forecast: a quarter of a degree is ~15 miles, finer
// than the forecast grid itself is worth.
const keyOf = (lat, lon) => `${(Math.round(lat * 4) / 4).toFixed(2)},${(Math.round(lon * 4) / 4).toFixed(2)}`;

function makeForecaster(fetchFn, opts) {
  const o = { cacheMs: CACHE_MS, now: () => Date.now(), ...(opts || {}) };
  if (!o.base) o.base = "https://api.open-meteo.com/v1/forecast";
  const cache = new Map();   // key -> { at, data } ; data null = failed, retried after a short wait
  const inflight = new Map();  // key -> promise: trucks at one truck stop ask once, not ten times
  return async function coldAt(lat, lon) {
    if (lat == null || lon == null || !Number.isFinite(+lat) || !Number.isFinite(+lon)) return null;
    const k = keyOf(+lat, +lon);
    const hit = cache.get(k);
    const now = o.now();
    if (hit && now - hit.at < (hit.data ? o.cacheMs : 10 * 60000)) return judge(hit.data, now);
    if (inflight.has(k)) return inflight.get(k);
    const p = lookup(k, lat, lon, hit, now);
    inflight.set(k, p);
    try { return await p; } finally { inflight.delete(k); }
  };
  async function lookup(k, lat, lon, hit, now) {
    let data = null;
    try {
      const url = `${o.base}?latitude=${(+lat).toFixed(3)}&longitude=${(+lon).toFixed(3)}` +
        `&hourly=temperature_2m&temperature_unit=fahrenheit&timezone=GMT&forecast_days=3`;
      const r = await fetchFn(url, { signal: AbortSignal.timeout(10000) });
      if (r.ok) {
        const j = await r.json();
        if (j && j.hourly && Array.isArray(j.hourly.time)) data = { time: j.hourly.time, temp: j.hourly.temperature_2m };
      }
    } catch { data = null; }
    // A failed lookup keeps the last good forecast rather than wiping it.
    if (data || !hit) cache.set(k, { at: now, data: data || null });
    return judge(data || (hit && hit.data), now);
  }
}

function judge(data, now) {
  if (!data) return null;
  const c = coldestAhead(data.time, data.temp, now);
  if (!c) return null;
  return { ...c, level: level(c.minF) };
}

module.exports = { coldestAhead, level, tgLine, keyOf, makeForecaster, fToC, TREAT_F, WATCH_F, HOURS };
