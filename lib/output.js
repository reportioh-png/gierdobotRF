// Pembuat KML. Satu file KML bisa berisi banyak site: tiap site satu folder.
// Rute yang jauh dan sektor yang kurang sampel dikumpulkan di folder "Perlu Perhatian".
const C = require('./config');
const { PALET } = C;
const { buatKipas, buatLingkaran } = require('./geo');
const { rapikanSite } = require('./rapikan');

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// KML memakai urutan aabbggrr
function kmlWarna(hex, alpha = 'ff') {
  const h = hex.replace('#', '');
  return alpha + h.slice(4, 6) + h.slice(2, 4) + h.slice(0, 2);
}
const koor = (pts) => pts.map(([la, lo]) => `${lo.toFixed(6)},${la.toFixed(6)},0`).join(' ');
const warnaSektor = (w) => (w >= 0 ? PALET[w % PALET.length] : '#777777');
const PAL_KIPAS = C.PALET_KIPAS && C.PALET_KIPAS.length ? C.PALET_KIPAS : PALET;
const warnaKipas = (w) => (w >= 0 ? PAL_KIPAS[w % PAL_KIPAS.length] : '#777777');

// Label site: titik kecil dengan nama saja (tanpa deskripsi)
function labelSite(id, lat, lon, warna = '#222222', skala = 0.6) {
  return `<Placemark><name>${esc(id)}</name><Style><IconStyle><color>${kmlWarna(warna)}</color><scale>${skala}</scale>` +
    `<Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle>` +
    `<LabelStyle><scale>0.9</scale></LabelStyle></Style><Point><coordinates>${lon},${lat},0</coordinates></Point></Placemark>`;
}
// Gcell (kipas) satu sektor
function gcell(nama, lat, lon, az, radius, warna, alphaIsi = '66', lebar = 2) {
  return `<Placemark><name>${esc(nama)}</name><Style><LineStyle><color>${kmlWarna(warna)}</color><width>${lebar}</width></LineStyle>` +
    `<PolyStyle><color>${kmlWarna(warna, alphaIsi)}</color></PolyStyle></Style>` +
    `<Polygon><outerBoundaryIs><LinearRing><coordinates>${koor(buatKipas(lat, lon, az, radius, C.KIPAS_BEAMWIDTH))}</coordinates>` +
    `</LinearRing></outerBoundaryIs></Polygon></Placemark>`;
}
const WARNA_TETANGGA = '#ffd600'; // kuning
// Gcell + label tetangga pertama dari semua site di hasilList (satu kali per tetangga, site utama dilewati)
function folderTetangga(hasilList) {
  if (!C.KML_GCELL_TETANGGA) return '';
  let db; let tet;
  try { db = require('./sites').muatSites(); tet = require('./sites').muatTetangga(); } catch (e) { return ''; }
  const utama = new Set(hasilList.map((h) => h.site.key || String(h.site.id).toUpperCase()));
  const pilih = new Map(); // key tetangga -> radius kipas
  for (const h of hasilList) {
    const r = h.kipasR > 0 ? h.kipasR : 0.3;
    const hit = (k) => ({ t: k, d: require('./geo').haversine(h.site.lat, h.site.lon, k.lat, k.lon) });
    let dekat = (tet.get(String(h.site.id).toUpperCase()) || []).map((k) => db.map.get(k)).filter(Boolean).map(hit);
    // tanpa data tetangga: pakai site terdekat dalam radius cadangan
    if (!dekat.length) {
      dekat = db.daftar.filter((x) => x.key !== h.site.key).map(hit).filter((x) => x.d <= C.KML_TETANGGA_CADANGAN_KM);
    }
    dekat = dekat.sort((a, b) => a.d - b.d).slice(0, C.KML_TETANGGA_MAKS);
    for (const { t } of dekat) {
      if (utama.has(t.key)) continue;
      if (!pilih.has(t.key) || pilih.get(t.key) > r) pilih.set(t.key, r);
    }
  }
  if (!pilih.size) return '';
  const k = [`<Folder><name>Gcell tetangga (${pilih.size})</name>`];
  for (const [key, r] of pilih) {
    const t = db.map.get(key);
    t.az.forEach((az) => k.push(gcell(`${t.id} Az${az}`, t.lat, t.lon, az, r, WARNA_TETANGGA, '99', 2)));
    k.push(labelSite(t.id, t.lat, t.lon, WARNA_TETANGGA, 0.6));
  }
  k.push('</Folder>');
  return k.join('\n');
}

