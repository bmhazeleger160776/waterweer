// Berekent het getij voor plaatsen die tussen twee meetpunten in liggen.
//
// Rijkswaterstaat voorspelt het getij alleen op meetpunten. Voor een strand daartussen namen we
// eerst het dichtstbijzijnde meetpunt, maar dat kan uren schelen (Petten kreeg de tijden van
// Den Helder: gemiddeld ruim drie uur te laat hoogwater). Nu mengen we de astronomische
// getijkrommen van de twee meetpunten naar afstand en lezen we hoog- en laagwater daarvan af.
// Zie scripts/getijmeng.mjs voor de rekenkern en de toetsing.
//
// Welke plaatsen: alles in data/locaties.json met rws.getij.bron = { a, b, gewicht }.
// gewicht = aandeel van meetpunt b (0 = gelijk aan a, 1 = gelijk aan b).
//
// Schrijft:
// - data/metingen/jaar/<jaar>/<code>.json   jaartabel voor de plaats (per maand opgebouwd)
// - data/metingen/<slug>.json, deel "getij"  komende dagen, voor pagina, widget en agenda
//
// Gebruik: node scripts/interpoleer.mjs          (elk uur: jaartabellen aanvullen + komende dagen)
//          node scripts/interpoleer.mjs --jaar   (alleen jaartabellen, zonder tijdslimiet)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { meng, extremen } from "./getijmeng.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JAARMAP = path.join(ROOT, "data/metingen/jaar");
const BASE = process.env.RWS_BASE || "https://ddapi20-waterwebservices.rijkswaterstaat.nl";
const PAD = "/ONLINEWAARNEMINGENSERVICES/OphalenWaarnemingen";
const iso = (d) => new Date(d).toISOString().replace("Z", "+00:00");
const ALLEEN_JAAR = process.argv.includes("--jaar");

async function post(body) {
  let fout;
  for (let poging = 0; poging < 3; poging++) {
    try {
      const res = await fetch(BASE + PAD, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      });
      const tekst = await res.text();
      if (res.ok) return tekst.trim() ? JSON.parse(tekst) : {};
      fout = `HTTP ${res.status}: ${tekst.slice(0, 150)}`;
      if ([400, 404, 405, 422].includes(res.status)) break;
    } catch (e) { fout = e.message; }
    await new Promise((r) => setTimeout(r, 1500 * (poging + 1)));
  }
  throw new Error(fout);
}

// Astronomische getijkromme van een meetpunt (waterhoogte per 10 minuten) als Map(ms -> cm)
async function kromme(code, van, tot) {
  const res = await post({
    Locatie: { Code: code },
    AquoPlusWaarnemingMetadata: { AquoMetadata: { Compartiment: { Code: "OW" }, Grootheid: { Code: "WATHTE" }, ProcesType: "astronomisch" } },
    Periode: { Begindatumtijd: iso(van), Einddatumtijd: iso(tot) },
  });
  const m = new Map();
  for (const w of res?.WaarnemingenLijst || []) {
    for (const x of w?.MetingenLijst || []) {
      const v = x?.Meetwaarde?.Waarde_Numeriek;
      if (x?.Tijdstip && typeof v === "number" && Math.abs(v) < 2000) m.set(Date.parse(x.Tijdstip), v);
    }
  }
  // De reeks van RWS stopt op 31 december van het laatste beschikbare jaar; een korter stuk is dus geen fout.
  // Gaten binnen de reeks slaat de rekenkern zelf over.
  if (m.size < 200) throw new Error(`${code}: geen astronomische kromme (${m.size} punten)`);
  return m;
}

// Krommen per meetpunt en periode maar één keer ophalen, ook als meerdere plaatsen ze delen
function krommeCache() {
  const cache = new Map();
  return (code, van, tot) => {
    const k = `${code}|${van}|${tot}`;
    if (!cache.has(k)) cache.set(k, kromme(code, van, tot));
    return cache.get(k);
  };
}

const jaarBestand = (jaar, code) => path.join(JAARMAP, String(jaar), `${code}.json`);
const lees = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null);

