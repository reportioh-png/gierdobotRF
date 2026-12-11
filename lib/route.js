// Logika rute drive test per SITE.
//
// 1. Titik awal = titik site. Rute dibuat per arah azimuth (sektor); tujuan tiap sektor harus di dalam beam.
// 2. Ada tetangga (data/tetangga.csv) di dalam beam tetangga (TETANGGA_BEAM, arahnya tidak melenceng jauh dari azimuth)
//    -> rute menuju tetangga terdekat dan berhenti setelah masuk
//    separuh (TETANGGA_MASUK) wilayahnya, tidak perlu sampai titik site tetangga.
// 3. Tidak ada tetangga di beam -> sample route sejauh radius (MAKS_KM, bawaan 1,5 km) dari site.
// 4. Rute mengikuti jalan nyata (OSRM). Kalau di tengah jalan melewati site lain di dalam beam sektor itu,
//    rute berhenti di site tersebut.
// 5. Tiap azimuth: site -> ujung -> kembali ke site. Ujung dua azimuth yang dekat lewat jalan boleh digabung
//    (site -> ujung A -> jalan penghubung -> ujung B -> site); kalau terlalu jauh tidak digabung.
// 6. Kipas: radius = 1/8 jarak lurus site ke ujung rute, semua sektor memakai yang terkecil.
const C = require('./config');
const { haversine, bearing, bedaSudut, titikBaru } = require('./geo');
const { ruteJalanVia, tabel, jeda } = require('./jalan');

const pesanGalat = (e) => (e && e.message ? e.message : String(e));

function panjangKm(pts) {
  let t = 0;
  for (let i = 0; i < pts.length - 1; i++) t += haversine(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
  return t;
}

const balik = (pts) => pts.slice().reverse();

// ---------- Tetangga & tujuan ----------

// Tetangga terdekat (dari batas wilayah) yang arahnya di dalam beam sektor. null kalau tidak ada.
function cariTetangga(s, az, batas, bw) {
  const ns = batas && batas.tetangga.get(s.key);
  if (!ns) return null;
  const minKm = C.SITE_KOLOKASI_M / 1000;
  let terbaik = null;
  for (const key of ns) {
    const o = batas.peta.get(key); // tetangga yang tidak ada di sites.csv dilewati
    if (!o || o.key === s.key) continue;
    const d = haversine(s.lat, s.lon, o.lat, o.lon);
    if (d < minKm || d > C.MAKS_TETANGGA_KM) continue;
    if (bedaSudut(bearing(s.lat, s.lon, o.lat, o.lon), az) <= bw / 2 && (!terbaik || d < terbaik.d)) terbaik = { o, d };
  }
  return terbaik;
}

// ---------- Site yang dilewati di tengah jalan ----------

// Site lain terdekat (sepanjang jalur) yang berada <= SITE_LEWAT_M dari jalur `pts`.
// Mengembalikan { o, i, t } = site, indeks segmen, posisi di segmen (0-1), atau null.
function cariSiteDilewati(pts, daftar, s, awal, tujuanKey, saring) {
  let minLa = Infinity; let maxLa = -Infinity; let minLo = Infinity; let maxLo = -Infinity;
  for (const p of pts) {
    if (p[0] < minLa) minLa = p[0];
    if (p[0] > maxLa) maxLa = p[0];
    if (p[1] < minLo) minLo = p[1];
    if (p[1] > maxLo) maxLo = p[1];
  }
  const kx = 111320 * Math.cos((pts[0][0] * Math.PI) / 180); // meter per derajat bujur
  const ky = 110574; // meter per derajat lintang
  const mLa = (C.SITE_LEWAT_M * 1.5) / ky;
  const mLo = (C.SITE_LEWAT_M * 1.5) / kx;
  const minAwal = C.SITE_KOLOKASI_M / 1000;

  const kand = [];
  for (const o of daftar) {
    if (o.key === s.key || o.key === tujuanKey) continue;
    if (o.lat < minLa - mLa || o.lat > maxLa + mLa || o.lon < minLo - mLo || o.lon > maxLo + mLo) continue;
    if (haversine(awal[0], awal[1], o.lat, o.lon) < minAwal) continue; // satu lokasi dengan titik awal
    if (saring && !saring(o)) continue;
    kand.push({ o, x: o.lon * kx, y: o.lat * ky });
  }
  if (!kand.length) return null;

  let terbaik = null;
  let cum = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][1] * kx; const ay = pts[i][0] * ky;
    const bx = pts[i + 1][1] * kx; const by = pts[i + 1][0] * ky;
    const dx = bx - ax; const dy = by - ay;
    const L2 = dx * dx + dy * dy;
    const L = Math.sqrt(L2);
    for (const k of kand) {
      let t = L2 > 0 ? ((k.x - ax) * dx + (k.y - ay) * dy) / L2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(k.x - (ax + t * dx), k.y - (ay + t * dy));
      if (d <= C.SITE_LEWAT_M) {
        const along = cum + t * L;
        if (!terbaik || along < terbaik.along) terbaik = { o: k.o, i, t, along };
      }
    }
    cum += L;
  }
  return terbaik;
}

