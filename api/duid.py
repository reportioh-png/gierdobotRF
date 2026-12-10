# Endpoint Python (Vercel) untuk membuat template report per DUID (template SFA .xlsm)
# jenis N700 / N2600 / L700. Dipanggil oleh lib/reportTemplate.js (bot Node) lewat POST:
#   header  x-duid-secret: <WEBHOOK_SECRET>
#   body    {"chat_id": 123, "jenis": "N700", "duids": ["..."], "tanggal": "MM/DD/YYYY" (opsional)}
# File .xlsm yang jadi langsung dikirim ke Telegram dari sini (batas respon Vercel hanya 4,5 MB),
# lalu endpoint mengembalikan ringkasan JSON.
import hmac
import json
import os
import re
import sys
import tempfile
import uuid
import urllib.request
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _duid_core as core  # noqa: E402

MAKS_DUID = 10
POLA_DUID = re.compile(r"^[A-Za-z0-9_.\-]{9,60}$")
POLA_TANGGAL = re.compile(r"^\d{2}/\d{2}/\d{4}$")
MIME_XLSM = "application/vnd.ms-excel.sheet.macroEnabled.12"


def kirim_dokumen(token, chat_id, path, nama_file, caption):
    """sendDocument ke Telegram (multipart dibuat manual, tanpa library tambahan)."""
    batas = "----duid" + uuid.uuid4().hex
    bagian = []

    def field(nama, nilai):
        bagian.append(
            ('--%s\r\nContent-Disposition: form-data; name="%s"\r\n\r\n%s\r\n'
             % (batas, nama, nilai)).encode("utf-8"))

    field("chat_id", chat_id)
    field("caption", caption)
    with open(path, "rb") as f:
        isi = f.read()
    bagian.append(
        ('--%s\r\nContent-Disposition: form-data; name="document"; filename="%s"\r\n'
         'Content-Type: %s\r\n\r\n' % (batas, nama_file, MIME_XLSM)).encode("utf-8"))
    bagian.append(isi)
    bagian.append(("\r\n--%s--\r\n" % batas).encode("utf-8"))
    body = b"".join(bagian)

    req = urllib.request.Request(
        "https://api.telegram.org/bot%s/sendDocument" % token,
        data=body,
        headers={"Content-Type": "multipart/form-data; boundary=%s" % batas},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        res = json.loads(r.read().decode("utf-8"))
    if not res.get("ok"):
        raise RuntimeError("Telegram menolak file: %s" % res.get("description"))


def proses(payload):
    """Validasi masukan lalu jalankan. Return (kode_http, dict_hasil)."""
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "")
    if not token:
        return 500, {"ok": False, "pesan": "TELEGRAM_BOT_TOKEN belum diisi di Vercel."}

    chat_id = payload.get("chat_id")
    if not isinstance(chat_id, int) or isinstance(chat_id, bool):
        return 400, {"ok": False, "pesan": "chat_id tidak valid."}

    duids = payload.get("duids")
    if not isinstance(duids, list) or not duids:
        return 400, {"ok": False, "pesan": "Daftar DUID kosong."}
    bersih = []
    for d in duids:
        d = str(d).strip()
        if not POLA_DUID.match(d):
            return 400, {"ok": False, "pesan": "Format DUID tidak valid: %s" % d[:60]}
        if d not in bersih:
            bersih.append(d)
    if len(bersih) > MAKS_DUID:
        return 400, {"ok": False, "pesan": "Maksimal %d DUID per permintaan." % MAKS_DUID}

    jenis = str(payload.get("jenis") or "N700").strip().upper()
    if jenis not in core.PROFILES:
        return 400, {"ok": False, "pesan": "Jenis tidak dikenal: %s (pilih: %s)"
                     % (jenis[:20], ", ".join(core.PROFILE_ORDER))}

    tanggal = payload.get("tanggal") or core.wib_today()
    if not POLA_TANGGAL.match(str(tanggal)):
        return 400, {"ok": False, "pesan": "Format tanggal harus MM/DD/YYYY."}

    outdir = tempfile.mkdtemp(prefix="duid_", dir="/tmp")

    def kirim(path, nama, duid, n_ndb):
        kirim_dokumen(token, chat_id, path, nama,
                      "Template %s (perlu diolah tim RF)\n%s | NDB %d baris | %s" % (jenis, duid, n_ndb, tanggal))

    try:
        hasil = core.generate(jenis, bersih, str(tanggal), outdir, kirim)
    except Exception as e:  # noqa
        return 500, {"ok": False, "pesan": str(e)}

    return 200, {
        "ok": True,
        "jenis": jenis,
        "berhasil": hasil["ok"],
        "gagal": [{"duid": d, "alasan": a} for d, a in hasil["gagal"]],
        "peringatan": hasil["peringatan"],
        "tanggal": tanggal,
    }


class handler(BaseHTTPRequestHandler):
    def _balas(self, kode, data):
        isi = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(kode)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(isi)))
        self.end_headers()
        self.wfile.write(isi)

    def do_GET(self):
        self._balas(200, {"ok": True, "pesan": "Endpoint DUID aktif."})

    def do_POST(self):
        rahasia = os.environ.get("WEBHOOK_SECRET", "")
        diterima = self.headers.get("x-duid-secret", "")
        if not rahasia or not hmac.compare_digest(rahasia, diterima):
            self._balas(401, {"ok": False, "pesan": "Unauthorized"})
            return
        try:
            panjang = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(panjang).decode("utf-8") or "{}")
            if not isinstance(payload, dict):
                raise ValueError("body harus objek JSON")
        except Exception:  # noqa
            self._balas(400, {"ok": False, "pesan": "Body JSON tidak valid."})
            return
        kode, data = proses(payload)
        self._balas(kode, data)
