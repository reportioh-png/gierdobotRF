"""
fast_xlsb.py
============
Pembaca .xlsb ringan & cepat, khusus dirancang untuk kebutuhan tool ini:
- Hanya men-decode kolom-kolom yang dibutuhkan (skip kolom lain -> jauh lebih cepat
  dibanding pyxlsb yang selalu membangun objek Cell untuk SEMUA kolom).
- Streaming murni (baris demi baris), memori konstan berapa pun besar file-nya.
- Tidak butuh dependency di luar stdlib.
- Kalau file .xlsb punya lebih dari 1 sheet, selalu pilih sheet yang NAMANYA
  PERSIS "Sheet1" dulu (dibaca dari xl/workbook.bin + rels-nya, bukan cuma
  tebak dari nama file fisik), supaya tidak salah baca sheet lain.
"""

import struct
import zipfile
import tempfile
import shutil
import os
import re
import xml.etree.ElementTree as ET

# ---- record ids (BIFF12) yang relevan ----
REC_ROW = 0x0000
# --- bentuk "panjang" (kolom ditulis eksplisit 4 byte di awal body) ---
REC_BLANK = 0x0001
REC_NUM = 0x0002          # BrtCellRk
REC_BOOLERR = 0x0003
REC_BOOL = 0x0004
REC_FLOAT = 0x0005        # BrtCellReal
REC_STRING_INLINE = 0x0006  # BrtCellSt (inline string, bukan lewat SST)
REC_STRING = 0x0007       # BrtCellIsst (index ke shared string table)
REC_FORMULA_STRING = 0x0008
REC_FORMULA_FLOAT = 0x0009
REC_FORMULA_BOOL = 0x000A
REC_FORMULA_BOOLERR = 0x000B
# --- bentuk "pendek" (BrtShort*): TANPA kolom eksplisit; kolom = kolom sel
# sebelumnya + 1. Dipakai penulis .xlsb (mis. Aspose.Cells) untuk menghemat
# ukuran file saat sel-sel bersebelahan langsung. Kalau bentuk ini tidak
# ditangani, mayoritas sel (termasuk header!) akan terbaca None. ---
REC_BLANK_SHORT = 0x000C
REC_NUM_SHORT = 0x000D        # BrtShortRk
REC_BOOLERR_SHORT = 0x000E
REC_BOOL_SHORT = 0x000F
REC_FLOAT_SHORT = 0x0010      # BrtShortReal
REC_STRING_INLINE_SHORT = 0x0011  # BrtShortSt
REC_STRING_SHORT = 0x0012     # BrtShortIsst
REC_SHEETDATA_END = 0x0192
REC_SI = 0x0013
REC_SST_END = 0x01A0
REC_BUNDLE_SH = 0x009C  # BrtBundleSh, di workbook.bin: 1 record per sheet (urut tab)

# record id bentuk pendek -> record id bentuk panjang yang setara (dipakai
# untuk memilih logika decode nilai; posisi byte value-nya beda, lihat
# _decode_cell)
SHORT_TO_LONG = {
    REC_BLANK_SHORT: REC_BLANK,
    REC_NUM_SHORT: REC_NUM,
    REC_BOOLERR_SHORT: REC_BOOLERR,
    REC_BOOL_SHORT: REC_BOOL,
    REC_FLOAT_SHORT: REC_FLOAT,
    REC_STRING_INLINE_SHORT: REC_STRING_INLINE,
    REC_STRING_SHORT: REC_STRING,
}

CELL_RECORD_IDS_LONG = frozenset([
    REC_BLANK, REC_NUM, REC_BOOLERR, REC_BOOL, REC_FLOAT, REC_STRING_INLINE, REC_STRING,
    REC_FORMULA_STRING, REC_FORMULA_FLOAT, REC_FORMULA_BOOL, REC_FORMULA_BOOLERR,
])
CELL_RECORD_IDS_SHORT = frozenset(SHORT_TO_LONG.keys())
CELL_RECORD_IDS = CELL_RECORD_IDS_LONG | CELL_RECORD_IDS_SHORT


def _read_varint(buf, pos):
    """Baca BIFF12 variable-length uint (id atau len). Mengembalikan (value, new_pos)."""
    v = 0
    shift = 0
    while True:
        b = buf[pos]
        pos += 1
        v |= (b & 0x7F) << shift
        if not (b & 0x80):
            break
        shift += 7
    return v, pos


def _decode_rk(intval):
    if intval & 0x02:
        v = float(intval >> 2)
    else:
        v = struct.unpack('<d', b'\x00\x00\x00\x00' + struct.pack('<I', intval & 0xFFFFFFFC))[0]
    if intval & 0x01:
        v /= 100.0
    return v


