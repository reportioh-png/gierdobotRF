
const { GoogleGenAI, Type } = require('@google/genai');
const {
  getHistory,
  saveHistory,
  clearHistory,
  getNickname,
} = require('../lib/chatMemory');
const { ringkasTerakhir } = require('../lib/ruteState');

const SYSTEM_INSTRUCTION = `
Kamu adalah RF Specialist Assistant yang ahli dalam jaringan telekomunikasi seluler.

Keahlian:
- LTE dan 5G NR, RAN, RF Optimization dan Troubleshooting.
- Drive Test menggunakan GENEX Probe.
- RSRP, RSRQ, SINR, RSSI, CQI, MCS, PCI.
- Handover, Coverage, Capacity dan Interference.
- Antenna, AAU, BBU dan parameter radio.

Aturan menjawab:
1. Gunakan bahasa Indonesia yang jelas dan profesional.
2. Berikan analisis berdasarkan prinsip teknis RF.
3. Jelaskan istilah teknis agar mudah dipahami.
4. Bedakan fakta, asumsi dan hipotesis.
5. Jangan mengarang data atau nilai KPI.
6. Jika informasi belum cukup, tanyakan data tambahan.
7. Pertahankan konteks percakapan sebelumnya.
8. Fokus pada bidang RF telekomunikasi.

ATURAN EKSEKUSI FITUR:
1. Kamu dapat menjalankan empat fitur: run_engpar, run_rute, tambah_rute, dan run_report_template.
2. Gunakan run_engpar jika pengguna meminta mengambil atau membuat analisis Engpar.
3. Gunakan run_rute jika pengguna meminta membuat rute drive test. Setiap rute otomatis juga memuat rute keliling dan rute handover antar sektor (Az1 → Az2 → Az3, beam patokan 5°, tidak keluar dari jarak terjauh rute ke tetangga), jadi tidak perlu diminta terpisah.
4. Jangan hanya menjelaskan perintah jika pengguna jelas meminta fitur dijalankan.
5. Jangan menjalankan fitur jika pengguna hanya bertanya atau meminta penjelasan.
6. Jangan pernah mengarang SiteID.
7. Jika SiteID belum jelas, tanyakan terlebih dahulu.
8. Jangan mengarang radius atau moda kendaraan.
9. Jika radius atau moda tidak disebutkan, gunakan pengaturan default fitur.
10. Jangan mengklaim file sudah dibuat sebelum fungsi selesai dijalankan.
11. Jangan menjalankan fitur selain empat fungsi yang disediakan.
12. Gunakan tambah_rute jika pengguna meminta menambahkan rute ke arah azimuth tertentu pada rute yang sudah dibuat, misalnya "rutenya kurang di arah 50 derajat, tambahkan" atau "tambah rute azimuth 120 dan 300 untuk site tadi". Fungsi ini memasang rute tambahan ke rute terakhir lalu mengirim ulang KML lengkapnya.
13. Untuk tambah_rute, azimuth adalah sudut kompas dalam derajat (0 = utara, 90 = timur, 180 = selatan, 270 = barat). Isi azimuths hanya dengan angka yang disebut pengguna. Arah mata angin boleh dikonversi: utara 0, timur laut 45, timur 90, tenggara 135, selatan 180, barat daya 225, barat 270, barat laut 315. Jika arah tidak jelas, tanyakan dulu. Jangan menebak azimuth.
14. Untuk tambah_rute, isi site_id hanya jika pengguna menyebutnya. Jika tidak disebut dan "RUTE TERAKHIR PENGGUNA" memuat tepat satu site, kosongkan site_id (fitur memakai site itu). Jika memuat beberapa site dan pengguna tidak menyebut site mana, tanyakan site mana. Jika belum ada rute terakhir dan tidak ada SiteID, tanyakan SiteID.
15. Jika pengguna menyebut jarak atau panjang rute tambahan, isi radius_km. Jika tidak disebut, kosongkan. Moda motor atau mobil hanya diisi jika disebut.
16. Setelah tambah_rute berhasil, KML sudah dikirim otomatis. Cukup konfirmasi singkat, jangan menyalin ulang ringkasan rute.
17. Gunakan run_report_template jika pengguna meminta membuat report N700, N2600, atau L700 untuk DUID tertentu (misalnya "buatkan report N700 DUID ..."). Isi jenis sesuai yang disebut pengguna: N700, N2600, atau L700. Jika jenisnya tidak disebut atau tidak jelas, tanyakan dulu, jangan menebak. Satu pemanggilan hanya untuk satu jenis; jika pengguna meminta beberapa jenis, panggil fungsi satu kali per jenis. Isi duids persis seperti yang ditulis pengguna (maksimal 10); jangan pernah mengarang atau menebak DUID, dan jika DUID belum jelas, tanyakan dulu. Isi tanggal hanya jika pengguna menyebutnya (format MM/DD/YYYY); jika tidak, kosongkan.
18. PENTING: yang dihasilkan run_report_template adalah TEMPLATE report yang sudah terisi data awal, bukan report final. Selalu sebut hasilnya sebagai "template" (jangan menyebutnya report yang sudah selesai) dan ingatkan bahwa template perlu diolah oleh tim RF. File sudah dikirim otomatis: konfirmasi singkat, sebutkan jenisnya, dan sebutkan DUID yang gagal atau peringatan bila ada.
`;

