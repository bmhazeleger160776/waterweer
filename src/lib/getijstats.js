import fs from "node:fs";
import path from "node:path";
import { jarenVoor, leesJaar } from "./jaar.js";

const root = process.cwd();
export const locaties = () => JSON.parse(fs.readFileSync(path.join(root, "data/locaties.json"), "utf8"))
  .filter((l) => l.rws?.getij && fs.existsSync(path.join(root, `data/metingen/${l.slug}.json`)));

// Gemiddeld getijverschil (hoogwater min gemiddelde van de omliggende laagwaters) per meetpunt
export function gemiddeldVerschil(code) {
  const jaar = jarenVoor(code).at(-1);
  if (!jaar) return null;
  const e = leesJaar(code, jaar).ext;
  const r = [];
  for (let i = 1; i < e.length - 1; i++) {
    if (e[i][2] === "H" && e[i - 1][2] === "L" && e[i + 1][2] === "L") r.push(e[i][1] - (e[i - 1][1] + e[i + 1][1]) / 2);
  }
  return r.length ? { jaar, cm: Math.round(r.reduce((a, b) => a + b, 0) / r.length) } : null;
}

// Per plaats het gemiddelde getijverschil, gesorteerd van groot naar klein
export function verschilTabel() {
  return locaties()
    .map((l) => ({ l, v: gemiddeldVerschil(l.rws.getij.code) }))
    .filter((x) => x.v)
    .sort((a, b) => b.v.cm - a.v.cm);
}

// Springtij- en doodtijdagen: dagen met het grootste/kleinste getijverschil binnen ±5 dagen
export function springDood(code, vanaf, aantal = 6) {
  const jaar = jarenVoor(code).at(-1);
  if (!jaar) return [];
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" });
  const perDag = new Map();
  for (const [t, v] of leesJaar(code, jaar).ext) {
    const k = fmt.format(new Date(t));
    if (!perDag.has(k)) perDag.set(k, []);
    perDag.get(k).push(v);
  }
  const dagen = [...perDag.entries()].filter(([, v]) => v.length >= 3).map(([k, v]) => ({ k, r: Math.max(...v) - Math.min(...v) }));
  const uit = [];
  for (let i = 5; i < dagen.length - 5; i++) {
    const venster = dagen.slice(i - 5, i + 6).map((d) => d.r);
    if (dagen[i].k < vanaf) continue;
    if (dagen[i].r === Math.max(...venster)) uit.push({ soort: "springtij", ...dagen[i] });
    else if (dagen[i].r === Math.min(...venster)) uit.push({ soort: "doodtij", ...dagen[i] });
    if (uit.length >= aantal) break;
  }
  return uit;
}

// Hoogwatertijden langs de kust op één dag: laat zien hoe de getijgolf loopt
export function getijgolf(codes, dag) {
  return codes.map(({ code, naam, slug }) => {
    const jaar = jarenVoor(code).at(-1);
    if (!jaar) return null;
    const hw = leesJaar(code, jaar).ext.find((e) => e[2] === "H" && e[0] >= `${dag}T04:00`);
    return hw ? { naam, slug, t: hw[0] } : null;
  }).filter(Boolean);
}

// ---- Cijfers per plaats voor de plaatspagina ----
const KEY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" });
const extCache = new Map(), verschilCache = new Map();
let bereikCache;

// Alle extremen uit de beschikbare jaartabellen van een meetpunt, ontdubbeld en op tijd gesorteerd
function alleExt(code) {
  if (!extCache.has(code)) {
    const m = new Map();
    for (const j of jarenVoor(code)) for (const e of leesJaar(code, j).ext) m.set(e[0], e);
    extCache.set(code, [...m.values()].sort((a, b) => a[0].localeCompare(b[0])));
  }
  return extCache.get(code);
}

function verschil(code) {
  if (!verschilCache.has(code)) verschilCache.set(code, gemiddeldVerschil(code));
  return verschilCache.get(code);
}

