// Membaca database site dari data/sites.csv (kolom: SiteID, Longitude, Latitude, Azimuth).
// Satu baris = satu sektor; SiteID yang sama diulang. Hasil disimpan di memori (cache).
const fs = require('fs');
const path = require('path');

const DB_PATH = process.env.SITES_CSV || path.join(__dirname, '..', 'data', 'sites.csv');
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

const angka = (x) => parseFloat(String(x).trim().replace(',', '.'));

function muatSites() {
  if (cache) return cache;
  const teks = fs.readFileSync(DB_PATH, 'utf8').replace(/^\uFEFF/, '');
  const baris = teks.split(/\r?\n/);
  const header = baris[0] || '';
  const delim = header.split(';').length > header.split(',').length ? ';' : ',';
  const kol = pecahBaris(header, delim).map((s) => s.trim().toLowerCase());
  const iId = kol.indexOf('siteid');
  const iLon = kol.indexOf('longitude');
  const iLat = kol.indexOf('latitude');
  const iAz = kol.indexOf('azimuth');
  if ([iId, iLon, iLat, iAz].some((i) => i < 0)) {
    throw new Error('kolom wajib: SiteID, Longitude, Latitude, Azimuth');
  }

  const map = new Map();
  for (let i = 1; i < baris.length; i++) {
    const line = baris[i];
    if (!line) continue;
    const f = pecahBaris(line, delim);
    const id = (f[iId] || '').trim();
    if (!id) continue;
    const lat = angka(f[iLat]);
    const lon = angka(f[iLon]);
    const az = angka(f[iAz]);
    if (![lat, lon, az].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const key = id.toUpperCase();
    let s = map.get(key);
    if (!s) { s = { id, key, lat, lon, az: [] }; map.set(key, s); }
    const a = ((az % 360) + 360) % 360; // 360 dianggap sama dengan 0
    if (!s.az.includes(a)) s.az.push(a);
  }
  if (!map.size) throw new Error('tidak ada data valid');
  cache = { map, daftar: Array.from(map.values()) };
  return cache;
}

// Saran SiteID yang mengandung teks yang diketik
function saran(db, teks, maks = 8) {
  const q = teks.toUpperCase();
  const hasil = [];
  for (const s of db.daftar) {
    if (s.key.includes(q)) { hasil.push(s.id); if (hasil.length >= maks) break; }
  }
  return hasil;
}

// Tetangga pertama = site yang garis batas wilayahnya (Voronoi) bersinggungan.
// Berkas data/tetangga.csv dibuat dari GeoPackage batas wilayah dengan tools/buat_tetangga.py.
// Hasil: Map(SITEID besar -> [SITEID tetangga]). Site tanpa baris di sini = tidak punya data batas wilayah.
// Kalau berkasnya tidak ada, hasilnya Map kosong dan bot memakai aturan awal (site terdekat di beam).
const TETANGGA_PATH = process.env.TETANGGA_CSV || path.join(__dirname, '..', 'data', 'tetangga.csv');
let cacheTetangga = null;

function muatTetangga() {
  if (cacheTetangga) return cacheTetangga;
  const peta = new Map();
  try {
    const baris = fs.readFileSync(TETANGGA_PATH, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
    for (let i = 1; i < baris.length; i++) {
      const j = baris[i].indexOf(',');
      if (j < 0) continue;
      const daftar = baris[i].slice(j + 1).trim().split(/\s+/).filter(Boolean);
      if (daftar.length) peta.set(baris[i].slice(0, j).trim().toUpperCase(), daftar.map((x) => x.toUpperCase()));
    }
  } catch (e) { /* tidak ada berkas batas wilayah: pakai aturan awal */ }
  cacheTetangga = peta;
  return peta;
}

module.exports = { muatSites, muatTetangga, saran, DB_PATH, TETANGGA_PATH };
