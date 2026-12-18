# RF Assistant Bot – Telegram di Vercel (webhook)

Bot Telegram yang aktif 24 jam tanpa laptop. Telegram mengirim tiap pesan ke alamat
`/api/webhook` di Vercel, kode memprosesnya, lalu membalas.

```
api/webhook.js     pintu masuk dari Telegram (diverifikasi dengan WEBHOOK_SECRET)
api/setup.js       dibuka sekali di browser untuk memasang webhook
features/          satu file = satu perintah (/start, /help, /ping, /rute, /engpar)
features/_template.js   cetakan untuk perintah baru
lib/               hitungan rute, data jalan (Valhalla / OSRM), pembuat KML
data/sites.csv     database site (SiteID, Longitude, Latitude, Azimuth)
data/engpar.csv    data Engpar NR, satu baris per cell (dari NR_All.xlsx)
data/lte/          data Engpar LTE dipecah per kode wilayah SiteID, format .csv.gz (dari LTE_All.xlsx)
data/lte_index.csv indeks Engpar LTE: SiteID, nama file, koordinat
data/g2/           data Engpar 2G dipecah per kode wilayah SiteID, format .csv.gz (dari 2G_All.xlsx)
data/g2_index.csv  indeks Engpar 2G: SiteID, nama file, koordinat
```

## Pemasangan

1. **BotFather**: buat bot (`/newbot`), salin tokennya. Kalau token pernah bocor: `/revoke`.
2. **GitHub**: buat repositori **Private**, unggah semua isi folder ini
   (jangan unggah `node_modules` atau file `.env`).
3. **Vercel**: *Add New → Project* → pilih repositori itu → *Deploy*.
4. **Environment Variables** (Vercel → Settings → Environment Variables):

   | Nama | Isi |
   |---|---|
   | `TELEGRAM_BOT_TOKEN` | token dari BotFather |
   | `WEBHOOK_SECRET` | teks acak 32+ karakter (huruf, angka, `_`, `-`) |
   | `SETUP_KEY` | teks acak lain untuk membuka halaman setup |
   | `ALLOWED_IDS` | (opsional) ID Telegram yang boleh memakai bot, pisah koma |
   | `BOT_USERNAME` | (opsional) username bot tanpa `@` |

   Setelah mengisi atau mengubah variabel, lakukan **Redeploy** (Deployments → ⋯ → Redeploy).
5. Buka di browser (pakai domain utama proyek, bukan link preview yang panjang):

   `https://NAMA-PROYEK.vercel.app/api/setup?key=ISI_SETUP_KEY`

   Harus muncul tulisan **Webhook terpasang**.
6. Di Telegram kirim `/start` dan `/ping`.
7. (Opsional) Batasi pemakai: isi `ALLOWED_IDS` dengan ID Telegram kamu (dan tim), Redeploy. Setelah itu hanya ID
   tersebut yang bisa memakai bot (kecuali `/start`, `/help`). Perintah `/id` sudah dihapus; untuk mengetahui ID,
   isi `ALLOWED_IDS` dengan angka sembarang dulu, kirim perintah apa saja (mis. `/ping`), dan bot akan membalas
   "Akses ditolak. ID Telegram kamu: ...". Atau pakai bot @userinfobot.

## Perintah /rute

`/rute <SiteID> [<SiteID> ...] [radius_km]`, contoh:

- `/rute 13BDG0001`
- `/rute 13BDG0001 13BDG0002 13BDG0003` (banyak site, dipisah spasi atau koma)
- `/rute 13BDG0001 2` (angka di akhir = radius sample route 2 km, bawaan 1,5 km)

Cara kerja per site (prosedur V7), **satu rute per arah azimuth**:

1. **Titik awal = titik site.** Rute dibuat per sektor; tujuan tiap sektor harus di dalam beam sektor itu (150°, `BEAMWIDTH`; hanya untuk memilih tujuan).
2. **Ada tetangga di beam** (`data/tetangga.csv`, batas wilayah yang bersinggungan): rute menuju tetangga terdekat
   di dalam beam, lalu berhenti setelah masuk separuh wilayah tetangga (`TETANGGA_MASUK` = 0,5), tidak perlu sampai
   titik site tetangga. Batas wilayah diperkirakan di tengah-tengah dua site, jadi rute berhenti di sekitar 3/4 jarak
   ke tetangga. Tetangga lebih jauh dari `MAKS_TETANGGA_KM` (3 km) dianggap tidak ada.
3. **Tidak ada tetangga di beam**: sample route sejauh radius 1,5 km dari site (titik di arah azimuth, dicari jalan
   terdekat; dipilih yang rutenya paling banyak di dalam beam).
