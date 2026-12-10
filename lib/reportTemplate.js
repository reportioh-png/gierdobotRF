// Template report per DUID untuk tiga jenis: N700, N2600, L700.
// Yang dihasilkan adalah TEMPLATE yang sudah terisi data awal, bukan report final:
// masih perlu diolah/dilengkapi oleh tim RF.
// File .xlsm dibuat oleh fungsi Python api/duid.py lalu langsung dikirim ke Telegram dari sana.
//
// Dipakai oleh:
//   features/reportn700.js, reportn2600.js, reportl700.js  (perintah slash)
//   features/rfai.js                                        (fungsi run_report_template)

const JENIS = {
  N700: { command: 'reportn700', tampil: 'N700', contoh: 'ABC123456_NR70_EXP' },
  N2600: { command: 'reportn2600', tampil: 'N2600', contoh: 'ABC123456_5G26_EXP' },
  L700: { command: 'reportl700', tampil: 'L700', contoh: 'ABC123456_L700_EXP' },
};

const POLA_DUID = /^[A-Za-z0-9_.-]{9,60}$/;
const POLA_TANGGAL = /^\d{2}\/\d{2}\/\d{4}$/;
const MAKS_DUID = 10;

function alamatApi() {
  const dasar =
    process.env.PUBLIC_BASE_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL && `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`) ||
    (process.env.VERCEL_URL && `https://${process.env.VERCEL_URL}`) ||
    '';
  if (!dasar) {
    throw new Error('Alamat server belum diketahui. Isi env PUBLIC_BASE_URL di Vercel (mis. https://nama-proyek.vercel.app).');
  }
  return `${dasar.replace(/\/+$/, '')}/api/duid`;
}

// Inti: { jenis: 'N700'|'N2600'|'L700', duids: [string], tanggal?: 'MM/DD/YYYY' } -> { ok, pesan }
async function jalankan(bot, msg, { jenis, duids, tanggal } = {}) {
  const kode = String(jenis || '').trim().toUpperCase();
  if (!JENIS[kode]) throw new Error(`Jenis report tidak dikenal. Pilih: ${Object.keys(JENIS).join(', ')}.`);
  if (!Array.isArray(duids) || !duids.length) throw new Error('DUID belum disebutkan.');

  const daftar = [...new Set(duids.map((d) => String(d).trim()))];
  if (daftar.length > MAKS_DUID) throw new Error(`Maksimal ${MAKS_DUID} DUID per permintaan.`);
  const salah = daftar.find((d) => !POLA_DUID.test(d));
  if (salah) throw new Error(`Format DUID tidak valid: ${salah.slice(0, 60)}`);
  if (tanggal && !POLA_TANGGAL.test(String(tanggal))) throw new Error('Format tanggal harus MM/DD/YYYY.');
  if (!process.env.WEBHOOK_SECRET) throw new Error('WEBHOOK_SECRET belum diisi di Vercel.');

  console.log(`[${kode}] Membuat template report:`, daftar);

  const res = await fetch(alamatApi(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-duid-secret': process.env.WEBHOOK_SECRET },
    body: JSON.stringify({ chat_id: msg.chat.id, jenis: kode, duids: daftar, ...(tanggal ? { tanggal } : {}) }),
    signal: AbortSignal.timeout(110000),
  });

  let data;
  try {
    data = await res.json();
  } catch (_) {
    throw new Error(`Server template ${kode} membalas tidak terbaca (HTTP ${res.status}).`);
  }
  if (!res.ok || !data.ok) throw new Error(data.pesan || `Server template ${kode} gagal (HTTP ${res.status}).`);

  const baris = [];
  if (data.berhasil.length) {
    baris.push(
      `Template report ${kode} berhasil dibuat dan dikirim: ${data.berhasil.join(', ')} (tanggal ${data.tanggal}). ` +
      'Ini baru template, belum report final: perlu diolah/dilengkapi oleh tim RF.'
    );
  }
  if (data.gagal.length) baris.push('Gagal:\n' + data.gagal.map((g) => `- ${g.duid}: ${g.alasan}`).join('\n'));
  if (data.peringatan.length) baris.push('Peringatan:\n' + data.peringatan.map((p) => `- ${p}`).join('\n'));

  return { ok: data.berhasil.length > 0, pesan: baris.join('\n\n') || 'Tidak ada template yang dibuat.' };
}

// Membuat modul fitur (perintah slash) untuk satu jenis.
function buatFitur(jenis) {
  const kode = String(jenis).toUpperCase();
  const info = JENIS[kode];
  const perintah = `/${info.command}`;
  const tulis = `/report${kode}`; // tampilan: /reportN700, /reportN2600, /reportL700

  return {
    command: info.command,
    description: `Buat template report ${kode} per DUID (diolah tim RF): ${tulis} DUID1 [DUID2 ...] [MM/DD/YYYY]`,

    jalankan: (bot, msg, opsi = {}) => jalankan(bot, msg, { ...opsi, jenis: kode }),

    execute: async (bot, msg, args) => {
      const chatId = msg.chat.id;
      const tanggal = args.find((a) => POLA_TANGGAL.test(a));
      const duids = args.filter((a) => a !== tanggal);

      if (!duids.length) {
        await bot.sendMessage(
          chatId,
          `Tulis DUID setelah ${tulis}.\n\nContoh:\n${tulis} ${info.contoh}\n${tulis} ${info.contoh} 12/31/2026`
        );
        return;
      }

      await bot.sendMessage(chatId, `Membuat template report ${kode} untuk ${duids.length} DUID, mohon tunggu...`);

      try {
        const hasil = await jalankan(bot, msg, { jenis: kode, duids, tanggal });
        await bot.sendMessage(chatId, hasil.pesan);
      } catch (err) {
        console.error(perintah, err.message);
        await bot.sendMessage(chatId, `Template report ${kode} gagal dibuat: ${err.message}`);
      }
    },
  };
}

module.exports = { JENIS, jalankan, buatFitur };
