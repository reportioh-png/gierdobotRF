// /rute <SiteID> [<SiteID> ...] [radius_km]
// Per site: rute dari titik site per arah azimuth, menuju tetangga di dalam beam (atau sample route radius 1,5 km),
// kembali ke site; ujung dua azimuth yang dekat boleh digabung. Kipas satu ukuran. Plus rute keliling dan rute handover antar
// sektor (Az1 -> Az2 -> Az3, beam patokan 5 derajat, tidak keluar dari jarak terjauh rute ke tetangga). Hasil: satu file KML.
const { PAKAI_BATAS_WILAYAH, MAKS_KM, MAKS_KM_MIN, MAKS_KM_MAX, BEAMWIDTH, MAKS_SITE, WAKTU_MAKS_MS, KIPAS_SERAGAM_SEMUA_SITE, URUTKAN_SITE, RING_AKTIF, HO_AKTIF } = require('../lib/config');
const { haversine } = require('../lib/geo');
const { muatSites, muatTetangga, saran } = require('../lib/sites');
const { ruteSite, ringkasSite } = require('../lib/route');
const { buatKml } = require('../lib/output');
const { ruteRing, ringkasRing } = require('../lib/ring');
const { ruteHandover, ringkasHandover } = require('../lib/handover');
const jalan = require('../lib/jalan');
const { simpanRute } = require('../lib/ruteState');

const KATA_MODA = ['motor', 'mobil'];

const aman = (t) => String(t).replace(/[^A-Za-z0-9_.-]/g, '_');

// Banyak site: mulai dari site pertama yang diketik, berikutnya selalu site terdekat yang belum dikunjungi.
function urutkanSite(sites) {
  if (!URUTKAN_SITE || sites.length < 3) return sites;
  const sisa = sites.slice(1);
  const hasil = [sites[0]];
  while (sisa.length) {
    const l = hasil[hasil.length - 1];
    let b = 0;
    for (let i = 1; i < sisa.length; i++) if (haversine(l.lat, l.lon, sisa[i].lat, sisa[i].lon) < haversine(l.lat, l.lon, sisa[b].lat, sisa[b].lon)) b = i;
    hasil.push(sisa.splice(b, 1)[0]);
  }
  return hasil;
}

// Telegram membatasi satu pesan 4096 karakter
function potongPesan(teks, maks = 3800) {
  const hasil = [];
  let cur = '';
  for (const blok of teks.split('\n\n')) {
    if (cur && (cur + '\n\n' + blok).length > maks) { hasil.push(cur); cur = blok; } else cur = cur ? cur + '\n\n' + blok : blok;
  }
  if (cur) hasil.push(cur);
  return hasil;
}

