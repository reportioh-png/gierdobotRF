// Rute handover antar sektor (rute tambahan per SITE): rute dari arah sektor 1 -> 2 -> 3 (urut azimuth, kembali ke sektor 1)
// untuk mencari perpindahan / handover antar sektor.
//
// Aturan:
// 1. Titik acuan tiap sektor dicari di beam SEMPIT (HO_BEAM_TAHAP[0], bawaan 5 derajat) di sekitar azimuth sektor. Beam ini
//    hanya patokan mencari jalan, BUKAN gambar gcell (tidak digambar sebagai kipas). Bila di beam sempit tidak ada jalan,
//    beam dilebarkan bertahap (5 -> 10 -> 20 derajat) dan hal itu dicatat di ringkasan.
// 2. Rute TIDAK boleh keluar dari jarak terjauh rute site -> tetangga, yaitu jarak lurus terjauh dari site ke ujung rute
//    sektor yang menuju tetangga (tanpa sektor ke tetangga: ujung rute sektor terjauh). Bagian yang keluar batas dipotong.
// 3. Untuk tiap sektor bersebelahan dipilih pasangan titik acuan yang terhubung lewat jalan dan tidak memutar jauh
//    (jarak lewat jalan <= HO_DETOUR x jarak lurus), lalu disambung lewat jalan: Az1 -> Az2 -> Az3 -> Az1.
//    Pasangan yang tidak terhubung dilewati (rute putus), tidak diganti garis lurus.
const C = require('./config');
const { haversine, bearing, bedaSudut, titikBaru } = require('./geo');
const J = require('./jalan');
const { potongDalam } = require('./ring');

const pesanGalat = (e) => (e && e.message ? e.message : String(e));