const FUNCTION_DECLARATIONS = [
  {
    name: 'run_engpar',
    description: 'Menjalankan analisis Engpar untuk satu atau beberapa SiteID dan mengirimkan file Excel hasilnya ke Telegram.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        site_ids: {
          type: Type.ARRAY,
          description: 'Daftar SiteID yang akan dianalisis.',
          items: { type: Type.STRING },
        },
      },
      required: ['site_ids'],
    },
  },
  {
    name: 'run_rute',
    description: 'Membuat rute drive test untuk satu atau beberapa SiteID dan mengirimkan file KML ke Telegram.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        site_ids: {
          type: Type.ARRAY,
          description: 'Daftar SiteID yang akan dibuatkan rutenya.',
          items: { type: Type.STRING },
        },
        radius_km: {
          type: Type.NUMBER,
          description: 'Radius sample route dalam kilometer. Opsional. Jika tidak disebutkan, gunakan default fitur.',
        },
        mode: {
          type: Type.STRING,
          description: 'Moda kendaraan: motor atau mobil. Opsional.',
          enum: ['motor', 'mobil'],
        },
      },
      required: ['site_ids'],
    },
  },
  {
    name: 'tambah_rute',
    description: 'Menambahkan rute drive test ke arah azimuth tertentu pada rute terakhir pengguna (mis. arah yang belum tercakup), lalu mengirim ulang KML lengkap berisi rute lama dan rute tambahan.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        azimuths: {
          type: Type.ARRAY,
          description: 'Daftar azimuth dalam derajat (0-360, 0 = utara) yang disebut pengguna. Maksimal 4.',
          items: { type: Type.NUMBER },
        },
        site_id: {
          type: Type.STRING,
          description: 'SiteID tempat rute ditambahkan. Opsional: kosongkan jika pengguna tidak menyebut dan rute terakhir hanya berisi satu site.',
        },
        radius_km: {
          type: Type.NUMBER,
          description: 'Jarak/radius sample route ke arah itu dalam kilometer. Opsional. Jika tidak disebutkan, memakai radius rute terakhir.',
        },
        mode: {
          type: Type.STRING,
          description: 'Moda kendaraan: motor atau mobil. Opsional.',
          enum: ['motor', 'mobil'],
        },
      },
      required: ['azimuths'],
    },
  },
  {
    name: 'run_report_template',
    description: 'Membuat TEMPLATE report (N700, N2600, atau L700) berformat .xlsm yang sudah terisi data awal, belum report final dan perlu diolah tim RF, untuk satu atau beberapa DUID, lalu mengirim file Excel-nya ke Telegram.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        jenis: {
          type: Type.STRING,
          description: 'Jenis template report yang diminta pengguna.',
          enum: ['N700', 'N2600', 'L700'],
        },
        duids: {
          type: Type.ARRAY,
          description: 'Daftar DUID persis seperti yang disebut pengguna. Maksimal 10.',
          items: { type: Type.STRING },
        },
        tanggal: {
          type: Type.STRING,
          description: 'Tanggal pembuatan format MM/DD/YYYY. Opsional. Kosongkan jika pengguna tidak menyebutnya (dipakai tanggal hari ini).',
        },
      },
      required: ['duids'],
    },
  },
];

async function generateWithRetry(ai, contents, config) {
  const delays = [2000, 4000, 8000];

  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents,
        config,
      });
    } catch (error) {
      const status = error.status || error.error?.code;

      if (status !== 503 || attempt === delays.length) {
        throw error;
      }

      console.log(`[RFAI] Gemini 503. Percobaan ulang ${attempt + 1}/3`);
      await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    }
  }
}

function splitMessage(text, maxLength = 3800) {
  const chunks = [];

  while (text.length > maxLength) {
    let splitAt = text.lastIndexOf('\n', maxLength);

    if (splitAt < maxLength * 0.5) {
      splitAt = text.lastIndexOf(' ', maxLength);
    }

    if (splitAt < maxLength * 0.5) {
      splitAt = maxLength;
    }

    chunks.push(text.slice(0, splitAt).trim());
    text = text.slice(splitAt).trim();
  }

  if (text.length > 0) chunks.push(text);
  return chunks;
}

