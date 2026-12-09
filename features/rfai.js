
const { GoogleGenAI, Type } = require('@google/genai');
const {
  getHistory,
  saveHistory,
  getNickname,
} = require('../lib/chatMemory');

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
1. Kamu dapat menjalankan dua fitur: run_engpar dan run_rute.
2. Gunakan run_engpar jika pengguna meminta mengambil atau membuat analisis Engpar.
3. Gunakan run_rute jika pengguna meminta membuat rute drive test.
4. Jangan hanya menjelaskan perintah jika pengguna jelas meminta fitur dijalankan.
5. Jangan menjalankan fitur jika pengguna hanya bertanya atau meminta penjelasan.
6. Jangan pernah mengarang SiteID.
7. Jika SiteID belum jelas, tanyakan terlebih dahulu.
8. Jangan mengarang radius atau moda kendaraan.
9. Jika radius atau moda tidak disebutkan, gunakan pengaturan default fitur.
10. Jangan mengklaim file sudah dibuat sebelum fungsi selesai dijalankan.
11. Jangan menjalankan fitur selain dua fungsi yang disediakan.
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

  throw new Error('Fungsi tidak diizinkan.');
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

    await bot.sendMessage(
      chatId,
      'Maaf, terjadi kesalahan saat menghubungi Gemini atau menjalankan fitur. Silakan coba lagi.'
    );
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
