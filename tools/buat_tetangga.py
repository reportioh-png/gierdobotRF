#!/usr/bin/env python3
"""Membuat data/tetangga.csv dari GeoPackage batas wilayah site (Voronoi).

Dua site dianggap TETANGGA PERTAMA bila garis batas wilayahnya bersinggungan (memakai ruas garis
yang sama, bukan sekadar bertemu di satu titik). Hasilnya dibaca bot saat membuat rute.

Pakai (hanya butuh Python 3, tanpa library tambahan):
    python tools/buat_tetangga.py "site voronoi.gpkg" data/tetangga.csv

Kolom GeoPackage yang dipakai: siteid (nama tabel/kolom geometri dibaca otomatis).
Jalankan ulang setiap kali file batas wilayah diperbarui.
"""
import sqlite3
import struct
import sys
from collections import defaultdict


def baca_wkb(b, o):
    e = '<' if b[o] == 1 else '>'
    tipe = struct.unpack_from(e + 'I', b, o + 1)[0] % 1000
    o += 5
    if tipe == 3:  # Polygon
        n = struct.unpack_from(e + 'I', b, o)[0]
        o += 4
        cincin = []
        for _ in range(n):
            m = struct.unpack_from(e + 'I', b, o)[0]
            o += 4
            p = struct.unpack_from(e + '%dd' % (2 * m), b, o)
            o += 16 * m
            cincin.append([(p[i], p[i + 1]) for i in range(0, 2 * m, 2)])
        return [cincin], o
    if tipe == 6:  # MultiPolygon
        n = struct.unpack_from(e + 'I', b, o)[0]
        o += 4
        hasil = []
        for _ in range(n):
            p, o = baca_wkb(b, o)
            hasil += p
        return hasil, o
    raise ValueError('tipe geometri tidak didukung: %d' % tipe)


def baca_geom(blob):
    # header GeoPackage: 'GP', versi, flags, srs_id (4 byte), lalu envelope (0/32/48/64 byte), lalu WKB
    env = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}[(blob[3] >> 1) & 7]
    return baca_wkb(blob, 8 + env)[0]


def main(gpkg, keluar):
    db = sqlite3.connect(gpkg)
    tabel, kolom_geom = db.execute('select table_name, column_name from gpkg_geometry_columns').fetchone()
    ids, ruas = [], defaultdict(set)
    q = 1e7  # pembulatan 1e-7 derajat (~1 cm); batas antar-wilayah berimpit persis
    for i, (sid, blob) in enumerate(db.execute('select siteid, "%s" from "%s"' % (kolom_geom, tabel))):
        ids.append(str(sid).strip().upper())
        for poli in baca_geom(blob):
            for cincin in poli:
                for a, b in zip(cincin, cincin[1:]):
                    ka = (round(a[0] * q), round(a[1] * q))
                    kb = (round(b[0] * q), round(b[1] * q))
                    if ka != kb:
                        ruas[(ka, kb) if ka < kb else (kb, ka)].add(i)
    tetangga = [set() for _ in ids]
    for pemilik in ruas.values():
        if len(pemilik) > 1:
            for i in pemilik:
                tetangga[i] |= pemilik - {i}
    with open(keluar, 'w', encoding='utf-8', newline='\n') as f:
        f.write('SiteID,Tetangga\n')
        n = 0
        for i in sorted(range(len(ids)), key=lambda k: ids[k]):
            if tetangga[i]:
                f.write('%s,%s\n' % (ids[i], ' '.join(sorted(ids[j] for j in tetangga[i]))))
                n += 1
    print('%d wilayah dibaca, %d punya tetangga bersinggungan -> %s' % (len(ids), n, keluar))


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
