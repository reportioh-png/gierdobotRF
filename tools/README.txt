Jalankan di PC (bukan di Vercel), sebulan sekali atau saat data/template berubah:

  python tools\siapkan_data_duid.py --ndb "NDB.xlsb" --wx "WX.xlsx" ^
     --template-n700 "N700.xlsm" --template-n2600 "N2600.xlsm" --template-l700 "L700.xlsm"

Opsi --template-... boleh dipakai sebagian saja (hanya jenis yang diganti).
Bila NDB berformat .xlsb dan memakai fast_xlsb, salin juga fast_xlsb.py ke folder ini.
