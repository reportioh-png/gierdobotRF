
// Pintu masuk dari Telegram. Telegram mengirim setiap pesan ke sini (POST).
// Menghilangkan DeprecationWarning content-type (file sudah dikirim dengan contentType eksplisit)
process.env.NTBA_FIX_350 = process.env.NTBA_FIX_350 || '1';
const TelegramBot = require('node-telegram-bot-api');
const { handleUpdate } = require('../features');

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

  try {
    await handleUpdate(bot, req.body, {
      allowedIds: ALLOWED_IDS,
      allowedGroupIds: ALLOWED_GROUP_IDS,
      botUsername: BOT_USERNAME,
    });
  } catch (err) {
    console.error('[webhook]', err && err.message);
  }

  res.status(200).send('OK');
};
