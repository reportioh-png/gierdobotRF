
const { Redis } = require('@upstash/redis');

const redisUrl = process.env.GIERDOBOT_KV_REST_API_URL;
const redisToken = process.env.GIERDOBOT_KV_REST_API_TOKEN;

const redis = redisUrl && redisToken
  ? new Redis({ url: redisUrl, token: redisToken })
  : null;

function getRedis() {
  if (!redis) {
    throw new Error('Konfigurasi Upstash Redis belum tersedia.');
  }
  return redis;
}


// ---------------------------------------------------------------------------
// Gemini mewajibkan urutan history yang valid:
//  - turn pertama harus 'user' berisi teks biasa
//  - turn 'model' berisi functionCall HARUS langsung diikuti turn 'user' berisi functionResponse
//  - turn 'user' berisi functionResponse HARUS langsung didahului functionCall
// slice(-20) bisa memotong pasangan itu di tengah, sehingga muncul error
// "function response turn comes immediately after a function call turn".
// Fungsi ini membuang turn yatim / tidak lengkap, baik saat menyimpan maupun membaca
// (supaya history lama yang sudah rusak di Redis ikut terperbaiki otomatis).
// ---------------------------------------------------------------------------
const hasPart = (c, key) =>
  !!c && Array.isArray(c.parts) && c.parts.some((p) => p && p[key]);
const hasFC = (c) => hasPart(c, 'functionCall');
const hasFR = (c) => hasPart(c, 'functionResponse');
const isPlain = (c) => !!c && Array.isArray(c.parts) && c.parts.length > 0 && !hasFC(c) && !hasFR(c);

function sanitizeHistory(history) {
  if (!Array.isArray(history)) return [];

  const out = [];

  for (let i = 0; i < history.length; i++) {
    const c = history[i];
    if (!c || !Array.isArray(c.parts) || c.parts.length === 0) continue;

    if (hasFC(c)) {
      const next = history[i + 1];
      // simpan hanya jika pasangannya (functionResponse) langsung mengikuti
      if (c.role === 'model' && next && next.role === 'user' && hasFR(next)) {
        out.push(c, next);
        i++;
      }
      continue; // functionCall tanpa pasangan dibuang
    }

    if (hasFR(c)) continue; // functionResponse tanpa functionCall dibuang

    out.push(c);
  }

  // turn pertama harus user dengan teks biasa
  while (out.length && !(out[0].role === 'user' && isPlain(out[0]))) out.shift();

  // turn terakhir harus jawaban model berupa teks (karena pertanyaan baru ditambahkan setelahnya)
  while (out.length && !(out[out.length - 1].role === 'model' && isPlain(out[out.length - 1]))) out.pop();

  return out;
}

// Membuat key unik berdasarkan chat dan anggota Telegram
function makeHistoryKey(chatId, userId) {
  return `rfbot:chat:${chatId}:${userId}`;
}

// Mengambil riwayat percakapan
async function getHistory(chatId, userId) {
  const key = makeHistoryKey(chatId, userId);
  const history = await getRedis().get(key);

  return sanitizeHistory(history);
}

// Menyimpan maksimal 20 pesan terakhir selama 30 hari
async function saveHistory(chatId, userId, history) {
  const key = makeHistoryKey(chatId, userId);
  const limitedHistory = sanitizeHistory(history.slice(-20));

  await getRedis().set(key, limitedHistory, {
    ex: 30 * 24 * 60 * 60,
  });

  return limitedHistory;
}

// Menghapus riwayat percakapan
async function clearHistory(chatId, userId) {
  const key = makeHistoryKey(chatId, userId);
  await getRedis().del(key);
}

// Mengambil nama panggilan anggota Telegram
async function getNickname(userId) {
  const key = `rfbot:nickname:${userId}`;
  return await getRedis().get(key);
}

// Menyimpan nama panggilan anggota Telegram
async function saveNickname(userId, nickname) {
  const key = `rfbot:nickname:${userId}`;
  const cleanNickname = String(nickname || '').trim();

  if (!cleanNickname || cleanNickname.length > 40) {
    throw new Error('Nama panggilan harus 1-40 karakter.');
  }

  await getRedis().set(key, cleanNickname);

  return cleanNickname;
}

// Penyimpanan data umum (string) dengan masa berlaku, dipakai antara lain untuk menyimpan rute terakhir
async function simpanData(key, value, ttlDetik) {
  await getRedis().set(key, value, { ex: ttlDetik });
}

async function ambilData(key) {
  return await getRedis().get(key);
}

// Telegram mengirim ulang update yang tidak dijawab tepat waktu. Tandai update_id yang sedang/sudah diproses (10 menit)
// supaya kirim ulang itu diabaikan. true = update ini sudah pernah diterima. Tanpa Redis: selalu false.
async function sudahDiproses(updateId) {
  if (!redis || updateId == null) return false;
  const r = await redis.set(`rfbot:upd:${updateId}`, 1, { nx: true, ex: 600 });
  return r === null;
}

module.exports = {
  sudahDiproses,
  sanitizeHistory,
  simpanData,
  ambilData,
  getHistory,
  saveHistory,
  clearHistory,
  getNickname,
  saveNickname,
};
