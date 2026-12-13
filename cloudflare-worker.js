// Sky Overhead helper — paste this whole file into a Cloudflare Worker.
// It fetches live aircraft and flight routes on the server, so the browser's CORS rules don't block them.
//   /api/flights?lat=35.78&lon=-78.64&nm=10   -> aircraft near a point
//   /api/route?cs=AAL1234                      -> airline + origin/destination for a callsign

const FEEDS = [
  ["airplanes.live", (la, lo, nm) => `https://api.airplanes.live/v2/point/${la}/${lo}/${nm}`],
  ["adsb.fi",        (la, lo, nm) => `https://opendata.adsb.fi/api/v2/lat/${la}/lon/${lo}/dist/${nm}`],
  ["adsb.lol",       (la, lo, nm) => `https://api.adsb.lol/v2/point/${la}/${lo}/${nm}`],
];
const UA = { "user-agent": "SkyOverhead/1.0 (classroom flight display)", accept: "application/json" };

function reply(obj, status = 200, cache = "no-store") {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": cache,
      "access-control-allow-origin": "*",
    },
  });
}

async function get(url) {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}

export default {
  async fetch(req) {
    const u = new URL(req.url), q = u.searchParams;

    if (u.pathname.endsWith("/api/flights")) {
      const lat = Number(q.get("lat")), lon = Number(q.get("lon"));
      const nm = Math.min(Math.max(Math.ceil(Number(q.get("nm")) || 10), 1), 50);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
        return reply({ error: "bad location" }, 400);
      const la = lat.toFixed(4), lo = lon.toFixed(4), errors = [];
      for (const [name, url] of FEEDS) {
        try {
          const d = await get(url(la, lo, nm));
          return reply({ source: name, ac: d.ac || d.aircraft || [] });
        } catch (e) { errors.push(name + ": " + e.message); }
      }
      return reply({ error: "all feeds failed", details: errors }, 502);
    }

    if (u.pathname.endsWith("/api/route")) {
      const cs = (q.get("cs") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
      if (!cs) return reply({ route: null });
      try {
        const d = await get("https://api.adsbdb.com/v0/callsign/" + cs);
        return reply({ route: d?.response?.flightroute || null }, 200, "public, max-age=3600");
      } catch { return reply({ route: null }); }
    }

    return reply({ ok: true, use: ["/api/flights?lat=&lon=&nm=", "/api/route?cs="] });
  },
};
