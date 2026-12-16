#!/usr/bin/env python3
"""Start an isolated development stack. No production keys or rows are needed."""
import hashlib
import json
import os
from pathlib import Path
import platform
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
STATE = ROOT / '.local-dev'
POSTGRES = 'postgres@sha256:baa22e6286bf832cb147b8bb5aa9d8bc999846d69c21d11bf63f58fbeed1fa48'
NODE_IMAGE = 'node@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d'
CONTAINER = 'goodbrief-local-dev'
LABEL = 'goodbrief.local-dev'


def run(args, **kwargs):
    return subprocess.run(args, check=True, text=True, **kwargs)


def psql(sql):
    return run(['docker', 'exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', 'goodbrief_local',
                '-X', '-v', 'ON_ERROR_STOP=1', '-A', '-t', '--single-transaction'],
               input=sql, capture_output=True).stdout.strip()


def settings():
    STATE.mkdir(mode=0o700, exist_ok=True)
    path = STATE / 'settings.json'
    if path.exists():
        return json.loads(path.read_text())
    data = {'database_password': secrets.token_urlsafe(24),
            'users': [{'uid': 'local-developer', 'email': 'developer@local.test', 'password': secrets.token_urlsafe(18), 'approved': True, 'verified': True, 'admin': True},
                      {'uid': 'local-pending', 'email': 'pending@local.test', 'password': secrets.token_urlsafe(18), 'approved': False, 'verified': True, 'admin': False},
                      {'uid': 'local-unverified', 'email': 'unverified@local.test', 'password': secrets.token_urlsafe(18), 'approved': True, 'verified': False, 'admin': False}]}
    path.touch(mode=0o600)
    path.write_text(json.dumps(data, indent=2))
    return data


