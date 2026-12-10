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

Jalankan:   python duid_report_generator_multi.py          (UI)
            python duid_report_generator_multi.py --cli ... (lihat --help)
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
# Baca WX
# ----------------------------------------------------------------------------
def load_wx(path, log=print):
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    ws = wb[WX_SHEET] if WX_SHEET in wb.sheetnames else wb.worksheets[0]
    ci = {k: col2idx(c) - 1 for k, c in
          dict(duid=WX_COL_DUID, project=WX_COL_PROJECT, po=WX_COL_PO,
               name=WX_COL_SITENAME).items()}
    data = {}
    for row in ws.iter_rows(min_row=WX_FIRST_DATA_ROW, values_only=True):
        if len(row) <= max(ci.values()):
            row = tuple(row) + (None,) * (max(ci.values()) + 1 - len(row))
        d = row[ci["duid"]]
        if d is None:
            continue
        d = str(d).strip()
        if d and d not in data:
            data[d] = dict(project=row[ci["project"]], po=row[ci["po"]],
                           name=row[ci["name"]])
    wb.close()
    log(f"WX dibaca: {len(data):,} DU ID")
    return data


# ----------------------------------------------------------------------------
# Baca NDB (hanya baris untuk SiteID yang dibutuhkan)
# ----------------------------------------------------------------------------
NDB_SRC_IDX = [col2idx(s) - 1 for s, _ in NDB_MAP]


def _ndb_from_csv(path, sites):
    out = _new_out(sites)
    csv.field_size_limit(10 ** 9)
    with open(path, "r", encoding="utf-8-sig", errors="replace", newline="") as f:
        rd = csv.reader(f)
        next(rd, None)
        mx = max(NDB_SRC_IDX)
        for row in rd:
            if not row:
                continue
            sid = row[0].strip()
            if sid in out:
                if len(row) <= mx:
                    row = row + [""] * (mx + 1 - len(row))
                out[sid].append([norm(row[i]) for i in NDB_SRC_IDX])
    return out


def _ndb_from_xlsx(path, sites):
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    ws = wb.worksheets[0]
    out = _new_out(sites)
    mx = max(NDB_SRC_IDX)
    for i, row in enumerate(ws.iter_rows(values_only=True)):
        if i == 0 or not row or row[0] is None:
            continue
        sid = str(row[0]).strip()
        if sid in out:
            row = tuple(row) + (None,) * (mx + 1 - len(row))
            out[sid].append([norm(row[j]) for j in NDB_SRC_IDX])
    wb.close()
    return out


def _ndb_from_xlsb_excel(path, sites):
    """Windows + Microsoft Excel terpasang (pip install pywin32)."""
    import win32com.client  # noqa
    xl = win32com.client.DispatchEx("Excel.Application")
    xl.Visible = False
    xl.DisplayAlerts = False
    try:
        wb = xl.Workbooks.Open(os.path.abspath(path), ReadOnly=True)
        ws = wb.Worksheets(1)
        last = ws.UsedRange.Row + ws.UsedRange.Rows.Count - 1
        colA = ws.Range(ws.Cells(1, 1), ws.Cells(last, 1)).Value
        out = _new_out(sites)
        for r, v in enumerate(colA, start=1):
            sid = v[0]
            if r == 1 or sid is None:
                continue
            sid = str(sid).strip()
            if sid in out:
                out[sid].append([norm(ws.Cells(r, c + 1).Value)
                                 for c in NDB_SRC_IDX])
        wb.Close(False)
        return out
    finally:
        xl.Quit()


