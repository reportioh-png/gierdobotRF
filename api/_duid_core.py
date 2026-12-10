#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DUID Report Generator
=====================
Membuat file report (template SFA .xlsm) per DUID, diisi dari:
  - WX  (.xlsx)  -> sheet "Site Rollout Plan"
  - NDB (.xlsb / .xlsx / .csv)

Mendukung 3 jenis template, dipilih lewat dropdown "Jenis template" (atau --jenis di CLI):
  - N700   : sheet "5G"      | sheet NDB: baris EARFCN_DL (kolom I) = 157600 di atas
  - N2600  : sheet "5G"      | sheet NDB: baris EARFCN_DL (kolom I) = 532002 di atas
  - L700   : sheet "4G L700" | sheet NDB: baris EARFCN_DL (kolom I) = 9510 di atas, lalu
             untuk tiap SectorID 1,2,3,71,72,73 diambil baris TERBAWAH saja (jika ganda)
Penamaan DUID boleh sama (mis. N700 dan L700 sama-sama ..._NR70_EXP), karena jenis
template ditentukan dari dropdown, bukan dari DUID. Satu kali jalan = satu jenis template.

Aturan pengisian (sesuai spesifikasi):
  (sheet "5G" untuk N700/N2600, sheet "4G L700" untuk L700 -> sel yang diisi sama)
  D4  <- WX kolom E (baris dengan DU ID (kolom B) = DUID)
  D6  <- WX kolom F
  D8  <- tanggal pembuatan  + " / 06.00 - 24.00"   (format MM/DD/YYYY)
  D10 <- "<Sitename WX kolom C>/<SiteID>/<DUID>"   (SiteID = 9 karakter pertama DUID)
  NDB    <- baris NDB dengan kolom A = SiteID, kolom NDB
            A,C,D,E,G,H,I,BZ,DB,DE,EB,EC,EF,EG -> kolom template A..N

Template diedit langsung di level XML (zip), jadi VBA, gambar, shape,
dan format asli template tidak hilang.

