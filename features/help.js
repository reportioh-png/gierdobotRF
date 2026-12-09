module.exports = {
  command: 'help',
  description: 'Panduan dan daftar perintah',
  publik: true,

  execute: async (bot, msg, args, ctx) => {
    const daftar = ctx
      .listCommands()
      .map((c) => `/${c.command}\n   ${c.description}`)
      .join('\n\n');
    await bot.sendMessage(msg.chat.id, `Daftar perintah:\n\n${daftar}`);
  },
};
