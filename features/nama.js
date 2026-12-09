
const {
  getHistory,
  saveHistory,
  getNickname,
} = require('../lib/chatMemory');

module.exports = {
  command: 'nama',
  description: 'Mengatur atau melihat nama panggilan anggota',

  execute: async (bot, msg, args) => {
    const chatId = msg.chat.id;
    const userId = String(msg.from.id);
    const nickname = args.join(' ').trim();

    try {
      // Jika tidak ada argumen, tampilkan nama panggilan saat ini
      if (!nickname) {
        const currentNickname = await getNickname(userId);

        if (currentNickname) {
          await bot.sendMessage(
            chatId,
            `Nama panggilan Anda saat ini: ${currentNickname}`
          );
        } else {
          await bot.sendMessage(
            chatId,
            'Anda belum memiliki nama panggilan. Gunakan /nama NamaAnda untuk mengaturnya.'
          );
        }

        return;
      }

      // Validasi panjang nama panggilan
      if (nickname.length > 40) {
        await bot.sendMessage(
          chatId,
          'Nama panggilan maksimal 40 karakter.'
        );
        return;
      }

      await saveNickname(userId, nickname);

      await bot.sendMessage(
        chatId,
        `Baik! Mulai sekarang saya akan memanggil Anda ${nickname}.`
      );

    } catch (error) {
      console.error('[NAMA]', error.message);

      await bot.sendMessage(
        chatId,
        'Maaf, nama panggilan gagal disimpan. Silakan coba lagi.'
      );
    }
  },
};