4. **Rute mengikuti jalan nyata** (OpenStreetMap lewat Valhalla, cadangan OSRM; lihat bagian Jalan kecil). Kalau di tengah jalan melewati site lain yang ada di
   dalam beam sektor itu (minimal 250 m dari site asal), rute berhenti di site tersebut.
5. **Kembali ke titik site** setelah tiap azimuth. Kalau ujung rute dua azimuth yang bersebelahan bisa bertemu lewat
   jalan (jarak jalan antar ujung <= `GABUNG_MAKS_M` = 500 m), keduanya digabung: site -> ujung A -> jalan penghubung ->
   ujung B -> site. Kalau lebih jauh, tidak digabung. Satu azimuth hanya digabung dengan satu azimuth lain.
6. **Kipas**: digambar selebar 65° (`KIPAS_BEAMWIDTH`), radius = 1/8 dari jarak lurus site ke ujung rute, semua sektor di site itu memakai yang terkecil
   (minimal `MIN_KIPAS_KM` = 0,05 km).
7. Banyak site: diurutkan dari site pertama yang diketik, berikutnya selalu site terdekat (matikan lewat
   `URUTKAN_SITE` di `lib/config.js`). Kalau server jalan tidak bisa dihubungi, dipakai garis lurus dan bot memberi tahu.

Balasan: ringkasan teks (tiap sektor: tujuan, panjang pergi, dalam lobe; daftar rute akhir dan penggabungannya; total
jarak; ukuran kipas) dan **satu file `.kml`** (Google Earth / QGIS), satu folder per site. Rute yang pergi-nya lebih
dari 4 km atau dalam beam-nya di bawah 20% dikumpulkan di folder **Perlu Perhatian**.

Batas: maksimal 20 site per perintah. Penyusunan dihentikan setelah sekitar 100 detik (site yang belum sempat
diproses disebutkan di balasan, kirim ulang saja).

Pengaturan (beamwidth, radius sample, rasio kipas, batas penggabungan, dll.) ada di `lib/config.js`.

### Memperbarui database site

Ganti file `data/sites.csv` di GitHub (Add file > Upload files, timpa nama yang sama).
Vercel otomatis deploy ulang. Kolom wajib: `SiteID, Longitude, Latitude, Azimuth`,
satu baris per sektor. Kalau ada SiteID dengan koordinat berbeda, yang dipakai adalah baris pertama.

## Perintah /engpar

`/engpar <SiteID> [<SiteID> ...]`, contoh: `/engpar 13BDG0001` atau `/engpar 13BDG0001 13BDG0002`.

Bot mengambil baris Engpar **2G** (`data/g2`), **LTE** (`data/lte`) dan **NR** (`data/engpar.csv`) sekaligus untuk:

1. site yang diketik (di LTE kolom `eNodeB Name` = SiteID; di 2G tidak ada kolom SiteID, jadi SiteID = bagian `Cell Name` sebelum underscore pertama),
2. **tetangga pertama** (dari `data/tetangga.csv`),
3. **tetangga kedua** (tetangga dari tiap tetangga pertama, tanpa duplikat),

lalu mengirim tiga file: **`engpar_<SiteID>_2G.xlsx`**, **`engpar_<SiteID>_LTE.xlsx`**, dan **`engpar_<SiteID>_NR.xlsx`**. Tiap file berisi sheet `Engpar`
(kolom sama seperti file asli) dan sheet `Relasi` (tiap site: Input / Tetangga 1 / Tetangga 2 / Radius, lewat site mana,
jumlah cell). Pemilihan site dilakukan terpisah untuk tiap teknologi, jadi jumlah site 2G, LTE, dan NR bisa berbeda.

- Tetangga yang tidak punya data di teknologi itu dilewati, tapi tetangga dari tetangga itu tetap dihitung.
- **Site tanpa tetangga** (atau semua tetangganya tidak punya data): diambil semua site berdata dalam radius
  5 km (`ENGPAR_RADIUS_KM`) dari koordinat site itu, diurutkan dari yang terdekat.
- Site yang hanya ada di satu teknologi: file teknologi itu tetap dikirim, dan balasan menyebut "tidak ada data 2G/LTE/NR".
  SiteID yang tidak ada di keduanya dilaporkan sebagai tidak ditemukan.
- Nama site yang punya beberapa koordinat di Engpar: titik pusat radius = koordinat yang dipakai paling banyak cell.
- Banyak site: hasilnya digabung tanpa duplikat. Maksimal 10 SiteID per perintah (`ENGPAR_MAKS_INPUT`).
- Baris Engpar LTE dipakai apa adanya, termasuk baris cell yang sama dengan TAC berbeda. Begitu juga 2G: baris cell yang sama dengan LAC berbeda tetap ada (hanya baris yang persis kembar di semua kolom yang dibuang saat data disiapkan).