const nomor = (h) => (h.no ? `${String(h.no).padStart(2, '0')}_` : '');

// Satu rute = satu garis (site -> ujung -> site), atau dua azimuth digabung (site -> ujung A -> ujung B -> site).
function placemarkRute(h, r, awalan = '') {
  const c = C.WARNA_RUTE || warnaSektor(r.sek[0].warna);
  const baris = [
    `${r.azs.map((a) => `Az${a}`).join(' + ')}: ${r.km.toFixed(2)} km` + (r.menit != null ? `, ±${Math.round(r.menit)} mnt` : ', garis lurus'),
    r.gabung ? `Ujung digabung lewat jalan penghubung ${Math.round(r.gabungM)} m` : 'Kembali ke site',
  ];
  for (const sk of r.sek) {
    baris.push(`Az${sk.az}: pergi ${sk.kmPergi.toFixed(2)} km, dalam lobe ${Math.round(sk.lobePct)}%` + (sk.dicegat ? ', berhenti di site yang dilewati' : ''));
  }
  if (r.jauh) baris.push('RUTE JAUH - PERLU DICEK');
  return (
    `<Placemark><name>${esc(awalan + nomor(h) + h.site.id)} ${r.azs.map((a) => `Az${a}`).join('+')}</name><description>${esc(baris.join('\n'))}</description>` +
    `<Style><LineStyle><color>${kmlWarna(c)}</color><width>4</width></LineStyle></Style>` +
    `<LineString><tessellate>1</tessellate><coordinates>${koor(r.pts)}</coordinates></LineString></Placemark>`
  );
}

