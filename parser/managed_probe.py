"""Credential-free compatibility proof for Google's bundled PDF engine.

Only synthetic PDFs, existing child sandbox and the unmodified Google image.
No apt/pip/native binary copy or private document/provider request.
"""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from server import child_limits


def fixture(labels=('GoodBrief first page', 'GoodBrief second page')):
    objects = [b'<< /Type /Catalog /Pages 2 0 R >>',
               b'<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>']
    assert len(labels)==2
    for index, label in enumerate(labels):
        content = f'BT /F1 12 Tf 20 100 Td ({label}) Tj ET'.encode()
        objects.extend([f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 7 0 R >> >> /Contents {4+index*2} 0 R >>'.encode(),
                        f'<< /Length {len(content)} >>\nstream\n'.encode()+content+b'\nendstream'])
    objects.append(b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
    result = bytearray(b'%PDF-1.4\n')
    offsets = []
    for i, obj in enumerate(objects, 1):
        offsets.append(len(result)); result.extend(f'{i} 0 obj\n'.encode()+obj+b'\nendobj\n')
    xref = len(result)
    result.extend(f'xref\n0 {len(objects)+1}\n0000000000 65535 f \n'.encode())
    for offset in offsets: result.extend(f'{offset:010d} 00000 n \n'.encode())
    result.extend(f'trailer\n<< /Size {len(objects)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode())
    return bytes(result)


def run(args, directory):
    with (directory/'stdout').open('wb') as out, (directory/'stderr').open('wb') as err:
        p = subprocess.run(['/usr/bin/gs','-q','-dSAFER','-dBATCH','-dNOPAUSE',*args],
                           cwd=directory, env={'PATH':'/usr/bin:/bin','LANG':'C.UTF-8','HOME':str(directory)},
                           stdin=subprocess.DEVNULL, stdout=out, stderr=err,
                           preexec_fn=child_limits, timeout=30)
    if p.returncode:
        # This probe processes only the repository-owned synthetic fixture.
        raise RuntimeError(f'Probe failed {p.returncode}: '+(directory/'stdout').read_text(errors='replace')[-2000:]+' '+(directory/'stderr').read_text(errors='replace')[-1000:])
    return (directory/'stdout').read_bytes()


def main():
    assert shutil.which('gs') == '/usr/bin/gs', 'Google base must supply the engine'
    with tempfile.TemporaryDirectory(prefix='managed-pdf-probe-') as name:
        d=Path(name); source=d/'source.pdf'; source.write_bytes(fixture())
        info=run(['-dNODISPLAY',f'--permit-file-read={source}',f'-sGBPDF={source}',
                  '-c','GBPDF (r) file runpdfbegin (GB_PAGES=) print pdfpagecount = 1 pdfgetpage /MediaBox get == quit'],d)
        print('PAGE_METADATA',info.decode().strip())
        assert b'GB_PAGES=2' in info
        text=d/'text.txt'
        run(['-dPDFSTOPONERROR','-sDEVICE=txtwrite','-dTextFormat=3',f'-sOutputFile={text}',str(source)],d)
        assert 'GoodBrief first page' in text.read_text() and 'GoodBrief second page' in text.read_text()
        image=d/'page.jpg'
        run(['-dPDFSTOPONERROR','-sDEVICE=jpeg','-dJPEGQ=90','-dFirstPage=1','-dLastPage=1',
             '-dFIXEDMEDIA','-dPDFFitPage','-g1500x1000',f'-sOutputFile={image}',str(source)],d)
        assert image.read_bytes().startswith(b'\xff\xd8')
        sliced=d/'slice.pdf'
        run(['-dPDFSTOPONERROR','-sDEVICE=pdfwrite','-dFirstPage=2','-dLastPage=2',
             f'-sOutputFile={sliced}',str(source)],d)
        assert sliced.read_bytes().startswith(b'%PDF-')
        run(['-sDEVICE=txtwrite','-dTextFormat=3',f'-sOutputFile={text}',str(sliced)],d)
        assert 'GoodBrief second page' in text.read_text() and 'GoodBrief first page' not in text.read_text()
        p=subprocess.run([sys.executable,'-c','import socket; socket.socket()'],capture_output=True,
                         env={'PATH':'/usr/bin:/bin'},preexec_fn=child_limits,timeout=5)
        assert p.returncode and b'Operation not permitted' in p.stderr
        # Fixed interpreter code cannot use the engine to read unrelated files.
        try:
            run(['-dNODISPLAY','-c','(/etc/passwd) (r) file closefile quit'],d)
        except RuntimeError: pass
        else: raise AssertionError('Ghostscript SAFER did not deny unrelated file access')
    print('Google-owned PDF engine: count/text/render/slice, child network denial and SAFER file denial verified')


if __name__=='__main__': main()
