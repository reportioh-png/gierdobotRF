// Rute tambahan per azimuth, dipasang ke rute terakhir lalu KML lengkapnya dikirim ulang.
// Dipakai oleh AI (fungsi tambah_rute di rfai.js: "tambahkan rute di arah 50 derajat") dan bisa juga dipanggil manual:
//   /tambah [SiteID] az50 [az230 ...] [r2] [motor|mobil]
// SiteID boleh dikosongkan bila rute terakhir hanya berisi satu site. r2 = radius sample route 2 km.
const C = require('../lib/config');
const { muatSites, muatTetangga, saran } = require('../lib/sites');
const { ruteSite, ringkasSite } = require('../lib/route');
const { ruteRing } = require('../lib/ring');
const { ruteHandover } = require('../lib/handover');
const { buatKml } = require('../lib/output');
const { buatTambahan, pasangTambahan, ringkasTambahan, norm } = require('../lib/ruteTambahan');
const { simpanRute, ambilRute } = require('../lib/ruteState');
const jalan = require('../lib/jalan');

const aman = (t) => String(t).replace(/[^A-Za-z0-9_.-]/g, '_');

function potongPesan(teks, maks = 3800) {
  const hasil = [];
  let cur = '';
  for (const blok of teks.split('\n\n')) {
    if (cur && (cur + '\n\n' + blok).length > maks) { hasil.push(cur); cur = blok; } else cur = cur ? cur + '\n\n' + blok : blok;
  }
  if (cur) hasil.push(cur);
  return hasil;
}

// Inti: { siteId?, azimuths: [derajat], radiusKm?, moda? } -> { ok, pesan }. Galat masukan dilempar sebagai Error berpesan jelas.
async function jalankan(bot, msg, { siteId, azimuths, radiusKm, moda }) {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  // --- validasi masukan
  if (!Array.isArray(azimuths) || !azimuths.length) throw new Error('Azimuth belum disebutkan.');
  const azs = [...new Set(azimuths.map((a) => {
    const n = Number(a);
    if (!Number.isFinite(n) || n < 0 || n > 360) throw new Error(`Azimuth harus antara 0 dan 360 derajat (diterima: ${a}).`);
    return Math.round(norm(n) * 10) / 10;
  }))];
  if (azs.length > C.TAMBAH_MAKS_AZIMUTH) throw new Error(`Maksimal ${C.TAMBAH_MAKS_AZIMUTH} azimuth tambahan per permintaan.`);
  if (moda !== undefined && moda !== null && !['motor', 'mobil'].includes(String(moda).toLowerCase())) throw new Error('Moda harus motor atau mobil.');
  if (radiusKm !== undefined && radiusKm !== null) {
    const r = Number(radiusKm);
    if (!Number.isFinite(r) || r < C.MAKS_KM_MIN || r > C.MAKS_KM_MAX) throw new Error(`Radius rute harus antara ${C.MAKS_KM_MIN} sampai ${C.MAKS_KM_MAX} km.`);
  }

  // --- rute terakhir dan site tujuan
  const state = await ambilRute(chatId, userId);
  const hasil = state ? state.hasil : [];
  let key = siteId ? String(siteId).trim().toUpperCase() : null;
  if (!key) {
    if (hasil.length === 1) key = hasil[0].site.key;
    else if (hasil.length > 1) throw new Error(`Rute terakhir berisi beberapa site (${hasil.map((h) => h.site.id).join(', ')}). Sebutkan SiteID yang akan ditambah rutenya.`);
    else throw new Error('SiteID belum disebutkan dan belum ada rute terakhir. Sebutkan SiteID-nya.');
  }
  const db = muatSites();
  const s = db.map.get(key);
  if (!s) {
    const mirip = saran(db, key, 5);
    throw new Error(`SiteID ${key} tidak ada di database.` + (mirip.length ? ` Mungkin: ${mirip.join(', ')}.` : ''));
  }
  const modaPakai = moda ? String(moda).toLowerCase() : (state && state.moda) || undefined;
  const radius = radiusKm !== undefined && radiusKm !== null ? Number(radiusKm) : (state && state.maksKm) || C.MAKS_KM;

  let berhasil = [];
  let ringkasan = [];
  let catatanSite = '';
  let galat = null;
  await jalan.denganModa(modaPakai, async () => {
    let h = hasil.find((x) => x.site.key === s.key);
    const perlu = h ? azs.length : azs.length + 4;
    await bot.sendMessage(chatId, `Menambah rute arah ${azs.map((a) => `Az${a}`).join(', ')} untuk ${s.id} (sample ${radius} km). Jalan: ${jalan.nama()}. Tunggu sekitar ${Math.max(10, perlu * (jalan.nama().startsWith('OSRM') ? 3 : 8))} detik...`);
    bot.sendChatAction(chatId, 'upload_document').catch(() => {});
    jalan.resetStat();
    const batas = C.PAKAI_BATAS_WILAYAH ? { tetangga: muatTetangga(), peta: db.map } : null;

    // site belum ada di rute terakhir: buat dulu rute standarnya, lalu tambahkan
    if (!h) {
      h = await ruteSite(s, db.daftar, radius, C.BEAMWIDTH, true, batas);
      h.no = hasil.length + 1;
      if (C.RING_AKTIF && !h.galat) { h.ring = await ruteRing(s, db.daftar); if (h.ring.galat) galat = h.ring.galat; }
      if (C.HO_AKTIF && !h.galat) { h.ho = await ruteHandover(s, h, db.daftar); if (h.ho.galat) galat = h.ho.galat; }
      if (h.galat) galat = h.galat;
      hasil.push(h);
      catatanSite = `Site ${s.id} belum ada di rute terakhir, jadi rute standarnya dibuat dulu lalu ditambah rute arah yang diminta.`;
    }

    const warnaAwal = h.sektor.length + (h.tambahan || []).length;
    const baru = [];
    for (let i = 0; i < azs.length; i++) {
      const ex = await buatTambahan(s, db.daftar, azs[i], radius, modaPakai, batas, warnaAwal + i);
      if (ex.galat) galat = ex.galat;
      ringkasan.push(ringkasTambahan(h, ex));
      if (ex.ok) baru.push(ex);
    }
    berhasil = baru;
    if (baru.length) pasangTambahan(h, baru);
  });

  if (jalan.stat.fallback > 0) await bot.sendMessage(chatId, `Server jalan kecil (Valhalla) bermasalah: ${jalan.stat.galat}\nBagian yang terdampak memakai OSRM (hanya jalan besar, mobil).`);
  if (galat) await bot.sendMessage(chatId, `Server jalan tidak bisa dihubungi: ${galat}\nBagian yang terdampak memakai garis lurus atau tidak dibuat. Coba lagi beberapa saat lagi.`);
  if (!berhasil.length) for (const bagian of potongPesan((catatanSite ? `${catatanSite}\n\n` : '') + ringkasan.join('\n\n'))) await bot.sendMessage(chatId, bagian);
  else await bot.sendMessage(chatId, `Rute tambahan ${berhasil.map((x) => `Az${x.az}`).join(', ')} untuk ${s.id} sudah dibuat (KML terlampir).\nIni hanya referensi, kami tidak dapat melihat kondisi aktual di lapangan. Silakan dicek kembali.`);

  if (!berhasil.length) {
    return { ok: false, pesan: `Rute tambahan tidak dibuat: ${ringkasan.join(' | ')}` };
  }

  const nama = hasil.length === 1 ? aman(hasil[0].site.id) : hasil.length <= 3 ? hasil.map((h) => aman(h.site.id)).join('_') : `${aman(hasil[0].site.id)}_dan_${hasil.length - 1}_site`;
  await bot.sendDocument(
    chatId,
    Buffer.from(buatKml(hasil), 'utf8'),
    { caption: `${hasil.length} site, tambahan ${berhasil.map((x) => `Az${x.az}`).join(', ')} pada ${s.id}` },
    { filename: `rute_${nama}_tambahan.kml`, contentType: 'application/vnd.google-earth.kml+xml' }
  );
  // radius dan moda dasar rute terakhir tetap; milik rute tambahan disimpan di tiap rute tambahan
  const dasar = state ? { maksKm: state.maksKm, moda: state.moda } : { maksKm: radius, moda: modaPakai };
  await simpanRute(chatId, userId, { hasil, ...dasar });
  const gagal = azs.length - berhasil.length;
  return {
    ok: true,
    pesan: `Rute tambahan ${berhasil.map((x) => `Az${x.az}`).join(', ')} untuk ${s.id} sudah dipasang dan KML lengkap sudah dikirim.` +
      (gagal ? ` ${gagal} azimuth lain tidak punya jalan yang bisa dilalui.` : '') + (catatanSite ? ` ${catatanSite}` : ''),
  };
}

