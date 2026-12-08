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

// The company rule: treat goes in when it gets to 0 °F (−18 °C) and below.
// No separate heads-up band — WATCH_F equal to TREAT_F means only the one
// red flag. Either can be moved from Render's Environment without a deploy.
const TREAT_F = Number.isFinite(+process.env.COLD_TREAT_F) && process.env.COLD_TREAT_F !== ""
  ? +process.env.COLD_TREAT_F : 0;    // at or below: treat, no question
const WATCH_F = Number.isFinite(+process.env.COLD_WATCH_F) && process.env.COLD_WATCH_F !== ""
  ? +process.env.COLD_WATCH_F : TREAT_F;   // above TREAT_F and at or below this: worth a word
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
    // Open-Meteo answers in bare GMT ("2026-12-08T18:00"); weather.gov carries
    // its own offset ("…T10:00:00-06:00"). Only the bare one needs the Z.
    const s = String(times[i]);
    const t = Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(s) ? s : s + "Z");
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

// Two sources. Open-Meteo first: it answers a whole fleet in one call. The
// server shares its outgoing address with everyone else on the host, though,
// and a free service may turn that address away for a while — so any place
// Open-Meteo did not answer for is asked of the National Weather Service,
// which covers every road these trucks drive.
const BATCH = 50;          // places per Open-Meteo call
const RETRY_MS = 10 * 60000;

function makeForecaster(fetchFn, opts) {
  const o = { cacheMs: CACHE_MS, now: () => Date.now(), log: (m) => console.error(m), ...(opts || {}) };
  if (!o.base) o.base = "https://api.open-meteo.com/v1/forecast";
  if (!o.nwsBase) o.nwsBase = "https://api.weather.gov";
  if (!o.nwsUA) o.nwsUA = "movex-fuel-board (diesel treat)";
  const cache = new Map();     // key -> { at, data } ; data null = failed, retried after RETRY_MS
  const inflight = new Map();  // key -> promise: trucks at one truck stop ask once, not ten times
  const nwsHourly = new Map(); // key -> forecastHourly URL; a place's grid never moves
  let lastLog = 0;
  const say = (m) => { const t = o.now(); if (t - lastLog > 60000) { lastLog = t; try { o.log(m); } catch {} } };

  const cellOf = (k) => k.split(",").map(Number);              // the cell centre, asked for every truck in it
  const fresh = (hit, now) => hit && now - hit.at < (hit.data ? o.cacheMs : RETRY_MS);
  const store = (k, data, now) => {
    const hit = cache.get(k);
    // A failed lookup keeps the last good forecast rather than wiping it.
    if (data || !hit || !hit.data) cache.set(k, { at: now, data: data || null });
    else cache.set(k, { at: now - o.cacheMs + RETRY_MS, data: hit.data });   // stale but kept; retry soon
  };

  async function openMeteo(keys) {
    const pts = keys.map(cellOf);
    const url = `${o.base}?latitude=${pts.map((p) => p[0]).join(",")}&longitude=${pts.map((p) => p[1]).join(",")}` +
      `&hourly=temperature_2m&temperature_unit=fahrenheit&timezone=GMT&forecast_days=3`;
    const out = {};
    try {
      const r = await fetchFn(url, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) { say(`cold: Open-Meteo ${r.status} (${keys.length} joy) — weather.gov ishlatiladi`); return out; }
      let j = await r.json();
      if (!Array.isArray(j)) j = [j];                            // one place comes back bare
      j.forEach((x, i) => {
        if (x && x.hourly && Array.isArray(x.hourly.time) && keys[i]) out[keys[i]] = { time: x.hourly.time, temp: x.hourly.temperature_2m };
      });
    } catch (e) { say(`cold: Open-Meteo xato: ${e.message} — weather.gov ishlatiladi`); }
    return out;
  }

  async function nws(k) {
    const h = { headers: { "User-Agent": o.nwsUA, Accept: "application/geo+json" }, signal: AbortSignal.timeout(15000) };
    try {
      let url = nwsHourly.get(k);
      if (!url) {
        const [lat, lon] = cellOf(k);
        const r = await fetchFn(`${o.nwsBase}/points/${lat.toFixed(4)},${lon.toFixed(4)}`, h);
        if (!r.ok) { say(`cold: weather.gov points ${r.status} (${k})`); return null; }
        const j = await r.json();
        url = j && j.properties && j.properties.forecastHourly;
        if (!url) return null;
        nwsHourly.set(k, url);
      }
      const r = await fetchFn(url, h);
      if (!r.ok) { say(`cold: weather.gov hourly ${r.status} (${k})`); return null; }
      const j = await r.json();
      const periods = (j && j.properties && j.properties.periods) || [];
      const time = [], temp = [];
      for (const p of periods) {
        if (!p || typeof p.temperature !== "number") continue;
        time.push(p.startTime);
        temp.push(p.temperatureUnit === "C" ? (p.temperature * 9) / 5 + 32 : p.temperature);
      }
      return time.length ? { time, temp } : null;
    } catch (e) { say(`cold: weather.gov xato: ${e.message}`); return null; }
  }

  // Many places at once: every cell not already fresh goes to Open-Meteo in
  // batches, and whatever it left unanswered to weather.gov, a few at a time.
  async function prefetch(points) {
    const now = o.now();
    const keys = [...new Set((points || [])
      .filter((p) => p && p[0] != null && p[1] != null && Number.isFinite(+p[0]) && Number.isFinite(+p[1]))
      .map((p) => keyOf(+p[0], +p[1])))]
      .filter((k) => !fresh(cache.get(k), now) && !inflight.has(k));
    if (!keys.length) return;
    const job = (async () => {
      const got = {};
      for (let i = 0; i < keys.length; i += BATCH) Object.assign(got, await openMeteo(keys.slice(i, i + BATCH)));
      const missing = keys.filter((k) => !got[k]);
      let next = 0;
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (next < missing.length) { const k = missing[next++]; got[k] = await nws(k); }
      }));
      for (const k of keys) store(k, got[k] || null, now);
    })();
    for (const k of keys) inflight.set(k, job.then(() => judge((cache.get(k) || {}).data, o.now())));
    try { await job; } finally { for (const k of keys) inflight.delete(k); }
  }

  async function coldAt(lat, lon) {
    if (lat == null || lon == null || !Number.isFinite(+lat) || !Number.isFinite(+lon)) return null;
    const k = keyOf(+lat, +lon);
    const hit = cache.get(k);
    const now = o.now();
    if (fresh(hit, now)) return judge(hit.data, now);
    if (inflight.has(k)) return inflight.get(k);
    const p = (async () => {
      let data = (await openMeteo([k]))[k] || null;
      if (!data) data = await nws(k);
      store(k, data, now);
      return judge(data || (hit && hit.data), o.now());
    })();
    inflight.set(k, p);
    try { return await p; } finally { inflight.delete(k); }
  }
  coldAt.prefetch = prefetch;
  return coldAt;
}

