// Sky Overhead helper — paste this whole file into a Cloudflare Worker, then click Deploy.
// It fetches live aircraft and flight routes on the server, so the browser's CORS rules don't block them.
//   /api/flights?lat=35.78&lon=-78.64&nm=10   -> aircraft near a point
//   /api/route?cs=AAL1234                      -> airline + origin/destination for a callsign
//   /api/test                                  -> checks each flight-data source and shows why any fail

const FEEDS = [
  ["airplanes.live", (la, lo, nm) => `https://api.airplanes.live/v2/point/${la}/${lo}/${nm}`],
  ["adsb.fi",        (la, lo, nm) => `https://opendata.adsb.fi/api/v2/lat/${la}/lon/${lo}/dist/${nm}`],
  ["adsb.lol",       (la, lo, nm) => `https://api.adsb.lol/v2/point/${la}/${lo}/${nm}`],
];
const HEADERS = {
  "user-agent": "Mozilla/5.0 (compatible; SkyOverhead/1.0; classroom flight display)",
  accept: "application/json",
};
const TIMEOUT_MS = 3000;   // per source
const SKIP_MS = 60000;     // after a source fails, skip it for this long

// Remembered between requests while this Worker stays warm.
const skipUntil = {};
let lastGood = null;

function reply(obj, status = 200, cache = "no-store") {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", "cache-control": cache, "access-control-allow-origin": "*" },
  });
}

async function get(url) {
  const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) {
    const body = (await r.text().catch(() => "")).slice(0, 120).replace(/\s+/g, " ");
    throw new Error("HTTP " + r.status + (body ? " " + body : ""));
  }
  return r.json();
}

async function flights(q) {
  const lat = Number(q.get("lat")), lon = Number(q.get("lon"));
  const nm = Math.min(Math.max(Math.ceil(Number(q.get("nm")) || 10), 1), 50);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    return reply({ error: "bad location" }, 400);
  const la = lat.toFixed(4), lo = lon.toFixed(4), now = Date.now(), errors = [];

  // Try the last source that worked first, then the others; skip ones that failed recently.
  let order = FEEDS.slice();
  if (lastGood) order.sort((a, b) => (a[0] === lastGood ? -1 : b[0] === lastGood ? 1 : 0));
  const fresh = order.filter(([n]) => !(skipUntil[n] > now));
  if (fresh.length) order = fresh;   // if every source is being skipped, try them all anyway

  for (const [name, url] of order) {
    try {
      const d = await get(url(la, lo, nm));
      lastGood = name; delete skipUntil[name];
      return reply({ source: name, ac: d.ac || d.aircraft || [] });
    } catch (e) {
      skipUntil[name] = Date.now() + SKIP_MS;
      errors.push(name + ": " + (e.name === "TimeoutError" ? "timed out" : e.message));
    }
  }
  return reply({ error: "all feeds failed", details: errors }, 502);
}

async function route(q) {
  const cs = (q.get("cs") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
  if (!cs) return reply({ route: null });
  try {
    const d = await get("https://api.adsbdb.com/v0/callsign/" + cs);
    return reply({ route: d?.response?.flightroute || null }, 200, "public, max-age=3600");
  } catch { return reply({ route: null }); }
}

async function test() {
  const out = {};
  await Promise.all(FEEDS.map(async ([name, url]) => {
    const t = Date.now();
    try { const d = await get(url("35.7796", "-78.6382", 10)); out[name] = "OK — " + (d.ac || d.aircraft || []).length + " aircraft, " + (Date.now() - t) + " ms"; }
    catch (e) { out[name] = "FAILED — " + (e.name === "TimeoutError" ? "timed out" : e.message) + " (" + (Date.now() - t) + " ms)"; }
  }));
  try { await get("https://api.adsbdb.com/v0/callsign/DAL1"); out["adsbdb (routes)"] = "OK"; }
  catch (e) { out["adsbdb (routes)"] = "FAILED — " + e.message; }
  return reply(out);
}

export default {
  async fetch(req) {
    const u = new URL(req.url), q = u.searchParams;
    if (u.pathname.endsWith("/api/flights")) return flights(q);
    if (u.pathname.endsWith("/api/route")) return route(q);
    if (u.pathname.endsWith("/api/test")) return test();
    return reply({ ok: true, use: ["/api/flights?lat=&lon=&nm=", "/api/route?cs=", "/api/test"] });
  },
};
