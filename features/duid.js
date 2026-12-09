// Report DUID (template SFA .xlsm). Pembuatan file dikerjakan oleh fungsi Python api/duid.py,
// file langsung dikirim ke Telegram dari sana.
// Dipakai oleh AI (fungsi run_duid di rfai.js) dan bisa dipanggil manual:
//   /duid DUID1 [DUID2 ...] [tanggal MM/DD/YYYY]
// Tanpa tanggal, dipakai tanggal hari ini (WIB).

const POLA_DUID = /^[A-Za-z0-9_.-]{9,60}$/;
const POLA_TANGGAL = /^\d{2}\/\d{2}\/\d{4}$/;
const MAKS_DUID = 10;

function alamatApi() {
  const dasar =
    process.env.PUBLIC_BASE_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL && `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`) ||
    (process.env.VERCEL_URL && `https://${process.env.VERCEL_URL}`) ||
    '';
  if (!dasar) throw new Error('Alamat server belum diketahui. Isi env PUBLIC_BASE_URL di Vercel (mis. https://nama-proyek.vercel.app).');
  return `${dasar.replace(/\/+$/, '')}/api/duid`;
}

// Inti: { duids: [string], tanggal?: 'MM/DD/YYYY' } -> { ok, pesan }
async function jalankan(bot, msg, { duids, tanggal } = {}) {
  if (!Array.isArray(duids) || !duids.length) throw new Error('DUID belum disebutkan.');
  const daftar = [...new Set(duids.map((d) => String(d).trim()))];
  if (daftar.length > MAKS_DUID) throw new Error(`Maksimal ${MAKS_DUID} DUID per permintaan.`);
  const salah = daftar.find((d) => !POLA_DUID.test(d));
  if (salah) throw new Error(`Format DUID tidak valid: ${salah.slice(0, 60)}`);
  if (tanggal && !POLA_TANGGAL.test(String(tanggal))) throw new Error('Format tanggal harus MM/DD/YYYY.');
  if (!process.env.WEBHOOK_SECRET) throw new Error('WEBHOOK_SECRET belum diisi di Vercel.');

  console.log('[DUID] Membuat report:', daftar);

  const res = await fetch(alamatApi(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-duid-secret': process.env.WEBHOOK_SECRET },
    body: JSON.stringify({ chat_id: msg.chat.id, duids: daftar, ...(tanggal ? { tanggal } : {}) }),
    signal: AbortSignal.timeout(110000),
  });

  let data;
  try {
    data = await res.json();
  } catch (_) {
    throw new Error(`Server report DUID membalas tidak terbaca (HTTP ${res.status}).`);
  }
  if (!res.ok || !data.ok) throw new Error(data.pesan || `Server report DUID gagal (HTTP ${res.status}).`);

  const baris = [];
  if (data.berhasil.length) baris.push(`Report berhasil dibuat dan dikirim: ${data.berhasil.join(', ')} (tanggal ${data.tanggal}).`);
  if (data.gagal.length) baris.push('Gagal:\n' + data.gagal.map((g) => `- ${g.duid}: ${g.alasan}`).join('\n'));
  if (data.peringatan.length) baris.push('Peringatan:\n' + data.peringatan.map((p) => `- ${p}`).join('\n'));

  return { ok: data.berhasil.length > 0, pesan: baris.join('\n\n') || 'Tidak ada report yang dibuat.' };
}

module.exports = {
  command: 'duid',
  description: 'Buat report DUID (template SFA): /duid DUID1 [DUID2 ...] [MM/DD/YYYY]',

  jalankan,

  execute: async (bot, msg, args) => {
    const chatId = msg.chat.id;
    const tanggal = args.find((a) => POLA_TANGGAL.test(a));
    const duids = args.filter((a) => a !== tanggal);

    if (!duids.length) {
      await bot.sendMessage(chatId, 'Tulis DUID setelah /duid.\n\nContoh:\n/duid ABC123456_5G_A\n/duid ABC123456_5G_A DEF123456_5G_B 12/31/2026');
      return;
    }

    await bot.sendMessage(chatId, `Membuat report ${duids.length} DUID, mohon tunggu...`);

    try {
      const hasil = await jalankan(bot, msg, { duids, tanggal });
      await bot.sendMessage(chatId, hasil.pesan);
    } catch (err) {
      console.error('[/duid]', err.message);
      await bot.sendMessage(chatId, `Report DUID gagal: ${err.message}`);
    }
  },
};
