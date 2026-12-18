// /engpar <SiteID> [<SiteID> ...]
// Mengambil data Engpar 2G (data/g2, data/g2_index.csv), LTE (data/lte, data/lte_index.csv) dan NR (data/engpar.csv)
// untuk site input + tetangga pertama + tetangga kedua, lalu mengirim ketiganya sekaligus sebagai tiga file xlsx (2G, LTE, NR).
// Site tanpa tetangga berdata: semua site dalam radius (ENGPAR_RADIUS_KM) dari titiknya. Dipilih terpisah untuk tiap teknologi.
const XLSX = require('xlsx');
const { ENGPAR_RADIUS_KM, ENGPAR_MAKS_INPUT } = require('../lib/config');
const { muatEngpar, pilihSite } = require('../lib/engpar');
const { muatEngparLte } = require('../lib/engpar_lte');
const { muatEngpar2g } = require('../lib/engpar_2g');
const { muatTetangga, muatSites } = require('../lib/sites');

const aman = (t) => String(t).replace(/[^A-Za-z0-9_.-]/g, '_');
const URUT = { Input: 0, 'Tetangga 1': 1, 'Tetangga 2': 2 };
const rank = (relasi) => (relasi in URUT ? URUT[relasi] : 3);
const TEKNOLOGI = [
  { nama: '2G', muat: muatEngpar2g },
  { nama: 'LTE', muat: muatEngparLte },
  { nama: 'NR', muat: muatEngpar },
];

function saranSite(dbs, teks, maks = 5) {
  const q = teks.toUpperCase();
  const hasil = new Set();
  for (const db of dbs) {
    for (const e of db.daftar) {
      if (e.key.includes(q)) { hasil.add(e.id); if (hasil.size >= maks) return [...hasil]; }
    }
  }
  return [...hasil];
}

// Pilih site untuk semua input pada satu teknologi. Hasil: { ringkas, kosong: Set(KEY), urut, dataRows, relRows, kolom }
function olah(db, input, tetangga, koordinat) {
  const gabung = new Map(); // KEY -> { key, relasi, via, jarakKm }
  const ringkas = [];
  const kosong = new Set();
  for (const key of input) {
    const r = pilihSite(db, tetangga, key, ENGPAR_RADIUS_KM, koordinat);
    if (r.mode === 'kosong') { kosong.add(key); continue; }
    for (const d of r.daftar) {
      const lama = gabung.get(d.key);
      if (!lama || rank(d.relasi) < rank(lama.relasi)) gabung.set(d.key, d);
    }
    const catat = r.ada ? '' : ' (site ini tidak ada di data Engpar)';
    if (r.mode === 'tetangga') {
      const lewat = (r.n1Total - r.n1) + (r.n2Total - r.n2);
      ringkas.push(`${key}${catat}: tetangga 1 = ${r.n1} site, tetangga 2 = ${r.n2} site` + (lewat ? ` (${lewat} site tetangga tanpa data Engpar dilewati)` : ''));
    } else {
      ringkas.push(`${key}${catat}: tidak punya tetangga berdata Engpar, dipakai radius ${ENGPAR_RADIUS_KM} km = ${r.daftar.length} site`);
    }
  }
  const urut = [...gabung.values()].sort((a, b) => rank(a.relasi) - rank(b.relasi) || (a.jarakKm || 0) - (b.jarakKm || 0));
  const dataRows = [];
  const relRows = [['SiteID', 'Relasi', 'Via', 'Jarak (km)', 'Jumlah Cell']];
  for (const d of urut) {
    const e = db.index.get(d.key);
    for (const r of e.baris) dataRows.push(r);
    relRows.push([e.id, d.relasi, d.via, d.jarakKm != null ? Math.round(d.jarakKm * 100) / 100 : '', e.baris.length]);
  }
  return { ringkas, kosong, urut, dataRows, relRows, kolom: db.kolomData || db.kolom };
}

