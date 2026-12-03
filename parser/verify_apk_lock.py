"""Standard-library package graph check; no network or package installation.

Exact versions prevent floating repository dependencies. Alpine signatures still
authenticate APKs; this is not a separate byte hash or hermetic-build claim.
"""
import json
from pathlib import Path
import re
import sys


def read_lock(path):
    pairs = json.loads(Path(path).read_text(), object_pairs_hook=lambda values: values)
    if not isinstance(pairs, list) or not pairs:
        raise ValueError('Empty/invalid APK lock')
    result = {}
    for name, version in pairs:
        if not isinstance(name, str) or not isinstance(version, str) or name in result:
            raise ValueError('Invalid/duplicate APK package')
        if not re.fullmatch(r'[A-Za-z0-9_.+\-]+', name) or not re.fullmatch(r'[A-Za-z0-9_.+~:\-]+', version):
            raise ValueError('Unsafe APK lock entry')
        result[name] = version
    return result


def installed_packages(raw):
    result = {}
    for record in raw.strip().split('\n\n'):
        fields = dict(line.split(':', 1) for line in record.splitlines() if ':' in line)
        name, version = fields['P'], fields['V']
        if name in result:
            raise ValueError('Duplicate installed APK package')
        result[name] = version
    return result


def verify(expected, actual):
    drift = sorted(name for name in expected.keys() | actual.keys() if expected.get(name) != actual.get(name))
    if drift:
        raise ValueError('Unreviewed APK package drift: ' + ', '.join(drift[:30]))


if __name__ == '__main__':
    mode, path = sys.argv[1:]
    expected = read_lock(path)
    if mode == 'args':
        # Virtual package belongs to the immutable Python base. Our separately
        # hash-verified SQLite backport is installed locally before runtime APKs.
        print(' '.join(f'{name}={version}' for name, version in sorted(expected.items())
                       if not name.startswith('.') and name != 'sqlite-libs'))
    elif mode == 'check':
        verify(expected, installed_packages(Path('/lib/apk/db/installed').read_text()))
        print(json.dumps({'goodbrief_apk_pin_check': 'passed', 'packages': len(expected)}))
    else:
        raise ValueError('Expected args or check')