def _ndb_from_xlsb_fast(path, sites, log=print):
    """Pembaca .xlsb murni Python (fast_xlsb.py, satu folder dengan skrip ini).
    Tanpa Excel/LibreOffice; hanya decode kolom yang dibutuhkan."""
    here = os.path.dirname(os.path.abspath(__file__))
    if here not in sys.path:
        sys.path.insert(0, here)
    import fast_xlsb as fx
    wanted = set(NDB_SRC_IDX)
    last_err = "tidak ada sheet dengan header SITE_ID di kolom A"
    for member, name in fx.list_worksheet_candidates(path, log):
        rd = fx.FastXlsbReader(path, log, sheet_member=member)
        try:
            head = next(rd.iter_rows(wanted_cols={0}, max_rows=1), None)
            if not head or str(head[0]).strip().upper() != "SITE_ID":
                last_err = f"sheet {name or member}: header kolom A bukan SITE_ID"
                continue
            log(f"Sheet NDB: {name or member}")
            out = _new_out(sites)
            for i, row in enumerate(rd.iter_rows(wanted_cols=wanted)):
                if i == 0 or not row or row[0] is None:
                    continue
                sid = str(row[0]).strip()
                if sid in out:
                    out[sid].append([norm(row[j] if j < len(row) else None)
                                     for j in NDB_SRC_IDX])
            return out
        finally:
            rd.close()
    raise RuntimeError(last_err)


def _ndb_from_xlsb_powershell(path, sites, log=print):
    """Excel terpasang tapi tanpa pywin32: Excel dikendalikan lewat PowerShell,
    sheet pertama disimpan sebagai CSV UTF-8 sementara, lalu difilter."""
    ps = shutil.which("powershell") or shutil.which("pwsh")
    if not ps:
        raise RuntimeError("PowerShell tidak ditemukan")
    tmp = tempfile.mkdtemp(prefix="ndb_")
    try:
        csv_path = os.path.join(tmp, "ndb.csv")
        script = (
            "$ErrorActionPreference='Stop';"
            "$x=New-Object -ComObject Excel.Application;"
            "$x.Visible=$false;$x.DisplayAlerts=$false;"
            "try{"
            "$wb=$x.Workbooks.Open('%s',0,$true);"
            "$wb.Worksheets.Item(1).Activate();"
            "$wb.SaveAs('%s',62);"
            "$wb.Close($false)"
            "}finally{$x.Quit()}"
        ) % (os.path.abspath(path).replace("'", "''"), csv_path.replace("'", "''"))
        log("Excel mengekspor NDB ke CSV sementara (bisa beberapa menit)...")
        r = subprocess.run([ps, "-NoProfile", "-Command", script],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if r.returncode != 0 or not os.path.exists(csv_path):
            raise RuntimeError((r.stderr or r.stdout).decode("utf-8", "replace").strip()[:300]
                               or "ekspor CSV gagal")
        return _ndb_from_csv(csv_path, sites)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)



def _find_soffice():
    for n in ("soffice", "libreoffice", "soffice.exe"):
        p = shutil.which(n)
        if p:
            return p
    for p in (r"C:\Program Files\LibreOffice\program\soffice.exe",
              r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
              "/usr/bin/soffice", "/Applications/LibreOffice.app/Contents/MacOS/soffice"):
        if os.path.exists(p):
            return p
    return None


