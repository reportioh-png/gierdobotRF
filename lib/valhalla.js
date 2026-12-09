// Data jalan lewat Valhalla (OpenStreetMap). Berbeda dengan OSRM publik (profil mobil, cenderung jalan besar),
// Valhalla bisa diatur agar menghindari jalan arteri dan mau masuk jalan lingkungan / service / living street.
// Antarmuka sama dengan osrm.js: ruteJalanVia, ruteJalan, tabel, snapJalan.
const { AsyncLocalStorage } = require('async_hooks');
const C = require('./config');
const { haversine } = require('./geo');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Moda per perintah (motor / mobil) tanpa mengubah pengaturan global, aman untuk banyak permintaan bersamaan.
const als = new AsyncLocalStorage();
const modaAktif = () => (als.getStore() && als.getStore().moda) || C.MODA_JALAN;

// ---------- Profil jalan ----------

// costing + opsi sesuai C.MODA_JALAN ('mobil' atau 'motor') dan C.JALAN_KECIL (true = condong ke jalan kecil)
function profil() {
  const kecil = C.JALAN_KECIL;
  if (modaAktif() === 'motor') {
    return {
      costing: 'motor_scooter',
      costing_options: {
        motor_scooter: {
          use_primary: kecil ? 0 : 0.5,      // 0 = hindari jalan primary
          use_tracks: kecil ? 0.8 : 0.5,     // jalan tanah / lingkungan
          use_living_streets: kecil ? 1 : 0.1,
          service_penalty: kecil ? 0 : 15,
          top_speed: kecil ? 40 : 45,        // jalan dengan kecepatan lebih tinggi dari ini dikenai penalti
        },
      },
    };
  }
  return {
    costing: 'auto',
    costing_options: {
      auto: {
        use_highways: kecil ? 0 : 0.5,
        use_living_streets: kecil ? 1 : 0.1,
        use_tracks: kecil ? 0.3 : 0,
        service_penalty: kecil ? 0 : 15,
        top_speed: kecil ? 50 : 140,
      },
    },
  };
}

// ---------- HTTP ----------

async function kirim(jalur, body, timeoutMs = 20000) {
  for (let percobaan = 0; ; percobaan++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    let r;
    try {
      r = await fetch(`${C.VALHALLA}${jalur}`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'RF-Assistant-Bot/1.0' },
        body: JSON.stringify(body),
      });
    } finally {
      clearTimeout(t);
    }
    if (r.status === 429 && percobaan < 2) { await sleep(1300); continue; } // server publik: 1 permintaan / detik
    if (r.status >= 500 || r.status === 429) throw new Error(`Valhalla HTTP ${r.status}`);
    let d = null;
    try { d = await r.json(); } catch (e) { d = null; }
    // 400 = permintaan ditolak karena tidak ada jalan / tidak ada rute; bukan gangguan jaringan
    return { ok: r.ok, data: d };
  }
}

// ---------- Polyline (presisi 6, urutan lat,lon) ----------

function dekode(str) {
  let i = 0; let lat = 0; let lon = 0;
  const out = [];
  const baca = () => {
    let shift = 0; let hasil = 0; let b;
    do { b = str.charCodeAt(i++) - 63; hasil += (b & 0x1f) * 2 ** shift; shift += 5; } while (b >= 0x20);
    return hasil % 2 === 1 ? -(hasil + 1) / 2 : hasil / 2;
  };
  while (i < str.length) {
    lat += baca();
    lon += baca();
    out.push([lat / 1e6, lon / 1e6]);
  }
  return out;
}

const lokasi = (p) => ({ lat: p[0], lon: p[1] });

function dariTrip(trip) {
  if (!trip || !Array.isArray(trip.legs) || !trip.legs.length) return null;
  const pts = [];
  for (const leg of trip.legs) {
    const s = dekode(leg.shape || '');
    pts.push(...(pts.length ? s.slice(1) : s));
  }
  if (pts.length < 2) return null;
  const sm = trip.summary || {};
  return { pts, km: sm.length || 0, menit: (sm.time || 0) / 60 };
}

