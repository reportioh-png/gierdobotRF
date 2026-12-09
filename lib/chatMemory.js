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

// Mengambil riwayat percakapan pengguna
async function getHistory(userId) {
  const key = `rfbot:chat:${userId}`;
  const history = await getRedis().get(key);

  return Array.isArray(history) ? history : [];
}

// Menyimpan maksimal 20 pesan terakhir selama 30 hari
async function saveHistory(userId, history) {
  const key = `rfbot:chat:${userId}`;
  const limitedHistory = history.slice(-20);

  await getRedis().set(key, limitedHistory, {
    ex: 30 * 24 * 60 * 60,
  });

  return limitedHistory;
}

// Menghapus riwayat percakapan
async function clearHistory(userId) {
  const key = `rfbot:chat:${userId}`;
  await getRedis().del(key);
}

module.exports = {
  getHistory,
  saveHistory,
  clearHistory,
};
