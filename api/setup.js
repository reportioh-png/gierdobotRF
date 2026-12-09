// Dibuka SEKALI (lewat browser) untuk mendaftarkan webhook ke Telegram:
//   https://NAMA-PROYEK.vercel.app/api/setup?key=ISI_SETUP_KEY
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const SECRET = process.env.WEBHOOK_SECRET;
const SETUP_KEY = process.env.SETUP_KEY;

async function telegram(method, payload) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  return r.json();
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');

  if (!TOKEN || !SECRET || !SETUP_KEY) {
    res.status(500).send(
      'Isi dulu TELEGRAM_BOT_TOKEN, WEBHOOK_SECRET, dan SETUP_KEY di Environment Variables Vercel, lalu redeploy.'
    );
    return;
  }
  const key = new URL(req.url, 'http://localhost').searchParams.get('key');
  if (key !== SETUP_KEY) {
    res.status(403).send('Kunci salah.');
    return;
  }

  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const url = process.env.WEBHOOK_URL || `https://${host}/api/webhook`;

  try {
    const set = await telegram('setWebhook', {
      url,
      secret_token: SECRET,
      allowed_updates: ['message'],
      drop_pending_updates: false,
    });
    const me = await telegram('getMe');
    const info = await telegram('getWebhookInfo');

    const baris = [
      set.ok ? 'Webhook terpasang.' : `Gagal memasang webhook: ${set.description}`,
      '',
      `Bot      : ${me.ok ? '@' + me.result.username : '(token tidak valid)'}`,
      `Alamat   : ${url}`,
      `Antrean  : ${info.ok ? info.result.pending_update_count : '?'} pesan`,
      `Error    : ${info.ok && info.result.last_error_message ? info.result.last_error_message : '-'}`,
      '',
      'Sekarang buka bot di Telegram dan kirim /start',
    ];
    res.status(set.ok ? 200 : 500).send(baris.join('\n'));
  } catch (err) {
    res.status(500).send('Gagal menghubungi Telegram.');
  }
};
