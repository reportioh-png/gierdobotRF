module.exports = {
  command: 'ping',
  description: 'Uji koneksi bot dan server',

  execute: async (bot, msg) => {
    const t0 = Date.now();
    const kirim = await bot.sendMessage(msg.chat.id, 'Pong...');
    const ms = Date.now() - t0;
    await bot.editMessageText(`Pong! Server aktif (${ms} ms ke Telegram)`, {
      chat_id: msg.chat.id,
      message_id: kirim.message_id,
    });
  },
};