// Grootste en kleinste gemiddelde getijverschil van alle plaatsen, als ijkpunt
function bereik() {
  if (!bereikCache) {
    const r = locaties().map((l) => ({ l, v: verschil(l.rws.getij.code) })).filter((x) => x.v).sort((a, b) => b.v.cm - a.v.cm);
    bereikCache = r.length ? { groot: r[0], klein: r.at(-1) } : null;
  }
  return bereikCache;
}

// Eerstvolgende springtij- en doodtijdag vanaf een datum (YYYY-MM-DD, Nederlandse tijd)
function komendSpringDood(code, vanaf) {
  const perDag = new Map();
  for (const [t, v] of alleExt(code)) {
    const k = KEY.format(new Date(t));
    if (!perDag.has(k)) perDag.set(k, { t, v: [] });
    perDag.get(k).v.push(v);
  }
  const ruw = [...perDag.entries()].filter(([, d]) => d.v.length >= 3).map(([k, d]) => ({ k, t: d.t, r: Math.max(...d.v) - Math.min(...d.v) }));
  // Driedaags gemiddelde: dempt dagen met een dubbel laagwater of een ontbrekend extreem
  const dagen = ruw.map((d, i) => ({ ...d, r: ruw.slice(Math.max(0, i - 1), i + 2).reduce((a, x) => a + x.r, 0) / ruw.slice(Math.max(0, i - 1), i + 2).length }));
  const uit = {};
  for (let i = 5; i < dagen.length - 5 && !(uit.spring && uit.dood); i++) {
    if (dagen[i].k < vanaf) continue;
    const venster = dagen.slice(i - 5, i + 6).map((d) => d.r);
    if (!uit.spring && dagen[i].r === Math.max(...venster)) uit.spring = dagen[i];
    else if (!uit.dood && dagen[i].r === Math.min(...venster)) uit.dood = dagen[i];
  }
  return uit;
}

// Hoeveel minuten het hoogwater bij buurplaatsen (met een ander meetpunt) eerder of later valt
function burenVerschil(loc, alle, hw) {
  if (!hw) return [];
  const t0 = Date.parse(hw.t), gezien = new Set([loc.rws.getij.code]), uit = [];
  for (const slug of loc.dichtbij ?? []) {
    const buur = alle.find((l) => l.slug === slug);
    const f = path.join(root, `data/metingen/${slug}.json`);
    if (!buur?.rws?.getij || gezien.has(buur.rws.getij.code) || !fs.existsSync(f)) continue;
    gezien.add(buur.rws.getij.code);
    const hws = (JSON.parse(fs.readFileSync(f, "utf8")).getij?.extremen ?? []).filter((e) => e.soort === "HW");
    if (!hws.length) continue;
    const dichtst = hws.reduce((a, b) => (Math.abs(Date.parse(b.t) - t0) < Math.abs(Date.parse(a.t) - t0) ? b : a));
    const min = Math.round((Date.parse(dichtst.t) - t0) / 60e3);
    if (Math.abs(min) <= 180) uit.push({ slug, naam: buur.naam, min });
  }
  return uit.slice(0, 3);
}

export function plaatsCijfers(loc, alle, nu, volgendHW) {
  const code = loc.rws.getij.code;
  const jaar = jarenVoor(code).at(-1);
  let hoogste = null;
  if (jaar) {
    const hw = leesJaar(code, jaar).ext.filter((e) => e[2] === "H" && KEY.format(new Date(e[0])).startsWith(jaar));
    if (hw.length) hoogste = hw.reduce((a, b) => (b[1] > a[1] ? b : a));
  }
  return {
    jaar,
    verschil: verschil(code),
    bereik: bereik(),
    ...komendSpringDood(code, KEY.format(new Date(nu))),
    hoogste,
    buren: burenVerschil(loc, alle, volgendHW),
  };
}
