// Duikplekken: berekent uit de stroomverwachting van Rijkswaterstaat wanneer het water kentert
// en hoe lang de stroming rond de kentering onder de grens blijft.
import fs from "node:fs";
import path from "node:path";

export const GRENS = 20; // cm/s, de bovengrens die de Nederlandse Onderwatersport Bond adviseert
export const MAX_OUD = 8 * 3600e3; // oudere verwachtingen tonen we niet: liever geen tijd dan een verkeerde
const MIN_VOORUIT = 12 * 3600e3; // loopt de verwachting korter door, dan hapert het model bij de bron
const STAP = 10 * 60e3;

export const GEBIEDEN = [
  { id: "sd", naam: "Schouwen-Duiveland" },
  { id: "nb", naam: "Noord-Beveland" },
  { id: "zb", naam: "Zuid-Beveland" },
  { id: "th", naam: "Tholen en Stavenisse" },
];

const hoek = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

// Kentering = laagste stroomsnelheid binnen een uur, waarbij de stroomrichting omdraait.
// Zonder richting telt alleen een minimum waarbij het water bijna stilstaat.
export function kenteringen({ start, v, r }) {
  const t0 = Date.parse(start), iso = (i) => new Date(t0 + i * STAP).toISOString();
  const uit = [];
  for (let i = 3; i < v.length - 3; i++) {
    if (v[i] === null) continue;
    let laagste = true;
    for (let k = Math.max(0, i - 6); k <= Math.min(v.length - 1, i + 6); k++)
      if (v[k] !== null && (v[k] < v[i] || (v[k] === v[i] && k < i))) { laagste = false; break; }
    if (!laagste) continue;
    const voor = r?.[i - 3] ?? null, na = r?.[i + 3] ?? null;
    if (voor !== null && na !== null ? hoek(voor, na) < 100 : v[i] > 12) continue;
    const k = { t: iso(i), v: v[i], van: null, tot: null, einde: iso(i) };
    if (v[i] <= GRENS) {
      let a = i, b = i;
      while (a > 0 && v[a - 1] !== null && v[a - 1] <= GRENS) a--;
      while (b < v.length - 1 && v[b + 1] !== null && v[b + 1] <= GRENS) b++;
      k.van = iso(a); k.tot = iso(b); k.minuten = (b - a) * 10;
      k.einde = k.minuten > 240 ? k.t : k.tot; // bij lang zwakke stroming is de kentering zelf het ijkpunt
      k.open = a === 0 || b === v.length - 1; // loopt door buiten de verwachting
    }
    uit.push(k);
  }
  return uit;
}

// "HW" of "LW" als er binnen 2,5 uur een hoog- of laagwater bij hoort
export function bijGetij(t, extremen = []) {
  const ms = Date.parse(t);
  let best = null;
  for (const e of extremen) {
    const d = Math.abs(Date.parse(e.t) - ms);
    if (d <= 2.5 * 3600e3 && (!best || d < best.d)) best = { d, e };
  }
  return best?.e ?? null;
}

export const duur = (min) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} u${min % 60 ? ` ${min % 60} min` : ""}`);

let cache;
export function duikplekken(nu = Date.now()) {
  if (cache) return cache;
  const root = process.cwd();
  const lees = (f) => { try { return JSON.parse(fs.readFileSync(path.join(root, f), "utf8")); } catch { return null; } };
  const stroming = lees("data/metingen/duiken.json")?.plekken ?? {};
  const plaats = {};
  const meting = (slug) => (plaats[slug] ??= lees(`data/metingen/${slug}.json`) ?? {});
  cache = (lees("data/duikplekken.json") ?? []).map((p) => {
    const s = stroming[p.id];
    const eind = s ? Date.parse(s.start) + (s.v.length - 1) * STAP : 0;
    const geldig = !!s && nu - Date.parse(s.opgehaald) < MAX_OUD && eind - nu > MIN_VOORUIT;
    const ext = meting(p.plaats).getij?.extremen ?? [];
    const alle = geldig ? kenteringen(s).filter((k) => Date.parse(k.einde) > nu).map((k) => ({ ...k, getij: bijGetij(k.t, ext) })) : [];
    return { ...p, stroming: geldig ? s : null, eind: geldig ? new Date(eind).toISOString() : null, opgehaald: s?.opgehaald ?? null, kenteringen: alle, max: geldig ? Math.max(...s.v) : null, meting: meting(p.plaats), temperatuur: meting(p.temp).temperatuur ?? null };
  });
  return cache;
}