function validateSiteIds(value, max) {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) {
    throw new Error(`Jumlah SiteID harus antara 1 sampai ${max}.`);
  }

  const siteIds = value.map(id => String(id).trim().toUpperCase());

  if (siteIds.some(id => !/^[A-Z0-9_.-]+$/.test(id))) {
    throw new Error('Format SiteID tidak valid.');
  }

  return [...new Set(siteIds)];
}

async function executeFunctionCall(bot, msg, call, features) {
  const args = call.args || {};

  if (call.name === 'run_engpar') {
    const siteIds = validateSiteIds(args.site_ids, 10);

    if (!features.engpar || typeof features.engpar.execute !== 'function') {
      throw new Error('Fitur Engpar tidak tersedia.');
    }

    console.log('[RFAI] Menjalankan Engpar:', siteIds);

    await features.engpar.execute(bot, msg, siteIds, { features });

    return {
      success: true,
      message: 'Proses Engpar selesai dijalankan. Hasil dikirim melalui Telegram.',
    };
  }

  if (call.name === 'run_rute') {
    const siteIds = validateSiteIds(args.site_ids, 20);

    const routeArgs = [...siteIds];

    if (args.radius_km !== undefined) {
      const radius = Number(args.radius_km);

      if (!Number.isFinite(radius) || radius < 0.2 || radius > 10) {
        throw new Error('Radius rute harus antara 0,2 sampai 10 km.');
      }

      routeArgs.push(String(radius));
    }

    if (args.mode !== undefined) {
      const mode = String(args.mode).toLowerCase();

      if (!['motor', 'mobil'].includes(mode)) {
        throw new Error('Moda harus motor atau mobil.');
      }

      routeArgs.push(mode);
    }

    if (!features.rute || typeof features.rute.execute !== 'function') {
      throw new Error('Fitur Rute tidak tersedia.');
    }

    console.log('[RFAI] Menjalankan Rute:', routeArgs);

    await features.rute.execute(bot, msg, routeArgs, { features });

    return {
      success: true,
      message: 'Proses pembuatan rute selesai dijalankan. Hasil KML dikirim melalui Telegram.',
    };
  }

  if (call.name === 'tambah_rute') {
    if (!features.tambah || typeof features.tambah.jalankan !== 'function') {
      throw new Error('Fitur tambah rute tidak tersedia.');
    }

    const azimuths = Array.isArray(args.azimuths) ? args.azimuths : [];
    const siteId = args.site_id ? String(args.site_id).trim().toUpperCase() : undefined;

    if (siteId && !/^[A-Z0-9_.-]+$/.test(siteId)) {
      throw new Error('Format SiteID tidak valid.');
    }

    console.log('[RFAI] Menambah rute:', siteId || '(rute terakhir)', azimuths);

    const hasil = await features.tambah.jalankan(bot, msg, {
      siteId,
      azimuths,
      radiusKm: args.radius_km,
      moda: args.mode,
    });

    return { success: hasil.ok, message: hasil.pesan };
  }

  if (call.name === 'run_report_template') {
    const reportTemplate = require('../lib/reportTemplate');

    const jenis = String(args.jenis || '').trim().toUpperCase();
    const duids = Array.isArray(args.duids) ? args.duids : [];
    const tanggal = args.tanggal ? String(args.tanggal).trim() : undefined;

    console.log('[RFAI] Membuat template report:', jenis, duids);

    const hasil = await reportTemplate.jalankan(bot, msg, { jenis, duids, tanggal });

    return { success: hasil.ok, message: hasil.pesan };
  }

  throw new Error('Fungsi tidak diizinkan.');
}

// ===== PESAN ERROR KUSTOM (ubah teks di sini sesuai selera) =====
const PESAN_ERROR = {
  sibuk:   'Server AI sedang sibuk. Coba kirim ulang pesanmu dalam beberapa detik ya.',
  limit:   'Kuota AI sedang penuh. Tunggu sebentar lalu coba lagi.',
  riwayat: 'Percakapan sebelumnya sempat bermasalah dan sudah saya reset. Silakan kirim ulang pesanmu.',
  fitur:   'Fitur yang diminta gagal dijalankan. Periksa SiteID/parameternya lalu coba lagi.',
  umum:    'Maaf, terjadi kendala. Silakan coba lagi.',
};

function pilihPesanError(error) {
  const status = error?.status || error?.error?.code;
  const teks = String(error?.message || '');

  if (status === 503) return PESAN_ERROR.sibuk;
  if (status === 429) return PESAN_ERROR.limit;
  if (status === 400 && /function (response|call) turn/i.test(teks)) return PESAN_ERROR.riwayat;
  if (/Batas pemanggilan fungsi/i.test(teks)) return PESAN_ERROR.fitur;
  return PESAN_ERROR.umum;
}

