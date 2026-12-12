// Perapian garis rute sebelum digambar ke KML (hanya tampilan; hasil hitungan rute tidak diubah):
// 1. Gang buntu pendek (masuk lalu putar balik, panjangnya < RAPI_SPUR_M) dibuang, supaya tidak ada putar balik yang tidak perlu.
// 2. Bagian rute keliling / handover yang terpisah sendiri (tidak tersambung ke rute sektor atau bagian lain yang tersambung)
//    dibuang. Rute sektor selalu dipertahankan.
// 3. Bagian yang jadi terlalu pendek setelah dirapikan (< RAPI_SEGMEN_MIN_M) dibuang.
const C = require('./config');

const proyeksi = (lat0, lon0) => {
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110540;
  return (p) => [(p[1] - lon0) * kx, (p[0] - lat0) * ky];
};

// jarak titik ke ruas (meter, koordinat xy)
function jarakKeRuas(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
function jarakKeJalur(p, xy, dari = 0, sampai = xy.length - 1) {
  let m = Infinity;
  for (let i = dari; i < sampai; i++) m = Math.min(m, jarakKeRuas(p, xy[i], xy[i + 1]));
  if (dari === sampai) m = Math.hypot(p[0] - xy[dari][0], p[1] - xy[dari][1]);
  return m;
}

const jarak = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const kumulatif = (xy) => { const c = [0]; for (let i = 1; i < xy.length; i++) c.push(c[i - 1] + jarak(xy[i], xy[i - 1])); return c; };

// Selisih arah (derajat) di titik k: arah datang vs arah pergi, diukur pada jarak d meter di kiri dan kanan titik.
function belok(xy, cum, k, d = 15) {
  let b = k;
  while (b > 0 && cum[k] - cum[b] < d) b--;
  let a = k;
  while (a < xy.length - 1 && cum[a] - cum[k] < d) a++;
  if (cum[k] - cum[b] < d / 2 || cum[a] - cum[k] < d / 2) return 0;
  const u = [xy[k][0] - xy[b][0], xy[k][1] - xy[b][1]];
  const v = [xy[a][0] - xy[k][0], xy[a][1] - xy[k][1]];
  const c = (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v) || 1);
  return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
}
const belokMaks = (xy, cum, i, r = 10) => { let m = 0; for (let k = 1; k < xy.length - 1; k++) { if (Math.abs(cum[k] - cum[i]) <= r) m = Math.max(m, belok(xy, cum, k)); } return m; };

// Gang pendek yang dimasuki lalu keluar lagi lewat jalan yang sama (putar balik) dibuang, satu kali jalan (tidak berulang):
// syarat: jangkauan < maksM, jalur kembali menumpuk jalur pergi, dan ada belokan tajam di persimpangannya.
function buangSpur(pts, maksM = C.RAPI_SPUR_M, tol = C.RAPI_TOL_M, sudutMin = C.RAPI_BELOK_DERAJAT) {
  if (!pts || pts.length < 4) return pts;
  const xyOf = proyeksi(pts[0][0], pts[0][1]);
  let P = pts.slice();
  let xy = P.map(xyOf);
  let cum = kumulatif(xy);
  let i = 1;
  while (i < P.length - 2) {
    let potong = -1;
    for (let j = i + 2; j < P.length; j++) {
      if (cum[j] - cum[i] > 2 * maksM + 4 * tol) break;
      if (jarak(xy[j], xy[i]) > tol) continue;
      if (i === 0 && j === P.length - 1) continue;
      let m = i;
      let ext = 0;
      for (let k = i; k <= j; k++) { const d = jarak(xy[k], xy[i]); if (d > ext) { ext = d; m = k; } }
      if (ext >= maksM || m <= i || m >= j) continue;
      let sama = true;
      for (let k = m + 1; k < j && sama; k++) if (jarakKeJalur(xy[k], xy, i, m) > tol) sama = false;
      if (!sama) continue;
      if (belokMaks(xy, cum, i) < sudutMin) continue;
      potong = j;
      break;
    }
    if (potong > 0) {
      P = [...P.slice(0, i + 1), ...P.slice(potong + 1)];
      xy = P.map(xyOf);
      cum = kumulatif(xy);
    }
    i++;
  }
  return P;
}

