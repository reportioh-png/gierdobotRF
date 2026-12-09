
const fs = require('fs');
const path = require('path');

const features = {};

fs.readdirSync(__dirname)
  .filter((f) => f.endsWith('.js') && f !== 'index.js' && !f.startsWith('_'))
  .sort()
  .forEach((file) => {
    try {
      const mod = require(path.join(__dirname, file));
      if (mod && mod.command) {
        features[String(mod.command).toLowerCase()] = mod;
      }
    } catch (err) {
      console.error(`Gagal memuat ${file}:`, err.message);
    }
  });

function listCommands() {
  return Object.values(features).map((f) => ({
    command: f.command,
    description: f.description || '',
  }));
}

function parseCommand(text) {
  const m = /^\/([A-Za-z0-9_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/.exec(String(text).trim());

  if (!m) return null;

  return {
    command: m[1].toLowerCase(),
    target: m[2] ? m[2].toLowerCase() : '',
    args: (m[3] || '').trim().split(/\s+/).filter(Boolean),
  };
}

async function handleUpdate(bot, update, opts = {}) {
  const msg = update && update.message;

  if (!msg || typeof msg.text !== 'string' || !msg.from) return;
  if (msg.from.is_bot) return;

  const text = msg.text.trim();
  if (!text) return;

  const parsed = parseCommand(text);
  const chatId = msg.chat.id;
  const chatType = msg.chat.type;

  const allowedIds = (opts.allowedIds || []).map(String);
  const allowedGroupIds = (opts.allowedGroupIds || []).map(String);

  const botUsername = String(opts.botUsername || '')
    .replace(/^@/, '')
    .toLowerCase();

  // Hanya izinkan chat pribadi dan grup.
  if (!['private', 'group', 'supergroup'].includes(chatType)) return;

  // Pemeriksaan hak akses berdasarkan jenis chat.
  if (chatType === 'private') {
    // Chat pribadi hanya untuk pemilik bot.
    if (!allowedIds.includes(String(msg.from.id))) return;
  } else {
    // Grup hanya untuk grup yang telah diizinkan.
    if (!allowedGroupIds.includes(String(chatId))) return;
  }

  // Abaikan perintah yang ditujukan ke bot lain.
  if (parsed && parsed.target && botUsername &&
      parsed.target !== botUsername) return;

  const feature = parsed ? features[parsed.command] : null;

  // Percakapan biasa tanpa slash.
  if (!parsed) {
    if (text.startsWith('/')) return;

    // Di grup wajib mention bot atau membalas pesan bot.
    if (chatType !== 'private') {
      const mentionedBot = botUsername &&
        text.toLowerCase().includes(`@${botUsername}`);

      const repliedToBot = botUsername &&
        String(msg.reply_to_message?.from?.username || '').toLowerCase() === botUsername;

      if (!mentionedBot && !repliedToBot) return;
    }

    const rfFeature = features.rfai;

    if (!rfFeature || typeof rfFeature.askRF !== 'function') {
      await bot.sendMessage(chatId, 'Fitur RF AI belum tersedia.');
      return;
    }

    const question = botUsername
      ? text.replace(new RegExp(`@${botUsername}`, 'ig'), '').trim()
      : text;

    try {
      await rfFeature.askRF(bot, msg, question || text, { features });
    } catch (err) {
      console.error('[RF CHAT]', err && err.message);
      await bot.sendMessage(chatId, 'Terjadi kesalahan saat memproses percakapan.');
    }

    return;
  }

  // Perintah slash hanya berlaku pada chat yang sudah lolos akses.
  if (!feature) {
    await bot.sendMessage(
      chatId,
      `Perintah /${parsed.command} tidak dikenal. Ketik /help untuk daftar perintah.`
    );
    return;
  }

  try {
    await feature.execute(bot, msg, parsed.args, {
      features,
      listCommands,
    });
  } catch (err) {
    console.error(`[/${parsed.command}]`, err && err.message);

    try {
      await bot.sendMessage(chatId, 'Terjadi kesalahan saat memproses perintah.');
    } catch (_) {}
  }
}

module.exports = {
  handleUpdate,
  parseCommand,
  listCommands,
  features,
};
