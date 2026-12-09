// Data Engpar LTE (satu baris per cell). Datanya besar (ratusan ribu baris), jadi dipecah per kode wilayah SiteID
// (data/lte/<kode>.csv.gz) dengan indeks data/lte_index.csv (SiteID, Shard, Longitude, Latitude).
// Dibuat dengan tools/buat_engpar_lte.py. Bot hanya membuka bagian yang dibutuhkan site yang dipilih.
// Antarmuka hasil muatEngparLte() sama dengan muatEngpar() (NR): { kolom, index: { has, get }, daftar }
// sehingga pilihSite() dan perintah /engpar memakainya sama persis.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pecahBaris } = require('./engpar');

const DATA = process.env.ENGPAR_LTE_DIR || path.join(__dirname, '..', 'data');
const INDEKS = path.join(DATA, 'lte_index.csv');
const FOLDER = path.join(DATA, 'lte');
const NUMERIK = new Set(['enodeb id', 'sector id', 'local cell id', 'cell id', 'dlearfcn', 'pci', 'longitude', 'latitude', 'azimuth', 'electrical downtilt', 'mechanical downtilt', 'tac', 'azimuth phy']);

let cache = null;
const shardCache = new Map(); // nama shard -> Map(KEY -> baris[])

function muatShard(nama, db) {
  if (shardCache.has(nama)) return shardCache.get(nama);
  const berkas = path.join(FOLDER, `${nama}.csv.gz`);
  const teks = zlib.gunzipSync(fs.readFileSync(berkas)).toString('utf8').replace(/^\uFEFF/, '');
  const baris = teks.split(/\r?\n/);
  const kolom = pecahBaris(baris[0], ',').map((s) => s.trim());
  if (!db.kolom) { db.kolom = kolom; db.numerik = kolom.map((k) => NUMERIK.has(k.toLowerCase())); }
  const iNama = kolom.findIndex((k) => k.toLowerCase() === 'enodeb name');
  const numerik = kolom.map((k) => NUMERIK.has(k.toLowerCase()));
  const peta = new Map();
  for (let i = 1; i < baris.length; i++) {
    if (!baris[i]) continue;
    const f = pecahBaris(baris[i], ',');
    const key = (f[iNama] || '').trim().toUpperCase();
    if (!key) continue;
    const row = f.map((v, j) => {
      if (!numerik[j]) return v;
      const x = String(v).trim();
      if (x === '') return null;
      const n = parseFloat(x.replace(',', '.'));
      return Number.isFinite(n) ? n : v;
    });
    let a = peta.get(key);
    if (!a) { a = []; peta.set(key, a); }
    a.push(row);
  }
  shardCache.set(nama, peta);
  return peta;
}

function muatEngparLte() {
  if (cache) return cache;
  const teks = fs.readFileSync(INDEKS, 'utf8').replace(/^\uFEFF/, '');
  const baris = teks.split(/\r?\n/);
  const meta = new Map(); // KEY -> { id, key, shard, lat, lon }
  const daftar = [];
  for (let i = 1; i < baris.length; i++) {
    if (!baris[i]) continue;
    const f = pecahBaris(baris[i], ',');
    const id = (f[0] || '').trim();
    if (!id) continue;
    const lon = parseFloat(f[2]);
    const lat = parseFloat(f[3]);
    const e = { id, key: id.toUpperCase(), shard: (f[1] || '').trim(), lat: Number.isFinite(lat) ? lat : null, lon: Number.isFinite(lon) ? lon : null };
    meta.set(e.key, e);
    if (e.lat != null && e.lon != null) daftar.push(e);
  }
  if (!meta.size) throw new Error('lte_index.csv kosong');

  const db = { kolom: null, numerik: null, daftar, meta };
  db.index = {
    has: (key) => meta.has(key),
    // satu site lengkap dengan seluruh baris cell-nya (membuka shard bila belum)
    get: (key) => {
      const m = meta.get(key);
      if (!m) return undefined;
      const baris = muatShard(m.shard, db).get(key) || [];
      return { id: m.id, key: m.key, lat: m.lat, lon: m.lon, baris };
    },
  };
  // judul kolom: dibaca dari shard pertama bila belum ada
  Object.defineProperty(db, 'kolomData', {
    get: () => { if (!db.kolom) muatShard(meta.values().next().value.shard, db); return db.kolom; },
  });
  cache = db;
  return db;
}

module.exports = { muatEngparLte };
