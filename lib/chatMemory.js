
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

module.exports = {
  getHistory,
  saveHistory,
  clearHistory,
};
