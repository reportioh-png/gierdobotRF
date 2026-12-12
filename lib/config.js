// Pengaturan rute & kipas. Ubah angka di sini kalau perlu.
module.exports = {
  BEAMWIDTH: 150,         // lebar beam untuk MEMILIH tujuan (derajat): tujuan tiap sektor harus berada di dalam beam ini
  KIPAS_BEAMWIDTH: 65,    // lebar GAMBAR kipas di KML (derajat), terpisah dari BEAMWIDTH
  MAKS_KM: 1.5,           // radius SAMPLE ROUTE (km) bila di beam sektor tidak ada tetangga; bisa diganti: /rute SITEID 2
  MAKS_KM_MIN: 0.2,
  MAKS_KM_MAX: 10,

  // Tetangga (dari data/tetangga.csv = batas wilayah yang bersinggungan)
  PAKAI_BATAS_WILAYAH: true,  // false = tidak pakai tetangga, semua sektor memakai sample route
  MAKS_TETANGGA_KM: 3,        // tetangga yang lebih jauh dari ini (jarak lurus) dianggap tidak ada -> sample route
  TETANGGA_BEAM: 90,         // lebar beam (derajat) khusus untuk MEMILIH tetangga: tetangga yang arahnya melenceng lebih dari setengahnya
                              // dari azimuth sektor tidak dipakai, sektor itu memakai sample route ke arah azimuthnya sendiri.
                              // Dibatasi oleh BEAMWIDTH. 150 = perilaku lama (tetangga boleh melenceng sampai 75 derajat)
  TETANGGA_MASUK: 0.5,        // seberapa dalam rute masuk ke wilayah tetangga: 0 = sampai batas wilayah, 1 = sampai titik site tetangga.
                              // 0.5 = berhenti di separuh wilayah tetangga (batas wilayah diperkirakan di tengah-tengah dua site)

  // Kipas: SATU ukuran untuk semua sektor di satu site = ukuran terkecil dari semua sektor
  FAN_RATIO: 0.125,       // ukuran tiap sektor = 1/8 dari jarak lurus site ke ujung rute sektor itu
  MIN_KIPAS_KM: 0.05,     // radius kipas minimal (km)
  KIPAS_SERAGAM_SEMUA_SITE: false, // true = kalau banyak site, SEMUA kipas di KML memakai satu ukuran terkecil

  // Site yang dilewati di tengah jalan
  SITE_LEWAT_M: 50,       // site lain yang jaraknya <= ini dari jalur rute dianggap "dilewati" -> rute berhenti di site itu
  SITE_KOLOKASI_M: 50,    // site lain yang <= ini dari site asal dianggap satu lokasi (diabaikan)
  HENTI_MIN_KM: 0.25,     // site yang dilewati hanya dihitung bila >= jarak ini dari site asal

  // Menggabung ujung rute dua azimuth (rute pergi A -> jalan penghubung -> ujung B -> pulang ke site)
  GABUNG_MAKS_M: 500,     // ujung dua rute digabung bila jarak lewat jalan antar ujung <= ini; lebih jauh = tidak digabung

  // Sample route (tanpa tetangga): titik di arah azimuth, dicari jalan terdekatnya
  PROYEKSI_FRAKSI: [1, 0.85, 0.7],     // jarak titik = fraksi x radius sample (1 = tepat di radius)
  PROYEKSI_OFFSET: [-20, -10, 0, 10, 20], // simpangan sudut (derajat) dari azimuth; tetap di dalam beam
  KANDIDAT_PROYEKSI: 3,   // berapa titik terbaik yang dicek rute jalannya per sektor
  MIN_R_KM: 0.25,         // titik ujung sample minimal sejauh ini dari site
  MAX_SNAP_M: 300,        // titik sample > 300 m dari jalan dianggap tidak ada jalan

  // Penandaan
  MIN_SAMPEL_KM: 0.2,     // panjang rute di dalam beam sektor minimal agar dihitung "dapat sampel"
  RUTE_JAUH_KM: 4,        // rute pergi lebih panjang dari ini ditandai "perlu dicek"
  LOBE_CEK_PCT: 20,       // rute yang dalam beam-nya di bawah persen ini ditandai [CEK]
  URUTKAN_SITE: true,     // banyak site: urutkan site terdekat berikutnya (mulai dari site pertama yang diketik)

  // Rute tambahan per azimuth (permintaan lewat AI / perintah /tambah)
  RUTE_SIMPAN_DETIK: 7 * 24 * 3600, // rute terakhir disimpan sekian detik supaya bisa ditambah rute lagi
  TAMBAH_MAKS_AZIMUTH: 4,           // maksimal azimuth tambahan per permintaan
  TAMBAH_SAMA_DERAJAT: 2,           // azimuth tambahan yang selisihnya <= ini dari yang sudah ada dianggap sama (diganti)

  // Rute keliling (rute tambahan otomatis di /rute): memutari site lewat jalan yang bisa dilalui, di bawah radius site terdekat.
  // Boleh berbentuk bebas mengikuti jalan, boleh terputus, tidak harus kembali ke titik awal.
  RING_AKTIF: process.env.RING_AKTIF !== '0', // RING_AKTIF=0 di Vercel = matikan rute keliling
  RING_TANPA_SITE_KM: 1,  // radius bila tidak ada site terdekat
  RING_SITE_MAKS_KM: 3,   // site terdekat yang lebih jauh dari ini dianggap tidak ada (sama seperti MAKS_TETANGGA_KM)
  RING_LANGKAH: 22.5,     // satu titik jalan tiap sekian derajat mengelilingi site (22,5 = 16 arah)
  RING_FRAKSI: [0.95, 0.8, 0.65], // titik uji tiap arah: fraksi x radius, dicari jalan terdekatnya
  RING_MIN_FRAKSI: 0.5,   // jalan yang dipilih minimal sejauh fraksi ini x radius dari site (supaya memutari, bukan dekat site)
  RING_DETOUR: 2.5,       // dua titik jalan bersebelahan dihubungkan bila jarak lewat jalan <= ini x jarak lurus (cegah memutar jauh)
  RING_LOMPAT: 2,         // boleh melewati sekian titik jalan yang buntu / tidak terhubung
  RING_MAKS_TITIK: 15,    // titik per permintaan rute (batas server publik Valhalla = 20)
  RING_SEGMEN_MIN_KM: 0.1,// potongan rute lebih pendek dari ini dibuang

  // Rute handover antar sektor (rute tambahan otomatis di /rute): rute dari arah sektor 1 -> 2 -> 3 (urut azimuth, lalu kembali ke 1)
  // untuk mencari perpindahan / handover antar sektor.
  // - Titik acuan tiap sektor dicari di beam SEMPIT (HO_BEAM_TAHAP[0] derajat) di sekitar azimuth sektor. Ini hanya patokan mencari
  //   jalan, bukan gambar gcell. Bila di beam sempit tidak ada jalan, beam dilebarkan bertahap (5 -> 10 -> 20 derajat).
  // - Rute TIDAK boleh keluar dari jarak terjauh rute site -> tetangga (ujung rute sektor ke tetangga yang paling jauh).
  HO_AKTIF: process.env.HO_AKTIF !== '0', // HO_AKTIF=0 di Vercel = matikan rute handover
  HO_BEAM_TAHAP: [5, 10, 20], // lebar beam patokan (derajat), dicoba berurutan dari yang tersempit
  HO_PITA: [              // rute handover dibuat per "pita" jarak dari site (fraksi x jarak batas), tiap pita satu putaran antar sektor
    { nama: 'dekat', fraksi: [0.45, 0.35, 0.25], min: 0.2 },        // putaran dekat site
    { nama: 'jauh', fraksi: [0.95, 0.85, 0.75, 0.65, 0.55], min: 0.5 }, // putaran jauh (mendekati jarak batas)
  ],                      // fraksi = jarak titik uji (dicari jalan terdekatnya); min = titik acuan minimal sejauh min x jarak batas
  HO_MIN_KM: 0.1,         // jarak minimal mutlak titik acuan dari site (km)
  HO_TABEL_MAKS: 15,      // maksimal titik acuan dalam satu tabel jalan handover (tabel besar ditolak server publik; 15 = ukuran yang terbukti jalan)
  HO_KAND_MAKS: 5,        // titik acuan kandidat per sektor yang dicek keterhubungan jalannya
  HO_DETOUR: 2.5,         // dua titik acuan sektor bersebelahan dihubungkan bila jarak lewat jalan <= ini x jarak lurus (cegah memutar jauh)
  HO_SEGMEN_MIN_KM: 0.1,  // potongan rute lebih pendek dari ini dibuang
  HO_MAKS_TITIK: 15,      // titik per permintaan rute jalan

  // Perintah /engpar
  ENGPAR_RADIUS_KM: 5,    // site tanpa tetangga: ambil semua site dalam radius ini (km)
  ENGPAR_MAKS_INPUT: 10,  // maksimal SiteID input dalam satu perintah

  // Batas perintah
  MAKS_SITE: 20,          // maksimal SiteID dalam satu perintah
  WAKTU_MAKS_MS: 90000,    // batas waktu menyusun rute (fungsi Vercel dibatasi 120 dtk)

  // Mesin rute jalan. 'valhalla' (bawaan) bisa masuk jalan kecil; 'osrm' hanya jalan besar (profil mobil).
  MESIN_JALAN: (process.env.MESIN_JALAN || 'valhalla').toLowerCase(),
  MODA_JALAN: (process.env.MODA_JALAN || 'mobil').toLowerCase(),   // 'mobil' atau 'motor' (motor boleh masuk gang yang mobil tidak bisa)
  JALAN_KECIL: process.env.JALAN_KECIL !== '0',                    // true = condong ke jalan lingkungan, hindari jalan arteri
  TABEL_MAKS: 50,         // maksimal titik per permintaan tabel/locate Valhalla (batas server publik)
  JEDA_MS: Number(process.env.JEDA_MS) || 1100, // jeda antar permintaan Valhalla; server publik membatasi 1 permintaan/detik. Server sendiri: isi 50.
  VALHALLA: process.env.VALHALLA_URL || 'https://valhalla1.openstreetmap.de',
  OSRM: process.env.OSRM_URL || 'https://router.project-osrm.org',
  // Tampilan KML: hanya rute, gcell, dan label site (tanpa pin penjelasan)
  KML_GCELL_TETANGGA: process.env.KML_GCELL_TETANGGA !== '0', // gcell + label site tetangga pertama ikut digambar
  KML_TETANGGA_MAKS: Number(process.env.KML_TETANGGA_MAKS) || 12, // maksimal tetangga digambar per site
  KML_TETANGGA_CADANGAN_KM: Number(process.env.KML_TETANGGA_CADANGAN_KM) || 3, // site tanpa data tetangga: pakai site dalam radius ini (km)
  KML_GARIS_BATAS: process.env.KML_GARIS_BATAS === '1',        // 1 = tampilkan lingkaran batas radius (keliling & handover)
  PALET: ['#e41a1c', '#377eb8', '#4daf4a', '#984ea3', '#ff7f00', '#a65628'], // warna GARIS RUTE per sektor
  WARNA_RUTE: '#ff0000', // satu warna untuk SEMUA garis rute (sektor, keliling, handover). Kosongkan ('') untuk kembali ke warna per sektor (PALET)
  // Perapian garis rute di KML (lib/rapikan.js)
  RAPI_AKTIF: process.env.RAPI_AKTIF !== '0',      // RAPI_AKTIF=0 di Vercel = matikan perapian
  RAPI_SPUR_M: 100,         // gang buntu (masuk lalu putar balik) yang lebih pendek dari ini dibuang (meter)
  RAPI_TOL_M: 12,           // jalur pergi dan kembali dianggap jalan yang sama bila selisihnya <= ini (meter)
  RAPI_BELOK_DERAJAT: 55,   // belokan minimal yang dianggap masuk gang (derajat)
  RAPI_BUANG_TERPISAH: true,// buang bagian keliling / handover yang terpisah sendiri dari rute sektor
  RAPI_SAMBUNG_M: 25,       // dianggap tersambung bila jaraknya <= ini (meter)
  RAPI_SEGMEN_MIN_M: 100,   // bagian rute yang lebih pendek dari ini (setelah dirapikan) dibuang
  PALET_KIPAS: ['#ff8a8a', '#8abaff', '#8ee08e', '#d4a6ff', '#ffc266', '#d9a577'], // warna GCELL (kipas) per sektor; isi sama dengan PALET bila ingin seragam
};