// Potong jalur `pts` di titik pertama yang jaraknya <= r km dari `pusat` (diinterpolasi di dalam ruas).
function potongDekat(pts, pusat, r) {
  for (let i = 0; i < pts.length - 1; i++) {
    const A = pts[i];
    const B = pts[i + 1];
    if (haversine(A[0], A[1], pusat[0], pusat[1]) <= r) return pts.slice(0, i + 1);
    if (haversine(B[0], B[1], pusat[0], pusat[1]) <= r) {
      let lo = 0; let hi = 1;
      for (let k = 0; k < 22; k++) {
        const m = (lo + hi) / 2;
        const d = haversine(A[0] + (B[0] - A[0]) * m, A[1] + (B[1] - A[1]) * m, pusat[0], pusat[1]);
        if (d <= r) hi = m; else lo = m;
      }
      return [...pts.slice(0, i + 1), [A[0] + (B[0] - A[0]) * hi, A[1] + (B[1] - A[1]) * hi]];
    }
  }
  return pts;
}

// ---------- Ukuran hasil: sampel di dalam beam ----------

// Panjang rute (km) yang berada di dalam beam tiap sektor (sampai batasKm dari site):
// { km: Map(az -> km), semua: km yang ada di dalam beam sektor mana pun }.
function hitungSampel(s, legs, azs, batasKm, bw) {
  const km = new Map(azs.map((a) => [a, 0]));
  let semua = 0;
  for (const l of legs) {
    for (let i = 0; i < l.pts.length - 1; i++) {
      const [la1, lo1] = l.pts[i];
      const [la2, lo2] = l.pts[i + 1];
      const dM = haversine(la1, lo1, la2, lo2) * 1000;
      const n = Math.max(1, Math.ceil(dM / 20)); // cek tiap ~20 m
      for (let k = 0; k < n; k++) {
        const f = (k + 0.5) / n;
        const la = la1 + (la2 - la1) * f;
        const lo = lo1 + (lo2 - lo1) * f;
        const d = haversine(s.lat, s.lon, la, lo);
        if (d < 0.03 || d > batasKm) continue;
        const b = bearing(s.lat, s.lon, la, lo);
        let masuk = false;
        for (const az of azs) if (bedaSudut(b, az) <= bw / 2) { km.set(az, km.get(az) + dM / n / 1000); masuk = true; }
        if (masuk) semua += dM / n / 1000;
      }
    }
  }
  return { km, semua };
}

// ---------- Rute jalan (OSRM) ----------

// Rute jalan dari ke (dengan cache) -> { pts, km, menit } atau null.
async function ambilRute(ctx, dari, ke) {
  if (!ctx.st.pakaiJalan) return null;
  const kunci = `${dari[0].toFixed(6)},${dari[1].toFixed(6)}>${ke[0].toFixed(6)},${ke[1].toFixed(6)}`;
  if (!ctx.cache.has(kunci)) {
    try {
      await jeda(); // sopan ke server publik
      const r = await ruteJalanVia([dari, ke], false);
      ctx.cache.set(kunci, r.length ? r[0] : null);
    } catch (e) {
      ctx.st.galat = pesanGalat(e); ctx.st.pakaiJalan = false;
      return null;
    }
  }
  return ctx.cache.get(kunci);
}

