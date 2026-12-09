// Menyimpan "rute terakhir" tiap pengguna (per chat + anggota) di Redis supaya rute tambahan bisa dipasang ke rute yang
// sudah dikirim tanpa menghitung ulang semuanya. Data dikompres (gzip + base64) dan berlaku RUTE_SIMPAN_DETIK.
//
// Bentuk data: { hasil: [h, ...], maksKm, moda, waktu }. h = hasil ruteSite() (+ h.ring, + h.tambahan).
// Di dalam h, rute[].sek menunjuk objek sektor yang sama; saat disimpan diganti daftar azimuth lalu dipulihkan saat dibaca.
const zlib = require('zlib');
const C = require('./config');
const { simpanData, ambilData } = require('./chatMemory');

const kunci = (chatId, userId) => `rfbot:rute:${chatId}:${userId}`;
const kunciInfo = (chatId, userId) => `rfbot:ruteinfo:${chatId}:${userId}`; // ringkasan kecil untuk AI

function ringankan(h) {
  const o = { ...h };
  o.rute = (h.rute || []).map((r) => ({ ...r, sek: undefined, sekAz: r.sek.map((x) => x.az) }));
  if (h.tambahan) o.tambahan = h.tambahan.map((ex) => ({ ...ex, h: ringankan(ex.h) }));
  return o;
}

function pulihkan(o) {
  const h = { ...o };
  h.rute = (o.rute || []).map((r) => {
    const { sekAz, ...sisa } = r;
    return { ...sisa, sek: sekAz.map((az) => h.sektor.find((x) => x.az === az)).filter(Boolean) };
  });
  if (o.tambahan) h.tambahan = o.tambahan.map((ex) => ({ ...ex, h: pulihkan(ex.h) }));
  return h;
}

const bulat = (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1e6) / 1e6 : v);

function kemas(data) {
  const json = JSON.stringify({ ...data, hasil: data.hasil.map(ringankan) }, bulat);
  return zlib.gzipSync(json, { level: 9 }).toString('base64');
}

function bongkar(teks) {
  const o = JSON.parse(zlib.gunzipSync(Buffer.from(teks, 'base64')).toString('utf8'));
  return { ...o, hasil: o.hasil.map(pulihkan) };
}

// Simpan rute terakhir. Gagal menyimpan tidak boleh menggagalkan perintah: kembalikan true/false.
async function simpanRute(chatId, userId, { hasil, maksKm, moda }) {
  try {
    if (!hasil || !hasil.length) return false;
    const teks = kemas({ hasil, maksKm, moda: moda || null, waktu: Date.now() });
    if (teks.length > 900000) { console.error('[RUTE STATE] terlalu besar, tidak disimpan:', teks.length); return false; }
    await simpanData(kunci(chatId, userId), teks, C.RUTE_SIMPAN_DETIK);
    await simpanData(kunciInfo(chatId, userId), ringkasState({ hasil }), C.RUTE_SIMPAN_DETIK);
    return true;
  } catch (e) {
    console.error('[RUTE STATE] gagal menyimpan:', e && e.message);
    return false;
  }
}

// Baca rute terakhir. null bila belum ada / sudah kedaluwarsa / Redis belum dikonfigurasi.
async function ambilRute(chatId, userId) {
  try {
    const teks = await ambilData(kunci(chatId, userId));
    if (!teks || typeof teks !== 'string') return null;
    return bongkar(teks);
  } catch (e) {
    console.error('[RUTE STATE] gagal membaca:', e && e.message);
    return null;
  }
}

// Ringkasan satu baris untuk diberitahukan ke AI: site apa saja di rute terakhir dan tambahan apa yang sudah terpasang.
function ringkasState(st) {
  if (!st || !st.hasil || !st.hasil.length) return null;
  return st.hasil.map((h) => {
    const t = (h.tambahan || []).map((x) => `Az${x.az}`).join(', ');
    return `${h.site.id} (azimuth sektor: ${h.sektor.map((x) => x.az).join(', ')}${t ? `; tambahan terpasang: ${t}` : ''})`;
  }).join('; ');
}

// Ringkasan rute terakhir (teks pendek) tanpa membongkar seluruh data; null bila belum ada.
async function ringkasTerakhir(chatId, userId) {
  try {
    const t = await ambilData(kunciInfo(chatId, userId));
    return typeof t === 'string' && t ? t : null;
  } catch (e) {
    return null;
  }
}

module.exports = { simpanRute, ambilRute, ringkasTerakhir, ringkasState, kemas, bongkar };
