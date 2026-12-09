#!/usr/bin/env python3
"""Mengubah file Engpar LTE (xlsx atau csv, satu baris per cell) menjadi data/lte/*.csv.gz + data/lte_index.csv
untuk perintah /engpar. Datanya besar (ratusan ribu baris), jadi dipecah per kode wilayah SiteID dan dikompres;
bot hanya membuka bagian yang dibutuhkan.

Pakai (xlsx butuh openpyxl: pip install openpyxl):
    python tools/buat_engpar_lte.py LTE_All.xlsx data

Hasil: data/lte/<kode>.csv.gz (banyak file) dan data/lte_index.csv. Folder data/lte lama dihapus dulu.
Sheet pertama dipakai. Baris pertama = judul kolom. Kolom wajib: eNodeB Name (= SiteID), Longitude, Latitude.
Untuk file xlsx yang besar, membaca bisa memakan beberapa menit. Jalankan ulang tiap kali Engpar LTE diperbarui,
lalu unggah folder data/lte dan data/lte_index.csv yang baru ke GitHub.
"""
import csv
import gzip
import os
import shutil
import sys
import tempfile
from collections import Counter, defaultdict

MAKS_BARIS = 50000   # perkiraan batas baris per file supaya cepat dimuat
WAJIB = ['eNodeB Name', 'Longitude', 'Latitude']


def baca_baris(sumber):
    if sumber.lower().endswith('.csv'):
        f = open(sumber, newline='', encoding='utf-8-sig')
        yield from csv.reader(f)
        return
    import openpyxl
    wb = openpyxl.load_workbook(sumber, read_only=True, data_only=True)
    for r in wb.worksheets[0].iter_rows(values_only=True):
        if r is None or all(x is None for x in r):
            continue
        yield ['' if x is None else (str(int(x)) if isinstance(x, float) and x.is_integer() else str(x)) for x in r]


def main(sumber, folder):
    it = baca_baris(sumber)
    judul = [str(x).strip() for x in next(it)]
    kurang = [k for k in WAJIB if k not in judul]
    if kurang:
        sys.exit('Kolom wajib tidak ada: ' + ', '.join(kurang))
    iN, iLon, iLat = judul.index('eNodeB Name'), judul.index('Longitude'), judul.index('Latitude')

    tmp = tempfile.mkdtemp()
    berkas, penulis = {}, {}
    koordinat = defaultdict(Counter)  # site -> {(lon, lat): jumlah}
    jumlah = Counter()                 # baris per awalan 5 karakter
    n = 0
    for r in it:
        if len(r) < len(judul):
            r = r + [''] * (len(judul) - len(r))
        nama = r[iN].strip()
        if not nama:
            continue
        p5 = ''.join(c for c in nama.upper()[:5] if c.isalnum()) or '_'
        if p5 not in penulis:
            berkas[p5] = open(os.path.join(tmp, p5 + '.csv'), 'w', newline='', encoding='utf-8')
            penulis[p5] = csv.writer(berkas[p5])
        penulis[p5].writerow(r)
        jumlah[p5] += 1
        koordinat[nama][(r[iLon], r[iLat])] += 1
        n += 1
    for f in berkas.values():
        f.close()

    # pilih awalan terpendek (2, 3, atau 5 karakter) yang cukup kecil
    c2, c3 = Counter(), Counter()
    for p5, j in jumlah.items():
        c2[p5[:2]] += j
        c3[p5[:3]] += j
    def kunci(p5):
        if c2[p5[:2]] <= MAKS_BARIS:
            return p5[:2]
        if c3[p5[:3]] <= MAKS_BARIS:
            return p5[:3]
        return p5
    grup = defaultdict(list)
    for p5 in jumlah:
        grup[kunci(p5)].append(p5)

    tujuan = os.path.join(folder, 'lte')
    if os.path.isdir(tujuan):
        shutil.rmtree(tujuan)
    os.makedirs(tujuan)
    for k, daftar in sorted(grup.items()):
        with gzip.open(os.path.join(tujuan, k + '.csv.gz'), 'wt', newline='', encoding='utf-8', compresslevel=9) as out:
            w = csv.writer(out)
            w.writerow(judul)
            for p5 in sorted(daftar):
                with open(os.path.join(tmp, p5 + '.csv'), newline='', encoding='utf-8') as f:
                    w.writerows(csv.reader(f))

    with open(os.path.join(folder, 'lte_index.csv'), 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['SiteID', 'Shard', 'Longitude', 'Latitude'])
        for nama in sorted(koordinat):
            (lon, lat), _ = koordinat[nama].most_common(1)[0]
            w.writerow([nama, kunci(''.join(c for c in nama.upper()[:5] if c.isalnum()) or '_'), lon, lat])
    shutil.rmtree(tmp)
    print('Selesai: %d baris, %d site, %d file di %s' % (n, len(koordinat), len(grup), tujuan))


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