// Rute PERGI dari site ke tujuan `k` untuk sektor `sk`.
async function buatPergi(ctx, sk, k) {
  const { s, asal, daftar, bw } = ctx;
  let pts = [asal, k.pt];
  let mode = 'garis';
  let menit = null;
  const r = await ambilRute(ctx, asal, k.pt);
  if (r) { pts = [asal, ...r.pts, k.pt]; mode = 'jalan'; menit = r.menit; } else if (ctx.st.pakaiJalan) sk.catatan = 'rute jalan tidak ditemukan';

  // tetangga: berhenti setelah masuk separuh (TETANGGA_MASUK) wilayahnya, batas wilayah ~ tengah dua site
  if (k.tipe === 'TETANGGA') {
    const d = haversine(asal[0], asal[1], k.pt[0], k.pt[1]);
    const stopR = 0.5 * d * (1 - C.TETANGGA_MASUK);
    const sebelum = panjangKm(pts);
    const baru = potongDekat(pts, k.pt, stopR);
    if (baru.length >= 2) {
      if (menit != null && sebelum > 0) menit *= panjangKm(baru) / sebelum;
      pts = baru;
    }
  }

  // berhenti hanya di site yang ada DI DALAM BEAM sektor ini
  const saring = (o) => {
    const d = haversine(s.lat, s.lon, o.lat, o.lon);
    return d >= C.HENTI_MIN_KM && d <= C.MAKS_TETANGGA_KM && bedaSudut(bearing(s.lat, s.lon, o.lat, o.lon), sk.az) <= bw / 2;
  };
  const lewat = cariSiteDilewati(pts, daftar, s, asal, k.key, saring);
  if (lewat) {
    const A = pts[lewat.i];
    const B = pts[lewat.i + 1];
    const potong = pts.slice(0, lewat.i + 1);
    if (lewat.t > 0) potong.push([A[0] + (B[0] - A[0]) * lewat.t, A[1] + (B[1] - A[1]) * lewat.t]);
    potong.push([lewat.o.lat, lewat.o.lon]);
    if (menit != null) { const tot = panjangKm(pts); if (tot > 0) menit *= panjangKm(potong) / tot; }
    pts = potong;
    sk.tujuanId = lewat.o.id; sk.tujuanKey = lewat.o.key; sk.dicegat = true;
  }
  return { pts, mode, km: panjangKm(pts), menit };
}

// Pilih tujuan sektor: tetangga kalau ada, kalau tidak titik sample terbaik (paling banyak di dalam beam).
async function pilihTarget(ctx, sk, ks, tab) {
  const { s, asal, maksKm, bw } = ctx;
  const tet = ks.find((k) => k.tipe === 'TETANGGA');
  if (tet) return tet;
  let proj = ks.filter((k) => k.tipe === 'SAMPEL');
  if (tab && tab.dist) { // saring awal: jalan yang mendekati garis lurus lebih mungkin berada di dalam beam
    const nilai = (k) => {
      const lurus = haversine(asal[0], asal[1], k.pt[0], k.pt[1]) * 1000;
      const jalan = tab.dist[0][k.idx];
      return (jalan == null ? 99 : jalan / Math.max(lurus, 1)) - 0.15 * (lurus / 1000);
    };
    proj = proj.map((k) => ({ k, v: nilai(k) })).sort((a, b) => a.v - b.v).map((x) => x.k);
  }
  proj = proj.slice(0, C.KANDIDAT_PROYEKSI);
  if (!proj.length) return null;
  if (!ctx.st.pakaiJalan) return proj[0];

  const batasKm = Math.max(maksKm, C.MAKS_TETANGGA_KM);
  let terbaik = null;
  for (const k of proj) {
    const r = await ambilRute(ctx, asal, k.pt);
    if (!r) continue;
    const pts = [asal, ...r.pts, k.pt];
    const len = panjangKm(pts);
    const lobeKm = hitungSampel(s, [{ pts }], [sk.az], batasKm, bw).km.get(sk.az);
    const skor = lobeKm - 0.5 * (len - lobeKm); // banyak di dalam beam = baik
    if (!terbaik || skor > terbaik.skor) terbaik = { k, skor };
  }
  return terbaik ? terbaik.k : proj[0];
}

// ---------- Menggabung ujung rute ----------