def _read_xl_wide_string(buf, pos):
    """XLWideString (BIFF12): 4 byte cch (unsigned) + cch karakter UTF-16LE."""
    cch = struct.unpack_from('<I', buf, pos)[0]
    pos += 4
    s = bytes(buf[pos:pos + cch * 2]).decode('utf-16-le', errors='replace')
    pos += cch * 2
    return s, pos


def _read_xl_nullable_wide_string(buf, pos):
    """XLNullableWideString (BIFF12): 4 byte cch (signed, -1 = null) + karakter."""
    cch = struct.unpack_from('<i', buf, pos)[0]
    pos += 4
    if cch == -1:
        return None, pos
    s = bytes(buf[pos:pos + cch * 2]).decode('utf-16-le', errors='replace')
    pos += cch * 2
    return s, pos


def _natural_sheet_sort_key(filename):
    """Urutkan 'sheet2.bin' sebelum 'sheet10.bin' (bukan urut string biasa)."""
    m = re.search(r'(\d+)', filename)
    return (int(m.group(1)) if m else -1, filename)


def parse_bundle_sheets(workbook_bin_data):
    """Baca record BrtBundleSh dari xl/workbook.bin -> list (relId, namaSheet)
    berurutan sesuai urutan tab di Excel (BUKAN sesuai urutan file fisik
    sheetN.bin, karena keduanya bisa berbeda kalau sheet pernah dihapus/
    dipindah)."""
    sheets = []
    pos = 0
    n = len(workbook_bin_data)
    while pos < n:
        recid, pos = _read_varint(workbook_bin_data, pos)
        reclen, pos = _read_varint(workbook_bin_data, pos)
        body = workbook_bin_data[pos:pos + reclen]
        pos += reclen
        if recid == REC_BUNDLE_SH:
            # body: hsState(4) + iTabID(4) + strRelID(nullable wide str) + strName(wide str)
            bpos = 8
            rel_id, bpos = _read_xl_nullable_wide_string(body, bpos)
            name, bpos = _read_xl_wide_string(body, bpos)
            sheets.append((rel_id, name))
    return sheets


def parse_rels(rels_xml_data):
    """Baca file _rels/*.rels (format OPC/XML standar) -> dict relId -> Target."""
    root = ET.fromstring(rels_xml_data)
    rel_map = {}
    for rel in list(root):
        tag = rel.tag.rsplit('}', 1)[-1]  # buang namespace, sisakan nama tag
        if tag != 'Relationship':
            continue
        rid = rel.attrib.get('Id')
        target = rel.attrib.get('Target')
        if rid and target:
            rel_map[rid] = target
    return rel_map


def load_shared_strings(zf, member='xl/sharedStrings.bin'):
    """Parse SST secara ringan langsung dari stream (tanpa lapisan class pyxlsb)."""
    strings = []
    with zf.open(member) as f:
        data = f.read()  # sharedStrings biasanya jauh lebih kecil dari sheet; aman di-load penuh
    pos = 0
    n = len(data)
    while pos < n:
        recid, pos = _read_varint(data, pos)
        reclen, pos = _read_varint(data, pos)
        body = data[pos:pos + reclen]
        pos += reclen
        if recid == REC_SI:
            # SI record: 1 byte flags, lalu string (4-byte len + utf16le)
            slen = struct.unpack('<I', body[1:5])[0]
            s = body[5:5 + slen * 2].decode('utf-16-le', errors='replace')
            strings.append(s)
        elif recid == REC_SST_END:
            break
    return strings


def resolve_sheet_order(zf, names):
    """Urutan sheet TERBAIK-DULU berdasarkan xl/workbook.bin + rels (kalau ada):
    sheet bernama persis 'Sheet1' di depan, sisanya menurut urutan tab Excel.
    Mengembalikan list (path_fisik, nama_sheet). Kosong kalau workbook.bin/rels
    tidak ada atau gagal di-parse."""
    if 'xl/workbook.bin' not in names or 'xl/_rels/workbook.bin.rels' not in names:
        return []

    with zf.open('xl/workbook.bin') as f:
        sheets = parse_bundle_sheets(f.read())  # [(relId, namaSheet), ...] urut tab
    if not sheets:
        return []

    with zf.open('xl/_rels/workbook.bin.rels') as f:
        rel_map = parse_rels(f.read())  # relId -> target (relatif thd folder 'xl/')

    preferred = [s for s in sheets if (s[1] or '').strip().lower() == 'sheet1']
    ordered = preferred + [s for s in sheets if s not in preferred]

    result = []
    for rel_id, name in ordered:
        target = rel_map.get(rel_id)
        if not target:
            continue
        target = target.replace('\\', '/').lstrip('/')
        resolved = target if target.startswith('xl/') else f'xl/{target}'
        if resolved in names:
            result.append((resolved, name))
    return result


