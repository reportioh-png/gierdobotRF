#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DUID Report Generator - INTI (versi serverless untuk Vercel)
==========================================================
Membuat file report (template SFA .xlsm) per DUID, diisi dari:
  - WX  (.xlsx)  -> sheet "Site Rollout Plan"
  - NDB (.xlsb / .xlsx / .csv)

Aturan pengisian (sesuai spesifikasi):
  5G!D4  <- WX kolom E (baris dengan DU ID (kolom B) = DUID)
  5G!D6  <- WX kolom F
  5G!D8  <- tanggal pembuatan  + " / 06.00 - 24.00"   (format MM/DD/YYYY)
  5G!D10 <- "<Sitename WX kolom C>/<SiteID>/<DUID>"   (SiteID = 9 karakter pertama DUID)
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
import zipfile
from xml.sax.saxutils import escape

# ----------------------------------------------------------------------------
# KONFIGURASI (ubah di sini bila aturan berubah)
# ----------------------------------------------------------------------------
WX_SHEET = "Site Rollout Plan"
WX_FIRST_DATA_ROW = 4          # baris data pertama di WX
WX_COL_DUID = "B"
WX_COL_PROJECT = "E"           # -> 5G!D4
WX_COL_PO = "F"                # -> 5G!D6
WX_COL_SITENAME = "C"          # -> bagian "Sitename" di 5G!D10
TIME_SUFFIX = " / 06.00 - 24.00"
DATE_FORMAT = "%m/%d/%Y"

TEMPLATE_SHEET_5G = "5G"
TEMPLATE_SHEET_NDB = "NDB"
# (kolom NDB sumber) -> (kolom template sheet NDB), urut
NDB_MAP = [("A", "A"), ("C", "B"), ("D", "C"), ("E", "D"), ("G", "E"),
           ("H", "F"), ("I", "G"), ("BZ", "H"), ("DB", "I"), ("DE", "J"),
           ("EB", "K"), ("EC", "L"), ("EF", "M"), ("EG", "N")]
# Finishing sheet NDB: baris dengan nilai ini di kolom template I (EARFCN_DL)
# ditaruh paling atas (urutan lain tetap).
PRIORITY_COL_INDEX = 8            # kolom I = indeks ke-8 (0-based) dari A..N
PRIORITY_VALUE = 157600
SECTOR_COL_INDEX = 13             # kolom N (SectorID)
SECTOR_ORDER = [1, 2, 3, 71, 72, 73]   # menyusul setelah baris 157600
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
    m = re.match(r'(<row\b[^>]*>)(.*)(</row>)$', row_xml, re.S)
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

    # style baris data & baris penutup dari template
    data_tpl_row = existing.get(first + 1) or existing[first]
    _, dcells, _ = _split_cells(data_tpl_row)
    data_style = {c: s for c, s, _ in dcells}
    closing_tpl = existing[last_tpl]
    _, ccells, _ = _split_cells(closing_tpl)
    closing_style = {c: s for c, s, _ in ccells}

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


def prioritize_rows(rows):
    """Urutan sheet NDB:
       1) baris EARFCN_DL (kolom I) = 157600
       2) baris SectorID (kolom N) = 1,2,3,71,72,73 berurutan
       3) sisanya, urutan asli dipertahankan (sort stabil)."""
    def key(r):
        e = norm(r[PRIORITY_COL_INDEX])
        if isinstance(e, (int, float)) and e == PRIORITY_VALUE:
            return (0, 0)
        sec = norm(r[SECTOR_COL_INDEX])
        if isinstance(sec, (int, float)) and sec in SECTOR_ORDER:
            return (1, SECTOR_ORDER.index(sec))
        return (2, 0)
    return sorted(rows, key=key)


def build_report(template_path, out_path, duid, wx_row, ndb_rows, date_str):
    sid = site_id(duid)
    ndb_rows = prioritize_rows(ndb_rows)
    with zipfile.ZipFile(template_path) as zin:
        paths = _sheet_paths(zin)
        p5g, pndb = paths[TEMPLATE_SHEET_5G], paths[TEMPLATE_SHEET_NDB]
        edit = {p5g, pndb, "xl/workbook.xml", "[Content_Types].xml",
                "xl/_rels/workbook.xml.rels"}
        small = {n: zin.read(n) for n in edit}
        # --- 5G sheet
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


def output_name(duid):
    parts = duid.split("_")
    tech = parts[1] if len(parts) > 1 else None
    if tech:
        return f"{site_id(duid)}_RAN_HRDWRUPGR_SFA_{tech}_HWI.xlsm"
    return f"{duid}.xlsm"



# ----------------------------------------------------------------------------
# VERSI SERVERLESS: data dibaca dari data/duid (hasil tools/siapkan_data_duid.py)
# ----------------------------------------------------------------------------
import gzip
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data", "duid")
TEMPLATE_PATH = os.path.join(DATA_DIR, "template.xlsm")
WX_PATH = os.path.join(DATA_DIR, "wx.csv.gz")
NDB_DIR = os.path.join(DATA_DIR, "ndb")
N_SHARD = 32          # JANGAN diubah tanpa menyiapkan ulang data (tools/siapkan_data_duid.py)
NDB_COLS = len(NDB_MAP)
NDB_SRC_IDX = [col2idx(s) - 1 for s, _ in NDB_MAP]   # indeks 0-based kolom NDB sumber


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


def generate(duids, date_str, outdir, on_file, log=print):
    """Buat report tiap DUID. on_file(path, nama_file, duid, jumlah_baris_ndb) dipanggil
    setelah tiap file jadi (mis. untuk dikirim ke Telegram) dan file lalu dihapus.
    Return dict: ok [duid], gagal [(duid, alasan)], peringatan [teks]."""
    if not os.path.exists(TEMPLATE_PATH):
        raise RuntimeError("Template belum ada di data/duid/template.xlsm")
    if not os.path.exists(WX_PATH):
        raise RuntimeError("Data WX belum ada di data/duid/wx.csv.gz")
    os.makedirs(outdir, exist_ok=True)
    wxd = load_wx_slim(duids)
    sites = sorted({site_id(d) for d in duids})
    ndbd = load_ndb_slim(sites)
    hasil = dict(ok=[], gagal=[], peringatan=[])
    for duid in duids:
        out = None
        try:
            if duid not in wxd:
                raise RuntimeError("DUID tidak ada di data WX")
            rows = ndbd.get(site_id(duid), [])
            if not rows:
                hasil["peringatan"].append(
                    "%s: SiteID %s tidak ada di NDB, sheet NDB dikosongkan" % (duid, site_id(duid)))
            nama = output_name(duid)
            out = os.path.join(outdir, nama)
            build_report(TEMPLATE_PATH, out, duid, wxd[duid], rows, date_str)
            on_file(out, nama, duid, len(rows))
            hasil["ok"].append(duid)
        except Exception as e:  # noqa
            log("GAGAL %s: %s" % (duid, e))
            hasil["gagal"].append((duid, str(e)))
        finally:
            if out and os.path.exists(out):
                try:
                    os.remove(out)
                except OSError:
                    pass
    return hasil
