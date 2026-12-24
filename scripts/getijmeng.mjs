// Rekenkern voor plaatsen tussen twee meetpunten (zie interpoleer.mjs). Geen bestanden, geen netwerk.
//
// Methode: Rijkswaterstaat publiceert per meetpunt het astronomische getij als reeks van
// 10 minuten. Voor een plaats tussen twee meetpunten mengen we die twee krommen naar afstand
// en lezen we hoog- en laagwater af van de gemengde kromme. Getoetst op Petten zuid (waar
// RWS tot 2020 zelf een voorspelling gaf): gemiddelde afwijking ongeveer een kwartier,
// tegen ruim drie uur als je het meetpunt Den Helder gebruikt.

const STAP = 10 * 60e3;

// a, b: Map(tijd in ms -> cm). w = aandeel van b. Geeft { ts, vs } op de gezamenlijke tijdstippen.
export function meng(a, b, w) {
  const ts = [...a.keys()].filter((t) => b.has(t)).sort((x, y) => x - y);
  return { ts, vs: ts.map((t) => (1 - w) * a.get(t) + w * b.get(t)) };
}

// Hoog- en laagwaters uit een kromme van 10 minuten. Een extreem is het hoogste of laagste punt
// binnen drie uur ervoor en erna; bij een vlakke top nemen we het midden van de top.
export function extremen(ts, vs) {
  const n = ts.length, uit = [];
  // licht gladstrijken (30 minuten) tegen afrondingsruis
  const g = vs.map((_, i) => (vs[Math.max(0, i - 1)] + vs[i] + vs[Math.min(n - 1, i + 1)]) / 3);
  const N = 18; // 3 uur
  for (let i = N; i < n - N; i++) {
    if (ts[i + N] - ts[i - N] > 2 * N * STAP + 1) continue; // gat in de reeks
    let mx = -Infinity, mn = Infinity;
    for (let k = i - N; k <= i + N; k++) { if (g[k] > mx) mx = g[k]; if (g[k] < mn) mn = g[k]; }
    const soort = g[i] === mx ? "H" : g[i] === mn ? "L" : null;
    if (!soort) continue;
    const vorig = uit.at(-1);
    if (vorig && vorig.soort === soort && ts[i] - vorig.t0 < 3 * 3600e3) continue;
    // midden van de top/het dal: alle aaneengesloten punten binnen 0,3 cm van het extreem
    let l = i, r = i;
    const dichtbij = (k) => Math.abs(g[k] - g[i]) <= 0.3;
    while (l > i - N && dichtbij(l - 1)) l--;
    while (r < i + N && dichtbij(r + 1)) r++;
    const t = Math.round((ts[l] + ts[r]) / 2 / 60e3) * 60e3;
    uit.push({ t0: ts[i], t, v: Math.round(soort === "H" ? Math.max(...vs.slice(l, r + 1)) : Math.min(...vs.slice(l, r + 1))), soort });
  }
  // Bij een dubbel hoogwater (twee toppen vlak na elkaar, zoals rond Den Helder) telt alleen de
  // hoogste top, bij een dubbel laagwater het diepste dal: hoog- en laagwater wisselen elkaar altijd af.
  const om = [];
  for (const e of uit) {
    const vorig = om.at(-1);
    if (vorig && vorig.soort === e.soort) {
      if (e.soort === "H" ? e.v > vorig.v : e.v < vorig.v) om[om.length - 1] = e;
    } else om.push(e);
  }
  return om.map(({ t, v, soort }) => ({ t, v, soort }));
}

// Gewicht van meetpunt b voor een plaats: afstand tot a gedeeld door de som van beide afstanden.
export function kmTussen(p, q) {
  const R = 6371, r = Math.PI / 180;
  const h = Math.sin(((q.lat - p.lat) * r) / 2) ** 2 + Math.cos(p.lat * r) * Math.cos(q.lat * r) * Math.sin(((q.lon - p.lon) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
