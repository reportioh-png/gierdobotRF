module.exports = {
  command: 'start',
  description: 'Mulai dan lihat daftar perintah',
  publik: true,

  execute: async (bot, msg, args, ctx) => {
    const nama = (msg.from && msg.from.first_name) || 'teman';
    const daftar = ctx
      .listCommands()
      .filter((c) => c.command !== 'start')
      .map((c) => `/${c.command} - ${c.description}`)
      .join('\n');
    await bot.sendMessage(
      msg.chat.id,
      `Halo ${nama}! Saya RF Assistant.\n\nPerintah yang tersedia:\n${daftar}`
    );
  },
};