function panjangKm(pts) {
  let t = 0;
  for (let i = 0; i < pts.length - 1; i++) t += haversine(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
  return t;
}

// Jarak batas = jarak lurus terjauh site -> ujung rute sektor yang menuju tetangga.
// Tidak ada sektor yang menuju tetangga: ujung rute sektor terjauh. Tidak ada rute sama sekali: radius sample.
function batasTerjauh(h) {
  const ada = h.sektor.filter((x) => x.ada && x.jarak > 0);
  const tet = ada.filter((x) => x.tipe === 'TETANGGA');
  const pakai = tet.length ? tet : ada;
  if (!pakai.length) return { R: h.maksKm, dari: 'radius sample' };
  return { R: Math.max(...pakai.map((x) => x.jarak)), dari: tet.length ? 'rute ke tetangga terjauh' : 'rute sektor terjauh (tanpa tetangga)' };
}

// Titik uji di sekitar azimuth `az`, di dalam beam selebar `beam` derajat.
function titikUji(asal, az, R, beam) {
  const half = beam / 2;
  const offs = beam <= C.HO_BEAM_TAHAP[0] ? [-0.6 * half, 0, 0.6 * half] : [-half, -half / 2, 0, half / 2, half];
  const out = [];
  for (const f of C.HO_FRAKSI) for (const o of offs) out.push(titikBaru(asal[0], asal[1], az + o, R * f));
  return out;
}

// Pilih paling banyak `maks` titik, berjauhan satu sama lain (>= 80 m), mulai dari yang terjauh dari site.
function sebarkan(list, maks) {
  const urut = [...list].sort((a, b) => b.d - a.d);
  const hasil = [];
  for (const k of urut) {
    if (hasil.every((x) => haversine(x.pt[0], x.pt[1], k.pt[0], k.pt[1]) >= 0.08)) hasil.push(k);
    if (hasil.length >= maks) break;
  }
  return hasil;
}

// Pilih satu titik per sektor (indeks kandidat) agar jumlah pasangan terhubung terbanyak, lalu total jarak jalan terpendek.
// cand = [[{...}, ...] per sektor], biaya(i, a, j, b) = jarak jalan sektor i kandidat a -> sektor j kandidat b (Infinity bila tidak ada).
function pilihKombinasi(cand, biaya) {
  const m = cand.length;
  const ne = m === 2 ? 1 : m;
  const edges = [];
  for (let i = 0; i < ne; i++) edges.push([i, (i + 1) % m]);
  const pilih = new Array(m).fill(0);
  let terbaik = null;
  const hitung = () => {
    let n = 0;
    let tot = 0;
    for (const [i, j] of edges) {
      const c = biaya(i, pilih[i], j, pilih[j]);
      if (Number.isFinite(c)) { n += 1; tot += c; }
    }
    if (!terbaik || n > terbaik.n || (n === terbaik.n && tot < terbaik.tot)) terbaik = { n, tot, pilih: [...pilih] };
  };
  const rek = (i) => {
    if (i === m) { hitung(); return; }
    for (let a = 0; a < cand[i].length; a++) { pilih[i] = a; rek(i + 1); }
  };
  rek(0);
  return { ...terbaik, edges };
}

// Rangkaian sektor yang berurutan lewat pasangan terhubung. ok[e] = edge e (sektor i -> i+1) terhubung.
// Hasil: daftar rantai, tiap rantai = daftar indeks sektor (boleh kembali ke awal bila semua terhubung).
function bentukRantai(m, ok) {
  const ne = ok.length;
  if (!ne || !ok.some(Boolean)) return [];
  if (ok.every(Boolean)) {
    const n = [];
    for (let i = 0; i < m; i++) n.push(i);
    if (m >= 3) n.push(0);
    return [n];
  }
  let mulai = 0;
  for (let e = 0; e < ne; e++) if (ok[e] && !ok[(e - 1 + ne) % ne]) { mulai = e; break; }
  const rantai = [];
  let cur = null;
  for (let k = 0; k < ne; k++) {
    const e = (mulai + k) % ne;
    if (ok[e]) {
      if (!cur) cur = [e];
      cur.push((e + 1) % m);
    } else if (cur) { rantai.push(cur); cur = null; }
  }
  if (cur) rantai.push(cur);
  return rantai;
}

async function ruteHandover(s, h, daftar) { // eslint-disable-line no-unused-vars
  const asal = [s.lat, s.lon];
  const azs = [...new Set(h.sektor.map((x) => x.az))].sort((a, b) => a - b);
  const { R, dari } = batasTerjauh(h);
  const ho = {
    site: s, R, dasarBatas: dari, beamAwal: C.HO_BEAM_TAHAP[0], titik: [], urutan: [], seg: [], km: 0, menit: null,
    dipotongKm: 0, catatan: [], galat: null, ok: false,
  };
  if (azs.length < 2) { ho.catatan.push('hanya 1 sektor, tidak ada handover antar sektor'); return ho; }
  const minKm = Math.max(C.HO_MIN_KM, R * C.HO_MIN_FRAKSI);
  if (R - minKm < 0.03) { ho.catatan.push(`jarak batas terlalu kecil (${R.toFixed(2)} km) untuk mencari rute antar sektor`); return ho; }

  // 1. titik acuan tiap sektor: beam sempit dulu, dilebarkan hanya untuk sektor yang belum dapat jalan
  const cand = new Map(azs.map((a) => [a, []]));
  for (const beam of C.HO_BEAM_TAHAP) {
    const kurang = azs.filter((a) => cand.get(a).length < 2);
    if (!kurang.length) break;
    const uji = [];
    for (const az of kurang) for (const pt of titikUji(asal, az, R, beam)) uji.push({ az, pt });
    let snaps;
    try {
      snaps = await J.snapBanyak(uji.map((u) => u.pt));
    } catch (e) { ho.galat = pesanGalat(e); ho.catatan.push('server jalan tidak bisa dihubungi'); return ho; }
    uji.forEach((u, i) => {
      const sn = snaps[i];
      if (!sn || sn.m > C.MAX_SNAP_M) return;
      const d = haversine(asal[0], asal[1], sn.pt[0], sn.pt[1]);
      if (d > R || d < minKm) return;
      if (bedaSudut(bearing(asal[0], asal[1], sn.pt[0], sn.pt[1]), u.az) > beam / 2) return; // harus di dalam beam patokan
      const list = cand.get(u.az);
      if (!list.some((x) => haversine(x.pt[0], x.pt[1], sn.pt[0], sn.pt[1]) < 0.01)) list.push({ pt: sn.pt, d, beam });
    });
    for (const az of kurang) cand.set(az, sebarkan(cand.get(az), 12));
  }

  const aktif = azs.filter((a) => cand.get(a).length);
  const tanpa = azs.filter((a) => !cand.get(a).length);
  if (tanpa.length) ho.catatan.push(`${tanpa.map((a) => `Az${a}`).join(', ')}: tidak ada jalan di beam ${C.HO_BEAM_TAHAP[C.HO_BEAM_TAHAP.length - 1]}° dalam jarak batas, dilewati`);
  if (aktif.length < 2) { ho.catatan.push('jalan di dalam batas jarak tidak cukup untuk menghubungkan dua sektor'); return ho; }

  // maksimal K kandidat per sektor supaya satu tabel cukup (batas server)
  let K = Math.max(1, Math.min(C.HO_KAND_MAKS, Math.floor(C.TABEL_MAKS / aktif.length)));
  while (K > 2 && K ** aktif.length > 60000) K -= 1;
  const kand = aktif.map((a) => sebarkan(cand.get(a), K));
  const wp = [];
  const idx = kand.map((list) => list.map((k) => { wp.push(k.pt); return wp.length - 1; }));

  // 2. keterhubungan lewat jalan antar semua titik acuan (satu tabel)
  let tab = null;
  try { await J.jeda(); tab = await J.tabel(wp, false, true); } catch (e) { ho.galat = pesanGalat(e); ho.catatan.push('server jalan tidak bisa dihubungi'); return ho; }
  if (!tab || !tab.dist) { ho.catatan.push('server jalan tidak bisa menghitung keterhubungan jalan'); return ho; }
  const biaya = (i, a, j, b) => {
    const p = idx[i][a];
    const q = idx[j][b];
    const v = tab.dist[p][q];
    if (typeof v !== 'number') return Infinity;
    const lurus = haversine(wp[p][0], wp[p][1], wp[q][0], wp[q][1]) * 1000;
    return v <= Math.max(C.HO_DETOUR * lurus, lurus + 150) ? v : Infinity; // tidak memutar jauh
  };
  const kombinasi = pilihKombinasi(kand, biaya);
  const ok = kombinasi.edges.map(([i, j]) => Number.isFinite(biaya(i, kombinasi.pilih[i], j, kombinasi.pilih[j])));
  const pilihPt = (i) => kand[i][kombinasi.pilih[i]];
  const rantai = bentukRantai(aktif.length, ok);
  if (!rantai.length) {
    ho.catatan.push('titik acuan antar sektor tidak terhubung lewat jalan (atau harus memutar terlalu jauh), rute tidak dibuat');
    return ho;
  }

  const dipakai = new Set(rantai.flat());
  ho.titik = aktif.filter((a, i) => dipakai.has(i)).map((a) => {
    const k = pilihPt(aktif.indexOf(a));
    return { az: a, pt: k.pt, d: k.d, beam: k.beam };
  });
  const dilebarkan = ho.titik.filter((t) => t.beam > ho.beamAwal);
  if (dilebarkan.length) ho.catatan.push(`beam dilebarkan: ${dilebarkan.map((t) => `Az${t.az} ${t.beam}°`).join(', ')} (di beam ${ho.beamAwal}° tidak ada jalan)`);
  const putus = ok.filter((x) => !x).length;
  if (putus) ho.catatan.push(`${putus} pasangan sektor tidak terhubung lewat jalan, dibiarkan putus`);

  // 3. rute jalan tiap rantai, lalu potong yang keluar dari jarak batas
  let pakai = true;
  let gagal = 0;
  let totalAsli = 0;
  let totalSisa = 0;
  for (const rt of rantai) {
    const titik = rt.map((i) => pilihPt(i).pt);
    const label = rt.map((i) => aktif[i]);
    const maks = Math.max(2, C.HO_MAKS_TITIK);
    let cur = null;
    for (let a = 0; a < titik.length - 1; a += maks - 1) {
      const bag = titik.slice(a, a + maks);
      if (bag.length < 2) break;
      let rr = [];
      if (pakai) {
        try { await J.jeda(); rr = await J.ruteJalanVia(bag, false); } catch (e) { ho.galat = pesanGalat(e); pakai = false; }
      }
      if (rr.length) {
        if (!cur) cur = { pts: [], km: 0, menit: 0 };
        cur.pts.push(...(cur.pts.length ? rr[0].pts.slice(1) : rr[0].pts));
        cur.km += rr[0].km; cur.menit += rr[0].menit;
      } else { gagal += 1; if (cur) { cur.label = label; ho.urutan.push(label); cur = null; } }
    }
    if (cur) {
      const rasio = cur.km > 0 ? cur.menit / cur.km : 0;
      totalAsli += panjangKm(cur.pts);
      let adaBagian = false;
      for (const pts of potongDalam(cur.pts, asal, R)) {
        const km = panjangKm(pts);
        totalSisa += km;
        if (km < C.HO_SEGMEN_MIN_KM) continue;
        ho.seg.push({ pts, km, menit: rasio * km, urutan: label });
        adaBagian = true;
      }
      if (adaBagian) ho.urutan.push(label);
    }
  }
  if (ho.galat) ho.catatan.push('server jalan terputus di tengah, hanya sebagian rute yang jadi');
  if (gagal && !ho.galat) ho.catatan.push('ada bagian yang tidak ada rute jalannya, dibiarkan putus');
  ho.dipotongKm = Math.max(0, totalAsli - totalSisa);
  if (ho.dipotongKm > 0.05) ho.catatan.push(`bagian yang keluar jarak batas dipotong (${ho.dipotongKm.toFixed(1)} km)`);
  ho.km = ho.seg.reduce((x, y) => x + y.km, 0);
  ho.menit = ho.seg.length ? ho.seg.reduce((x, y) => x + y.menit, 0) : null;
  ho.ok = ho.seg.length > 0;
  if (!ho.ok) ho.catatan.push('tidak ada rute jalan antar sektor yang tersambung di dalam jarak batas');
  return ho;
}

const urutanTeks = (u) => u.map((a) => `Az${a}`).join(' → ');

function ringkasHandover(ho) {
  const L = [`Handover antar sektor (batas jarak ${ho.R.toFixed(2)} km, dari ${ho.dasarBatas}; patokan beam ${ho.beamAwal}°):`];
  if (!ho.ok) { L.push(`- Tidak dibuat: ${ho.catatan.join('; ') || 'tidak ada jalan'}`); return L.join('\n'); }
  const urut = [];
  for (const u of ho.urutan) { const t = urutanTeks(u); if (!urut.includes(t)) urut.push(t); }
  L.push(`- ${urut.join(' | ')} · ${ho.seg.length} bagian rute, ${ho.km.toFixed(1)} km` + (ho.menit != null ? `, ±${Math.round(ho.menit)} mnt` : ''));
  L.push(`- Titik acuan: ${ho.titik.map((t) => `Az${t.az} ${t.d.toFixed(2)} km (beam ${t.beam}°)`).join(', ')}`);
  for (const c of ho.catatan) L.push(`- ${c}`);
  return L.join('\n');
}

module.exports = { ruteHandover, ringkasHandover, batasTerjauh, bentukRantai, pilihKombinasi, urutanTeks };