function buatXlsx(h) {
  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.aoa_to_sheet([h.kolom, ...h.dataRows]);
  ws1['!cols'] = h.kolom.map((k) => ({ wch: Math.max(10, Math.min(40, k.length + 2)) }));
  XLSX.utils.book_append_sheet(wb, ws1, 'Engpar');
  const ws2 = XLSX.utils.aoa_to_sheet(h.relRows);
  ws2['!cols'] = [{ wch: 14 }, { wch: 16 }, { wch: 14 }, { wch: 11 }, { wch: 12 }];
  XLSX.utils.book_append_sheet(wb, ws2, 'Relasi');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = {
  command: 'engpar',
  description: 'Data Engpar 2G + LTE + NR site + tetangga 1 & 2 (xlsx). Contoh: /engpar 11CLG0137',

  execute: async (bot, msg, args) => {
    const chatId = msg.chat.id;
    const input = [...new Set(args.join(' ').replace(/["'“”‘’]/g, ' ').split(/[\s,;]+/).filter(Boolean).map((x) => x.toUpperCase()))];
    if (!input.length) {
      await bot.sendMessage(chatId, 'Format: /engpar <SiteID> [<SiteID> ...]\nContoh:\n/engpar 11CLG0137\n/engpar 11CLG0137 11CLG0138\n\nIsi: Engpar 2G, LTE, dan NR (tiga file), masing-masing site itu + tetangga pertama + tetangga kedua. Kalau site tidak punya tetangga: semua site dalam radius ' + ENGPAR_RADIUS_KM + ' km.');
      return;
    }
    if (input.length > ENGPAR_MAKS_INPUT) {
      await bot.sendMessage(chatId, `Maksimal ${ENGPAR_MAKS_INPUT} SiteID per perintah (kamu mengirim ${input.length}).`);
      return;
    }

    const tetangga = muatTetangga();
    let sitesDb = null;
    try { sitesDb = muatSites(); } catch (e) { /* koordinat cadangan tidak tersedia */ }
    const koordinat = (key) => { const s = sitesDb && sitesDb.map.get(key); return s ? [s.lat, s.lon] : null; };

    const hasil = []; // { nama, h }
    const dbs = [];
    for (const tek of TEKNOLOGI) {
      let db;
      try {
        db = tek.muat();
      } catch (e) {
        await bot.sendMessage(chatId, `Data Engpar ${tek.nama} tidak terbaca: ${e.message}`);
        continue;
      }
      dbs.push(db);
      hasil.push({ nama: tek.nama, db, h: olah(db, input, tetangga, koordinat) });
    }
    if (!hasil.length) return;

    // SiteID yang tidak ada di teknologi mana pun
    const hilang = input.filter((k) => hasil.every((x) => x.h.kosong.has(k)));
    if (hilang.length) {
      const baris = hilang.map((k) => {
        const mirip = saranSite(dbs, k);
        return `- ${k}` + (mirip.length ? ` (mungkin: ${mirip.join(', ')})` : '');
      });
      await bot.sendMessage(chatId, `SiteID tidak ditemukan:\n${baris.join('\n')}`);
    }

    const nama = input.length === 1 ? aman(input[0]) : input.length <= 3 ? input.map(aman).join('_') : `${aman(input[0])}_dan_${input.length - 1}_site`;
    for (const { nama: tek, h } of hasil) {
      const tanpa = [...h.kosong].filter((k) => !hilang.includes(k));
      const catatTanpa = tanpa.length ? `\n${tanpa.join(', ')}: tidak ada data ${tek}` : '';
      if (!h.urut.length) {
        if (tanpa.length) await bot.sendMessage(chatId, `Engpar ${tek}:${catatTanpa}`);
        continue;
      }
      await bot.sendMessage(chatId, `Engpar ${tek}\n${h.ringkas.join('\n')}${catatTanpa}\n\nTotal ${h.urut.length} site, ${h.dataRows.length} cell.`);
      await bot.sendDocument(
        chatId,
        buatXlsx(h),
        { caption: `Engpar ${tek}: ${h.urut.length} site, ${h.dataRows.length} cell` },
        { filename: `engpar_${nama}_${tek}.xlsx`, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
      );
    }
  },
};