### Memperbarui data Engpar

Di komputer Anda (butuh Python dan `pip install openpyxl`):

```
python tools/buat_engpar.py NR_All.xlsx data/engpar.csv
python tools/buat_engpar_lte.py LTE_All.xlsx data
python tools/buat_engpar_2g.py 2G_All.xlsx data
```

NR: unggah `data/engpar.csv` yang baru ke GitHub (menimpa nama yang sama, sekitar 10 MB). LTE: unggah isi folder `data/lte`
dan `data/lte_index.csv` (menimpa). Data LTE sekitar 600 ribu baris, jadi dipecah menjadi puluhan file `.csv.gz`
(total sekitar 8 MB) supaya muat di GitHub dan cepat dibaca bot; membaca file xlsx-nya di komputer bisa memakan beberapa menit.
2G: unggah isi folder `data/g2` dan `data/g2_index.csv` (menimpa; sekitar 2 MB, 25 file). Vercel deploy ulang otomatis.

## Rute tambahan arah azimuth (lewat AI)

Kalau KML rute kurang di satu arah, minta lewat chat biasa ke bot (di grup: mention atau balas pesan bot), misalnya:

- "rutenya kurang di arah azimuth 50 derajat, tolong tambahkan"
- "tambah rute arah 120 dan 300 untuk 13BDG0001, sejauh 2 km, pakai motor"
- "tambahkan arah barat daya"

Gemini membaca permintaan itu lalu mengisi parameter fungsi `tambah_rute` (azimuth, site, jarak, moda). Bot kemudian
membuat rute ke arah itu dengan aturan yang sama dengan sektor biasa (tujuan di dalam beam, menuju tetangga kalau ada,
kalau tidak sample route sejauh radius, mengikuti jalan, kembali ke site), memasangnya ke **rute terakhir** Anda,
dan mengirim ulang **KML lengkap** (`rute_<SiteID>_tambahan.kml`). Rute tambahan ada di folder "Rute tambahan" di dalam
folder site, berwarna berbeda dan bernama `TAMBAHAN ... AzXX`.

- Maksimal 4 azimuth per permintaan. Azimuth yang selisihnya <= 2 derajat dari tambahan yang sudah ada menggantikannya.
- Site boleh tidak disebut kalau rute terakhir hanya berisi satu site. Kalau berisi beberapa site, AI akan bertanya.
- Radius dan moda yang tidak disebut mengikuti rute terakhir. Site yang belum ada di rute terakhir dibuatkan rute standarnya dulu.
- **Rute terakhir** disimpan di Upstash Redis per chat dan per anggota (kunci `rfbot:rute:...`, berlaku 7 hari,
  `RUTE_SIMPAN_DETIK`). Disimpan setiap `/rute` selesai dan setiap rute tambahan dipasang. Tanpa Redis, rute tambahan tetap
  bisa dibuat, tapi rute standar site dibuat ulang lebih dulu.
- Tanpa AI bisa juga: `/tambah 13BDG0001 az50 az230 r2 motor` (site dan r2 opsional, `r2` = radius 2 km).

## Menambah perintah

1. Salin `features/_template.js`, beri nama baru, misalnya `features/rute.js`.
2. Ubah `command`, `description`, dan isi `execute`.
3. Push ke GitHub. Vercel otomatis deploy ulang.

Argumen perintah ada di `args`: `/rute SMG001 3` → `['SMG001', '3']`.

## Keamanan

- Token, `WEBHOOK_SECRET`, dan `SETUP_KEY` **hanya** di Environment Variables Vercel, jangan di kode.
- Tanpa kata sandi webhook yang benar, kiriman palsu ditolak (401).
- Kalau token bocor: BotFather `/revoke`, ganti `TELEGRAM_BOT_TOKEN` di Vercel, Redeploy,
  lalu buka lagi halaman `/api/setup`.
- Setelah webhook terpasang, kamu boleh menghapus `SETUP_KEY` dari Vercel supaya halaman setup mati.
- Paket Vercel Hobby hanya untuk pemakaian pribadi non-komersial.

## Kalau bot tidak membalas

- Buka lagi `/api/setup?key=...`: baris **Error** menampilkan kesalahan terakhir dari Telegram.
- Pastikan sudah Redeploy setelah mengisi variabel.
- Lihat log: Vercel → proyek → Logs.
- Link preview dengan perlindungan deployment tidak bisa diakses Telegram. Pakai domain produksi.


## Data batas wilayah (tetangga pertama)