function folderSite(h) {
  const s = h.site;
  const k = [
    `<Folder><name>${esc(nomor(h) + s.id)}</name>`,
    labelSite(nomor(h) + s.id, s.lat, s.lon, '#000000', 0.8),
  ];

  // Kipas: semua sektor memakai radius yang sama (h.kipasR)
  for (const sk of h.sektor) {
    const cek = h.sampel.find((x) => x.az === sk.az && !x.ok) ? '[CEK] ' : '';
    k.push(gcell(`${cek}${s.id} Az${sk.az}`, s.lat, s.lon, sk.az, h.kipasR, warnaKipas(sk.warna)));
  }

  // Rute: yang jauh / kurang di dalam beam dikumpulkan di "Perlu Perhatian"
  const cek = [];
  for (const r of h.rute) {
    if (r.jauh || r.cek) { cek.push(placemarkRute(h, r, '[CEK] ')); continue; }
    k.push(placemarkRute(h, r));
  }
  // Rute tambahan permintaan pengguna (lewat AI atau /tambah): satu rute per azimuth yang diminta
  if (h.tambahan && h.tambahan.length) {
    k.push(`<Folder><name>Rute tambahan (${h.tambahan.length})</name>`);
    const rKipas = h.kipasR > 0 ? h.kipasR : 0.3;
    for (const ex of h.tambahan) {
      for (const sk of ex.h.sektor) k.push(gcell(`${s.id} Az${sk.az} (tambahan)`, s.lat, s.lon, sk.az, rKipas, warnaKipas(sk.warna)));
      for (const r of ex.h.rute) k.push(placemarkRute(h, r, `${r.jauh || r.cek ? '[CEK] ' : ''}TAMBAHAN `));
    }
    k.push('</Folder>');
  }
  // Rute keliling (rute tambahan): garis batas radius + bagian-bagian rute
  if (h.ring && h.ring.ok) {
    const R = h.ring;
    k.push(`<Folder><name>Keliling radius ${R.R.toFixed(2)} km</name>`);
    if (C.KML_GARIS_BATAS) {
      k.push(
        `<Placemark><name>Batas radius ${R.R.toFixed(2)} km</name><Style><LineStyle><color>${kmlWarna('#777777')}</color><width>1</width></LineStyle></Style>` +
        `<LineString><tessellate>1</tessellate><coordinates>${koor(buatLingkaran(s.lat, s.lon, R.R))}</coordinates></LineString></Placemark>`
      );
    }
    R.seg.forEach((sg, i) => {
      const baris = [`Keliling bagian ${i + 1}: ${sg.km.toFixed(2)} km, ±${Math.round(sg.menit)} mnt`, ...R.catatan];
      k.push(
        `<Placemark><name>Keliling ${esc(s.id)} #${i + 1}</name><description>${esc(baris.join('\n'))}</description>` +
        `<Style><LineStyle><color>${kmlWarna(C.WARNA_RUTE || '#d81b9a')}</color><width>4</width></LineStyle></Style>` +
        `<LineString><tessellate>1</tessellate><coordinates>${koor(sg.pts)}</coordinates></LineString></Placemark>`
      );
    });
    k.push('</Folder>');
  }
  // Rute handover antar sektor: garis batas jarak, lalu per putaran (dekat / jauh) rute antar sektor dan titik acuan tiap sektor.
  // Bukan gambar gcell/kipas: beam patokan hanya dipakai untuk mencari jalan.
  if (h.ho && h.ho.ok) {
    const H = h.ho;
    k.push(`<Folder><name>Handover antar sektor (batas ${H.R.toFixed(2)} km)</name>`);
    if (C.KML_GARIS_BATAS) {
      k.push(
        `<Placemark><name>Batas jarak handover ${H.R.toFixed(2)} km</name><description>${esc(`Jarak terjauh rute site ke tetangga (${H.dasarBatas}). Rute handover tidak keluar dari batas ini.`)}</description>` +
        `<Style><LineStyle><color>${kmlWarna('#999999')}</color><width>1</width></LineStyle></Style>` +
        `<LineString><tessellate>1</tessellate><coordinates>${koor(buatLingkaran(s.lat, s.lon, H.R))}</coordinates></LineString></Placemark>`
      );
    }
    const warnaPita = { dekat: '#00acc1', jauh: '#00897b' };
    for (const P of H.pita) {
      if (!P.ok) continue;
      k.push(`<Folder><name>Putaran ${esc(P.nama)} (${P.jarakMin.toFixed(2)}-${H.R.toFixed(2)} km)</name>`);
      P.seg.forEach((sg, i) => {
        const nama = sg.urutan.map((a) => `Az${a}`).join('→');
        const baris = [`Handover ${P.nama}: ${sg.urutan.map((a) => `Az${a}`).join(' → ')}`, `Bagian ${i + 1}: ${sg.km.toFixed(2)} km, ±${Math.round(sg.menit)} mnt`, ...P.catatan];
        k.push(
          `<Placemark><name>Handover ${esc(P.nama)} ${esc(s.id)} ${esc(nama)} #${i + 1}</name><description>${esc(baris.join('\n'))}</description>` +
          `<Style><LineStyle><color>${kmlWarna(C.WARNA_RUTE || warnaPita[P.nama] || '#00897b')}</color><width>4</width></LineStyle></Style>` +
          `<LineString><tessellate>1</tessellate><coordinates>${koor(sg.pts)}</coordinates></LineString></Placemark>`
        );
      });
      k.push('</Folder>');
    }
    k.push('</Folder>');
  }
  k.push('</Folder>');
  return { xml: k.join('\n'), cek };
}

function buatKml(hasilList) {
  const judul = hasilList.length === 1 ? `Rute ${hasilList[0].site.id}` : `Rute ${hasilList.length} site`;
  const folder = hasilList.map((h) => folderSite(rapikanSite(h)));
  const perlu = folder.flatMap((f) => f.cek);
  for (const h of hasilList) {
    for (const x of h.sampel) {
      const sk = h.sektor.find((y) => y.az === x.az);
      if (sk.ada) continue; // sektor yang punya loop sudah masuk lewat loopnya
      perlu.push(
        `<Placemark><name>[CEK] ${esc(nomor(h) + h.site.id)} Az${x.az}</name><description>${esc(sk.catatan || 'tanpa rute')}</description>` +
        `<Point><coordinates>${h.site.lon},${h.site.lat},0</coordinates></Point></Placemark>`
      );
    }
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>',
    `<name>${esc(judul)}</name>`,
    ...folder.map((f) => f.xml),
    folderTetangga(hasilList),
    ...(perlu.length ? [`<Folder><name>Perlu Perhatian (${perlu.length})</name>`, ...perlu, '</Folder>'] : []),
    '</Document></kml>',
  ].join('\n');
}

module.exports = { buatKml, esc };