def list_worksheet_candidates(path, log=lambda msg: None):
    """Kembalikan daftar SEMUA worksheet di file .xlsb, urut dari yang paling
    mungkin benar duluan: sheet bernama 'Sheet1' (dari workbook.bin) -> sheet
    lain menurut urutan tab -> sisanya (kalau workbook.bin tak terbaca) menurut
    urutan angka nama file fisiknya. List berisi tuple (path_fisik_di_zip,
    nama_sheet_atau_None).

    Dipakai supaya pemanggil (mis. fill_gcell_tool.py) bisa COBA tiap sheet
    satu-satu dan pakai yang isinya benar-benar cocok (ada kolom yang
    dibutuhkan) -- lebih tahan banting dibanding cuma tebak 1 sheet saja,
    terutama kalau workbook punya sheet tambahan (rekap, catatan, dll) yang
    urutan/namanya tak terduga."""
    with zipfile.ZipFile(path) as zf:
        names = set(zf.namelist())
        ordered = []
        seen = set()

        try:
            for member, name in resolve_sheet_order(zf, names):
                if member not in seen:
                    ordered.append((member, name))
                    seen.add(member)
        except Exception as e:
            log(f"Gagal membaca urutan sheet dari workbook.bin ({e}), pakai cara cadangan ...")

        others = sorted(
            [n for n in names if n.startswith('xl/worksheets/') and n.endswith('.bin') and n not in seen],
            key=lambda n: _natural_sheet_sort_key(os.path.basename(n)),
        )
        for n in others:
            ordered.append((n, None))

        if not ordered:
            raise RuntimeError('Tidak ditemukan worksheet di dalam file .xlsb')
        return ordered