// Rute akhir per azimuth: out-and-back dari titik site, atau dua azimuth digabung lewat jalan penghubung.
async function susunRute(ctx, h) {
  const aktif = h.sektor.filter((x) => x.ada);
  const n = aktif.length;
  const pasang = [];
  const dipakai = new Set();

  if (n >= 2) {
    const ujung = aktif.map((x) => x.ujung);
    let tab = null;
    if (ctx.st.pakaiJalan) {
      try { await jeda(); tab = await tabel(ujung); } catch (e) { ctx.st.galat = pesanGalat(e); ctx.st.pakaiJalan = false; }
    }
    const jarakM = (i, j) => {
      if (tab && tab.dist) { const v = tab.dist[i][j]; return typeof v === 'number' ? v : Infinity; }
      return haversine(ujung[i][0], ujung[i][1], ujung[j][0], ujung[j][1]) * 1000;
    };
    const kand = [];
    for (let i = 0; i < n; i++) { // hanya azimuth bersebelahan (urut azimuth, termasuk yang terakhir ke yang pertama)
      if (n === 2 && i === 1) break;
      const j = (i + 1) % n;
      const d = Math.min(jarakM(i, j), jarakM(j, i));
      if (d <= C.GABUNG_MAKS_M) kand.push({ i, j, d });
    }
    kand.sort((a, b) => a.d - b.d);
    for (const c of kand) {
      if (dipakai.has(c.i) || dipakai.has(c.j)) continue;
      dipakai.add(c.i); dipakai.add(c.j); pasang.push(c);
    }
  }

  const hasil = [];
  for (const c of pasang) {
    const A = aktif[c.i];
    const B = aktif[c.j];
    let kon = [A.ujung, B.ujung];
    let konMode = 'garis';
    let konMenit = null;
    const r = await ambilRute(ctx, A.ujung, B.ujung);
    if (r) { kon = [A.ujung, ...r.pts, B.ujung]; konMode = 'jalan'; konMenit = r.menit; }
    const pts = [...A.pts, ...kon.slice(1), ...balik(B.pts).slice(1)];
    const menit = A.menit != null && B.menit != null && konMenit != null ? A.menit + B.menit + konMenit : null;
    hasil.push({
      azs: [A.az, B.az], sek: [A, B], pts, km: panjangKm(pts), menit, gabung: true, gabungM: panjangKm(kon) * 1000,
      mode: A.mode === 'jalan' && B.mode === 'jalan' && konMode === 'jalan' ? 'jalan' : 'garis',
    });
  }
  aktif.forEach((A, i) => {
    if (dipakai.has(i)) return;
    const pts = [...A.pts, ...balik(A.pts).slice(1)];
    hasil.push({ azs: [A.az], sek: [A], pts, km: panjangKm(pts), menit: A.menit != null ? A.menit * 2 : null, gabung: false, gabungM: 0, mode: A.mode });
  });
  hasil.sort((a, b) => a.azs[0] - b.azs[0]);
  hasil.forEach((r) => {
    r.jauh = r.sek.some((x) => x.jauh);
    r.cek = r.sek.some((x) => x.cek);
  });
  return hasil;
}

// ---------- Satu site ----------