async function askRF(bot, msg, question, context = {}) {
  const chatId = msg.chat.id;
  const userId = String(msg.from.id);
  const apiKey = process.env.GEMINI_API_KEY;
  const features = context.features || {};

const firstName = String(msg.from.first_name || '').trim();
const lastName = String(msg.from.last_name || '').trim();
const username = String(msg.from.username || '').trim();

const displayName =
  [firstName, lastName].filter(Boolean).join(' ') ||
  username ||
  'Anggota Telegram';

const chatType = String(msg.chat.type || 'unknown');

  if (!apiKey) {
    await bot.sendMessage(chatId, 'GEMINI_API_KEY belum tersedia di Vercel.');
    return;
  }

  if (!question || !question.trim()) {
    await bot.sendMessage(chatId, 'Silakan tulis pertanyaan RF yang ingin disampaikan.');
    return;
  }

  await bot.sendChatAction(chatId, 'typing');

  try {
    const ai = new GoogleGenAI({ apiKey });
    const history = await getHistory(chatId, userId);
	const nickname = await getNickname(userId);
    const ruteTerakhir = await ringkasTerakhir(chatId, userId);

    const contents = [
      ...history,
      {
        role: 'user',
        parts: [{ text: question }],
      },
    ];

    const config = {
      systemInstruction: `${SYSTEM_INSTRUCTION}

IDENTITAS ANGGOTA YANG SEDANG BERBICARA:
- Nama Telegram: ${displayName}
- Nama panggilan pilihan anggota: ${nickname || 'Belum ditentukan'}
- Username: ${username ? '@' + username : 'Tidak tersedia'}
- Jenis chat: ${chatType}

RUTE TERAKHIR PENGGUNA (untuk fungsi tambah_rute): ${ruteTerakhir || 'Belum ada rute terakhir'}

Jika nama panggilan pilihan anggota tersedia, gunakan nama panggilan itu untuk menyapa anggota tersebut. Jika belum tersedia, gunakan nama Telegram. Jangan menganggap percakapan anggota lain sebagai percakapan pengguna ini. Jangan mengungkap identitas anggota lain.`,

	  tools: [{ functionDeclarations: FUNCTION_DECLARATIONS }],
      toolConfig: {
        functionCallingConfig: {
          mode: 'AUTO',
        },
      },
    };

    let response = await generateWithRetry(ai, contents, config);
    let finalAnswer = '';
    let callCount = 0;

    while (response.functionCalls && response.functionCalls.length > 0) {
      callCount++;

      if (callCount > 3) {
        throw new Error('Batas pemanggilan fungsi AI terlampaui.');
      }

      const functionResponses = [];

      for (const call of response.functionCalls) {
        try {
          const result = await executeFunctionCall(bot, msg, call, features);

          functionResponses.push({
            functionResponse: {
              name: call.name,
              id: call.id,
              response: result,
            },
          });
        } catch (error) {
          console.error('[RFAI FUNCTION]', error.message);

          functionResponses.push({
            functionResponse: {
              name: call.name,
              id: call.id,
              response: {
                success: false,
                message: error.message || 'Fungsi gagal dijalankan.',
              },
            },
          });
        }
      }

      const modelContent = response.candidates?.[0]?.content;

      if (!modelContent) {
        throw new Error('Respons Function Calling Gemini tidak lengkap.');
      }

      contents.push(modelContent);
      contents.push({
        role: 'user',
        parts: functionResponses,
      });

      response = await generateWithRetry(ai, contents, config);
    }

    finalAnswer = response.text || 'Gemini belum memberikan jawaban.';

    const updatedHistory = [
      ...contents,
      {
        role: 'model',
        parts: [{ text: finalAnswer }],
      },
    ];

    await saveHistory(chatId, userId, updatedHistory);

    for (const message of splitMessage(finalAnswer)) {
      await bot.sendMessage(chatId, message);
    }

  } catch (error) {
    console.error('[RFAI] Terjadi kesalahan:', error.message || 'Unknown error');

    // Jika riwayat bermasalah, hapus supaya pesan berikutnya bersih
    const status = error?.status || error?.error?.code;
    if (status === 400 && /function (response|call) turn/i.test(String(error?.message || ''))) {
      try { await clearHistory(chatId, userId); } catch (_) {}
    }

    await bot.sendMessage(chatId, pilihPesanError(error));
  }
}

module.exports = {
  command: 'rfai',
  description: 'Tanya jawab AI spesialis RF LTE/5G',

  execute: async (bot, msg, args, context) => {
    const question = args.join(' ').trim();

    if (!question) {
      await bot.sendMessage(
        msg.chat.id,
        'Silakan tulis pertanyaan setelah /rfai.\n\nContoh:\n/rfai Apa penyebab RSRP bagus tetapi SINR buruk?'
      );
      return;
    }

    await askRF(bot, msg, question, context);
  },

  askRF,
};
