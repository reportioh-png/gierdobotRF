// Data jalan nyata lewat OSRM (OpenStreetMap). Server publik gratis, hanya profil mobil.
const { OSRM, MAX_SNAP_M } = require('./config');
const { haversine } = require('./geo');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'RF-Assistant-Bot/1.0' } });
    // Gangguan server / dibatasi -> dianggap masalah jaringan
    if (r.status >= 500 || r.status === 429) throw new Error(`OSRM HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

// Titik jalan terdekat; null kalau tidak ada jalan dalam MAX_SNAP_M. Error jaringan dilempar.
async function snapJalan(lat, lon) {
  const d = await getJson(`${OSRM}/nearest/v1/driving/${lon.toFixed(6)},${lat.toFixed(6)}?number=1`);
  if (!d || d.code !== 'Ok' || !d.waypoints || !d.waypoints.length) return null;
  const w = d.waypoints[0];
  if (typeof w.distance === 'number' && w.distance <= MAX_SNAP_M) return [w.location[1], w.location[0]];
  return null;
}

// Rute mobil melewati titik-titik [[lat, lon]...] berurutan (boleh dengan titik singgah di tengah).
// alternatif = true: sekalian minta rute alternatif. Hasil: daftar { pts: [[lat, lon]...], km, menit }
// (rute utama dulu), [] bila tidak ada rute.
async function ruteJalanVia(titik, alternatif = false) {
  const koor = titik.map((p) => `${p[1].toFixed(6)},${p[0].toFixed(6)}`).join(';');
  const d = await getJson(`${OSRM}/route/v1/driving/${koor}?overview=full&geometries=geojson${alternatif ? '&alternatives=true' : ''}`);
  if (!d || d.code !== 'Ok' || !d.routes || !d.routes.length) return [];
  return d.routes.map((r) => ({
    pts: r.geometry.coordinates.map((c) => [c[1], c[0]]),
    km: r.distance / 1000,
    menit: r.duration / 60,
  }));
}

// Rute mobil dari asal ke tujuan -> { pts, km, menit } atau null
async function ruteJalan(asal, tujuan) {
  const r = await ruteJalanVia([asal, tujuan]);
  return r.length ? r[0] : null;
}

// Tabel jalan antar titik [[lat, lon]...] -> { dur, dist, snap } atau null kalau OSRM tidak bisa menghitung.
// dur (detik) & dist (meter) = matriks, elemen null bila tidak terhubung lewat jalan.
// snap[i] = { pt: [lat, lon], m } titik jalan terdekat dari titik i dan jaraknya (meter).
async function tabel(titik, dariPertama = false, tanpaSnap = false) { // eslint-disable-line no-unused-vars
  // OSRM selalu menghitung matriks penuh; dariPertama diabaikan
  const koor = titik.map((p) => `${p[1].toFixed(6)},${p[0].toFixed(6)}`).join(';');
  const d = await getJson(`${OSRM}/table/v1/driving/${koor}?annotations=duration,distance`);
  if (!d || d.code !== 'Ok' || !Array.isArray(d.durations)) return null;
  const w = d.destinations || d.sources || [];
  const snap = titik.map((_, i) => (w[i] && w[i].location ? { pt: [w[i].location[1], w[i].location[0]], m: typeof w[i].distance === 'number' ? w[i].distance : null } : null));
  return { dur: d.durations, dist: Array.isArray(d.distances) ? d.distances : null, snap };
}

// Titik jalan terdekat untuk banyak titik sekaligus (lewat satu panggilan tabel per 99 titik).
// Hasil: array { pt: [lat, lon], m } atau null per titik.
async function snapBanyak(titik) {
  const hasil = [];
  for (let a = 0; a < titik.length; a += 99) {
    const bag = titik.slice(a, a + 99);
    const koor = [bag[0], ...bag].map((p) => `${p[1].toFixed(6)},${p[0].toFixed(6)}`).join(';');
    const d = await getJson(`${OSRM}/table/v1/driving/${koor}?sources=0&annotations=duration`);
    const w = d && d.code === 'Ok' ? d.destinations || [] : [];
    bag.forEach((p, i) => {
      const x = w[i + 1];
      if (!x || !x.location) { hasil.push(null); return; }
      const pt = [x.location[1], x.location[0]];
      hasil.push({ pt, m: typeof x.distance === 'number' ? x.distance : haversine(p[0], p[1], pt[0], pt[1]) * 1000 });
    });
    if (a + 99 < titik.length) await sleep(100);
  }
  return hasil;
}

module.exports = { snapJalan, snapBanyak, ruteJalan, ruteJalanVia, tabel, sleep };