def _ndb_from_xlsb_libreoffice(path, sites, log=print):
    so = _find_soffice()
    if not so:
        raise RuntimeError("LibreOffice tidak ditemukan.")
    tmp = tempfile.mkdtemp(prefix="ndb_")
    try:
        log("Konversi xlsb -> csv via LibreOffice (bisa 1-3 menit)...")
        src = os.path.join(tmp, "ndb.xlsb")
        shutil.copyfile(path, src)
        # token: sep, quote, charset(UTF-8), baris awal, -, bahasa, quote all=false,
        #        "as shown"=false (nilai asli), formula=false, ..., sheet=1
        flt = 'csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,false,false,false,false,1'
        subprocess.run([so, "--headless", "--convert-to", flt, "--outdir", tmp, src],
                       check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        cands = [f for f in os.listdir(tmp) if f.lower().endswith(".csv")]
        if not cands:
            raise RuntimeError("Hasil konversi csv tidak ditemukan.")
        return _ndb_from_csv(os.path.join(tmp, cands[0]), sites)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _load_ndb_raw(path, sites, log=print):
    ext = os.path.splitext(path)[1].lower()
    log("Membaca NDB (hanya baris site yang dibutuhkan)...")
    if ext == ".csv":
        out = _ndb_from_csv(path, sites)
    elif ext in (".xlsx", ".xlsm"):
        out = _ndb_from_xlsx(path, sites)
    elif ext == ".xlsb":
        out = None
        errors = []
        try:
            out = _ndb_from_xlsb_fast(path, sites, log)
            log("NDB dibaca via fast_xlsb (Python murni).")
        except Exception as e:  # noqa
            errors.append(f"fast_xlsb: {e}")
            log(f"fast_xlsb gagal ({e}); coba cara lain...")
        if out is None and sys.platform.startswith("win"):
            # 1) pywin32 (otomatis di-install bila belum ada)
            try:
                try:
                    import win32com.client  # noqa
                except ImportError:
                    log("pywin32 belum ada, mencoba install otomatis...")
                    subprocess.run([sys.executable, "-m", "pip", "install", "pywin32"],
                                   check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                out = _ndb_from_xlsb_excel(path, sites)
                log("NDB dibaca via Microsoft Excel (pywin32).")
            except Exception as e:  # noqa
                errors.append(f"pywin32: {e}")
                log(f"pywin32 gagal ({e}); coba Excel via PowerShell...")
            # 2) Excel via PowerShell (tanpa modul tambahan)
            if out is None:
                try:
                    out = _ndb_from_xlsb_powershell(path, sites, log)
                    log("NDB dibaca via Microsoft Excel (PowerShell).")
                except Exception as e:  # noqa
                    errors.append(f"PowerShell: {e}")
                    log(f"PowerShell gagal ({e}); coba LibreOffice...")
        # 3) LibreOffice
        if out is None:
            try:
                out = _ndb_from_xlsb_libreoffice(path, sites, log)
            except Exception as e:  # noqa
                errors.append(f"LibreOffice: {e}")
        if out is None:
            raise RuntimeError(
                "Gagal membaca .xlsb:\n  " + "\n  ".join(errors) +
                "\nSolusi: buka NDB di Excel lalu Save As .csv (CSV UTF-8) atau .xlsx, "
                "kemudian pilih file tsb.")
    else:
        raise RuntimeError(f"Format NDB tidak didukung: {ext}")
    return out


# ----------------------------------------------------------------------------
# Cache NDB (sqlite) - NDB besar hanya diparse sekali selama file tidak berubah
# ----------------------------------------------------------------------------
import hashlib
import json
import sqlite3


class _AllRows(dict):
    """Penampung semua site (dipakai bila sites=None)."""
    def __contains__(self, k):
        return bool(k)

    def __missing__(self, k):
        self[k] = []
        return self[k]


class _SqliteSink:
    """Mirip dict site->list, tapi setiap append langsung ke sqlite (hemat memori)."""
    def __init__(self, db_path):
        self.con = sqlite3.connect(db_path)
        self.con.execute("CREATE TABLE ndb (site TEXT, data TEXT)")
        self.buf = []

    class _App:
        def __init__(self, sink, sid):
            self.sink, self.sid = sink, sid

        def append(self, row):
            b = self.sink.buf
            b.append((self.sid, json.dumps(row, ensure_ascii=False)))
            if len(b) >= 50000:
                self.sink.flush()

    def __contains__(self, k):
        return bool(k)

    def __getitem__(self, k):
        return _SqliteSink._App(self, k)

    def flush(self):
        if self.buf:
            self.con.executemany("INSERT INTO ndb VALUES (?,?)", self.buf)
            self.buf = []

    def finish(self):
        self.flush()
        self.con.execute("CREATE INDEX ix_site ON ndb(site)")
        self.con.commit()
        self.con.close()


def _new_out(sites):
    if sites is None:
        return _AllRows()
    if isinstance(sites, (_SqliteSink, _AllRows)):
        return sites
    return {s: [] for s in sites}


def _cache_file(path):
    ap = os.path.abspath(path)
    st = os.stat(ap)
    a = hashlib.sha1(ap.encode("utf-8")).hexdigest()[:10]
    b = hashlib.sha1(f"{st.st_size}|{int(st.st_mtime)}".encode()).hexdigest()[:10]
    d = os.path.join(tempfile.gettempdir(), "duid_report_cache")
    os.makedirs(d, exist_ok=True)
    return d, f"ndb_{a}_{b}.sqlite", f"ndb_{a}_"


def _query_cache(db, sites):
    con = sqlite3.connect(db)
    try:
        out = {}
        for s in sites:
            out[s] = [json.loads(r[0]) for r in
                      con.execute("SELECT data FROM ndb WHERE site=? ORDER BY rowid", (s,))]
        return out
    finally:
        con.close()


def load_ndb(path, sites, log=print, use_cache=True):
    out = None
    if use_cache:
        try:
            d, name, prefix = _cache_file(path)
            db = os.path.join(d, name)
            if os.path.exists(db):
                out = _query_cache(db, sites)
                log("NDB dibaca dari cache (file NDB tidak berubah).")
            else:
                log("Cache NDB belum ada; membaca seluruh NDB sekali untuk membuat cache...")
                tmp = db + ".tmp"
                if os.path.exists(tmp):
                    os.remove(tmp)
                sink = _SqliteSink(tmp)
                try:
                    _load_ndb_raw(path, sink, log)
                    sink.finish()
                except Exception:
                    try:
                        sink.con.close()
                    except Exception:  # noqa
                        pass
                    if os.path.exists(tmp):
                        os.remove(tmp)
                    raise
                for f in os.listdir(d):          # buang cache lama file yang sama
                    if f.startswith(prefix) and not f.startswith(name):
                        try:
                            os.remove(os.path.join(d, f))
                        except OSError:
                            pass
                os.replace(tmp, db)
                out = _query_cache(db, sites)
        except Exception as e:  # noqa
            log(f"Cache NDB tidak dipakai ({e}); membaca langsung...")
            out = None
    if out is None:
        out = _load_ndb_raw(path, sites, log)
    for s, rows in out.items():
        log(f"  NDB site {s}: {len(rows)} baris")
    return out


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


def run(jenis, template, ndb, wx, outdir, duids, date_str, log=print, progress=None, use_cache=True):
    if jenis not in PROFILES:
        raise RuntimeError(f"Jenis template tidak dikenal: {jenis} (pilih: {', '.join(PROFILE_ORDER)})")
    prof = PROFILES[jenis]
    for label, p in (("Template", template), ("NDB", ndb), ("WX", wx)):
        if not p or not os.path.exists(p):
            raise RuntimeError(f"File {label} tidak ditemukan: {p}")
    if not duids:
        raise RuntimeError("Daftar DUID kosong.")
    # cek sheet template sebelum proses berat dimulai
    with zipfile.ZipFile(template) as z:
        paths = _sheet_paths(z)
    _find_sheet(paths, prof["sheet"])
    _find_sheet(paths, TEMPLATE_SHEET_NDB)
    desc = f"sheet '{prof['sheet']}', baris EARFCN_DL = {prof['priority_value']} di atas"
    if prof["last_per_sector"]:
        desc += ", SectorID ganda -> ambil baris terbawah"
    log(f"Jenis template: {jenis} ({desc})")
    for d in mismatched_duids(jenis, duids):
        log(f"  PERINGATAN {d}: bagian tengah DUID '{tech_of(d)}' tidak sesuai jenis {jenis} "
            f"(biasanya {prof['duid_mid']}) - pastikan dropdown jenis sudah benar")
    wxd = load_wx(wx, log)
    sites = sorted({site_id(d) for d in duids})
    ndbd = load_ndb(ndb, sites, log, use_cache)
    ok, fail = 0, []
    for k, duid in enumerate(duids, 1):
        try:
            if duid not in wxd:
                raise RuntimeError("DUID tidak ada di WX (kolom B)")
            rows = ndbd.get(site_id(duid), [])
            if not rows:
                log(f"  PERINGATAN {duid}: SiteID {site_id(duid)} tidak ada di NDB, sheet NDB dikosongkan")
            out = os.path.join(outdir, output_name(duid, prof))
            build_report(template, out, duid, wxd[duid], rows, date_str, prof)
            log(f"[{k}/{len(duids)}] OK  {duid} [{jenis}] -> {os.path.basename(out)} (NDB {len(rows)} baris)")
            ok += 1
        except Exception as e:  # noqa
            msg = str(e)
            if not isinstance(e, RuntimeError):   # error tak terduga: tampilkan lokasinya
                tb = traceback.extract_tb(e.__traceback__)[-1]
                msg += f"  [{type(e).__name__} di {tb.name}(), baris {tb.lineno}]"
            log(f"[{k}/{len(duids)}] GAGAL {duid}: {msg}")
            fail.append(duid)
        if progress:
            progress(k, len(duids))
    log(f"\nSelesai. Berhasil: {ok}, Gagal: {len(fail)}" + (f" ({', '.join(fail)})" if fail else ""))
    return ok, fail


# ----------------------------------------------------------------------------
# UI (tkinter)
# ----------------------------------------------------------------------------
def launch_ui():
    import tkinter as tk
    from tkinter import ttk, filedialog, messagebox, scrolledtext

    root = tk.Tk()
    root.title("DUID Report Generator")
    root.geometry("860x700")
    pad = dict(padx=8, pady=4)

    v_jenis = tk.StringVar(value=PROFILE_ORDER[0])
    v_tpl, v_ndb, v_wx, v_out = (tk.StringVar() for _ in range(4))
    tpl_memory = {}          # path template terakhir per jenis
    state = {"jenis": PROFILE_ORDER[0]}
    v_date = tk.StringVar(value=dt.date.today().strftime(DATE_FORMAT))

    def row(parent, r, label, var, kind):
        ttk.Label(parent, text=label, width=16).grid(row=r, column=0, sticky="w", **pad)
        ttk.Entry(parent, textvariable=var).grid(row=r, column=1, sticky="ew", **pad)

        def pick():
            if kind == "tpl":
                p = filedialog.askopenfilename(title=label, filetypes=[("Excel template", "*.xlsm *.xlsx"), ("All", "*.*")])
            elif kind == "ndb":
                p = filedialog.askopenfilename(title=label, filetypes=[("NDB", "*.xlsb *.xlsx *.csv"), ("All", "*.*")])
            elif kind == "wx":
                p = filedialog.askopenfilename(title=label, filetypes=[("WX", "*.xlsx"), ("All", "*.*")])
            else:
                p = filedialog.askdirectory(title=label)
            if p:
                var.set(p)
        ttk.Button(parent, text="Browse...", command=pick).grid(row=r, column=2, **pad)

    f = ttk.LabelFrame(root, text="File input")
    f.pack(fill="x", padx=10, pady=6)
    f.columnconfigure(1, weight=1)
    ttk.Label(f, text="Jenis template", width=16).grid(row=0, column=0, sticky="w", **pad)
    cb = ttk.Combobox(f, textvariable=v_jenis, values=PROFILE_ORDER, state="readonly", width=12)
    cb.grid(row=0, column=1, sticky="w", **pad)
    lbl_info = ttk.Label(f, text="", foreground="gray")
    lbl_info.grid(row=1, column=0, columnspan=3, sticky="w", **pad)

    def info_text(j):
        pr = PROFILES[j]
        t = f"Sheet '{pr['sheet']}' | NDB: EARFCN_DL = {pr['priority_value']} di atas"
        if pr["last_per_sector"]:
            t += " | SectorID ganda: ambil baris terbawah"
        return t

    def on_jenis(_e=None):
        tpl_memory[state["jenis"]] = v_tpl.get()      # simpan path jenis sebelumnya
        state["jenis"] = v_jenis.get()
        v_tpl.set(tpl_memory.get(state["jenis"], ""))  # muat path jenis yang baru
        lbl_info.configure(text=info_text(state["jenis"]))
    cb.bind("<<ComboboxSelected>>", on_jenis)
    lbl_info.configure(text=info_text(state["jenis"]))

    row(f, 2, "Template (.xlsm)", v_tpl, "tpl")
    row(f, 3, "NDB", v_ndb, "ndb")
    row(f, 4, "WX (.xlsx)", v_wx, "wx")
    row(f, 5, "Folder output", v_out, "out")

    g = ttk.LabelFrame(root, text="Pengaturan")
    g.pack(fill="x", padx=10, pady=4)
    ttk.Label(g, text="Tanggal report").grid(row=0, column=0, sticky="w", **pad)
    ttk.Entry(g, textvariable=v_date, width=14).grid(row=0, column=1, sticky="w", **pad)
    ttk.Label(g, text="(MM/DD/YYYY, default hari ini)").grid(row=0, column=2, sticky="w")
    v_cache = tk.BooleanVar(value=True)
    ttk.Checkbutton(g, text="Pakai cache NDB (lebih cepat untuk proses berikutnya)",
                    variable=v_cache).grid(row=1, column=0, columnspan=3, sticky="w", **pad)

    d = ttk.LabelFrame(root, text="Daftar DUID (satu per baris, atau pisah koma/spasi)")
    d.pack(fill="both", expand=False, padx=10, pady=4)
    txt = scrolledtext.ScrolledText(d, height=7)
    txt.pack(fill="both", expand=True, padx=6, pady=6)
    txt.insert("1.0", "13DPK0211_NR70_EXP\n11TGR0166_NR70_EXP")

    pb = ttk.Progressbar(root, mode="determinate")
    pb.pack(fill="x", padx=10, pady=4)
    logbox = scrolledtext.ScrolledText(root, height=14, state="disabled")
    logbox.pack(fill="both", expand=True, padx=10, pady=4)

    def log(msg):
        def _w():
            logbox.configure(state="normal")
            logbox.insert("end", msg + "\n")
            logbox.see("end")
            logbox.configure(state="disabled")
        root.after(0, _w)

    def progress(i, n):
        root.after(0, lambda: pb.configure(maximum=n, value=i))

    btn = ttk.Button(root, text="Generate Report")

    def worker(args, use_cache):
        try:
            run(*args, log=log, progress=progress, use_cache=use_cache)
        except Exception as e:  # noqa
            log(f"ERROR: {e}")
        finally:
            root.after(0, lambda: btn.configure(state="normal"))

    def go():
        try:
            dt.datetime.strptime(v_date.get().strip(), DATE_FORMAT)
        except ValueError:
            messagebox.showerror("Tanggal", "Format tanggal harus MM/DD/YYYY")
            return
        duids = parse_duids(txt.get("1.0", "end"))
        if not (v_tpl.get() and v_ndb.get() and v_wx.get() and v_out.get()):
            messagebox.showerror("Input", "Lengkapi file template, NDB, WX, dan folder output.")
            return
        jenis = v_jenis.get()
        bad = mismatched_duids(jenis, duids)
        if bad:
            ok_go = messagebox.askyesno(
                "Periksa jenis template",
                f"Jenis template dipilih: {jenis}, tetapi {len(bad)} DUID memiliki bagian tengah "
                f"yang berbeda dari biasanya ({PROFILES[jenis]['duid_mid']}):\n\n"
                + "\n".join(bad[:8]) + ("\n..." if len(bad) > 8 else "")
                + "\n\nLanjutkan?")
            if not ok_go:
                return
        btn.configure(state="disabled")
        pb.configure(value=0)
        threading.Thread(
            target=worker,
            args=((jenis, v_tpl.get().strip(), v_ndb.get(), v_wx.get(), v_out.get(), duids,
                   v_date.get().strip()),
                  v_cache.get()),
            daemon=True).start()

    btn.configure(command=go)
    btn.pack(pady=8)
    root.mainloop()


# ----------------------------------------------------------------------------
def main():
    import argparse
    ap = argparse.ArgumentParser(description="DUID Report Generator")
    ap.add_argument("--cli", action="store_true", help="jalankan tanpa UI")
    ap.add_argument("--no-cache", action="store_true", help="jangan pakai cache NDB")
    ap.add_argument("--jenis", choices=PROFILE_ORDER, default=PROFILE_ORDER[0],
                    help="jenis template (default N700)")
    ap.add_argument("--template", help="file template .xlsm untuk jenis yang dipilih")
    ap.add_argument("--ndb")
    ap.add_argument("--wx")
    ap.add_argument("--out")
    ap.add_argument("--duid", nargs="+")
    ap.add_argument("--date", default=dt.date.today().strftime(DATE_FORMAT))
    a = ap.parse_args()
    if a.cli:
        run(a.jenis, a.template, a.ndb, a.wx, a.out,
            parse_duids(" ".join(a.duid or [])), a.date, use_cache=not a.no_cache)
    else:
        launch_ui()


if __name__ == "__main__":
    main()
