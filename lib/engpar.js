// Data Engpar NR (data/engpar.csv, satu baris per cell) + pemilihan site: site input, tetangga pertama,
// tetangga kedua, atau (kalau tidak punya tetangga) semua site dalam radius.
// Kolom wajib: Longitude, Latitude, gNodeB Name (= SiteID). Dibuat dengan tools/buat_engpar.py.
const fs = require('fs');
const path = require('path');
const { haversine } = require('./geo');

const CSV_PATH = process.env.ENGPAR_CSV || path.join(__dirname, '..', 'data', 'engpar.csv');
const NUMERIK = new Set(['longitude', 'latitude', 'azimuth', 'height', 'mechanical downtilt', 'gnodeb id', 'cell id', 'dlnarfcn', 'pci', 'mcc', 'mnc', 'cellradius']);
let cache = null;

function pecahBaris(line, delim) {
  if (line.indexOf('"') === -1) return line.split(delim);
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q;
    } else if (c === delim && !q) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}

function muatEngpar() {
  if (cache) return cache;
  const teks = fs.readFileSync(CSV_PATH, 'utf8').replace(/^\uFEFF/, '');
  const baris = teks.split(/\r?\n/);
  const header = baris[0] || '';
  const delim = header.split(';').length > header.split(',').length ? ';' : ',';
  const kolom = pecahBaris(header, delim).map((s) => s.trim());
  const low = kolom.map((k) => k.toLowerCase());
  const iLon = low.indexOf('longitude');
  const iLat = low.indexOf('latitude');
  const iNama = low.indexOf('gnodeb name');
  if ([iLon, iLat, iNama].some((i) => i < 0)) throw new Error('kolom wajib engpar.csv: Longitude, Latitude, gNodeB Name');
  const numerik = low.map((k) => NUMERIK.has(k));

  const index = new Map(); // KEY -> { id, baris: [[...]] }
  for (let i = 1; i < baris.length; i++) {
    if (!baris[i]) continue;
    const f = pecahBaris(baris[i], delim);
    const id = (f[iNama] || '').trim();
    if (!id) continue;
    const row = f.map((v, j) => {
      if (!numerik[j]) return v;
      const x = String(v).trim();
      if (x === '') return null;
      const n = parseFloat(x.replace(',', '.'));
      return Number.isFinite(n) ? n : v;
    });
    const key = id.toUpperCase();
    let e = index.get(key);
    if (!e) { e = { id, key, baris: [] }; index.set(key, e); }
    e.baris.push(row);
  }
  if (!index.size) throw new Error('engpar.csv kosong');

  // Koordinat site = koordinat yang paling banyak dipakai cell-nya (nama site yang sama bisa punya beberapa koordinat)
  const daftar = [];
  for (const e of index.values()) {
    const hitung = new Map();
    for (const r of e.baris) {
      const la = r[iLat]; const lo = r[iLon];
      if (typeof la !== 'number' || typeof lo !== 'number') continue;
      const k = `${la},${lo}`;
      const c = hitung.get(k) || { la, lo, n: 0 };
      c.n++;
      hitung.set(k, c);
    }
    let best = null;
    for (const c of hitung.values()) if (!best || c.n > best.n) best = c;
    e.lat = best ? best.la : null;
    e.lon = best ? best.lo : null;
    if (e.lat != null) daftar.push(e);
  }
  cache = { kolom, index, daftar };
  return cache;
}

// Pilih site untuk satu SiteID input.
//  - tetangga pertama: dari tetangga (Map KEY -> [KEY], batas wilayah); tetangga kedua: tetangga dari tiap tetangga pertama.
//  - kalau tidak ada tetangga yang punya data Engpar: semua site Engpar dalam radiusKm dari koordinat site input.
// koordinat(key) -> [lat, lon] | null memberi koordinat cadangan bila site input tidak ada di Engpar.
// Hasil: { mode: 'tetangga' | 'radius' | 'kosong', daftar: [{ key, relasi, via, jarakKm }], n1, n2, ada: bool }
function pilihSite(db, tetangga, key, radiusKm, koordinat) {
  const hasil = [];
  const lihat = new Set([key]);
  const ada = db.index.has(key);
  const n1 = (tetangga.get(key) || []).filter((k) => k !== key);
  const t1 = [];
  const t2 = [];
  for (const a of n1) {
    if (lihat.has(a)) continue;
    lihat.add(a);
    t1.push(a);
  }
  for (const a of t1) {
    for (const b of tetangga.get(a) || []) {
      if (lihat.has(b)) continue;
      lihat.add(b);
      t2.push({ key: b, via: a });
    }
  }
  const punyaData = (k) => db.index.has(k);
  const adaTetanggaBerdata = t1.some(punyaData) || t2.some((x) => punyaData(x.key));

  if (adaTetanggaBerdata) {
    if (ada) hasil.push({ key, relasi: 'Input', via: '' });
    for (const a of t1) if (punyaData(a)) hasil.push({ key: a, relasi: 'Tetangga 1', via: key });
    for (const x of t2) if (punyaData(x.key)) hasil.push({ key: x.key, relasi: 'Tetangga 2', via: x.via });
    return {
      mode: 'tetangga', daftar: hasil, ada,
      n1: t1.filter(punyaData).length, n2: t2.filter((x) => punyaData(x.key)).length, n1Total: t1.length, n2Total: t2.length,
    };
  }

  // radius
  let pusat = null;
  const e = db.index.get(key);
  if (e && e.lat != null) pusat = [e.lat, e.lon];
  else if (koordinat) pusat = koordinat(key);
  if (!pusat) return { mode: 'kosong', daftar: [], n1: 0, n2: 0, n1Total: t1.length, n2Total: t2.length, ada };
  const dLat = (radiusKm / 110.574) * 1.02;
  const dLon = (radiusKm / (111.32 * Math.max(Math.cos((pusat[0] * Math.PI) / 180), 0.01))) * 1.02;
  const dekat = [];
  for (const o of db.daftar) {
    if (Math.abs(o.lat - pusat[0]) > dLat || Math.abs(o.lon - pusat[1]) > dLon) continue;
    const d = haversine(pusat[0], pusat[1], o.lat, o.lon);
    if (d <= radiusKm) dekat.push({ key: o.key, relasi: o.key === key ? 'Input' : `Radius ${radiusKm} km`, via: o.key === key ? '' : key, jarakKm: d });
  }
  dekat.sort((a, b) => a.jarakKm - b.jarakKm);
  return { mode: 'radius', daftar: dekat, n1: 0, n2: 0, n1Total: t1.length, n2Total: t2.length, ada };
}

module.exports = { muatEngpar, pilihSite, pecahBaris, CSV_PATH };
