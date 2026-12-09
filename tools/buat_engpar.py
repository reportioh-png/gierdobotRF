#!/usr/bin/env python3
"""Mengubah file Engpar NR (xlsx, satu baris per cell) menjadi data/engpar.csv untuk perintah /engpar.

Pakai (butuh openpyxl: pip install openpyxl):
    python tools/buat_engpar.py NR_All.xlsx data/engpar.csv

Sheet pertama dipakai. Baris pertama = judul kolom. Kolom wajib: Longitude, Latitude, gNodeB Name
(gNodeB Name = SiteID). Kolom lain dibawa apa adanya. Jalankan ulang tiap kali Engpar diperbarui,
lalu unggah data/engpar.csv yang baru ke GitHub.
"""
import csv
import sys

import openpyxl


def main(xlsx, keluar):
    wb = openpyxl.load_workbook(xlsx, read_only=True, data_only=True)
    ws = wb.worksheets[0]
    baris = ws.iter_rows(values_only=True)
    judul = [str(x).strip() if x is not None else '' for x in next(baris)]
    wajib = ['Longitude', 'Latitude', 'gNodeB Name']
    kurang = [k for k in wajib if k not in judul]
    if kurang:
        sys.exit('Kolom wajib tidak ada: ' + ', '.join(kurang))
    n = 0
    with open(keluar, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(judul)
        for r in baris:
            if r is None or all(x is None for x in r):
                continue
            w.writerow(['' if x is None else (int(x) if isinstance(x, float) and x.is_integer() else x) for x in r])
            n += 1
    print('Selesai: %d baris -> %s' % (n, keluar))


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