`data/tetangga.csv` dibuat dari file GeoPackage batas wilayah site (satu poligon per `siteid`).
Dua site dianggap tetangga bila poligonnya memakai ruas garis batas yang sama (bukan sekadar bertemu di
satu titik). Server tidak membaca file .gpkg; konversi dilakukan di komputer Anda:

```
python tools/buat_tetangga.py "site voronoi.gpkg" data/tetangga.csv
```

Hanya butuh Python 3 (tanpa library tambahan). Jalankan ulang tiap kali batas wilayah atau daftar site
berubah, lalu unggah `data/tetangga.csv` yang baru. Tetangga yang SiteID-nya tidak ada di `sites.csv`
dilewati. Kalau `tetangga.csv` tidak ada, bot otomatis memakai aturan awal. Untuk menonaktifkan, ubah
`PAKAI_BATAS_WILAYAH` di `lib/config.js`.


## Rute keliling (rute tambahan otomatis di /rute)

Setiap `/rute <SiteID> ...` otomatis menambah satu rute "keliling" per site, di folder **Keliling radius ...** dalam KML
(garis abu-abu = batas radius, garis magenta = rute). Tidak ada perintah tambahan. Azimuth sektor dan site tetangga
**diabaikan**; rute keliling dibuat sendiri dan tidak mengubah rute sektor.

- **Radius** = jarak ke site terdekat di `sites.csv` (site yang satu lokasi, <= 50 m, tidak dihitung). Tidak ada site terdekat
  (lebih jauh dari `RING_SITE_MAKS_KM` = 3 km) = **1 km** (`RING_TANPA_SITE_KM`).
- Rute hanya di **dalam radius**. Bentuknya mengikuti jalan (tidak harus lingkaran), boleh terputus, dan tidak harus kembali
  ke titik awal. Bagian yang keluar radius dipotong.
- Cara kerja: tiap 22,5 derajat (16 arah) dicari jalan terdekat yang **bisa dilalui sesuai moda** (mobil atau motor),
  di dalam radius dan minimal separuh radius dari site. Pasangan titik bersebelahan dihubungkan hanya bila benar-benar
  terhubung lewat jalan dan tidak memutar jauh (`RING_DETOUR`). Titik buntu dilewati. Kalau jalan terputus atau tidak ada
  jalan, bagian itu **tidak dibuat** (tidak diganti garis lurus).
- **Moda**: bawaan dari `MODA_JALAN` (mobil/motor). Untuk satu perintah saja, tambahkan kata `motor` atau `mobil`, contoh
  `/rute 13BDG0001 motor` (berlaku untuk rute sektor dan rute keliling).
- Matikan dengan Environment Variable `RING_AKTIF=0`. Pengaturan lain ada di blok "Rute keliling" `lib/config.js`.
- Rute keliling menambah sekitar 6-8 detik per site, jadi dengan Valhalla publik sekitar 4-5 site per perintah.

## Jalan kecil (Valhalla)

OSRM publik hanya punya profil mobil yang memilih jalur tercepat, jadi hampir selalu lewat jalan besar. Mulai V9,
rute memakai **Valhalla** (`valhalla1.openstreetmap.de`) yang diatur condong ke jalan lingkungan dan menghindari arteri.
Kalau Valhalla tidak bisa dihubungi, bot otomatis memakai OSRM dan memberi tahu di balasan.

Environment Variables (semua opsional, Redeploy setelah mengubah):

| Nama | Isi | Bawaan |
|---|---|---|
| `MODA_JALAN` | `mobil` atau `motor` (motor boleh masuk gang yang tidak bisa dilewati mobil) | `mobil` |
| `JALAN_KECIL` | `0` = jalan normal (tanpa condong ke jalan kecil) | aktif |
| `RING_AKTIF` | `0` = matikan rute keliling | aktif |
| `MESIN_JALAN` | `osrm` = kembali ke cara lama (jalan besar) | `valhalla` |
| `VALHALLA_URL` | alamat server Valhalla sendiri | server publik FOSSGIS |
| `JEDA_MS` | jeda antar permintaan; server sendiri isi `50` | `1100` |

Catatan: server publik Valhalla membatasi 1 permintaan per detik per pengguna dan ditujukan untuk uji coba, jadi
satu site memerlukan sekitar 20 detik (sektor + keliling) dan batas 100 detik cukup untuk sekitar 4-5 site per perintah. Untuk
banyak site atau pemakaian rutin tim, pasang Valhalla sendiri (Docker, data OSM Jawa) lalu isi `VALHALLA_URL`.
Pengaturan lanjut (use_primary, top_speed, dll.) ada di fungsi `profil()` di `lib/valhalla.js`.
