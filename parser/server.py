"""Private, IAM-authenticated PDF worker. No database, Firebase or secret grants.

Only the API may invoke this service. Inputs are short-lived signed capabilities
for an exact temporary GCS prefix; no arbitrary URLs, commands or file paths.
Google's unmodified PDF-engine children cannot create sockets or inspect other
processes. Google owns runtime/engine patches; the app layer adds no OS packages.
"""
import base64
import ctypes
import errno
import json
import math
import os
import re
import resource
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

MAX_INPUT = 100 * 1024 * 1024
MAX_OUTPUT = 12 * 1024 * 1024
MAX_TEXT = 8 * 1024 * 1024
MAX_PAGES = 300
PARSER_COMMANDS = frozenset({"gs"})


def parser_input_bucket():
    for setting in ("STORAGE_BUCKET_PARSER_INPUTS", "INPUT_BUCKET"):
        value = os.environ.get(setting)
        if not value:
            continue
        if (re.fullmatch(r"[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]", value)
                and not re.search(r"^goog|g[o0]{2}gle", value)
                and not re.fullmatch(r"[0-9]+(?:\.[0-9]+){3}", value)):
            return value
        raise ValueError(f"Invalid deployment setting {setting}: expected a 3-63 character bucket name "
                         "using lowercase letters, digits, dots, hyphens or underscores, starting and ending "
                         "with a letter or digit, without a goog prefix, reserved Google name or dotted IP address")
    return "goodbrief-parser-inputs"


INPUT_BUCKET = parser_input_bucket()


class InputError(Exception):
    pass


class OutputTooLarge(Exception):
    pass


def validate_source(url):
    if not isinstance(url, str) or len(url) > 12000:
        raise InputError("Invalid PDF input")
    parsed = urllib.parse.urlsplit(url)
    if (parsed.scheme != "https" or parsed.netloc != "storage.googleapis.com"
            or parsed.username or parsed.password or parsed.fragment
            or not re.fullmatch(r"/" + re.escape(INPUT_BUCKET) + r"/parser-inputs/[a-f0-9-]{36}\.pdf", parsed.path)):
        raise InputError("Invalid PDF input location")
    query = urllib.parse.parse_qs(parsed.query)
    if "X-Goog-Signature" not in query or query.get("X-Goog-Algorithm") != ["GOOG4-RSA-SHA256"]:
        raise InputError("A signed input capability is required")
    return url


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise InputError("Input redirects are forbidden")


def download(url, path):
    opener = urllib.request.build_opener(NoRedirect)
    start = time.monotonic()
    with opener.open(validate_source(url), timeout=5) as response, path.open("wb") as out:
        declared = response.headers.get("Content-Length")
        if declared and int(declared) > MAX_INPUT:
            raise InputError("PDF exceeds 100 MB")
        size = 0
        while True:
            if time.monotonic() - start > 30:
                raise InputError("PDF download timed out")
            chunk = response.read(65536)
            if not chunk:
                break
            size += len(chunk)
            if size > MAX_INPUT:
                raise InputError("PDF exceeds 100 MB")
            out.write(chunk)
    with path.open("rb") as data:
        if data.read(5) != b"%PDF-":
            raise InputError("Invalid PDF header")


def child_limits():
    resource.setrlimit(resource.RLIMIT_CPU, (25, 25))
    resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024, 512 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_FSIZE, (16 * 1024 * 1024,) * 2)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
    # libseccomp is installed in the worker image. Fail closed if unavailable.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(38, 1, 0, 0, 0) != 0:  # PR_SET_NO_NEW_PRIVS
        raise RuntimeError("Cannot restrict child privileges")
    sec = ctypes.CDLL("libseccomp.so.2", use_errno=True)
    sec.seccomp_init.argtypes = [ctypes.c_uint32]
    sec.seccomp_init.restype = ctypes.c_void_p
    sec.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    sec.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    sec.seccomp_load.argtypes = [ctypes.c_void_p]
    sec.seccomp_release.argtypes = [ctypes.c_void_p]
    ctx = sec.seccomp_init(0x7fff0000)  # SCMP_ACT_ALLOW
    if not ctx:
        raise RuntimeError("Cannot create child syscall policy")
    try:
        for name in ["socket", "socketpair", "connect", "bind", "listen", "accept", "accept4",
                     "fork", "vfork", "clone", "clone3", "ptrace", "process_vm_readv", "process_vm_writev", "mount", "umount2", "bpf"]:
            number = sec.seccomp_syscall_resolve_name(name.encode())
            if number >= 0 and sec.seccomp_rule_add(ctx, 0x50000 | errno.EPERM, number, 0) != 0:
                raise RuntimeError("Cannot restrict child syscalls")
        if sec.seccomp_load(ctx) != 0:
            raise RuntimeError("Cannot install child syscall policy")
    finally:
        sec.seccomp_release(ctx)