def prepare_database(config):
    data = STATE / 'postgres-data'
    data.mkdir(exist_ok=True)
    found = subprocess.run(['docker', 'inspect', CONTAINER], text=True, capture_output=True)
    if found.returncode == 0:
        container = json.loads(found.stdout)[0]
        if container['Config'].get('Labels', {}).get(LABEL) != 'true':
            raise RuntimeError('The existing container is not owned by this local profile')
        mounts = container.get('Mounts', [])
        if not any(m.get('Source') == str(data) and m.get('Destination') == '/var/lib/postgresql/data' for m in mounts):
            raise RuntimeError('Local database mount does not match this checkout')
        if not container['State']['Running']:
            run(['docker', 'start', CONTAINER], capture_output=True)
    else:
        environment = os.environ.copy()
        environment['POSTGRES_PASSWORD'] = config['database_password']
        run(['docker', 'run', '-d', '--name', CONTAINER, '--label', LABEL + '=true',
             '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB=goodbrief_local', '-e', 'POSTGRES_USER=postgres',
             '-p', '127.0.0.1:15434:5432', '--mount', 'type=bind,src=' + str(data) + ',dst=/var/lib/postgresql/data', POSTGRES],
            env=environment, capture_output=True)
    for _ in range(30):
        ready = subprocess.run(['docker', 'exec', CONTAINER, 'pg_isready', '-U', 'postgres', '-d', 'goodbrief_local'], capture_output=True)
        if ready.returncode == 0:
            break
        time.sleep(1)
    else:
        raise RuntimeError('Local PostgreSQL readiness timed out')
    schema = (ROOT / 'tools/dev/schema.sql').read_text()
    pronunciation_seed = (ROOT / 'tools/db/seeds/recap-pronunciations.sql').read_text()
    digest = hashlib.sha256(schema.encode()).hexdigest()
    has_marker = psql("SELECT to_regclass('_local_dev.bootstrap') IS NOT NULL;") == 't'
    if has_marker:
        if psql('SELECT schema_sha FROM _local_dev.bootstrap;') != digest:
            raise RuntimeError('Schema baseline changed; review/apply local migrations explicitly. No local data was reset.')
        print('Existing local database retained; schema checkpoint matches.', flush=True)
        return
    if psql("SELECT count(*) FROM pg_tables WHERE schemaname='public';") != '0':
        raise RuntimeError('Uninitialized marker with existing tables; refusing to overwrite local data')
    password = config['database_password']
    if not password or any(c not in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_' for c in password):
        raise RuntimeError('Unexpected local fixture password encoding')
    prefix = "CREATE ROLE goodbrief_app LOGIN NOCREATEDB NOCREATEROLE NOSUPERUSER PASSWORD '" + password + "';\n"
    prefix += 'DROP SCHEMA public; GRANT CREATE ON DATABASE goodbrief_local TO goodbrief_app; SET ROLE goodbrief_app;\n'
    suffix = "\nRESET ROLE; ALTER SCHEMA public OWNER TO postgres; REVOKE CREATE ON DATABASE goodbrief_local FROM goodbrief_app; REVOKE CREATE ON SCHEMA public FROM PUBLIC,goodbrief_app; GRANT USAGE ON SCHEMA public TO goodbrief_app; CREATE SCHEMA _local_dev; CREATE TABLE _local_dev.bootstrap(schema_sha text NOT NULL); INSERT INTO _local_dev.bootstrap VALUES ('" + digest + "');\n"
    psql(prefix + schema + "\n" + pronunciation_seed + suffix)
    print('Local database initialized from schema-only baseline; no production rows imported.', flush=True)


def main():
    config = settings()
    prepare_database(config)
    if '--database-only' in sys.argv:
        return 0
    for port in [9099, 4400, 4500, 8080, 8081]:
        with socket.socket() as connection:
            connection.settimeout(0.2)
            if connection.connect_ex(('127.0.0.1', port)) == 0:
                raise RuntimeError(f'Port{port} is already in use; no unrelated service was stopped')
    pinned_node = Path('/workspace/toolchains/node-v22.23.4-linux-x64/bin/node')
    node = os.environ.get('GOODBRIEF_NODE_BIN') or (str(pinned_node) if pinned_node.exists() else shutil.which('node'))
    if not node:
        raise RuntimeError('Node22 or newer is required for the local profile')
    firebase = os.environ.get('GOODBRIEF_FIREBASE_CLI')
    extracted = Path('/workspace/toolchains/firebase-cache/tools/lib/node_modules/firebase-tools/lib/bin/firebase.js')
    if firebase:
        auth_command = [node, firebase] if firebase.endswith('.js') else [firebase]
    elif extracted.exists():
        auth_command = [node, str(extracted)]
    elif shutil.which('firebase'):
        auth_command = [shutil.which('firebase')]
    else:
        raise RuntimeError('Install the pinned Firebase CLI as documented in docs/local-development.md')
    environment = os.environ.copy()
    for name in list(environment):
        if (any(part in name.upper() for part in ['PASSWORD', 'SECRET', 'API_KEY', 'TOKEN', 'CREDENTIAL'])
                or name.startswith(('AWS_', 'AZURE_', 'GOOGLE_', 'CLOUDSDK_', 'CLOUDFLARE_', 'IDENTITY_', 'MSI_'))
                or name in ['GCP_SERVICE_ACCOUNT_JSON', 'OIC_MANIFEST_PATH', 'FIREBASE_CONFIG']):
            environment.pop(name, None)
    environment.update({'PATH': str(Path(node).parent) + os.pathsep + environment['PATH'],
        'NODE_ENV': 'development', 'GCP_PROJECT': 'demo-goodbrief-local',
        'GOOGLE_APPLICATION_CREDENTIALS': str(STATE / 'no-production-credentials.json'),
        'FIREBASE_AUTH_EMULATOR_HOST': '127.0.0.1:9099',
        'DATABASE_URL': 'postgresql://goodbrief_app:' + config['database_password'] + '@127.0.0.1:15434/goodbrief_local',
        'API_BASE_URL': 'http://localhost:8081', 'PORT': '8081',
        'VITE_API_URL': 'http://localhost:8081', 'VITE_FIREBASE_PROJECT_ID': 'demo-goodbrief-local',
        'VITE_FIREBASE_AUTH_DOMAIN': 'localhost', 'VITE_FIREBASE_API_KEY': 'local-emulator-only',
        'XDG_CONFIG_HOME': str(STATE / 'config'), 'FIREBASE_EMULATORS_PATH': str(STATE / 'emulator-cache'),
        'FIREBASE_CLI_DISABLE_UPDATE_CHECK': 'true', 'CI': 'true'})
    for name in ['PDF_WORKER_URL', 'PROVIDER_KEYS_KMS_KEY', 'EDGE_GATE']:
        environment.pop(name, None)
    children = []
    logs = []
    def stop(_signal=None, _frame=None):
        for child in reversed(children):
            if child.poll() is None:
                try: os.killpg(child.pid, signal.SIGTERM)
                except ProcessLookupError: pass
        for child in children:
            try: child.wait(timeout=15)
            except subprocess.TimeoutExpired:
                try: os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError: pass
    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    def launch(command, name, cwd=ROOT):
        logfile = open(STATE / (name + '.log'), 'w')
        logs.append(logfile)
        process = subprocess.Popen(command, cwd=cwd, env=environment, stdout=logfile, stderr=subprocess.STDOUT, start_new_session=True)
        children.append(process)
        return process
    def wait_http(url, processes):
        for _ in range(60):
            if any(p.poll() is not None for p in processes):
                raise RuntimeError('A local service exited; inspect the ignored .local-dev logs')
            try:
                with urllib.request.urlopen(url, timeout=1): return
            except urllib.error.HTTPError as error:
                if error.code < 500: return
            except (urllib.error.URLError, TimeoutError): pass
            time.sleep(1)
        raise RuntimeError('Local HTTP readiness deadline exceeded')
    try:
        auth_args = auth_command + ['emulators:start', '--only', 'auth', '--project', 'demo-goodbrief-local',
                                   '--config', str(ROOT / 'tools/dev/firebase.json'), '--non-interactive']
        auth = launch(auth_args, 'auth', cwd=STATE)
        wait_http('http://127.0.0.1:9099/', [auth])
        run([node, str(ROOT / 'tools/dev/seed_local.mjs')], cwd=ROOT, env=environment)
        api = launch([node, str(ROOT / 'api/node_modules/tsx/dist/cli.mjs'), 'watch', 'src/index.ts'], 'api', cwd=ROOT / 'api')
        wait_http('http://127.0.0.1:8081/health', [api, auth])
        if platform.system() == 'Linux' and Path('/workspace').exists():
            environment['SWC_NATIVE_BINDING_CACHE'] = '/workspace/.native-cache'
            command = ['docker', 'run', '--rm', '--name', 'goodbrief-local-frontend', '--user', '1000:1000', '--network', 'host',
                       '--mount', 'type=bind,src=/workspace,dst=/workspace', '--workdir', str(ROOT)]
            for name in ['VITE_API_URL', 'VITE_FIREBASE_PROJECT_ID', 'VITE_FIREBASE_AUTH_DOMAIN', 'VITE_FIREBASE_API_KEY', 'SWC_NATIVE_BINDING_CACHE']:
                command += ['-e', name]
            command += [NODE_IMAGE, 'npm', 'run', 'dev', '--', '--config', 'tools/dev/vite.config.ts', '--host', '127.0.0.1', '--port', '8080', '--strictPort']
        else:
            command = ['npm', 'run', 'dev', '--', '--config', 'tools/dev/vite.config.ts', '--host', '127.0.0.1', '--port', '8080', '--strictPort']
        frontend = launch(command, 'frontend')
        wait_http('http://127.0.0.1:8080/', [auth, api, frontend])
        run([node, str(ROOT / 'tools/dev/seed_local.mjs'), '--smoke'], cwd=ROOT, env=environment)
        print('Local UI/API/PostgreSQL/Auth stack verified. Fixture login details are in ignored .local-dev/settings.json; no production credentials are used.', flush=True)
        while all(child.poll() is None for child in children): time.sleep(2)
        return 0
    finally:
        stop()
        for logfile in logs: logfile.close()


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (RuntimeError, subprocess.CalledProcessError) as error:
        # Child diagnostics stay in local ignored files; never dump environment.
        print('Local startup failed:', str(error) if isinstance(error, RuntimeError) else 'A required setup command failed', file=sys.stderr)
        raise SystemExit(1)
