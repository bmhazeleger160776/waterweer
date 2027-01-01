// Duikplanner: wanneer kun je te water zodat de stroming tijdens de héle duik onder de grens blijft?
// Wordt in de browser gebruikt. Alle tijden zijn milliseconden; v is de stroming in cm/s per 10 minuten.
export const STAP = 10 * 60e3;
const VIJF = 5 * 60e3;

// Hoogste stroming tussen twee tijdstippen, inclusief de meetpunten net ervoor en erna (veilige kant)
export function hoogste({ t0, v }, van, tot) {
  const a = Math.floor((van - t0) / STAP), b = Math.ceil((tot - t0) / STAP);
  let max = 0;
  for (let i = a; i <= b; i++) { if (i < 0 || i >= v.length || v[i] === null) return Infinity; max = Math.max(max, v[i]); }
  return max;
}
const gemiddeld = ({ t0, v }, van, tot) => {
  const s = v.slice(Math.floor((van - t0) / STAP), Math.ceil((tot - t0) / STAP) + 1);
  return s.reduce((x, y) => x + y, 0) / s.length;
};

// Geeft per rustige periode: vroegste en uiterste tijd om te water te gaan, en de rustigste start.
// van/tot begrenzen het moment van te water gaan (bijv. een dag of dagdeel).
export function vensters(reeks, minuten, grens, van, tot) {
  const { t0, v } = reeks, duur = minuten * 60e3, uit = [];
  for (let i = 0; i < v.length; i++) {
    if (v[i] === null || v[i] > grens) continue;
    const a = i;
    while (i + 1 < v.length && v[i + 1] !== null && v[i + 1] <= grens) i++;
    const s0 = Math.ceil(Math.max(t0 + a * STAP, van) / VIJF) * VIJF;
    const s1 = Math.floor(Math.min(t0 + i * STAP - duur, tot) / VIJF) * VIJF;
    if (s1 < s0) continue;
    let best = null;
    for (let s = s0; s <= s1; s += VIJF) {
      const m = hoogste(reeks, s, s + duur), g = gemiddeld(reeks, s, s + duur);
      if (!best || m < best.m || (m === best.m && g < best.g)) best = { s, m, g };
    }
    uit.push({ eerste: s0, laatste: s1, best: best.s, max: best.m, eindReeks: i === v.length - 1 });
  }
  return uit;
}
