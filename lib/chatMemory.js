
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

// Membuat key unik berdasarkan chat dan anggota Telegram
function makeHistoryKey(chatId, userId) {
  return `rfbot:chat:${chatId}:${userId}`;
}

// Mengambil riwayat percakapan
async function getHistory(chatId, userId) {
  const key = makeHistoryKey(chatId, userId);
  const history = await getRedis().get(key);

  return Array.isArray(history) ? history : [];
}

// Menyimpan maksimal 20 pesan terakhir selama 30 hari
async function saveHistory(chatId, userId, history) {
  const key = makeHistoryKey(chatId, userId);
  const limitedHistory = history.slice(-20);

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

module.exports = {
  simpanData,
  ambilData,
  getHistory,
  saveHistory,
  clearHistory,
  getNickname,
  saveNickname,
};
