#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Siapkan data DUID untuk bot (jalankan di PC Anda, sebulan sekali saat NDB/WX diperbarui).

Mengubah NDB (.xlsb/.xlsx/.csv, ~50 MB) dan WX (.xlsx) menjadi file kecil di data/duid/:
  data/duid/wx.csv.gz           (DUID, project, po, sitename)
  data/duid/ndb/00..31.csv.gz   (14 kolom NDB yang dipakai, dipecah 32 bagian per SiteID)
  data/duid/meta.json           (waktu & jumlah baris)
Template (.xlsm) tiap jenis disalin ke:
  data/duid/template_n700.xlsm | template_n2600.xlsm | template_l700.xlsm
(boleh lewat opsi --template-n700 / --template-n2600 / --template-l700, atau disalin/diunggah manual)

Persyaratan: letakkan SATU folder dengan skrip ini ATAU di folder induknya:
  duid_report_generator_multi.py (atau duid_report_generator.py, program Anda) + fast_xlsb.py bila NDB-nya .xlsb
  (pembaca NDB/WX dipakai ulang dari program lama, jadi hasilnya identik)

Contoh:
  python tools/siapkan_data_duid.py --ndb "D:/data/NDB.xlsb" --wx "D:/data/WX.xlsx" ^
      --template-n700 "D:/t/N700.xlsm" --template-n2600 "D:/t/N2600.xlsm" --template-l700 "D:/t/L700.xlsm"
Lalu commit isi folder data/duid ke GitHub.
"""
import argparse
import csv
import datetime as dt
import gzip
import json
import os
import shutil
import sys

AQUI = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(AQUI)
for p in (AQUI, REPO, os.path.join(REPO, "api"), os.getcwd()):
    if p not in sys.path:
        sys.path.insert(0, p)

try:
    import duid_report_generator_multi as dg   # program Anda (pembaca NDB/WX)
except ImportError:
    try:
        import duid_report_generator as dg
    except ImportError:
        sys.exit("duid_report_generator_multi.py tidak ditemukan. Salin ke folder tools/ (atau folder repo), "
                 "bersama fast_xlsb.py bila NDB berformat .xlsb.")
import _duid_core as core                    # inti serverless (fungsi shard harus sama)


def main():
    ap = argparse.ArgumentParser(description="Siapkan data DUID untuk bot Telegram")
    ap.add_argument("--ndb", required=True)
    ap.add_argument("--wx", required=True)
    ap.add_argument("--template-n700", help="template N700 (.xlsm) -> data/duid/template_n700.xlsm")
    ap.add_argument("--template-n2600", help="template N2600 (.xlsm) -> data/duid/template_n2600.xlsm")
    ap.add_argument("--template-l700", help="template L700 (.xlsm) -> data/duid/template_l700.xlsm")
    ap.add_argument("--template", help="(lama) sama dengan --template-n700")
    ap.add_argument("--out", default=core.DATA_DIR)
    a = ap.parse_args()

    out = os.path.abspath(a.out)
    ndb_dir = os.path.join(out, "ndb")
    os.makedirs(ndb_dir, exist_ok=True)

    # ---- WX
    wx = dg.load_wx(a.wx)
    with gzip.open(os.path.join(out, "wx.csv.gz"), "wt", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["duid", "project", "po", "sitename"])
        for duid, r in wx.items():
            def teks(v):
                v = dg.norm(v)
                return "" if v is None else v
            nama = "" if r.get("name") is None else str(r["name"]).strip()
            w.writerow([duid, teks(r.get("project")), teks(r.get("po")), nama])
    print("WX    : %d DUID" % len(wx))

    # ---- NDB (semua site, 14 kolom), dipecah per shard
    semua = dg._load_ndb_raw(a.ndb, None, print)   # dict SiteID -> [baris]
    for fn in os.listdir(ndb_dir):
        if fn.endswith(".csv.gz"):
            os.remove(os.path.join(ndb_dir, fn))
    per_shard = {i: [] for i in range(core.N_SHARD)}
    n_baris = 0
    for sid, rows in semua.items():
        sid = str(sid).strip()
        for r in rows:
            r = list(r)
            r[0] = sid
            per_shard[core.shard_of(sid)].append(r)
            n_baris += 1
    for i, rows in per_shard.items():
        with gzip.open(os.path.join(ndb_dir, "%02d.csv.gz" % i), "wt",
                       encoding="utf-8", newline="") as f:
            w = csv.writer(f)
            for r in rows:
                w.writerow(["" if v is None else v for v in r])
    print("NDB   : %d site, %d baris" % (len(semua), n_baris))

    for jenis, sumber in (("n700", a.template_n700 or a.template),
                          ("n2600", a.template_n2600),
                          ("l700", a.template_l700)):
        if sumber:
            shutil.copyfile(sumber, os.path.join(out, "template_%s.xlsm" % jenis))
            print("Template %s disalin." % jenis.upper())

    meta = dict(dibuat=dt.datetime.now().strftime("%Y-%m-%d %H:%M"),
                wx_duid=len(wx), ndb_site=len(semua), ndb_baris=n_baris,
                ndb_file=os.path.basename(a.ndb), wx_file=os.path.basename(a.wx))
    with open(os.path.join(out, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)

    total = sum(os.path.getsize(os.path.join(dp, fn)) for dp, _, fns in os.walk(out) for fn in fns)
    print("Selesai. Ukuran folder data/duid: %.1f MB" % (total / 1e6))
    if total > 90e6:
        print("PERINGATAN: besar sekali untuk GitHub (batas 100 MB per file, repo disarankan < 1 GB).")


if __name__ == "__main__":
    main()