// batas = { tetangga: Map(KEY -> [KEY]), peta: Map(KEY -> site) } atau null (tanpa data batas wilayah).
async function ruteSite(s, daftar, maksKm, bw = C.BEAMWIDTH, pakaiJalan = true, batas = null) {
  const asal = [s.lat, s.lon];
  const azs = [...s.az].sort((a, b) => a - b);
  const ctx = { s, asal, daftar, maksKm, bw, cache: new Map(), st: { pakaiJalan, galat: null } };
  const h = {
    site: s, maksKm, bw, sektor: [], rute: [], kipasR: 0,
    totalKm: 0, totalMenit: null, lobePct: null, sampel: [], galat: null, tanpaJalan: !pakaiJalan,
    adaBatas: !!(batas && batas.tetangga.get(s.key)),
  };
  h.sektor = azs.map((az, i) => ({
    az, warna: i, tipe: null, tujuanId: null, tujuanKey: null, ujung: null, jarak: 0, ada: false, dicegat: false, catatan: '',
    pts: null, mode: 'garis', menit: null, kmPergi: 0, lobeKm: 0, lobePct: 0, jauh: false, cek: false,
  }));

  // 1. kandidat tujuan tiap sektor (tetangga di beam + titik sample), satu panggilan tabel untuk semuanya
  const perSektor = 1 + C.PROYEKSI_FRAKSI.length * C.PROYEKSI_OFFSET.length;
  const offs = 1 + h.sektor.length * perSektor > C.TABEL_MAKS ? [0] : C.PROYEKSI_OFFSET;
  const raw = [asal];
  const kand = new Map();
  for (const sk of h.sektor) {
    const ks = [];
    const tet = cariTetangga(s, sk.az, batas, Math.min(bw, C.TETANGGA_BEAM));
    if (tet) ks.push({ tipe: 'TETANGGA', pt: [tet.o.lat, tet.o.lon], id: tet.o.id, key: tet.o.key, idx: -1 });
    if (ctx.st.pakaiJalan) {
      for (const f of C.PROYEKSI_FRAKSI) for (const off of offs) ks.push({ tipe: 'SAMPEL', pt: titikBaru(asal[0], asal[1], sk.az + off, maksKm * f), id: null, key: null, idx: -1 });
    } else if (!tet) {
      ks.push({ tipe: 'SAMPEL', pt: titikBaru(asal[0], asal[1], sk.az, maksKm), id: null, key: null, idx: -1 });
    }
    kand.set(sk.az, ks);
  }
  let tab = null;
  if (ctx.st.pakaiJalan) {
    for (const ks of kand.values()) for (const k of ks) { k.idx = raw.length; raw.push(k.pt); }
    try { await jeda(); tab = await tabel(raw, true); } catch (e) { ctx.st.galat = pesanGalat(e); ctx.st.pakaiJalan = false; }
  }
  if (tab) { // buang kandidat yang tidak terjangkau lewat jalan, jauh dari jalan, di luar jarak / beam
    for (const sk of h.sektor) {
      const lolos = [];
      const lihat = new Set();
      for (const k of kand.get(sk.az)) {
        const sn = tab.snap[k.idx];
        const terjangkau = typeof (tab.dur[0] || [])[k.idx] === 'number';
        if (k.tipe === 'TETANGGA') {
          if (!terjangkau) { sk.catatan = 'tetangga tidak terjangkau lewat jalan, dipakai sample route'; continue; }
          lolos.push(k);
          continue;
        }
        if (!sn || (sn.m != null && sn.m > C.MAX_SNAP_M) || !terjangkau) continue;
        const d = haversine(s.lat, s.lon, sn.pt[0], sn.pt[1]);
        if (d < C.MIN_R_KM || d > maksKm * 1.1) continue;
        if (bedaSudut(bearing(s.lat, s.lon, sn.pt[0], sn.pt[1]), sk.az) > bw / 2) continue;
        const kk = `${sn.pt[0].toFixed(5)},${sn.pt[1].toFixed(5)}`;
        if (lihat.has(kk)) continue;
        lihat.add(kk);
        k.pt = sn.pt;
        lolos.push(k);
      }
      kand.set(sk.az, lolos);
    }
  }

  // 2. pilih tujuan dan buat rute pergi tiap sektor
  const batasKm = Math.max(maksKm, C.MAKS_TETANGGA_KM);
  for (const sk of h.sektor) {
    const k = await pilihTarget(ctx, sk, kand.get(sk.az), tab);
    if (!k) { sk.catatan = sk.catatan || 'tidak ada jalan di arah ini'; continue; }
    sk.tipe = k.tipe; sk.tujuanId = k.id; sk.tujuanKey = k.key;
    const leg = await buatPergi(ctx, sk, k);
    sk.pts = leg.pts; sk.mode = leg.mode; sk.menit = leg.menit; sk.kmPergi = leg.km;
    sk.ujung = leg.pts[leg.pts.length - 1];
    sk.jarak = haversine(asal[0], asal[1], sk.ujung[0], sk.ujung[1]);
    sk.ada = true;
    sk.lobeKm = hitungSampel(s, [{ pts: sk.pts }], [sk.az], batasKm, bw).km.get(sk.az);
    sk.lobePct = sk.kmPergi > 0 ? (sk.lobeKm / sk.kmPergi) * 100 : 0;
    sk.jauh = sk.kmPergi > C.RUTE_JAUH_KM;
    // tetangga yang dekat (area padat) wajar berupa rute pendek; panjang minimum hanya untuk sample route
    sk.cek = sk.lobePct < C.LOBE_CEK_PCT || (sk.tipe === 'SAMPEL' && sk.lobeKm < C.MIN_SAMPEL_KM);
  }

  // 3. susun rute akhir (kembali ke site / digabung)
  h.rute = await susunRute(ctx, h);
  h.totalKm = h.rute.reduce((a, r) => a + r.km, 0);
  h.totalMenit = h.rute.length && h.rute.every((r) => r.menit != null) ? h.rute.reduce((a, r) => a + r.menit, 0) : null;
  h.lobePct = h.totalKm > 0 ? (hitungSampel(s, h.rute, azs, batasKm, bw).semua / h.totalKm) * 100 : null;
  h.sampel = h.sektor.map((sk) => ({ az: sk.az, km: sk.lobeKm, ok: sk.ada && !sk.cek }));
  if (ctx.st.galat) { h.galat = ctx.st.galat; h.tanpaJalan = true; }

  // 4. kipas: satu ukuran untuk semua sektor = yang terkecil
  const ukuran = h.sektor.filter((x) => x.ada).map((x) => Math.max(x.jarak * C.FAN_RATIO, C.MIN_KIPAS_KM));
  h.kipasR = ukuran.length ? Math.min(...ukuran) : Math.max(maksKm * C.FAN_RATIO, C.MIN_KIPAS_KM);
  return h;
}