// Ujung jalur yang masuk gang pendek (berhenti di dalam gang, < maksM dari persimpangan) dipotong di persimpangannya.
function potongUjung(pts, maksM = C.RAPI_SPUR_M, sudutMin = C.RAPI_BELOK_DERAJAT, dua = true) {
  if (!pts || pts.length < 4) return pts;
  const xyOf = proyeksi(pts[0][0], pts[0][1]);
  const sisi = (arr) => {
    const xy = arr.map(xyOf);
    const cum = kumulatif(xy);
    const n = arr.length;
    let pilih = -1;
    for (let k = n - 2; k >= 1 && cum[n - 1] - cum[k] < maksM; k--) {
      if (belokMaks(xy, cum, k) >= sudutMin) pilih = k; // ambil belokan terjauh yang masih dalam jangkauan
    }
    return pilih > 0 ? arr.slice(0, pilih + 1) : arr;
  };
  let P = sisi(pts);
  if (dua) P = sisi(P.slice().reverse()).reverse();
  return P;
}

const panjangM = (xy) => { let t = 0; for (let i = 1; i < xy.length; i++) t += Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]); return t; };

// jarak terdekat dua jalur (meter)
function jarakJalur(a, b, xyOf) {
  const A = a.map(xyOf);
  const B = b.map(xyOf);
  let m = Infinity;
  for (const p of A) m = Math.min(m, jarakKeJalur(p, B));
  for (const p of B) m = Math.min(m, jarakKeJalur(p, A));
  return m;
}

// Dari kandidat, simpan hanya yang tersambung (langsung / berantai) ke jaringan.
function pilihTersambung(jaringan, kandidat, xyOf, tol = C.RAPI_SAMBUNG_M) {
  const net = jaringan.slice();
  const sisa = kandidat.map((k, i) => i);
  const simpan = new Set();
  let berubah = true;
  while (berubah) {
    berubah = false;
    for (const i of sisa.filter((x) => !simpan.has(x))) {
      if (net.some((j) => jarakJalur(kandidat[i], j, xyOf) <= tol)) { simpan.add(i); net.push(kandidat[i]); berubah = true; }
    }
  }
  return simpan;
}

// Kembalikan salinan h dengan garis yang sudah dirapikan (h asli tidak diubah).
function rapikanSite(h) {
  if (!C.RAPI_AKTIF || !h) return h;
  const xyOf = proyeksi(h.site.lat, h.site.lon);
  const bersih = (pts) => buangSpur(pts);
  const bersihUjung = (pts) => potongUjung(buangSpur(pts));
  const o = { ...h };
  o.rute = (h.rute || []).map((r) => ({ ...r, pts: bersih(r.pts) }));
  if (h.tambahan) o.tambahan = h.tambahan.map((ex) => ({ ...ex, h: { ...ex.h, rute: (ex.h.rute || []).map((r) => ({ ...r, pts: bersih(r.pts) })) } }));

  const jaringan = [...o.rute.map((r) => r.pts), ...(o.tambahan || []).flatMap((ex) => ex.h.rute.map((r) => r.pts))];
  // semua bagian keliling + handover dirapikan bersama (satu jaringan, bisa saling menyambung)
  const bagian = [];
  if (h.ring && h.ring.seg) h.ring.seg.forEach((sg) => bagian.push({ sg, grup: 'ring' }));
  if (h.ho && h.ho.pita) h.ho.pita.forEach((p, pi) => (p.seg || []).forEach((sg) => bagian.push({ sg, grup: 'ho', pi })));
  const rapi = bagian.map((b) => ({ ...b, pts: bersihUjung(b.sg.pts) }))
    .filter((b) => panjangM(b.pts.map(xyOf)) >= C.RAPI_SEGMEN_MIN_M);
  const lolos = C.RAPI_BUANG_TERPISAH ? pilihTersambung(jaringan, rapi.map((b) => b.pts), xyOf) : new Set(rapi.map((_, i) => i));
  const akhir = rapi.filter((_, i) => lolos.has(i));
  const dibuang = bagian.length - akhir.length;
  const buat = (b) => { const km = panjangM(b.pts.map(xyOf)) / 1000; return { ...b.sg, pts: b.pts, km, menit: b.sg.km > 0 && b.sg.menit != null ? (b.sg.menit / b.sg.km) * km : b.sg.menit }; };

  if (h.ring) {
    const seg = akhir.filter((b) => b.grup === 'ring').map(buat);
    o.ring = { ...h.ring, seg, ok: seg.length > 0, km: seg.reduce((a, x) => a + x.km, 0) };
  }
  if (h.ho) {
    const pita = h.ho.pita.map((p, pi) => {
      const seg = akhir.filter((b) => b.grup === 'ho' && b.pi === pi).map(buat);
      return { ...p, seg, ok: p.ok && seg.length > 0, km: seg.reduce((a, x) => a + x.km, 0) };
    });
    o.ho = { ...h.ho, pita, ok: pita.some((p) => p.ok) };
  }
  o.rapiDibuang = dibuang;
  return o;
}

module.exports = { rapikanSite, buangSpur, potongUjung, pilihTersambung };