class FastXlsbReader:
    """
    Membaca 1 sheet dari sebuah .xlsb secara streaming, hanya men-decode
    kolom-kolom pada `wanted_cols` (set index kolom 0-based). Baris dikembalikan
    sebagai list nilai per kolom melalui iter_rows().

    Kalau `sheet_member` tidak diisi, otomatis pakai sheet yang paling mungkin
    benar (lihat resolve_sheet_order/list_worksheet_candidates). Kalau file
    punya banyak sheet dan mau coba beberapa sampai ketemu yang cocok, pakai
    fast_xlsb.list_worksheet_candidates() lalu buat FastXlsbReader per
    kandidat dengan sheet_member=<path_fisik>.
    """

    def __init__(self, path, log=lambda msg: None, sheet_member=None):
        self.path = path
        self.log = log
        self._sheet_member_override = sheet_member
        self._tmpdir = tempfile.mkdtemp(prefix='gcell_fastxlsb_')
        self._sheet_path = None
        self._sst = []
        self._prepare()

    def _find_first_sheet_member(self, zf):
        names = set(zf.namelist())
        try:
            ordered = resolve_sheet_order(zf, names)
            if ordered:
                target = ordered[0][0]
                self.log(f"Sheet dipilih (dari workbook.bin): {target}")
                return target
        except Exception as e:
            self.log(f"Gagal membaca urutan sheet dari workbook.bin ({e}), pakai cara cadangan ...")

        # --- fallback: tebak dari nama file fisik worksheet ---
        if 'xl/worksheets/sheet1.bin' in names:
            return 'xl/worksheets/sheet1.bin'
        candidates = sorted(
            [n for n in names if n.startswith('xl/worksheets/') and n.endswith('.bin')],
            key=lambda n: _natural_sheet_sort_key(os.path.basename(n)),
        )
        if candidates:
            self.log(f"Sheet dipilih (fallback, urutan nama file): {candidates[0]}")
            return candidates[0]
        raise RuntimeError('Tidak ditemukan worksheet di dalam file .xlsb')

    def _prepare(self):
        with zipfile.ZipFile(self.path) as zf:
            self.log('Membaca shared strings...')
            if 'xl/sharedStrings.bin' in zf.namelist():
                self._sst = load_shared_strings(zf)
            member = self._sheet_member_override or self._find_first_sheet_member(zf)
            self.log(f'Mengekstrak worksheet ({member}) ke disk sementara...')
            self._sheet_path = os.path.join(self._tmpdir, 'sheet.bin')
            with zf.open(member) as src, open(self._sheet_path, 'wb') as dst:
                shutil.copyfileobj(src, dst, length=4 * 1024 * 1024)

    def iter_rows(self, wanted_cols=None, max_rows=None, row_width_hint=256):
        """Yield list-of-values per baris (index sesuai kolom asli, hanya
        wanted_cols yang terisi, sisanya None). Jika wanted_cols=None, SEMUA
        kolom didekode (dipakai utk baca header). max_rows membatasi jumlah
        baris yg di-yield (berguna utk baca header saja)."""
        wanted = None if wanted_cols is None else frozenset(wanted_cols)
        all_cols = wanted is None
        sst = self._sst
        max_col = (max(wanted) if wanted else -1) if not all_cols else row_width_hint - 1

        with open(self._sheet_path, 'rb') as f:
            data = f.read(1024 * 1024)
            buf = bytearray(data)
            pos = 0
            fpos = len(data)  # posisi absolut byte terakhir yg sudah dibaca ke buf

            def ensure(nbytes):
                nonlocal buf, pos, fpos
                # pastikan minimal nbytes tersedia mulai dari pos; baca lebih jika perlu
                while len(buf) - pos < nbytes:
                    chunk = f.read(4 * 1024 * 1024)
                    if not chunk:
                        break
                    buf.extend(chunk)
                return len(buf) - pos >= nbytes

            row_vals = None
            row_num = -1
            started = False
            yielded = 0
            cur_col = -1  # kolom sel terakhir yang diproses di baris berjalan
            # (dipakai record bentuk "pendek" yang tidak menulis nomor kolom
            # secara eksplisit: kolomnya = cur_col + 1). HARUS diperbarui
            # untuk SETIAP sel yang ditemui, termasuk yang tidak wanted,
            # supaya sel bentuk-pendek berikutnya tetap dapat kolom yang benar.

            while True:
                if not ensure(10):
                    # sisa buffer mungkin masih berisi record kecil terakhir
                    if len(buf) - pos <= 0:
                        break
                recid, newpos = _read_varint(buf, pos)
                reclen, newpos2 = _read_varint(buf, newpos)
                if not ensure((newpos2 - pos) + reclen):
                    break
                body_start = newpos2
                body_end = body_start + reclen
                if recid == REC_ROW:
                    if started and row_vals is not None:
                        yield row_vals
                        yielded += 1
                        if max_rows is not None and yielded >= max_rows:
                            return
                    row_num += 1
                    row_vals = [None] * (max_col + 1)
                    started = True
                    cur_col = -1
                elif recid in CELL_RECORD_IDS:
                    is_short = recid in CELL_RECORD_IDS_SHORT
                    if is_short:
                        col = cur_col + 1
                        vpos = body_start + 4  # tanpa field kolom eksplisit
                        decode_id = SHORT_TO_LONG[recid]
                    else:
                        col = struct.unpack_from('<I', buf, body_start)[0]
                        vpos = body_start + 8
                        decode_id = recid
                    cur_col = col
                    if all_cols or col in wanted:
                        val = self._decode_cell(decode_id, buf, vpos, sst)
                        if row_vals is None:
                            row_vals = [None] * (max_col + 1)
                        if col >= len(row_vals):
                            row_vals.extend([None] * (col - len(row_vals) + 1))
                        row_vals[col] = val
                elif recid == REC_SHEETDATA_END:
                    if started and row_vals is not None:
                        yield row_vals
                        yielded += 1
                    break
                # majukan posisi & buang bagian buffer yang sudah lewat agar hemat memori
                pos = body_end
                if pos > 8 * 1024 * 1024:
                    del buf[:pos]
                    pos = 0

    @staticmethod
    def _decode_cell(recid, buf, vpos, sst):
        # `recid` di sini sudah dinormalisasi ke bentuk "panjang" (lihat
        # SHORT_TO_LONG), dan `vpos` adalah posisi byte awal value (pemanggil
        # yang menghitung offset-nya, beda untuk bentuk panjang vs pendek).
        if recid == REC_NUM:
            intval = struct.unpack_from('<i', buf, vpos)[0]
            return _decode_rk(intval)
        if recid == REC_FLOAT or recid == REC_FORMULA_FLOAT:
            return struct.unpack_from('<d', buf, vpos)[0]
        if recid == REC_STRING:
            idx = struct.unpack_from('<I', buf, vpos)[0]
            return sst[idx] if 0 <= idx < len(sst) else None
        if recid == REC_STRING_INLINE:
            s, _ = _read_xl_wide_string(buf, vpos)
            return s
        if recid == REC_BOOL or recid == REC_FORMULA_BOOL:
            return buf[vpos] != 0
        if recid == REC_BOOLERR or recid == REC_FORMULA_BOOLERR:
            return None  # nilai error -> perlakukan sebagai kosong
        if recid == REC_FORMULA_STRING:
            slen = struct.unpack_from('<I', buf, vpos)[0]
            raw = bytes(buf[vpos + 4:vpos + 4 + slen * 2])
            return raw.decode('utf-16-le', errors='replace')
        return None  # BLANK dan lainnya

    def close(self):
        shutil.rmtree(self._tmpdir, ignore_errors=True)