def run(command, args, directory, output_limit=MAX_TEXT):
    # Every invocation below chooses a fixed executable and local arguments.
    if command not in PARSER_COMMANDS:
        raise InputError("Unsupported parser")
    stdout = directory / "stdout.bin"
    stderr = directory / "stderr.bin"
    with stdout.open("wb") as out, stderr.open("wb") as err:
        child = subprocess.Popen(["/usr/bin/" + command, "-q", "-dSAFER", "-dBATCH", "-dNOPAUSE", "-dPDFSTOPONERROR", *map(str, args)], cwd=directory,
                       stdin=subprocess.DEVNULL, stdout=out, stderr=err,
                       env={"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "HOME": str(directory)},
                       preexec_fn=child_limits)
        started = time.monotonic()
        try:
            while True:
                # txtwrite emits one file per physical page. Bound their TOTAL,
                # not merely each file, including blank-page output/stderr.
                total = sum(p.stat().st_size for p in directory.iterdir() if p.name != "source.pdf" and p.is_file())
                if total > MAX_OUTPUT:
                    raise OutputTooLarge("Parser output exceeds limit")
                status = child.poll()
                if status is not None:
                    if status: raise subprocess.CalledProcessError(status, command)
                    break
                if time.monotonic() - started > 30:
                    raise subprocess.TimeoutExpired(command, 30)
                time.sleep(0.02)
        finally:
            if child.poll() is None: child.kill()
            child.wait()
    if stdout.stat().st_size > output_limit:
        raise OutputTooLarge("Parser output exceeds limit")
    return stdout.read_bytes()


PDF_METADATA = """GBPDF (r) file runpdfbegin
(GB_PAGES=) print pdfpagecount =
GBPAGE pdfpagecount le {
  GBPAGE pdfgetpage
  dup /CropBox known { dup /CropBox get } { dup /MediaBox get } ifelse
  (GB_BOX=) print ==
  dup /Rotate known { /Rotate get } { pop 0 } ifelse
  (GB_ROTATE=) print =
} if
quit"""


def metadata(source, directory, page=1):
    # Fixed interpreter program; neither document text nor caller strings can
    # become executable PostScript. The only file capability is this temp PDF.
    info = run("gs", ["-dNODISPLAY", f"--permit-file-read={source}", f"-sGBPDF={source}",
                      f"-dGBPAGE={page}", "-c", PDF_METADATA], directory, 65536).decode("utf-8", "replace")
    match = re.search(r"^GB_PAGES=(\d+)\s*$", info, re.MULTILINE)
    pages = int(match[1]) if match else 0
    if not 1 <= pages <= MAX_PAGES:
        raise InputError("PDF supports at most 300 pages")
    if page > pages:
        raise InputError("Invalid page range")
    box = re.search(r"^GB_BOX=\[([^\]\r\n]+)\]\s*$", info, re.MULTILINE)
    rotate = re.search(r"^GB_ROTATE=(-?\d+)\s*$", info, re.MULTILINE)
    try:
        coords = [float(n) for n in box[1].split()] if box else []
        if len(coords) != 4 or not all(math.isfinite(n) for n in coords):
            raise ValueError()
        width, height = coords[2]-coords[0], coords[3]-coords[1]
        angle = int(rotate[1]) % 360 if rotate else 0
        if angle not in (0, 90, 180, 270) or not 0 < width <= 1_000_000 or not 0 < height <= 1_000_000:
            raise ValueError()
    except (ValueError, OverflowError):
        raise InputError("Invalid PDF page geometry") from None
    if angle in (90, 270):
        width, height = height, width
    scale = 3000 / max(width, height)
    return pages, (max(1, round(width*scale)), max(1, round(height*scale)))


def inspect(source, directory):
    return metadata(source, directory)[0]


def process(payload):
    operation = payload.get("operation")
    if operation not in {"inspect", "text", "render", "slice"}:
        raise InputError("Unsupported PDF operation")
    url = validate_source(payload.get("source"))
    first, last = payload.get("first"), payload.get("last")
    if operation in {"render", "slice"}:
        if type(first) is not int or type(last) is not int or not 1 <= first <= last <= MAX_PAGES:
            raise InputError("Invalid page range")
        if operation == "render" and first != last:
            raise InputError("Render one page at a time")
        if operation == "slice" and last-first >= 14:
            raise InputError("Slice supports up to 14 pages")
    with tempfile.TemporaryDirectory(prefix="pdf-job-") as name:
        directory = Path(name)
        source = directory / "source.pdf"
        download(url, source)
        pages, dimensions = metadata(source, directory, first if operation == "render" else 1)
        if operation in {"inspect", "text"}:
            run("gs", ["-sDEVICE=txtwrite", "-dTextFormat=3", f"-sOutputFile={directory / 'text-%03d.txt'}", source], directory, 65536)
            results = [directory / f"text-{page:03d}.txt" for page in range(1, pages+1)]
            if not all(p.is_file() for p in results):
                raise InputError("PDF physical-page text extraction failed")
            if sum(p.stat().st_size+1 for p in results) > MAX_TEXT:
                raise OutputTooLarge("PDF text exceeds limit")
            # Preserve the existing pdftotext contract, including blank covers
            # and a final form feed. Never infer pages from text/newline counts.
            text = "".join(p.read_text(encoding="utf-8", errors="replace")+"\f" for p in results)
            return {"pageCount": pages, "text": text}
        if last > pages:
            raise InputError("Invalid page range")
        if operation == "render":
            result = directory / "page.jpg"
            run("gs", ["-sDEVICE=jpeg", "-dJPEGQ=90", f"-dFirstPage={first}", f"-dLastPage={last}",
                       "-dUseCropBox", "-dFIXEDMEDIA", "-dPDFFitPage", f"-g{dimensions[0]}x{dimensions[1]}",
                       f"-sOutputFile={result}", source], directory, 65536)
        else:
            result = directory / "slice.pdf"
            run("gs", ["-sDEVICE=pdfwrite", "-dCompatibilityLevel=1.7", f"-dFirstPage={first}",
                       f"-dLastPage={last}", f"-sOutputFile={result}", source], directory, 65536)
        if result.stat().st_size > MAX_OUTPUT:
            raise OutputTooLarge("PDF page output exceeds 12 MB")
        return {"dataBase64": base64.b64encode(result.read_bytes()).decode("ascii")}


class Handler(BaseHTTPRequestHandler):
    # The Cloud Run IAM front door authenticates every request. Never deploy
    # with allUsers/run.invoker. Application errors never log signed URLs.
    def do_POST(self):
        status = 200
        try:
            if self.path != "/parse":
                raise InputError("Unknown operation")
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 16384:
                raise InputError("Invalid request size")
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                raise InputError("Invalid request")
            result = process(payload)
        except InputError as error:
            status, result = 400, {"error": str(error)}
        except OutputTooLarge:
            status, result = 413, {"error": "OUTPUT_TOO_LARGE"}
        except (subprocess.TimeoutExpired, TimeoutError):
            status, result = 422, {"error": "PDF processing timed out"}
        except Exception:
            status, result = 422, {"error": "PDF could not be processed safely"}
        body = json.dumps(result).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    # Single-flight worker; request concurrency also restricted in Cloud Run.
    HTTPServer(("0.0.0.0", int(os.environ.get("PORT", "8080"))), Handler).serve_forever()