function judge(data, now) {
  if (!data) return null;
  const c = coldestAhead(data.time, data.temp, now);
  if (!c) return null;
  return { ...c, level: level(c.minF) };
}

// --- The standing alert ---
// The arrival message only reaches trucks that have a stop and are pulling
// into it. This one covers the whole fleet: every truck whose coldest hour
// ahead — where it stands or where it is sent to fuel — is at the treat line,
// named once and then left alone for REPEAT_H, so a cold week does not turn
// the group into a wall of the same names every five minutes.
const REPEAT_H = Number.isFinite(+process.env.COLD_REPEAT_H) && +process.env.COLD_REPEAT_H > 0
  ? +process.env.COLD_REPEAT_H : 12;

// coldMap: unit -> { minF, minC, level, where }
// seen:    unit -> { at } — when that unit was last named
// Returns the units to name now and the seen map to keep.
function dueAlerts(coldMap, seen, nowMs, repeatH) {
  const keep = {};
  const due = [];
  const gap = (repeatH || REPEAT_H) * 3600000;
  for (const [unit, s] of Object.entries(seen || {})) {
    const t = Date.parse(s && s.at);
    if (Number.isFinite(t) && nowMs - t < gap) keep[unit] = s;     // older ones simply drop out
  }
  for (const [unit, c] of Object.entries(coldMap || {})) {
    if (!c || c.level !== "treat") continue;
    if (keep[unit]) continue;
    due.push({ unit, ...c });
  }
  due.sort((a, b) => a.minF - b.minF || String(a.unit).localeCompare(String(b.unit)));
  return { due, seen: keep };
}

const htmlEsc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// items: [{ unit, driver, location, minF, minC, where }] coldest first.
function alertText(items, max) {
  const cap = max || 30;
  const lines = items.slice(0, cap).map((u) => {
    const driver = u.driver && u.driver !== "Unassigned" ? ` (${htmlEsc(u.driver)})` : "";
    const loc = u.location ? ` — ${htmlEsc(String(u.location).slice(0, 60))}` : "";
    const stop = u.where === "stop" ? " · fuel stopda" : "";
    return `• <b>Unit ${htmlEsc(u.unit)}</b>${driver}${loc} · <b>${u.minF}°F</b> (${u.minC}°C)${stop}`;
  });
  const more = items.length > cap ? `\n…va yana ${items.length - cap} ta unit` : "";
  return `❄️ <b>DIESEL TREAT kerak</b>\n${HOURS} soat ichida ${TREAT_F}°F (${fToC(TREAT_F)}°C) va undan sovuq:\n` +
    `${lines.join("\n")}${more}\n\n` +
    `Driverlarga ayting: treat <b>yoqilg'idan OLDIN</b> bakka quyilsin.`;
}

module.exports = { coldestAhead, level, tgLine, keyOf, makeForecaster, fToC, dueAlerts, alertText, TREAT_F, WATCH_F, HOURS, REPEAT_H };
