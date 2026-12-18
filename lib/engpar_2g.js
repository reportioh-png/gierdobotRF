// Data Engpar 2G (satu baris per cell). Dipecah per kode wilayah SiteID (data/g2/<kode>.csv.gz) dengan indeks
// data/g2_index.csv (SiteID, Shard, Longitude, Latitude). Dibuat dengan tools/buat_engpar_2g.py.
// File 2G tidak punya kolom SiteID: SiteID = bagian "Cell Name" sebelum underscore pertama
// (10KOB0001_NEWSUNGAI_SELAN_MT_G_1 -> 10KOB0001). Bot hanya membuka bagian yang dibutuhkan site yang dipilih.
// Antarmuka hasil muatEngpar2g() sama dengan muatEngparLte(): { kolom, index: { has, get }, daftar }
// sehingga pilihSite() dan perintah /engpar memakainya sama persis.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pecahBaris } = require('./engpar');

const DATA = process.env.ENGPAR_2G_DIR || path.join(__dirname, '..', 'data');
const INDEKS = path.join(DATA, 'g2_index.csv');
const FOLDER = path.join(DATA, 'g2');
const NUMERIK = new Set(['longitude', 'latitude', 'bts id', 'lac', 'ci', 'bcch', 'bsic', 'azimuth']);

let cache = null;
const shardCache = new Map(); // nama shard -> Map(KEY -> baris[])

const siteDariCell = (cell) => String(cell || '').trim().split('_')[0].trim();

function muatShard(nama, db) {
  if (shardCache.has(nama)) return shardCache.get(nama);
  const berkas = path.join(FOLDER, `${nama}.csv.gz`);
  const teks = zlib.gunzipSync(fs.readFileSync(berkas)).toString('utf8').replace(/^\uFEFF/, '');
  const baris = teks.split(/\r?\n/);
  const kolom = pecahBaris(baris[0], ',').map((s) => s.trim());
  if (!db.kolom) { db.kolom = kolom; db.numerik = kolom.map((k) => NUMERIK.has(k.toLowerCase())); }
  const iCell = kolom.findIndex((k) => k.toLowerCase() === 'cell name');
  if (iCell < 0) throw new Error('kolom Cell Name tidak ada di data 2G');
  const numerik = kolom.map((k) => NUMERIK.has(k.toLowerCase()));
  const peta = new Map();
  for (let i = 1; i < baris.length; i++) {
    if (!baris[i]) continue;
    const f = pecahBaris(baris[i], ',');
    const key = siteDariCell(f[iCell]).toUpperCase();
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

function muatEngpar2g() {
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
  if (!meta.size) throw new Error('g2_index.csv kosong');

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

module.exports = { muatEngpar2g };
