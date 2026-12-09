// Rute keliling (rute tambahan per SITE): memutari site lewat jalan yang bisa dilalui (motor atau mobil sesuai profil),
// mengabaikan azimuth sektor dan site tetangga.
//
// - Radius = jarak ke site terdekat (di sites.csv). Tidak ada site terdekat (lebih jauh dari RING_SITE_MAKS_KM) -> 1 km.
// - Rute hanya di DALAM radius. Bentuk bebas mengikuti jalan (bukan harus lingkaran), boleh terputus, tidak harus kembali ke awal.
// - Tiap RING_LANGKAH derajat dicari titik jalan (di dalam radius, dekat tepi). Pasangan titik bersebelahan dihubungkan
//   hanya bila benar-benar terhubung lewat jalan (tabel jalan) dan tidak memutar jauh; yang buntu dilewati / diputus.
const C = require('./config');
const { haversine, bearing, bedaSudut, titikBaru } = require('./geo');
const J = require('./jalan');

const pesanGalat = (e) => (e && e.message ? e.message : String(e));

function panjangKm(pts) {
  let t = 0;
  for (let i = 0; i < pts.length - 1; i++) t += haversine(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
  return t;
}

// Radius keliling: jarak ke site terdekat; tanpa site terdekat = RING_TANPA_SITE_KM.
function radiusRing(s, daftar) {
  let d = Infinity;
  let dekat = null;
  for (const o of daftar) {
    if (o.key === s.key) continue;
    const dk = haversine(s.lat, s.lon, o.lat, o.lon);
    if (dk * 1000 <= C.SITE_KOLOKASI_M) continue; // satu lokasi dengan site ini, bukan "terdekat"
    if (dk < d) { d = dk; dekat = o; }
  }
  if (dekat && d <= C.RING_SITE_MAKS_KM) return { R: d, site: dekat.id, jarakSite: d };
  return { R: C.RING_TANPA_SITE_KM, site: null, jarakSite: dekat ? d : null };
}

// Satu titik jalan per arah: di dalam radius, tidak terlalu dekat site, arah tidak melenceng, paling dekat ke tepi.
function pilihTitik(asal, R, snaps, kand, snapMaks) {
  const minKm = R * C.RING_MIN_FRAKSI;
  const terbaik = new Map();
  kand.forEach((k, i) => {
    const sn = snaps[i];
    if (!sn || sn.m > snapMaks) return;
    const d = haversine(asal[0], asal[1], sn.pt[0], sn.pt[1]);
    if (d > R || d < minKm) return;
    if (bedaSudut(bearing(asal[0], asal[1], sn.pt[0], sn.pt[1]), k.arah) > C.RING_LANGKAH) return;
    const b = terbaik.get(k.a);
    if (!b || d > b.d + 0.02 || (Math.abs(d - b.d) <= 0.02 && sn.m < b.m)) terbaik.set(k.a, { pt: sn.pt, d, m: sn.m });
  });
  const jarakMin = Math.max(0.08, R * 0.12); // titik yang nyaris sama dibuang
  const hasil = [];
  for (const a of [...terbaik.keys()].sort((x, y) => x - y)) {
    const p = terbaik.get(a).pt;
    const l = hasil[hasil.length - 1];
    if (!l || haversine(l[0], l[1], p[0], p[1]) >= jarakMin) hasil.push(p);
  }
  return hasil;
}

// Rantai titik yang terhubung lewat jalan (urut mengelilingi site). ok(i, j) = i bisa ke j lewat jalan.
// Titik buntu boleh dilewati (maks `lompat`); kalau tidak ada yang terhubung, rantai putus dan mulai rantai baru.
function bentukRantai(n, ok, lompat) {
  const rantai = [];
  let cur = [0];
  let p = 0;
  while (p < n - 1) {
    let q = -1;
    for (let off = 1; off <= lompat + 1 && p + off < n; off++) if (ok(p, p + off)) { q = p + off; break; }
    if (q < 0) { rantai.push(cur); cur = [p + 1]; p += 1; } else { cur.push(q); p = q; }
  }
  rantai.push(cur);
  // ujung terakhir menyambung ke awal bila terhubung (membentuk putaran penuh / menggabung dua rantai)
  const akhir = rantai[rantai.length - 1];
  const awal = rantai[0];
  const u = akhir[akhir.length - 1];
  if (rantai.length === 1) {
    if (awal.length > 2 && ok(u, awal[0])) awal.push(awal[0]);
  } else if (ok(u, awal[0])) {
    rantai.pop();
    rantai[0] = [...akhir, ...awal];
  }
  return rantai.filter((r) => r.length >= 2);
}

// Potong jalur menjadi bagian-bagian yang seluruhnya di dalam radius (batasKm dari site).
function potongDalam(pts, asal, batasKm) {
  const out = [];
  let cur = [];
  for (const p of pts) {
    if (haversine(asal[0], asal[1], p[0], p[1]) <= batasKm) cur.push(p);
    else { if (cur.length > 1) out.push(cur); cur = []; }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

async function ruteRing(s, daftar) {
  const asal = [s.lat, s.lon];
  const { R, site, jarakSite } = radiusRing(s, daftar);
  const h = {
    site: s, R, siteTerdekat: site, jarakSite, seg: [], km: 0, menit: null, jmlTitik: 0, jmlArah: Math.round(360 / C.RING_LANGKAH),
    dipotongKm: 0, catatan: [], galat: null, ok: false, moda: null,
  };
  const snapMaks = Math.min(C.MAX_SNAP_M, Math.max(60, R * 250)); // jarak maksimal titik uji ke jalan (m), ikut mengecil bila radius kecil

  // 1. titik uji di sekeliling site -> jalan terdekat yang bisa dilalui
  const kand = [];
  for (let a = 0; a < h.jmlArah; a++) {
    const arah = a * C.RING_LANGKAH;
    for (const f of C.RING_FRAKSI) kand.push({ a, arah, pt: titikBaru(asal[0], asal[1], arah, R * f) });
  }
  let snaps;
  try {
    snaps = await J.snapBanyak(kand.map((k) => k.pt));
  } catch (e) {
    h.galat = pesanGalat(e); h.catatan.push('server jalan tidak bisa dihubungi');
    return h;
  }
  const wp = pilihTitik(asal, R, snaps, kand, snapMaks);
  h.jmlTitik = wp.length;
  if (wp.length < 2) { h.catatan.push('tidak ada jalan yang bisa dilalui di dalam radius'); return h; }

  // 2. mana saja yang benar-benar terhubung lewat jalan (satu tabel untuk semua titik)
  let tab = null;
  try { await J.jeda(); tab = await J.tabel(wp, false, true); } catch (e) { h.galat = pesanGalat(e); h.catatan.push('server jalan tidak bisa dihubungi'); return h; }
  if (!tab || !tab.dist) { h.catatan.push('server jalan tidak bisa menghitung keterhubungan jalan'); return h; }
  const ok = (i, j) => {
    const v = tab.dist[i][j];
    if (typeof v !== 'number') return false;
    const lurus = haversine(wp[i][0], wp[i][1], wp[j][0], wp[j][1]) * 1000;
    return v <= Math.max(C.RING_DETOUR * lurus, lurus + 150); // tidak memutar jauh
  };
  const rantai = bentukRantai(wp.length, ok, C.RING_LOMPAT);
  if (!rantai.length) { h.catatan.push('jalan di dalam radius terputus-putus, tidak ada rute yang tersambung'); return h; }

  // 3. rute tiap rantai lewat jalan; bagian yang gagal tidak dibuat (tidak diganti garis lurus)
  const maks = Math.max(2, C.RING_MAKS_TITIK);
  const bagian = []; // { pts, km, menit }
  let pakai = true;
  let gagalSambung = 0;
  for (const r of rantai) {
    const titik = r.map((i) => wp[i]);
    let cur = null;
    for (let a = 0; a < titik.length - 1; a += maks - 1) {
      const bag = titik.slice(a, a + maks);
      if (bag.length < 2) break;
      let rr = [];
      if (pakai) {
        try { await J.jeda(); rr = await J.ruteJalanVia(bag, false); } catch (e) { h.galat = pesanGalat(e); pakai = false; }
      }
      if (rr.length) {
        if (!cur) cur = { pts: [], km: 0, menit: 0 };
        cur.pts.push(...(cur.pts.length ? rr[0].pts.slice(1) : rr[0].pts));
        cur.km += rr[0].km; cur.menit += rr[0].menit;
      } else {
        gagalSambung += 1;
        if (cur) { bagian.push(cur); cur = null; }
      }
    }
    if (cur) bagian.push(cur);
  }
  if (h.galat) h.catatan.push('server jalan terputus di tengah, hanya sebagian rute yang jadi');
  if (gagalSambung && !h.galat) h.catatan.push('ada bagian yang tidak ada rute jalannya, dibiarkan putus');

  // 4. hanya yang di dalam radius; potongan terlalu pendek dibuang
  const batas = R * 1.03; // toleransi kecil untuk kelengkungan jalan
  let totalAsli = 0;
  let totalSisa = 0;
  for (const b of bagian) {
    const rasio = b.km > 0 ? b.menit / b.km : 0;
    totalAsli += panjangKm(b.pts);
    for (const pts of potongDalam(b.pts, asal, batas)) {
      const km = panjangKm(pts);
      totalSisa += km;
      if (km < C.RING_SEGMEN_MIN_KM) continue;
      h.seg.push({ pts, km, menit: rasio * km });
    }
  }
  h.dipotongKm = Math.max(0, totalAsli - totalSisa);
  if (h.dipotongKm > 0.05) h.catatan.push(`bagian yang keluar radius dipotong (${h.dipotongKm.toFixed(1)} km)`);
  h.km = h.seg.reduce((a, x) => a + x.km, 0);
  h.menit = h.seg.length ? h.seg.reduce((a, x) => a + x.menit, 0) : null;
  h.ok = h.seg.length > 0;
  if (!h.ok) h.catatan.push('tidak ada rute jalan yang tersambung di dalam radius');
  return h;
}

function ringkasRing(h) {
  const asalR = h.siteTerdekat ? `site terdekat ${h.siteTerdekat} ${h.jarakSite.toFixed(2)} km` : 'tidak ada site terdekat';
  const L = [`Keliling (radius ${h.R.toFixed(2)} km, ${asalR}):`];
  if (!h.ok) { L.push(`- Tidak dibuat: ${h.catatan.join('; ') || 'tidak ada jalan'}`); return L.join('\n'); }
  L.push(`- ${h.seg.length} bagian rute, ${h.km.toFixed(1)} km` + (h.menit != null ? `, ±${Math.round(h.menit)} mnt` : '') + ` · titik jalan ${h.jmlTitik}/${h.jmlArah} arah`);
  for (const c of h.catatan) L.push(`- ${c}`);
  return L.join('\n');
}

module.exports = { ruteRing, ringkasRing, radiusRing, pilihTitik, bentukRantai, potongDalam };