// ---- Jaartabellen: per maand, hervatbaar, net als fetch-jaar ----
async function jaartabellen(locaties, deadline) {
  const nu = new Date();
  const jaren = nu.getUTCMonth() >= 9 ? [nu.getUTCFullYear() + 1, nu.getUTCFullYear()] : [nu.getUTCFullYear()];
  for (const jaar of jaren) {
    const haal = krommeCache();
    const staat = new Map(locaties.map((l) => [l.slug, lees(jaarBestand(jaar, l.rws.getij.code))]));
    for (let m = 0; m < 12; m++) {
      const key = String(m + 1).padStart(2, "0");
      const todo = locaties.filter((l) => !staat.get(l.slug)?.maanden?.[key]);
      if (!todo.length) continue;
      if (Date.now() > deadline) { console.log(`tussen ${jaar}: tijd op, rest in de volgende run`); return; }
      const begin = Date.UTC(jaar, m, 1), eind = Date.UTC(jaar, m + 1, 1);
      for (const loc of todo) {
        const { code, bron } = loc.rws.getij;
        try {
          const [a, b] = await Promise.all([haal(bron.a.code, begin - 2 * 864e5, eind + 2 * 864e5), haal(bron.b.code, begin - 2 * 864e5, eind + 2 * 864e5)]);
          const { ts, vs } = meng(a, b, bron.gewicht);
          // Elke maand levert precies zijn eigen extremen; januari neemt de laatste dag van het jaar ervoor mee
          const van = m === 0 ? begin - 864e5 : begin, tot = eind;
          const ext = extremen(ts, vs).filter((e) => e.t >= van && e.t < tot);
          if (ext.length < 95) throw new Error(`maar ${ext.length} extremen`);
          const vorig = staat.get(loc.slug);
          const perTijd = new Map((vorig?.ext || []).map((e) => [e[0], e]));
          for (const e of ext) perTijd.set(new Date(e.t).toISOString(), [new Date(e.t).toISOString(), e.v, e.soort]);
          const maanden = { ...(vorig?.maanden || {}), [key]: true };
          const data = {
            meetpunt: code, jaar, compleet: Object.keys(maanden).length === 12, maanden,
            berekendUit: [bron.a.code, bron.b.code], gewicht: bron.gewicht,
            bijgewerkt: new Date().toISOString(),
            ext: [...perTijd.values()].sort((p, q) => p[0].localeCompare(q[0])),
          };
          fs.mkdirSync(path.join(JAARMAP, String(jaar)), { recursive: true });
          fs.writeFileSync(jaarBestand(jaar, code), JSON.stringify(data));
          staat.set(loc.slug, data);
        } catch (e) {
          console.error(`tussen ${jaar}-${key} ${loc.slug}: ${e.message}`);
        }
      }
    }
    for (const l of locaties) {
      const s = staat.get(l.slug);
      console.log(`tussen jaar ${jaar} ${l.slug}: ${s?.compleet ? "compleet" : `${Object.keys(s?.maanden || {}).length}/12 maanden`}`);
    }
  }
}

// ---- Komende dagen: zelfde venster als fetch-rws (12 uur terug, 8 dagen vooruit) ----
async function komendeDagen(locaties) {
  const nu = Math.floor(Date.now() / 600e3) * 600e3;
  const van = nu - 18 * 3600e3, tot = nu + 8.5 * 864e5;
  const haal = krommeCache();
  for (const loc of locaties) {
    const { code, bron } = loc.rws.getij;
    const bestand = path.join(ROOT, "data/metingen", `${loc.slug}.json`);
    try {
      if (!fs.existsSync(bestand)) throw new Error("nog geen meetbestand");
      const [a, b] = await Promise.all([haal(bron.a.code, van, tot), haal(bron.b.code, van, tot)]);
      const { ts, vs } = meng(a, b, bron.gewicht);
      let ext = extremen(ts, vs).filter((e) => e.t >= nu - 12 * 3600e3 && e.t <= nu + 8 * 864e5);
      if (ext.length < 8) throw new Error(`maar ${ext.length} extremen`);
      // Zelfde tijdstippen als de jaartabel, zodat agenda en widget geen extreem dubbel tonen
      const jaarExt = [...new Set(ext.map((e) => new Date(e.t).getUTCFullYear()))].flatMap((j) => lees(jaarBestand(j, code))?.ext || []);
      ext = ext.map((e) => {
        const zelfde = jaarExt.find((j) => j[2] === e.soort && Math.abs(Date.parse(j[0]) - e.t) <= 10 * 60e3);
        return zelfde ? { t: Date.parse(zelfde[0]), v: zelfde[1], soort: e.soort } : e;
      });
      const extremenUit = ext.map((e) => ({ t: new Date(e.t).toISOString(), v: e.v, soort: e.soort === "H" ? "HW" : "LW" }));
      const reeks = ts.map((t, i) => ({ t, v: vs[i] })).filter((p) => p.t >= ext[0].t && p.t <= ext.at(-1).t)
        .map((p) => ({ t: new Date(p.t).toISOString(), v: Math.round(p.v) }));
      const data = JSON.parse(fs.readFileSync(bestand, "utf8"));
      data.getij = { meetpunt: code, eenheid: "cm NAP", berekendUit: [bron.a.code, bron.b.code], extremen: extremenUit, reeks };
      data.fouten = (data.fouten || []).filter((f) => !f.startsWith("getij"));
      fs.writeFileSync(bestand, JSON.stringify(data, null, 1));
      console.log(`tussen ${loc.slug}: ok (${bron.a.naam} ${Math.round((1 - bron.gewicht) * 100)}%, ${bron.b.naam} ${Math.round(bron.gewicht * 100)}%)`);
    } catch (e) {
      console.error(`tussen ${loc.slug}: overgeslagen (${e.message}); vorige getij blijft staan`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const locaties = JSON.parse(fs.readFileSync(path.join(ROOT, "data/locaties.json"), "utf8")).filter((l) => l.rws?.getij?.bron);
    // Elk uur hooguit 4 minuten aan jaartabellen; wat dan nog ontbreekt, komt in de volgende run
    await jaartabellen(locaties, ALLEEN_JAAR ? Infinity : Date.now() + 4 * 60e3);
    if (!ALLEEN_JAAR) await komendeDagen(locaties);
  } catch (e) {
    console.error(`interpoleren overgeslagen: ${e.message}`);
  }
  process.exitCode = 0;
}