module.exports = {
  command: 'tambah',
  description: 'Tambah rute arah azimuth ke rute terakhir. Contoh: /tambah 13BDG0001 az50 [r2] [motor|mobil]',
  jalankan,

  execute: async (bot, msg, args) => {
    const chatId = msg.chat.id;
    const token = args.flatMap((a) => a.split(/[,;]+/)).filter(Boolean);
    const azimuths = [];
    let siteId;
    let radiusKm;
    let moda;
    for (const t of token) {
      let m;
      if (['motor', 'mobil'].includes(t.toLowerCase())) moda = t.toLowerCase();
      else if ((m = /^az(?:imuth)?(\d+(?:[.,]\d+)?)°?$/i.exec(t))) azimuths.push(parseFloat(m[1].replace(',', '.')));
      else if ((m = /^r(\d+(?:[.,]\d+)?)(?:km)?$/i.exec(t))) radiusKm = parseFloat(m[1].replace(',', '.'));
      else if (!siteId) siteId = t;
      else { await bot.sendMessage(chatId, `Tidak dikenali: ${t}`); return; }
    }
    if (!azimuths.length) {
      await bot.sendMessage(chatId, 'Format: /tambah [SiteID] az<derajat> [az<derajat> ...] [r<radius_km>] [motor|mobil]\nContoh:\n/tambah 13BDG0001 az50\n/tambah az50 az230 r2 motor   (site dari rute terakhir)\n\nRute tambahan dipasang ke rute terakhir Anda, lalu KML lengkapnya dikirim ulang. Anda juga bisa meminta lewat chat biasa: "tambahkan rute arah 50 derajat".');
      return;
    }
    try {
      await jalankan(bot, msg, { siteId, azimuths, radiusKm, moda });
    } catch (e) {
      await bot.sendMessage(chatId, e.message || 'Rute tambahan gagal dibuat.');
    }
  },
};