module.exports = {
  command: 'rute',
  description: 'Rute drive test per site, hasil KML (plus rute keliling). Contoh: /rute 13BDG0001 13BDG0002 [radius_km] [motor|mobil]',

  execute: async (bot, msg, args) => {
    const chatId = msg.chat.id;

    if (!args.length) {
      await bot.sendMessage(
        chatId,
        'Format: /rute <SiteID> [<SiteID> ...] [radius_km] [motor|mobil]\nContoh:\n/rute 13BDG0001\n/rute 13BDG0001 13BDG0002 13BDG0003\n/rute 13BDG0001 2   (sample route radius 2 km, bawaan 1,5 km)\n/rute 13BDG0001 motor   (jalan yang dilalui motor, bisa masuk gang)\n\nSetiap site otomatis dapat rute tambahan "keliling": memutari site lewat jalan di bawah radius site terdekat (tanpa site terdekat: 1 km).'
      );
      return;
    }

    let db;
    try {
      db = muatSites();
    } catch (e) {
      await bot.sendMessage(chatId, `Database tidak terbaca: ${e.message}`);
      return;
    }

    // Pisahkan SiteID dan angka jarak. SiteID boleh dipisah spasi, koma, atau titik koma.
    const token = args.flatMap((a) => (/^\d+([.,]\d+)?(km)?$/i.test(a) ? [a] : a.split(/[,;]+/))).filter(Boolean);
    const sites = [];
    const tidakAda = [];
    const angka = [];
    let moda;
    for (const t of token) {
      if (KATA_MODA.includes(t.toLowerCase())) { moda = t.toLowerCase(); continue; }
      const s = db.map.get(t.toUpperCase());
      if (s) { if (!sites.includes(s)) sites.push(s); continue; }
      const m = /^(\d+(?:[.,]\d+)?)(?:km)?$/i.exec(t);
      if (m) angka.push(parseFloat(m[1].replace(',', '.')));
      else tidakAda.push(t);
    }

    let maksKm = MAKS_KM;
    if (angka.length > 1) {
      await bot.sendMessage(chatId, 'Radius sample cukup satu angka, contoh: /rute 13BDG0001 13BDG0002 2');
      return;
    }
    if (angka.length === 1) {
      maksKm = angka[0];
      if (maksKm < MAKS_KM_MIN || maksKm > MAKS_KM_MAX) {
        await bot.sendMessage(chatId, `Radius sample harus antara ${MAKS_KM_MIN} dan ${MAKS_KM_MAX} km.`);
        return;
      }
    }

    if (tidakAda.length) {
      const baris = tidakAda.map((t) => {
        const mirip = saran(db, t, 5);
        return `- ${t}` + (mirip.length ? ` (mungkin: ${mirip.join(', ')})` : '');
      });
      await bot.sendMessage(chatId, `SiteID tidak ada di database:\n${baris.join('\n')}` + (sites.length ? '\n\nSite lainnya tetap diproses.' : ''));
    }
    if (!sites.length) return;
    if (sites.length > MAKS_SITE) {
      await bot.sendMessage(chatId, `Maksimal ${MAKS_SITE} site per perintah (kamu mengirim ${sites.length}). Kirim sisanya di perintah terpisah.`);
      return;
    }

    const batasWaktu = Date.now() + WAKTU_MAKS_MS; // setelah ini tidak ada permintaan jalan baru
    await jalan.denganModa(moda, async () => {
      const jmlSektor = sites.reduce((a, s) => a + s.az.length, 0);
      await bot.sendMessage(chatId, `Menyusun rute ${sites.length} site (${jmlSektor} sektor, sample ${maksKm} km). Jalan: ${jalan.nama()}. Tunggu sekitar ${Math.max(10, sites.length * (jalan.nama().startsWith('OSRM') ? 8 : (HO_AKTIF ? 38 : 22)))} detik...`);
      bot.sendChatAction(chatId, 'upload_document').catch(() => {});

      jalan.resetStat();
      const batas = PAKAI_BATAS_WILAYAH ? { tetangga: muatTetangga(), peta: db.map } : null;

      // Site diproses berurutan agar sopan ke server OSRM publik
      const mulai = Date.now();
      const hasil = [];
      const terlewat = [];
      let pakaiJalan = true;
      let galat = null;
      for (const s of urutkanSite(sites)) {
        if (Date.now() - mulai > WAKTU_MAKS_MS) { terlewat.push(s.id); continue; }
        const h = await ruteSite(s, db.daftar, maksKm, BEAMWIDTH, pakaiJalan, batas);
        h.no = hasil.length + 1;
        if (h.galat) { galat = h.galat; pakaiJalan = false; } // jaringan bermasalah: sisanya garis lurus
      if (RING_AKTIF && pakaiJalan && Date.now() - mulai <= WAKTU_MAKS_MS) { // rute tambahan keliling
        h.ring = await ruteRing(s, db.daftar);
        if (h.ring.galat) { galat = h.ring.galat; pakaiJalan = false; }
      }
        if (HO_AKTIF && pakaiJalan && !h.galat && Date.now() - mulai <= WAKTU_MAKS_MS) { // rute tambahan handover antar sektor
          h.ho = await ruteHandover(s, h, db.daftar);
          if (h.ho.galat) { galat = h.ho.galat; pakaiJalan = false; }
        }
        hasil.push(h);
      }

      if (KIPAS_SERAGAM_SEMUA_SITE && hasil.length > 1) {
        const r = Math.min(...hasil.map((h) => h.kipasR));
        hasil.forEach((h) => { h.kipasR = r; });
      }

      if (jalan.stat.fallback > 0) {
        await bot.sendMessage(chatId, `Server jalan kecil (Valhalla) bermasalah: ${jalan.stat.galat}\nBagian yang terdampak memakai OSRM (hanya jalan besar, mobil). Coba lagi beberapa saat lagi kalau ingin jalan kecil.`);
      }
      if (galat) {
        await bot.sendMessage(chatId, /waktu penyusunan/.test(galat)
          ? 'Waktu penyusunan rute habis, jadi sebagian bagian memakai garis lurus atau tidak dibuat. Kirim site lebih sedikit per perintah.'
          : `Server jalan tidak bisa dihubungi: ${galat}\nBagian yang terdampak memakai garis lurus atau tidak dibuat. Coba lagi beberapa saat lagi.`);
      }
      // Pesan singkat untuk tim DT: tanpa rincian teknis
      const tanpaRute = hasil.flatMap((h) => h.sektor.filter((x) => !x.ada).map((x) => `${h.site.id} Az${x.az}`));
      const alasanHo = (h) => {
        if (!HO_AKTIF) return null;
        if (!h.ho) return 'tidak dijalankan (waktu habis, server jalan bermasalah, atau rute site gagal)';
        if (h.ho.ok) return null;
        return [...h.ho.catatan, ...h.ho.pita.flatMap((p) => p.catatan)].join('; ') || 'tidak ada jalan yang terhubung';
      };
      const tanpaHo = hasil.map((h) => ({ id: h.site.id, a: alasanHo(h) })).filter((x) => x.a)
        .map((x) => `Handover ${x.id} tidak dibuat: ${x.a}.\n`).join('');
      const ringkas = `Rute ${hasil.map((h) => h.site.id).join(', ')} sudah dibuat (KML terlampir).\n` +
        (tanpaRute.length ? `Sektor tanpa rute: ${tanpaRute.join(', ')}.\n` : '') + tanpaHo +
        'Ini hanya referensi, kami tidak dapat melihat kondisi aktual di lapangan. Silakan dicek kembali.' +
        (terlewat.length ? `\n\nWaktu habis, belum diproses: ${terlewat.join(', ')}. Kirim lagi site tersebut.` : '');
      for (const bagian of potongPesan(ringkas)) await bot.sendMessage(chatId, bagian);

      const nama = hasil.length === 1
        ? aman(hasil[0].site.id)
        : hasil.length <= 3 ? hasil.map((h) => aman(h.site.id)).join('_') : `${aman(hasil[0].site.id)}_dan_${hasil.length - 1}_site`;
      await bot.sendDocument(chatId, Buffer.from(buatKml(hasil), 'utf8'), { caption: `${hasil.length} site, sample ${maksKm} km` }, { filename: `rute_${nama}.kml`, contentType: 'application/vnd.google-earth.kml+xml' });
      // simpan sebagai "rute terakhir" agar bisa ditambah rute arah tertentu (lewat AI atau /tambah)
      if (msg.from) await simpanRute(chatId, msg.from.id, { hasil, maksKm, moda });

    }, batasWaktu);
  },
};