// ---------- API yang sama dengan osrm.js ----------

// Hasil: daftar { pts: [[lat, lon]...], km, menit } (rute utama dulu), [] bila tidak ada rute.
async function ruteJalanVia(titik, alternatif = false) {
  const body = { locations: titik.map(lokasi), ...profil(), directions_type: 'none', units: 'kilometers' };
  if (alternatif && titik.length === 2) body.alternates = 2;
  const { ok, data } = await kirim('/route', body);
  if (!ok || !data || !data.trip) return [];
  const hasil = [];
  const utama = dariTrip(data.trip);
  if (utama) hasil.push(utama);
  for (const a of data.alternates || []) {
    const r = dariTrip(a && a.trip);
    if (r) hasil.push(r);
  }
  return hasil;
}

async function ruteJalan(asal, tujuan) {
  const r = await ruteJalanVia([asal, tujuan]);
  return r.length ? r[0] : null;
}

// Titik jalan terdekat untuk banyak titik sekaligus (jalan yang boleh dilalui profil ini).
// Hasil: array { pt: [lat, lon], m } (m = jarak meter dari titik asli) atau null per titik.
async function snapBanyak(titik) {
  const hasil = [];
  for (let a = 0; a < titik.length; a += C.TABEL_MAKS) {
    const bagian = titik.slice(a, a + C.TABEL_MAKS);
    const p = profil();
    const { ok, data } = await kirim('/locate', { locations: bagian.map(lokasi), costing: p.costing, verbose: false });
    for (let i = 0; i < bagian.length; i++) {
      const x = ok && Array.isArray(data) ? data[i] : null;
      let pt = null;
      if (x && Array.isArray(x.edges) && x.edges.length && typeof x.edges[0].correlated_lat === 'number') {
        pt = [x.edges[0].correlated_lat, x.edges[0].correlated_lon];
      } else if (x && Array.isArray(x.nodes) && x.nodes.length && typeof x.nodes[0].lat === 'number') {
        pt = [x.nodes[0].lat, x.nodes[0].lon];
      }
      hasil.push(pt ? { pt, m: haversine(bagian[i][0], bagian[i][1], pt[0], pt[1]) * 1000 } : null);
    }
    if (a + C.TABEL_MAKS < titik.length) await sleep(C.JEDA_MS);
  }
  return hasil;
}

async function snapJalan(lat, lon) {
  const [s] = await snapBanyak([[lat, lon]]);
  return s && s.m <= C.MAX_SNAP_M ? s.pt : null;
}

// Tabel jalan antar titik -> { dur, dist, snap } atau null.
// dur (detik), dist (meter), null bila tidak terhubung. dariPertama = true: hanya baris titik pertama ke semua titik.
async function tabel(titik, dariPertama = false, tanpaSnap = false) {
  const p = profil();
  const sumber = dariPertama ? [titik[0]] : titik;
  if (titik.length > C.TABEL_MAKS) return null;
  const { ok, data } = await kirim('/sources_to_targets', {
    sources: sumber.map(lokasi), targets: titik.map(lokasi), costing: p.costing, costing_options: p.costing_options, units: 'kilometers',
  });
  if (!ok || !data || !Array.isArray(data.sources_to_targets)) return null;
  const dur = sumber.map(() => titik.map(() => null));
  const dist = sumber.map(() => titik.map(() => null));
  for (const baris of data.sources_to_targets) {
    for (const c of baris) {
      if (c && typeof c.time === 'number') {
        dur[c.from_index][c.to_index] = c.time;
        dist[c.from_index][c.to_index] = typeof c.distance === 'number' ? c.distance * 1000 : null;
      }
    }
  }
  if (tanpaSnap) return { dur, dist, snap: [] };
  await sleep(C.JEDA_MS);
  const snap = await snapBanyak(titik);
  return { dur, dist, snap };
}

module.exports = { als, modaAktif, snapJalan, snapBanyak, ruteJalan, ruteJalanVia, tabel, sleep, dekode };
