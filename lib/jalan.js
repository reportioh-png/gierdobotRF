// Pemilih mesin rute jalan. Bawaan: Valhalla (bisa masuk jalan kecil). Kalau Valhalla gagal dihubungi,
// otomatis jatuh ke OSRM (hanya jalan besar) supaya rute tetap jadi, dan bot memberi tahu lewat jalan.stat().
const C = require('./config');
const osrm = require('./osrm');
const valhalla = require('./valhalla');

const stat = { fallback: 0, galat: null };
const resetStat = () => { stat.fallback = 0; stat.galat = null; };

const utama = C.MESIN_JALAN === 'osrm' ? osrm : valhalla;

// Batas waktu per perintah (disimpan di als bersama moda). Lewat batas: permintaan jalan berikutnya langsung gagal
// dengan 'waktu penyusunan rute habis', sehingga proses berhenti rapi sebelum fungsi Vercel dihentikan paksa.
function cekBatas() {
  const st = valhalla.als.getStore();
  if (st && st.batas && Date.now() > st.batas) throw new Error('waktu penyusunan rute habis');
}

async function coba(nama, ...args) {
  cekBatas();
  try {
    return await utama[nama](...args);
  } catch (e) {
    if (utama === osrm) throw e;
    stat.fallback += 1;
    stat.galat = e && e.message ? e.message : String(e);
    return osrm[nama](...args);
  }
}

module.exports = {
  ruteJalanVia: (...a) => coba('ruteJalanVia', ...a),
  ruteJalan: (...a) => coba('ruteJalan', ...a),
  tabel: (...a) => coba('tabel', ...a),
  snapJalan: (...a) => coba('snapJalan', ...a),
  snapBanyak: (...a) => coba('snapBanyak', ...a),
  sleep: osrm.sleep,
  jeda: () => { cekBatas(); return osrm.sleep(utama === osrm ? 100 : C.JEDA_MS); },
  stat,
  resetStat,
  nama: () => (utama === osrm ? 'OSRM (jalan besar)' : `Valhalla (${valhalla.modaAktif()}, ${C.JALAN_KECIL ? 'jalan kecil' : 'normal'})`),
  // jalankan fn dengan moda 'motor' / 'mobil' khusus untuk perintah ini (undefined = pengaturan bawaan)
  denganModa: (moda, fn, batas) => valhalla.als.run({ moda, batas }, fn),
};