Dipakai oleh api/duid.py. Data disiapkan oleh tools/siapkan_data_duid.py.
"""
import csv
import datetime as dt
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import traceback
import zipfile
from xml.sax.saxutils import escape

# ----------------------------------------------------------------------------
# KONFIGURASI (ubah di sini bila aturan berubah)
# ----------------------------------------------------------------------------
WX_SHEET = "Site Rollout Plan"
WX_FIRST_DATA_ROW = 4          # baris data pertama di WX
WX_COL_DUID = "B"
WX_COL_PROJECT = "E"           # -> D4
WX_COL_PO = "F"                # -> D6
WX_COL_SITENAME = "C"          # -> bagian "Sitename" di D10
TIME_SUFFIX = " / 06.00 - 24.00"
DATE_FORMAT = "%m/%d/%Y"

TEMPLATE_SHEET_NDB = "NDB"
# (kolom NDB sumber) -> (kolom template sheet NDB), urut
NDB_MAP = [("A", "A"), ("C", "B"), ("D", "C"), ("E", "D"), ("G", "E"),
           ("H", "F"), ("I", "G"), ("BZ", "H"), ("DB", "I"), ("DE", "J"),
           ("EB", "K"), ("EC", "L"), ("EF", "M"), ("EG", "N")]
# Profil per jenis template (isi dropdown). Tambah jenis baru cukup di sini.
#   sheet           : nama sheet yang berisi sel D4/D6/D8/D10
#   priority_value  : baris dengan nilai ini di kolom template I (EARFCN_DL) ditaruh
#                     paling atas sheet NDB
#   last_per_sector : True -> setelah baris prioritas, untuk tiap SectorID di SECTOR_ORDER
#                     hanya diambil baris TERBAWAH (jika ada yang ganda), diurut sesuai
#                     SECTOR_ORDER. Baris ganda lainnya tetap ada di bagian "sisanya".
#   drop_other_dups : True -> baris SectorID ganda yang bukan terbawah DIHAPUS
#                     (default False = tetap ditampilkan di bagian sisanya)
#   tag             : dipakai untuk nama file output (<SiteID>_RAN_HRDWRUPGR_SFA_<tag>_HWI.xlsm)
#   duid_mid        : bagian tengah DUID yang diharapkan (None = bebas); hanya untuk peringatan
PROFILES = {
    "N700":  dict(sheet="5G",      priority_value=157600, last_per_sector=False,
                  drop_other_dups=False, tag="NR70", duid_mid="NR70"),
    "N2600": dict(sheet="5G",      priority_value=532002, last_per_sector=False,
                  drop_other_dups=False, tag="5G26", duid_mid="5G26"),
    "L700":  dict(sheet="4G L700", priority_value=9510,   last_per_sector=True,
                  drop_other_dups=False, tag="L700", duid_mid=None),
}
PROFILE_ORDER = ["N700", "N2600", "L700"]   # urutan di dropdown
PRIORITY_COL_INDEX = 8            # kolom I = indeks ke-8 (0-based) dari A..N
SECTOR_COL_INDEX = 13             # kolom N (SectorID)
SECTOR_ORDER = [1, 2, 3, 71, 72, 73]   # menyusul setelah baris prioritas
NDB_FIRST_DATA_ROW_TEMPLATE = 2   # baris data pertama di sheet NDB template

# ----------------------------------------------------------------------------
# Util kolom
# ----------------------------------------------------------------------------
def col2idx(col):
    n = 0
    for ch in col.upper():
        n = n * 26 + (ord(ch) - 64)
    return n            # 1-based


def site_id(duid):
    return duid[:9]


def tech_of(duid):
    """Bagian tengah DUID: 13DPK0211_NR70_EXP -> NR70 ; 27PAL0069_5G26_EXP -> 5G26."""
    parts = duid.split("_")
    return parts[1].strip().upper() if len(parts) > 1 else None


# ----------------------------------------------------------------------------
# Normalisasi nilai sel
# ----------------------------------------------------------------------------
_num_re = re.compile(r"^-?(0|[1-9]\d*)(\.\d+)?$")


def norm(v):
    """Kembalikan None / int / float / str."""
    if v is None:
        return None
    if isinstance(v, bool):
        return str(v)
    if isinstance(v, float):
        return int(v) if v.is_integer() and abs(v) < 1e15 else v
    if isinstance(v, int):
        return v
    s = str(v).strip()
    if s == "":
        return None
    if _num_re.match(s):
        f = float(s)
        if "." not in s:
            return int(s)
        return f
    return s




# ----------------------------------------------------------------------------
# Edit XML template
# ----------------------------------------------------------------------------
def _cell_xml(ref, style, value):
    s_attr = f' s="{style}"' if style is not None else ""
    v = norm(value)
    if v is None:
        return f'<c r="{ref}"{s_attr}/>'
    if isinstance(v, (int, float)):
        return f'<c r="{ref}"{s_attr}><v>{repr(v)}</v></c>'
    return (f'<c r="{ref}"{s_attr} t="inlineStr"><is><t xml:space="preserve">'
            f'{escape(str(v))}</t></is></c>')


def _set_cell(xml, ref, value):
    """Ganti isi satu sel (pertahankan style, buang formula)."""
    pat = re.compile(r'<c r="%s"((?:\s[^>]*?)?)(/>|>.*?</c>)' % ref, re.S)
    m = pat.search(xml)
    if not m:
        raise RuntimeError(f"Sel {ref} tidak ditemukan di template")
    sm = re.search(r'\ss="(\d+)"', m.group(1))
    style = sm.group(1) if sm else None
    return xml[:m.start()] + _cell_xml(ref, style, value) + xml[m.end():]


def _split_cells(row_xml):
    """-> (open_tag, [(col_letters, style, full_xml)], close)"""
    m0 = re.match(r'(<row\b[^>]*?)\s*/>$', row_xml, re.S)
    if m0:                                   # baris kosong self-closing: <row r="3" .../>
        return m0.group(1) + ">", [], "</row>"
    m = re.match(r'(<row\b[^>]*>)(.*)(</row>)$', row_xml, re.S)
    if not m:
        raise RuntimeError(f"struktur baris tidak dikenali di sheet NDB: {row_xml[:80]!r}")
    open_tag, inner, close = m.group(1), m.group(2), m.group(3)
    cells = []
    for cm in re.finditer(r'<c r="([A-Z]+)\d+"([^>]*?)(?:/>|>.*?</c>)', inner, re.S):
        sm = re.search(r'\ss="(\d+)"', cm.group(2))
        cells.append((cm.group(1), sm.group(1) if sm else None, cm.group(0)))
    return open_tag, cells, close


def rebuild_ndb_sheet(xml, rows):
    """Isi kolom A..N sheet NDB template dengan `rows` (list of 14 nilai)."""
    first = NDB_FIRST_DATA_ROW_TEMPLATE
    n = len(rows)
    cols = [t for _, t in NDB_MAP]
    row_re = re.compile(r'<row r="(\d+)"[^>]*?(?:/>|>.*?</row>)', re.S)
    sd_start = xml.index("<sheetData>") + len("<sheetData>")
    sd_end = xml.index("</sheetData>")
    body = xml[sd_start:sd_end]
    existing = {int(m.group(1)): m.group(0) for m in row_re.finditer(body)}
    last_tpl = max(existing)

    # style baris data & baris penutup dari template (baris kosong dilewati)
    def row_styles(cands):
        for r in cands:
            if r in existing:
                _, cells, _ = _split_cells(existing[r])
                if cells:
                    return {c: s for c, s, _ in cells}
        return {}
    data_style = row_styles([first + 1, first] + list(range(first + 2, last_tpl)))
    closing_style = row_styles([last_tpl]) or data_style

    last_data = first + n - 1
    need_last = max(last_tpl, last_data + 1)   # sisakan 1 baris penutup

    new_rows = []
    for r in range(1, need_last + 1):
        old = existing.get(r)
        if r < first:                           # header, tidak diubah
            if old:
                new_rows.append(old)
            continue
        i = r - first
        is_data = i < n
        if r > last_tpl or old is None:
            # baris baru
            open_tag = f'<row r="{r}" spans="1:14">'
            others = []
        else:
            open_tag, ocells, _ = _split_cells(old)
            open_tag = re.sub(r'\sr="\d+"', f' r="{r}"', open_tag, 1)
            others = [x for x in ocells if x[0] not in cols]
        # style kolom A..N
        if is_data:
            sty = data_style
        elif r == need_last and r > last_data:
            sty = closing_style if r == last_tpl or r > last_tpl else data_style
        else:
            sty = data_style
        mine = []
        for k, c in enumerate(cols):
            val = rows[i][k] if is_data else None
            mine.append((c, _cell_xml(f"{c}{r}", sty.get(c), val)))
        merged = [(c, x) for c, _, x in others] + mine
        merged.sort(key=lambda t: col2idx(t[0]))
        # perbaiki referensi baris pada sel yang dipertahankan (kolom T dsb)
        fixed = []
        for c, x in merged:
            x = re.sub(r'<c r="([A-Z]+)\d+"', lambda m: f'<c r="{m.group(1)}{r}"', x, 1)
            fixed.append(x)
        new_rows.append(open_tag + "".join(fixed) + "</row>")
    # baris template di luar jangkauan (tidak terjadi), abaikan
    xml = xml[:sd_start] + "".join(new_rows) + xml[sd_end:]
    xml = re.sub(r'<dimension ref="[^"]*"/>',
                 f'<dimension ref="A1:T{max(need_last, 61)}"/>', xml, 1)
    return xml


def _strip_calcchain(files):
    files.pop("xl/calcChain.xml", None)
    ct = files["[Content_Types].xml"].decode("utf-8")
    ct = re.sub(r'<Override[^>]*calcChain[^>]*/>', "", ct)
    files["[Content_Types].xml"] = ct.encode("utf-8")
    rel = files["xl/_rels/workbook.xml.rels"].decode("utf-8")
    rel = re.sub(r'<Relationship [^>]*calcChain[^>]*/>', "", rel)
    files["xl/_rels/workbook.xml.rels"] = rel.encode("utf-8")
    wbx = files["xl/workbook.xml"].decode("utf-8")
    if "fullCalcOnLoad" not in wbx:
        wbx = re.sub(r"<calcPr([^>]*?)/>", r'<calcPr\1 fullCalcOnLoad="1"/>', wbx, 1)
    files["xl/workbook.xml"] = wbx.encode("utf-8")


def _sheet_paths(zf):
    """nama sheet -> path xml di dalam zip."""
    wb = zf.read("xl/workbook.xml").decode("utf-8")
    rels = zf.read("xl/_rels/workbook.xml.rels").decode("utf-8")
    rid2t = {}
    for m in re.finditer(r'<Relationship\b[^>]*>', rels):
        t = m.group(0)
        i = re.search(r'\bId="([^"]+)"', t).group(1)
        tg = re.search(r'\bTarget="([^"]+)"', t).group(1)
        rid2t[i] = tg
    out = {}
    for m in re.finditer(r'<sheet\b[^>]*>', wb):
        t = m.group(0)
        nm = re.search(r'\bname="([^"]+)"', t).group(1)
        nm = nm.replace("&amp;", "&")
        rid = re.search(r'\br:id="([^"]+)"', t).group(1)
        tg = rid2t[rid]
        out[nm] = tg.lstrip("/") if tg.startswith("/") else "xl/" + tg
    return out


_STORE_EXT = (".jpg", ".jpeg", ".png", ".gif", ".bin", ".emf", ".wmf")


def _is_priority(r, priority_value):
    e = norm(r[PRIORITY_COL_INDEX])
    return isinstance(e, (int, float)) and e == priority_value


def _sector(r):
    sec = norm(r[SECTOR_COL_INDEX])
    return sec if isinstance(sec, (int, float)) else None


def prioritize_rows(rows, prof):
    """Urutan sheet NDB.
    Mode biasa (N700, N2600), sort stabil:
       1) baris EARFCN_DL (kolom I) = priority_value
       2) baris SectorID (kolom N) = 1,2,3,71,72,73 berurutan
       3) sisanya, urutan asli dipertahankan.
    Mode last_per_sector (L700):
       1) baris EARFCN_DL (kolom I) = priority_value (urutan asli)
       2) untuk tiap SectorID di SECTOR_ORDER: ambil baris TERBAWAH saja
          (dari baris non-prioritas), berurutan sesuai SECTOR_ORDER
       3) sisanya, urutan asli dipertahankan."""
    pv = prof["priority_value"]
    if not prof["last_per_sector"]:
        def key(r):
            if _is_priority(r, pv):
                return (0, 0)
            sec = _sector(r)
            if sec is not None and sec in SECTOR_ORDER:
                return (1, SECTOR_ORDER.index(sec))
            return (2, 0)
        return sorted(rows, key=key)
    top = [r for r in rows if _is_priority(r, pv)]
    rest = [r for r in rows if not _is_priority(r, pv)]
    picked = []
    for sec in SECTOR_ORDER:
        last = None
        for i, r in enumerate(rest):
            if _sector(r) == sec:
                last = i
        if last is not None:
            picked.append(last)
    chosen = set(picked)
    if prof["drop_other_dups"]:
        sec_set = set(SECTOR_ORDER)
        tail = [r for i, r in enumerate(rest)
                if i not in chosen and _sector(r) not in sec_set]
    else:
        tail = [r for i, r in enumerate(rest) if i not in chosen]
    return top + [rest[i] for i in picked] + tail


def _find_sheet(paths, wanted):
    """Cari nama sheet tanpa peduli huruf besar/kecil & spasi berlebih."""
    k = re.sub(r"\s+", " ", wanted).strip().lower()
    for nm in paths:
        if re.sub(r"\s+", " ", nm).strip().lower() == k:
            return nm
    raise RuntimeError(f"sheet '{wanted}' tidak ada di template (sheet yang ada: {', '.join(paths)})")


def build_report(template_path, out_path, duid, wx_row, ndb_rows, date_str, prof):
    sid = site_id(duid)
    ndb_rows = prioritize_rows(ndb_rows, prof)
    with zipfile.ZipFile(template_path) as zin:
        paths = _sheet_paths(zin)
        p5g = paths[_find_sheet(paths, prof["sheet"])]
        pndb = paths[_find_sheet(paths, TEMPLATE_SHEET_NDB)]
        edit = {p5g, pndb, "xl/workbook.xml", "[Content_Types].xml",
                "xl/_rels/workbook.xml.rels"}
        small = {n: zin.read(n) for n in edit}
        # --- sheet utama (5G / 4G L700)
        x = small[p5g].decode("utf-8")
        sitename = "" if wx_row.get("name") is None else str(wx_row["name"]).strip()
        x = _set_cell(x, "D4", wx_row.get("project"))
        x = _set_cell(x, "D6", wx_row.get("po"))
        x = _set_cell(x, "D8", date_str + TIME_SUFFIX)
        x = _set_cell(x, "D10", f"{sitename}/{sid}/{duid}")
        small[p5g] = x.encode("utf-8")
        # --- NDB sheet
        small[pndb] = rebuild_ndb_sheet(small[pndb].decode("utf-8"), ndb_rows).encode("utf-8")
        _strip_calcchain(small)
        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
        tmp_out = out_path + ".tmp"
        with zipfile.ZipFile(tmp_out, "w") as zout:
            for info in zin.infolist():
                n = info.filename
                if n == "xl/calcChain.xml":
                    continue
                data = small[n] if n in small else zin.read(n)
                ct = (zipfile.ZIP_STORED if n.lower().endswith(_STORE_EXT)
                      else zipfile.ZIP_DEFLATED)
                zi = zipfile.ZipInfo(n, date_time=info.date_time)
                zi.compress_type = ct
                zi.external_attr = info.external_attr
                zout.writestr(zi, data)
        os.replace(tmp_out, out_path)


# ----------------------------------------------------------------------------
# Orkestrasi
# ----------------------------------------------------------------------------
def parse_duids(text):
    items = re.split(r"[\s,;]+", text.strip())
    seen, out = set(), []
    for i in items:
        if i and i not in seen:
            seen.add(i)
            out.append(i)
    return out


def output_name(duid, prof):
    return f"{site_id(duid)}_RAN_HRDWRUPGR_SFA_{prof['tag']}_HWI.xlsm"


def mismatched_duids(jenis, duids):
    """DUID yang bagian tengahnya tidak cocok dengan jenis template yang dipilih
    (hanya dicek bila profil punya duid_mid, mis. N700 -> NR70, N2600 -> 5G26)."""
    mid = PROFILES[jenis]["duid_mid"]
    if not mid:
        return []
    return [d for d in duids if tech_of(d) != mid]



# ----------------------------------------------------------------------------
# VERSI SERVERLESS: data dibaca dari data/duid (hasil tools/siapkan_data_duid.py)
# ----------------------------------------------------------------------------
import gzip
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data", "duid")
WX_PATH = os.path.join(DATA_DIR, "wx.csv.gz")
NDB_DIR = os.path.join(DATA_DIR, "ndb")
N_SHARD = 32          # JANGAN diubah tanpa menyiapkan ulang data (tools/siapkan_data_duid.py)
NDB_COLS = len(NDB_MAP)
NDB_SRC_IDX = [col2idx(s) - 1 for s, _ in NDB_MAP]   # indeks 0-based kolom NDB sumber


def template_path(jenis):
    """data/duid/template_<jenis>.xlsm  (mis. template_n700.xlsm).
    Khusus N700 masih diterima nama lama template.xlsm bila file baru belum ada."""
    p = os.path.join(DATA_DIR, "template_%s.xlsm" % jenis.lower())
    if not os.path.exists(p) and jenis == "N700":
        lama = os.path.join(DATA_DIR, "template.xlsm")
        if os.path.exists(lama):
            return lama
    return p


def shard_of(site):
    return zlib.crc32(str(site).strip().encode("utf-8")) % N_SHARD


def ndb_shard_path(shard):
    return os.path.join(NDB_DIR, "%02d.csv.gz" % shard)


def load_wx_slim(duids):
    want = set(duids)
    out = {}
    with gzip.open(WX_PATH, "rt", encoding="utf-8", newline="") as f:
        rd = csv.reader(f)
        next(rd, None)
        for r in rd:
            if len(r) >= 4 and r[0] in want and r[0] not in out:
                out[r[0]] = dict(project=r[1] or None, po=r[2] or None, name=r[3] or None)
    return out


def load_ndb_slim(sites):
    out = {s: [] for s in sites}
    per_shard = {}
    for s in sites:
        per_shard.setdefault(shard_of(s), set()).add(s)
    for sh, ss in per_shard.items():
        p = ndb_shard_path(sh)
        if not os.path.exists(p):
            continue
        with gzip.open(p, "rt", encoding="utf-8", newline="") as f:
            for r in csv.reader(f):
                if not r:
                    continue
                sid = r[0].strip()
                if sid in ss:
                    if len(r) < NDB_COLS:
                        r = r + [""] * (NDB_COLS - len(r))
                    out[sid].append([norm(x) for x in r[:NDB_COLS]])
    return out


def wib_today():
    """Tanggal hari ini di WIB (server Vercel memakai UTC)."""
    return (dt.datetime.utcnow() + dt.timedelta(hours=7)).strftime(DATE_FORMAT)


def generate(jenis, duids, date_str, outdir, on_file, log=print):
    """Buat template report jenis N700 / N2600 / L700 untuk tiap DUID.
    on_file(path, nama_file, duid, jumlah_baris_ndb) dipanggil setelah tiap file jadi
    (mis. untuk dikirim ke Telegram), lalu file dihapus.
    Return dict: ok [duid], gagal [(duid, alasan)], peringatan [teks]."""
    if jenis not in PROFILES:
        raise RuntimeError("Jenis template tidak dikenal: %s (pilih: %s)" % (jenis, ", ".join(PROFILE_ORDER)))
    prof = PROFILES[jenis]
    tpl = template_path(jenis)
    if not os.path.exists(tpl):
        raise RuntimeError("Template %s belum ada di data/duid/%s" % (jenis, os.path.basename(tpl)))
    if not os.path.exists(WX_PATH):
        raise RuntimeError("Data WX belum ada di data/duid/wx.csv.gz")
    # cek sheet template sebelum proses berat dimulai
    with zipfile.ZipFile(tpl) as z:
        paths = _sheet_paths(z)
    _find_sheet(paths, prof["sheet"])
    _find_sheet(paths, TEMPLATE_SHEET_NDB)

    os.makedirs(outdir, exist_ok=True)
    hasil = dict(ok=[], gagal=[], peringatan=[])
    for d in mismatched_duids(jenis, duids):
        hasil["peringatan"].append(
            "%s: bagian tengah DUID '%s' tidak sesuai jenis %s (biasanya %s), pastikan jenis report sudah benar"
            % (d, tech_of(d), jenis, prof["duid_mid"]))

    wxd = load_wx_slim(duids)
    sites = sorted({site_id(d) for d in duids})
    ndbd = load_ndb_slim(sites)
    for duid in duids:
        out = None
        try:
            if duid not in wxd:
                raise RuntimeError("DUID tidak ada di data WX")
            rows = ndbd.get(site_id(duid), [])
            if not rows:
                hasil["peringatan"].append(
                    "%s: SiteID %s tidak ada di NDB, sheet NDB dikosongkan" % (duid, site_id(duid)))
            nama = output_name(duid, prof)
            out = os.path.join(outdir, nama)
            build_report(tpl, out, duid, wxd[duid], rows, date_str, prof)
            on_file(out, nama, duid, len(rows))
            hasil["ok"].append(duid)
        except Exception as e:  # noqa
            msg = str(e)
            if not isinstance(e, RuntimeError):
                tb = traceback.extract_tb(e.__traceback__)[-1]
                msg += "  [%s di %s(), baris %s]" % (type(e).__name__, tb.name, tb.lineno)
            log("GAGAL %s: %s" % (duid, msg))
            hasil["gagal"].append((duid, msg))
        finally:
            if out and os.path.exists(out):
                try:
                    os.remove(out)
                except OSError:
                    pass
    return hasil
