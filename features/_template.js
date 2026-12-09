// Cetakan perintah baru. File berawalan "_" tidak dimuat bot.
// Cara pakai: salin file ini, ganti namanya (mis. rute.js), isi command/description/execute.
module.exports = {
  command: 'contoh', // dipakai sebagai /contoh
  description: 'Keterangan singkat (tampil di /help)',
  // publik: true,   // buka komentar kalau boleh dipakai siapa saja walau ALLOWED_IDS diisi

  execute: async (bot, msg, args, ctx) => {
    // args = kata setelah perintah. "/rute SMG001 3" -> ['SMG001', '3']
    await bot.sendMessage(msg.chat.id, `Argumen: ${args.join(', ') || '(kosong)'}`);
  },
};
