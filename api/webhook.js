
// Pintu masuk dari Telegram. Telegram mengirim setiap pesan ke sini (POST).
// Menghilangkan DeprecationWarning content-type (file sudah dikirim dengan contentType eksplisit)
process.env.NTBA_FIX_350 = process.env.NTBA_FIX_350 || '1';
const TelegramBot = require('node-telegram-bot-api');
const { handleUpdate } = require('../features');
const { sudahDiproses } = require('../lib/chatMemory');

// waitUntil: jawab Telegram segera, pekerjaan lanjut di latar belakang (Vercel). Tanpa paket ini: jawab setelah selesai seperti dulu.
let waitUntil = null;
try { ({ waitUntil } = require('@vercel/functions')); } catch (e) { waitUntil = null; }
const terlihat = new Set(); // cadangan di memori bila Redis tidak tersedia

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const SECRET = process.env.WEBHOOK_SECRET || '';

const ALLOWED_IDS = (process.env.ALLOWED_IDS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const ALLOWED_GROUP_IDS = (process.env.ALLOWED_GROUP_IDS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const BOT_USERNAME = (process.env.BOT_USERNAME || '')
  .replace(/^@/, '')
  .toLowerCase();

const bot = TOKEN ? new TelegramBot(TOKEN, { polling: false }) : null;

module.exports = async (req, res) => {
  if (req.method === 'GET') {
    res.status(200).send('RF Assistant webhook aktif.');
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).send('Method Not Allowed');
    return;
  }

  if (!bot || !SECRET) {
    res.status(500).send(
      'TELEGRAM_BOT_TOKEN atau WEBHOOK_SECRET belum diisi di Vercel.'
    );
    return;
  }

  if (req.headers['x-telegram-bot-api-secret-token'] !== SECRET) {
    res.status(401).send('Unauthorized');
    return;
  }

  // Abaikan update yang sama (Telegram mengirim ulang kalau jawaban terlambat)
  const uid = req.body && req.body.update_id;
  if (uid != null) {
    if (terlihat.has(uid)) { res.status(200).send('OK'); return; }
    terlihat.add(uid);
    if (terlihat.size > 300) terlihat.delete(terlihat.values().next().value);
    try {
      if (await sudahDiproses(uid)) { res.status(200).send('OK'); return; }
    } catch (err) {
      console.error('[webhook] cek duplikat gagal:', err && err.message);
    }
  }

  const kerja = (async () => {
    try {
      await handleUpdate(bot, req.body, {
        allowedIds: ALLOWED_IDS,
        allowedGroupIds: ALLOWED_GROUP_IDS,
        botUsername: BOT_USERNAME,
      });
    } catch (err) {
      console.error('[webhook]', err && err.message);
    }
  })();

  if (waitUntil) {
    waitUntil(kerja);
    res.status(200).send('OK'); // jawab cepat; proses lanjut di latar belakang
    return;
  }
  await kerja;
  res.status(200).send('OK');
};