// ---------- Ringkasan teks ----------

const namaTujuan = (sk) => {
  if (sk.dicegat) return `${sk.tujuanId} (site dilewati)`;
  if (sk.tipe === 'TETANGGA') return `${sk.tujuanId} (masuk wilayah tetangga)`;
  return `sample route ${sk.jarak.toFixed(1)} km`;
};

function ringkasSite(h) {
  const L = [`${h.no ? `${h.no}. ` : ''}${h.site.id} (${h.sektor.length} sektor, sample ${h.maksKm} km)${h.adaBatas ? '' : ' · tanpa data tetangga (semua sample route)'}`];
  for (const sk of h.sektor) {
    if (!sk.ada) { L.push(`- Az${sk.az}: ${sk.catatan || 'tanpa rute'} [CEK]`); continue; }
    const waktu = sk.menit != null ? `, ±${Math.max(1, Math.round(sk.menit))} mnt` : ', garis lurus';
    const cat = sk.catatan ? ` [${sk.catatan}]` : '';
    const tanda = (sk.jauh ? ' [RUTE JAUH - PERLU DICEK]' : '') + (sk.cek ? ' [CEK]' : '');
    L.push(`- Az${sk.az} → ${namaTujuan(sk)}${cat}: pergi ${sk.kmPergi.toFixed(1)} km${waktu} · dalam lobe ${Math.round(sk.lobePct)}%${tanda}`);
  }
  h.rute.forEach((r, i) => {
    const waktu = r.menit != null ? `, ±${Math.round(r.menit)} mnt` : '';
    const ket = r.gabung ? `ujung digabung (jalan penghubung ${Math.round(r.gabungM)} m)` : 'kembali ke site';
    L.push(`Rute ${i + 1}: ${r.azs.map((a) => `Az${a}`).join(' + ')} · ${r.km.toFixed(1)} km${waktu} · ${ket}`);
  });
  if (h.rute.length) {
    let t = `Total ${h.totalKm.toFixed(1)} km`;
    if (h.totalMenit != null) t += `, ±${Math.round(h.totalMenit)} mnt`;
    if (h.lobePct != null) t += ` · dalam beam ${Math.round(h.lobePct)}%`;
    L.push(t);
  }
  const ok = h.sampel.filter((x) => x.ok).length;
  L.push(`Sektor berhasil ${ok}/${h.sampel.length}: ` + h.sampel.map((x) => `Az${x.az} ${x.km.toFixed(2)} km${x.ok ? '' : ' [CEK]'}`).join(', '));
  L.push(`Kipas seragam ${h.kipasR.toFixed(2)} km`);
  return L.join('\n');
}

module.exports = { cariTetangga, ruteSite, ringkasSite, cariSiteDilewati, hitungSampel, potongDekat };
