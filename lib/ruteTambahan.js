// Rute tambahan per azimuth: arah yang diminta pengguna (mis. lewat AI: "tambahkan rute di arah 50 derajat").
// Memakai mesin rute yang sama dengan sektor biasa (ruteSite) dengan satu sektor "maya" di azimuth itu:
// tujuan harus di dalam beam, ada tetangga di beam -> menuju tetangga, kalau tidak -> sample route sejauh radius,
// ikut jalan nyata, kembali ke site.
const C = require('./config');
const { bedaSudut } = require('./geo');
const { ruteSite, ringkasSite } = require('./route');

const norm = (a) => ((Number(a) % 360) + 360) % 360;

// Satu rute tambahan untuk satu azimuth. Hasil: { az, radiusKm, moda, ok, catatan, h } (h = hasil ruteSite satu sektor).
async function buatTambahan(s, daftar, az, radiusKm, moda, batas, warnaAwal) {
  const maya = { ...s, az: [az] };
  const hx = await ruteSite(maya, daftar, radiusKm, C.BEAMWIDTH, true, batas);
  hx.sektor.forEach((sk) => { sk.warna = warnaAwal; });
  const sk = hx.sektor[0];
  return {
    az, radiusKm, moda: moda || null, ok: !!sk.ada, catatan: sk.catatan || '',
    galat: hx.galat || null, h: hx,
  };
}

// Pasang hasil ke h (rute terakhir site itu): azimuth yang sama (selisih <= TAMBAH_SAMA_DERAJAT) diganti.
function pasangTambahan(h, daftarBaru) {
  const lama = (h.tambahan || []).filter((x) => !daftarBaru.some((b) => bedaSudut(x.az, b.az) <= C.TAMBAH_SAMA_DERAJAT));
  h.tambahan = [...lama, ...daftarBaru].sort((a, b) => a.az - b.az);
}

// Teks ringkasan untuk satu rute tambahan.
function ringkasTambahan(h, ex) {
  const dekat = h.sektor.filter((x) => bedaSudut(x.az, ex.az) <= 10).map((x) => `Az${x.az}`);
  const kepala = `Tambahan Az${ex.az} (sample ${ex.radiusKm} km${ex.moda ? `, ${ex.moda}` : ''})`;
  if (!ex.ok) return `${kepala}: tidak dibuat, ${ex.catatan || 'tidak ada jalan yang bisa dilalui di arah ini'}`;
  const baris = ringkasSite(ex.h).split('\n').slice(1).filter((l) => !l.startsWith('Kipas seragam') && !l.startsWith('Sektor berhasil'));
  const L = [kepala + ':', ...baris];
  if (dekat.length) L.push(`Catatan: arah ini dekat dengan sektor yang sudah ada (${dekat.join(', ')}).`);
  return L.join('\n');
}

module.exports = { norm, buatTambahan, pasangTambahan, ringkasTambahan };
