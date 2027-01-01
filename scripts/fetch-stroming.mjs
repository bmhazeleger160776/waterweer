// Haalt per duikplek de verwachte stroming op uit het Oosterschelde-model van Rijkswaterstaat
// (RWsOS Viewer) en schrijft alles naar data/metingen/duiken.json.
// - v: stroomsnelheid in cm/s, r: richting waar het water heen stroomt in graden, om de 10 minuten
// Lukt een plek niet, dan blijft de vorige reeks staan, mét het oude ophaaltijdstip. De pagina's
// tonen geen tijden meer als een reeks te oud is (zie src/lib/kentering.js).
// Dit script stopt nooit met een foutcode: de rest van de site moet altijd door kunnen.
//
// Gebruik: node scripts/fetch-stroming.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLEKKEN = JSON.parse(fs.readFileSync(path.join(ROOT, "data/duikplekken.json"), "utf8"));
const UIT = path.join(ROOT, "data/metingen/duiken.json");
const BASE = "https://rwsos.rws.nl/wb-api/dd/2.0/timeseries";
const STAP = 10 * 60e3;

async function reeks(id, type, bron, van, tot) {
  const q = new URLSearchParams({ observationTypeId: type, sourceName: bron, locationCode: id, startTime: van, endTime: tot });
  let fout;
  for (let poging = 0; poging < 2; poging++) {
    try {
      const res = await fetch(`${BASE}?${q}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const ev = (await res.json()).results?.[0]?.events ?? [];
      return new Map(ev.filter((e) => typeof e.value === "number" && e.value >= 0 && e.value < 900).map((e) => [Date.parse(e.timeStamp), e.value]));
    } catch (e) { fout = e; }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw fout;
}

async function plek(p, nu) {
  const van = new Date(Math.floor((nu - 3 * 3600e3) / STAP) * STAP);
  const tot = new Date(nu + 72 * 3600e3);
  const iso = (d) => d.toISOString().slice(0, 19) + "Z";
  const snel = await reeks(p.id, "SG_SOF_6.1.ms", "compute", iso(van), iso(tot));
  if (snel.size < 60) throw new Error(`te weinig waarden (${snel.size})`);
  const richt = await reeks(p.id, "SG.2", "SOF_6", iso(van), iso(tot)).catch(() => new Map());
  const t0 = Math.min(...snel.keys()), t1 = Math.max(...snel.keys());
  const v = [], r = [];
  for (let t = t0; t <= t1; t += STAP) {
    v.push(snel.has(t) ? Math.round(snel.get(t) * 100) : null);
    r.push(richt.has(t) ? Math.round(richt.get(t)) : null);
  }
  // Rijkswaterstaat levert m/s. Staat er ooit iets anders, dan liever geen tijden dan verkeerde.
  if (Math.max(...v) > 400) throw new Error("onwaarschijnlijke snelheid, eenheid gewijzigd?");
  return { opgehaald: new Date(nu).toISOString(), start: new Date(t0).toISOString(), v, r: r.some((x) => x !== null) ? r : null };
}

try {
  let oud = {};
  try { oud = JSON.parse(fs.readFileSync(UIT, "utf8")).plekken ?? {}; } catch {}
  const nu = Date.now(), nieuw = {}, mis = [];
  let achtereen = 0;
  for (const p of PLEKKEN) {
    try {
      if (achtereen >= 3) throw new Error("bron niet bereikbaar");
      nieuw[p.id] = await plek(p, nu);
      achtereen = 0;
    } catch (e) {
      achtereen++;
      mis.push(`${p.naam}: ${e.message}`);
      if (oud[p.id]) nieuw[p.id] = oud[p.id];
    }
  }
  fs.mkdirSync(path.dirname(UIT), { recursive: true });
  const regels = Object.entries(nieuw).map(([id, d]) => `  ${JSON.stringify(id)}: ${JSON.stringify(d)}`);
  fs.writeFileSync(UIT, `{ "plekken": {\n${regels.join(",\n")}\n} }\n`);
  console.log(`stroming: ${PLEKKEN.length - mis.length} van ${PLEKKEN.length} duikplekken opgehaald${mis.length ? "\n  niet gelukt -> " + mis.join(" | ") : ""}`);
} catch (e) {
  console.error(`stroming: overgeslagen (${e.message})`);
}
