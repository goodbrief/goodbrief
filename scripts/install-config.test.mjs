import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { parseEnv } from 'node:util';
import ts from 'typescript';
import * as cloud from '../api/src/lib/cloudResources.ts';
import { apiIngress } from '../api/src/lib/apiIngress.ts';
import { resolveScheduleTimeZone } from '../api/src/lib/scheduleTimeZone.ts';
import * as origins from '../api/src/lib/publicOrigins.ts';
import { configuredImportUploadBucket, proxyBucket, storageBuckets } from '../api/src/lib/storageBuckets.ts';
import { requiredEnv } from '../api/src/lib/deploymentEnv.ts';
import { SERVICE_SECRET_NAMES } from '../api/src/lib/secrets.ts';
import { corsOrigin } from '../api/src/lib/corsPolicy.ts';
import { isRecapJob } from '../api/src/lib/recapJobs.ts';

const root = join(import.meta.dirname, '..');
const example = join(root, 'config/install.example.env');
const schema = JSON.parse(readFileSync(join(root, 'config/install.schema.json'), 'utf8'));
const props = schema.properties;
const cli = (args, env = {}) => spawnSync(process.execPath, [join(root, 'scripts/install-config.mjs'), ...args],
  { env, encoding: 'utf8' });

function stdout(args, env) {
  const result = cli(args, env);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function withRuntime(env, run) {
  const original = process.env;
  process.env = { ...env };
  try { return run(); } finally { process.env = original; }
}

const hosted = {
  GCP_PROJECT: 'example-project',
  API_BASE_URL: 'https://api-app.goodbrief.co',
  CLOUD_RUN_API_URL: 'https://origin.example.com',
  CLOUD_SQL_CONNECTION_NAME: 'example-project:europe-west6:example-instance',
};

function parserBucket(env) {
  return execFileSync('python3', ['-B', '-c', 'from server import parser_input_bucket; print(parser_input_bucket())'],
    { cwd: join(root, 'parser'), env, encoding: 'utf8' }).trim();
}

function assertRuntime(raw, profile) {
  const { settings, destinations } = JSON.parse(stdout(['print'], raw));
  withRuntime(profile, () => {
    assert.equal(apiIngress(), settings.API_INGRESS);
    for (const name of ['SCHEDULE_TIME_ZONE', 'VITE_SCHEDULE_TIME_ZONE']) {
      assert.equal(resolveScheduleTimeZone(name, profile[name]), settings[name]);
    }
    assert.equal(cloud.cloudRegion(), settings.GCP_REGION);
    assert.equal(cloud.storyTasksQueue(), settings.STORY_TASKS_QUEUE);
    assert.equal(cloud.recapJobName(), settings.RECAP_JOB_NAME);
    assert.equal(cloud.backupApiEnabled(), settings.BACKUP_API_ENABLED === 'true');
    const numbered = `https://${settings.PDF_WORKER_SERVICE}-123.${settings.GCP_REGION}` + '.run.app';
    assert.equal(cloud.isPdfWorkerUrl(numbered), true);
    assert.equal(cloud.isPdfWorkerUrl(numbered + '/extra'), false);
    if (raw.GCP_PROJECT) assert.equal(cloud.schedulerServiceAccount(raw.GCP_PROJECT), settings.SCHEDULER_SERVICE_ACCOUNT);
    assert.equal(storageBuckets.articleAttachments(), destinations.articleAttachments);
    assert.equal(storageBuckets.attachments(), destinations.publicationAttachments);
    assert.equal(storageBuckets.notesAndImages(), destinations.notesAndImages);
    assert.equal(storageBuckets.imports(), destinations.importProcessor);
    assert.equal(storageBuckets.parserInputs(), destinations.apiParserInputs);
    assert.equal(storageBuckets.audio(), settings.STORAGE_BUCKET_AUDIO);
    assert.equal(storageBuckets.backups(), settings.STORAGE_BUCKET_BACKUPS);
    assert.equal(storageBuckets.recoveryVault(), settings.STORAGE_BUCKET_RECOVERY_VAULT);
    assert.equal(proxyBucket('imports'), destinations.importProxy);
    assert.equal(proxyBucket('note-attachments'), destinations.notesAndImages);
    assert.equal(configuredImportUploadBucket(), raw.STORAGE_BUCKET_IMPORTS || undefined);
    assert.equal(origins.readerOrigin(), destinations.readerOrigin);
    assert.equal(origins.imageApiOrigin(), destinations.imageApiOrigin);
    assert.equal(origins.deliveryApiOrigin(), destinations.deliveryApiOrigin);
    assert.equal(origins.podcastApiOrigin(), destinations.deliveryApiOrigin);
    assert.deepEqual(origins.readerOrigins(), [settings.APP_ORIGIN, ...(settings.ADDITIONAL_READER_ORIGINS
      ? settings.ADDITIONAL_READER_ORIGINS.split(',').map(x => x.trim()) : [])]);
    assert.equal(origins.webauthnConfig().rpID, settings.WEBAUTHN_RP_ID);
    assert.equal(corsOrigin(settings.APP_ORIGIN), settings.APP_ORIGIN);
    assert.equal(corsOrigin(settings.APP_ORIGIN + '.example.com'), null);
  });
  assert.equal(parserBucket(profile), destinations.parserInputs);
  return settings;
}

test('schema defaults match runtime defaults with an empty environment', () => {
  const settings = assertRuntime({}, {});
  for (const [name, rule] of Object.entries(props)) {
    if (Object.hasOwn(rule, 'default')) assert.equal(settings[name], rule.default, name);
  }
  withRuntime({}, () => {
    assert.equal(origins.publicApiOrigin(), 'http://localhost:8080');
    assert.equal(origins.publicAppOrigin(), 'http://localhost:8080');
    assert.equal(settings.API_BASE_URL, undefined);
    for (const name of ['GCP_PROJECT', 'CLOUD_RUN_API_URL', 'AUTH_RECOVERY_KMS_KEY', 'ADMIN_ALERT_EMAIL', 'SIGNUP_APPROVAL_EMAIL']) {
      assert.equal(settings[name], undefined);
      assert.throws(() => requiredEnv(name), new RegExp(name));
    }
  });
  withRuntime({ NODE_ENV: 'production' }, () => assert.throws(origins.publicApiOrigin, /API_BASE_URL/));
  assert.equal(settings.VITE_API_URL, '');
  assert.equal(props.VITE_API_URL['x-headers-default'], origins.DEFAULT_PUBLIC_API_ORIGIN);
});

test('today’s hosted configuration preserves the previous resources, identities, origins, buckets, schedule zones and ingress', () => {
  const settings = assertRuntime(hosted, { ...hosted, NODE_ENV: 'production' });
  const account = 'goodbrief-api@' + hosted.GCP_PROJECT + '.iam.gserviceaccount.com';
  assert.deepEqual([
    settings.GCP_REGION, settings.STORY_TASKS_QUEUE, settings.RECAP_JOB_NAME, settings.PDF_WORKER_SERVICE,
    settings.SCHEDULER_SERVICE_ACCOUNT, settings.STORAGE_BUCKET_ATTACHMENTS, settings.STORAGE_BUCKET_IMPORTS,
    settings.STORAGE_BUCKET_PARSER_INPUTS, settings.STORAGE_BUCKET_AUDIO, settings.STORAGE_BUCKET_BACKUPS,
    settings.STORAGE_BUCKET_RECOVERY_VAULT, settings.BACKUP_API_ENABLED,
    settings.SCHEDULE_TIME_ZONE, settings.VITE_SCHEDULE_TIME_ZONE, settings.API_INGRESS,
  ], ['europe-west6', 'goodbrief-stories', 'goodbrief-recap-worker', 'goodbrief-parser', account,
    'goodbrief-attachments', 'goodbrief-imports', 'goodbrief-parser-inputs', 'goodbrief-podcast',
    'goodbrief-backups', 'goodbrief-recovery-vault', 'true', 'Europe/Zurich', 'Europe/Zurich', 'edge-worker']);
  const rendered = parseEnv(stdout(['render', '--component', 'api'], hosted));
  assert.deepEqual(rendered, hosted);
  withRuntime({ ...rendered, NODE_ENV: 'production', CLOUD_RUN_JOB: 'goodbrief-recap-worker' }, () => {
    assert.equal(origins.publicAppOrigin(), 'https://app.goodbrief.co');
    assert.equal(origins.publicApiOrigin(), hosted.API_BASE_URL);
    assert.deepEqual(origins.webauthnConfig(), { rpID: 'app.goodbrief.co', origins: ['https://app.goodbrief.co'] });
    assert.equal(isRecapJob(), true);
    assert.equal(requiredEnv('CLOUD_RUN_API_URL'), hosted.CLOUD_RUN_API_URL);
  });
});

test('render preserves legacy bucket precedence and presence-sensitive import routing', () => {
  const legacy = { GCS_BUCKET: 'example-notes', GCS_ATTACHMENTS_BUCKET: 'example-attachments',
    GCS_IMPORTS_BUCKET: 'example-imports', INPUT_BUCKET: 'example-parser-inputs' };
  for (const raw of [legacy, { ...legacy, STORAGE_BUCKET_IMPORTS: 'example-new-imports',
    STORAGE_BUCKET_ATTACHMENTS: 'example-new-attachments', STORAGE_BUCKET_PARSER_INPUTS: 'example-new-inputs' }]) {
    assertRuntime(raw, raw);
    const api = parseEnv(stdout(['render', '--component', 'api'], raw));
    withRuntime(api, () => {
      assert.equal(proxyBucket('imports'), raw.STORAGE_BUCKET_IMPORTS ?? raw.GCS_BUCKET);
      assert.equal(storageBuckets.imports(), raw.STORAGE_BUCKET_IMPORTS ?? raw.GCS_IMPORTS_BUCKET);
    });
    assert.equal(parserBucket(parseEnv(stdout(['render', '--component', 'parser'], raw))),
      raw.STORAGE_BUCKET_PARSER_INPUTS ?? raw.INPUT_BUCKET);
  }
});

test('hosted database pool, owner, usage caps and credential policy match contract defaults', async t => {
  // Import the cached pool and module-level owner only after isolating the test environment.
  const original = process.env;
  try {
    process.env = { ...hosted, NODE_ENV: 'production' };
    const settings = JSON.parse(stdout(['print'], hosted)).settings;
    const { getPool } = await import('../api/src/lib/db.ts');
    const pool = getPool();
    assert.equal(pool.options.user, settings.DB_USER);
    assert.equal(pool.options.database, settings.DB_NAME);
    assert.equal(pool.options.host, settings.DB_HOST);
    // llmCapStatus also reads the day's consumption. Isolate that database
    // query while exercising the real cap parsing and cache.
    t.mock.method(pool, 'query', async () => ({ rows: [{ t: 0 }] }));
    const { OWNER_USER_ID } = await import('../api/src/lib/llmCredentials.ts');
    assert.equal(OWNER_USER_ID, settings.OWNER_USER_ID);
    const { assertLLMBudget, llmCapStatus } = await import('../api/src/lib/llmUsage.ts');
    const executor = { query: async () => ({ rows: [{}] }) };
    assert.deepEqual(await llmCapStatus(), { daily_cap: Number(settings.LLM_DAILY_TOKEN_CAP),
      user_monthly_cap: Number(settings.LLM_USER_MONTHLY_TOKEN_CAP), global_tokens_today: 0 });
    await assertLLMBudget({ keySource: 'global', estimatedTokens: 100 }, executor);
    process.env.LLM_DAILY_TOKEN_CAP = '10';
    process.env.LLM_USER_MONTHLY_TOKEN_CAP = '42';
    assert.deepEqual(await llmCapStatus(), { daily_cap: 10, user_monthly_cap: 42, global_tokens_today: 0 });
    await assert.rejects(assertLLMBudget({ keySource: 'global', estimatedTokens: 100 }, executor), /daily token cap/);
    const { decryptProviderKey } = await import('../api/src/lib/providerKeyEncryption.ts');
    assert.equal(settings.REQUIRE_ENCRYPTED_PROVIDER_KEYS, 'false');
    assert.equal(await decryptProviderKey('example-user', 'example-field', 'fixture'), 'fixture');
    process.env.REQUIRE_ENCRYPTED_PROVIDER_KEYS = 'true';
    await assert.rejects(decryptProviderKey('example-user', 'example-field', 'fixture'));
    await pool.end();
  } finally { process.env = original; }
});

test('component renders and the example file use only explicit bindings from the selected source', () => {
  const env = parseEnv(readFileSync(example, 'utf8'));
  const fromFile = ['--env-file', example];
  assert.match(stdout(['validate', ...fromFile], { DB_PASSWORD: 'unused-marker' }), /Valid/);
  assert.equal(stdout(['print', ...fromFile], { APP_ORIGIN: 'malformed', SCHEDULE_TIME_ZONE: 'Invalid/Zone',
    API_INGRESS: 'invalid' }), stdout(['print'], env));
  for (const component of ['api', 'parser', 'reader-build', 'recap-job', 'backup-job']) {
    const rendered = stdout(['render', '--component', component, ...fromFile]);
    const expected = Object.keys(env).filter(name => props[name]['x-components'].includes(component));
    assert.deepEqual(Object.keys(parseEnv(rendered)).sort(), expected.filter(name => !props[name]['x-binding']).sort());
    for (const name of expected.filter(name => props[name]['x-binding'])) assert.ok(rendered.includes(env[name]));
    if (component === 'parser') assert.deepEqual(parseEnv(rendered), { STORAGE_BUCKET_PARSER_INPUTS: env.STORAGE_BUCKET_PARSER_INPUTS });
    if (component === 'backup-job') assert.deepEqual(Object.keys(parseEnv(rendered)).sort(),
      ['AUTH_RECOVERY_KMS_KEY','GCP_PROJECT','PROVIDER_KEYS_KMS_KEY','STORAGE_BUCKET_BACKUPS','STORAGE_BUCKET_RECOVERY_VAULT']);
    if (component === 'reader-build') assert.ok(Object.keys(parseEnv(rendered)).every(name => name.startsWith('VITE_')));
  }
});

test('reader builds keep the newsletter domain when an installation still supplies the retired shared domain', () => {
  const reader = { VITE_DEFAULT_NEWSLETTER_DOMAIN: 'mail.example.com' };
  const result = cli(['render', '--component', 'reader-build'], { ...reader, VITE_SHARED_DOMAIN: 'example.com' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(parseEnv(result.stdout), reader);
  assert.match(result.stderr, /Warning: unknown installation setting VITE_SHARED_DOMAIN/);
});

test('empty values are unset and overrides match the real feature resolvers', () => {
  const empty = Object.fromEntries(Object.keys(props).map(key => [key, '']));
  assert.equal(stdout(['print'], empty), stdout(['print']));
  assert.equal(stdout(['render', '--component', 'api'], empty), '');
  const raw = { ...hosted, APP_ORIGIN: 'https://reader.example.com', WEBAUTHN_RP_ID: 'example.com',
    ADDITIONAL_READER_ORIGINS: 'https://example.com, https://other.example.com', PUBLIC_API_BASE: 'https://images.example.com',
    RECAP_JOB_NAME: 'example-recap', GCP_REGION: 'us-central1', STORY_TASKS_QUEUE: 'Example-queue', PDF_WORKER_SERVICE: 'example-parser',
    PDF_WORKER_URL: 'https://example-parser-123.us-central1' + '.run.app', BACKUP_API_ENABLED: 'false' };
  assertRuntime(raw, { ...raw, NODE_ENV: 'production' });
});

test('ingress and independent server and reader zones render only for their consumers', () => {
  const ingress = { API_INGRESS: 'load-balancer', API_BASE_URL: 'https://api.example.com' };
  const server = { SCHEDULE_TIME_ZONE: 'America/New_York' };
  const reader = { VITE_SCHEDULE_TIME_ZONE: 'Asia/Tokyo' };
  const raw = { ...ingress, ...server, ...reader };
  assertRuntime(raw, raw);
  for (const [component, expected] of Object.entries({
    api: { ...ingress, ...server }, 'recap-job': { ...server, API_BASE_URL: ingress.API_BASE_URL },
    'reader-build': reader, parser: {}, 'backup-job': {},
  })) assert.deepEqual(parseEnv(stdout(['render', '--component', component], raw)), expected, component);
  assert.equal(JSON.parse(stdout(['print'], server)).settings.VITE_SCHEDULE_TIME_ZONE, 'Europe/Zurich');
});

test('load-balancer ingress requires an explicit public API origin outside run.app', () => {
  for (const origin of [undefined, '', 'https://example-api.' + 'run.app']) {
    const env = { API_INGRESS: 'load-balancer' };
    if (origin !== undefined) env.API_BASE_URL = origin;
    const result = cli(['validate'], env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid deployment setting API_BASE_URL/);
    assert.equal(result.stdout, '');
  }
});

test('render keeps the exact hosted OIDC audience and the existing production edge-gate decision', async t => {
  const native = 'https://origin.example.com/';
  const api = parseEnv(stdout(['render', '--component', 'api'], { ...hosted, CLOUD_RUN_API_URL: native }));
  assert.equal(api.CLOUD_RUN_API_URL, native);
  assert.equal(Object.hasOwn(api, 'EDGE_GATE'), false);
  // The API keeps a periodic auth-cache sweep alive while serving requests.
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { edgeGate } = await import('../api/src/middleware/edgeGate.ts');
  const context = { req: { header: () => undefined, method: 'GET', url: hosted.API_BASE_URL },
    json: (_, status) => status };
  for (const mode of [undefined, '', props.EDGE_GATE.default, 'monitor']) {
    const response = await withRuntime({ ...api, NODE_ENV: 'production', ...(mode === undefined ? {} : { EDGE_GATE: mode }) },
      () => edgeGate(context, () => 200));
    assert.equal(response, mode === 'monitor' ? 200 : 404);
  }
});

test('invalid settings fail together, identify each setting and produce no partial output', () => {
  const bad = { RECAP_MODULES: 'shadow', GCP_REGION: 'bad', STORY_TASKS_QUEUE: 'bad?', PDF_WORKER_SERVICE: 'Bad', PDF_WORKER_URL: 'https://other.example.com',
    SCHEDULER_SERVICE_ACCOUNT: 'bad', BACKUP_API_ENABLED: 'enabled', STORAGE_BUCKET_AUDIO: '127.0.0.1',
    STORAGE_BUCKET_PARSER_INPUTS: 'goog-example', GCS_BUCKET: 'bad-g00gle-name', API_BASE_URL: 'https://api.example.com/a/..',
    ADDITIONAL_READER_ORIGINS: 'https://reader.example.com,', PROVIDER_KEYS_KMS_KEY: '/key', LLM_DAILY_TOKEN_CAP: 'NaN',
    SAFE_FETCH_ALLOWED_PORTS: '0', VITE_API_URL: 'http://localhost', DB_USER: 'invalid\nsetting',
    API_INGRESS: 'monitor', SCHEDULE_TIME_ZONE: '+05:30', VITE_SCHEDULE_TIME_ZONE: 'Invalid/Zone' };
  const result = cli(['print'], bad);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  for (const key of Object.keys(bad)) assert.match(result.stderr, new RegExp(`Invalid deployment setting ${key}:`));
  for (const raw of [
    { WEBAUTHN_RP_ID: 'example.com' }, { APP_ORIGIN: 'https://localhost' },
    { PDF_WORKER_URL: 'https://example-parser-123.us-central1' + '.run.app' },
    { API_BASE_URL: 'https://goodbrief-api-test.a' + '.run.app' },
    { AUTH_RECOVERY_KMS_KEY: 'projects/your-project-id/locations/test/keyRings/test/cryptoKeys/test',
      PROVIDER_KEYS_KMS_KEY: 'projects/your-project-id/locations/test/keyRings/test/cryptoKeys/test' },
  ]) {
    const rejected = cli(['validate'], raw);
    assert.equal(rejected.status, 1);
    assert.ok(rejected.stderr.includes(Object.keys(raw)[0]));
  }
});

test('raw secrets never reach stdout or diagnostics and references are never rendered as credentials', () => {
  const marker = 'synthetic-value-do-not-display';
  const refs = Object.entries(props).filter(([, rule]) => rule['x-binding']);
  for (const [name, rule] of refs) assert.equal(rule.$ref, '#/$defs/secretRef', name);
  const raw = Object.fromEntries(refs.map(([, rule]) => [rule['x-binding'].name, marker]));
  assert.deepEqual(refs.filter(([, rule]) => rule['x-binding'].via === 'mount')
    .map(([, rule]) => rule['x-binding'].name).sort(), [...SERVICE_SECRET_NAMES].sort());
  for (const name of Object.keys(raw)) assert.equal(schema['x-excluded'][name]['x-secret'], true);
  const badRefs = Object.fromEntries(refs.map(([name]) => [name, marker]));
  for (const input of [raw, badRefs]) {
    for (const args of [['validate'], ['print'], ['render', '--component', 'api']]) {
      const result = cli(args, input);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.ok(!result.stderr.includes(marker));
      for (const name of Object.keys(input)) assert.ok(result.stderr.includes(name));
    }
  }
  const ref = 'projects/your-project-id/secrets/example-db/versions/1';
  const input = { DB_PASSWORD_SECRET_REF: ref, GOODBRIEF_UNRECOGNIZED: marker };
  const result = cli(['print'], input);
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).settings.DB_PASSWORD_SECRET_REF, ref);
  assert.match(result.stderr, /Warning: unknown installation setting GOODBRIEF_UNRECOGNIZED/);
  assert.ok(!(result.stdout + result.stderr).includes(marker));
  assert.equal(stdout(['render', '--component', 'api'], input), `# Bind DB_PASSWORD via environment from ${ref}\n`);
});

test('dotenv diagnostics identify malformed or duplicate assignments without quoting input', t => {
  const dir = mkdtempSync(join(tmpdir(), 'install-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'input');
  for (const content of ['extra synthetic-marker', 'DB_USER="synthetic-marker', 'DB_USER=x\0synthetic-marker',
    'DB_USER=x\nDB_USER=synthetic-marker']) {
    writeFileSync(file, content);
    const result = cli(['print', '--env-file', file]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /line [12]/);
    assert.ok(!result.stderr.includes('synthetic-marker'));
  }
  writeFileSync(file, "export DB_USER = 'Example # team' # comment\r\n");
  assert.deepEqual(parseEnv(stdout(['render', '--component', 'api', '--env-file', file])), { DB_USER: 'Example # team' });
});

test('deployment settings tables list the documented schema groups', () => {
  const docs = readFileSync(join(root, 'docs-site/src/content/docs/self-host/deployment-settings.md'), 'utf8');
  const rows = new Set(Array.from(docs.matchAll(/^\| `([A-Z_]+)` \|/gm), match => match[1]));
  for (const name of rows) assert.ok(Object.hasOwn(props, name), name);
  const documented = Object.keys(props).filter(name => name.startsWith('STORAGE_BUCKET_') || props[name]['x-group'] === 'origins');
  for (const name of [...documented, 'VITE_API_URL', 'PDF_WORKER_SERVICE', 'RECAP_JOB_NAME',
    'GCP_REGION', 'STORY_TASKS_QUEUE', 'SCHEDULER_SERVICE_ACCOUNT']) assert.ok(rows.has(name), name);
});

test('public guides use installation-specific cloud resource examples', () => {
  const settings = Object.entries(props).filter(([name]) => name.startsWith('STORAGE_BUCKET_')
    || ['STORY_TASKS_QUEUE', 'PDF_WORKER_SERVICE', 'RECAP_JOB_NAME', 'SCHEDULER_SERVICE_ACCOUNT'].includes(name));
  for (const dir of ['docs', 'docs-site/src/content/docs']) {
    const base = join(root, dir);
    for (const file of readdirSync(base, { recursive: true }).filter(file => file.endsWith('.md'))) {
      const content = readFileSync(join(base, file), 'utf8');
      for (const [name, spec] of settings) {
        const resource = spec.default ?? spec['x-default-template'].split('@')[0] + '@';
        assert.ok(!content.includes(resource), `${dir}/${file} should use a placeholder for ${name}`);
      }
    }
  }
});

test('all environment reads are covered by config/install.schema.json or its explained exclusions', () => {
  const seen = new Set();
  const missing = new Set();
  function record(name, path) {
    seen.add(name);
    if (!Object.hasOwn(props, name) && !Object.hasOwn(schema['x-excluded'], name)) missing.add(`${path}: ${name}`);
  }
  // Dynamic lookups here are fed by the literal helper arguments below. In
  // secrets.ts the authoritative list is SERVICE_SECRET_NAMES, including mounts.
  const dynamic = {
    'api/src/lib/cloudResources.ts': ['name'], 'api/src/lib/publicOrigins.ts': ['name'],
    'api/src/lib/deploymentEnv.ts': ['name'], 'api/src/lib/llmUsage.ts': ['name'],
    'api/src/lib/secrets.ts': ['name'], 'api/src/lib/storageBuckets.ts': ['name', 'source'],
  };
  const helpers = new Set(['requiredEnv', 'setting', 'resolveBucket', 'numEnv']);
  for (const name of SERVICE_SECRET_NAMES) record(name, 'api/src/lib/secrets.ts');
  function inspectSource(path) {
    const source = ts.createSourceFile(path, readFileSync(join(root, path), 'utf8'), ts.ScriptTarget.Latest, true);
    function visit(node) {
      if (ts.isCallExpression(node) && node.expression.getText() === 'getSecret'
          && ts.isStringLiteralLike(node.arguments[0])) record(node.arguments[0].text, path);
      if (ts.isCallExpression(node) && node.expression.getText() === 'loadEnv'
          && ts.isVariableDeclaration(node.parent) && ts.isObjectBindingPattern(node.parent.name)) {
        for (const element of node.parent.name.elements) record((element.propertyName ?? element.name).getText(), path);
      }
      if (ts.isCallExpression(node) && helpers.has(node.expression.getText())) {
        const args = node.expression.getText() === 'resolveBucket' ? node.arguments : node.arguments.slice(0, 1);
        for (const arg of args) {
          if (ts.isStringLiteralLike(arg)) record(arg.text, path);
          else missing.add(`${path}: untracked dynamic setting argument`);
        }
      }
      if ((ts.isPropertyAccessExpression(node) && node.name.text === 'env'
          || ts.isElementAccessExpression(node) && node.argumentExpression.text === 'env')
          && ['process', 'import.meta'].includes(node.expression.getText())) {
        const use = node.parent;
        if (ts.isPropertyAccessExpression(use)) record(use.name.text, path);
        else if (ts.isElementAccessExpression(use) && ts.isStringLiteralLike(use.argumentExpression)) record(use.argumentExpression.text, path);
        else if (ts.isElementAccessExpression(use) && dynamic[path]?.includes(use.argumentExpression.getText())) { /* covered by the helper calls */ }
        else if (ts.isVariableDeclaration(use) && ts.isObjectBindingPattern(use.name)) {
          for (const element of use.name.elements) record((element.propertyName ?? element.name).getText(), path);
        } else if (!path.endsWith('.test.ts') && !path.endsWith('.test.tsx')) missing.add(`${path}: untracked use of the environment`);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory() && entry.name !== 'personal') walk(path);
      if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(path)) inspectSource(relative(root, path));
    }
  }
  walk(join(root, 'api/src'));
  walk(join(root, 'src'));
  inspectSource('vite.config.ts');
  // Follow the parser's loop over the canonical and legacy bucket variables.
  // A new indirect lookup must teach this guard how to enumerate its inputs.
  const python = String.raw`
import ast
from pathlib import Path
for path in Path('parser').rglob('*.py'):
    tree = ast.parse(path.read_text())
    for node in ast.walk(tree):
        arg = None
        if isinstance(node, ast.Call) and ast.unparse(node.func) in ('os.environ.get', 'os.getenv'):
            arg = node.args[0]
        if isinstance(node, ast.Subscript) and ast.unparse(node.value) == 'os.environ':
            arg = node.slice
        if arg is None:
            continue
        if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
            print(arg.value)
            continue
        for loop in ast.walk(tree):
            if (isinstance(loop, ast.For) and isinstance(loop.iter, (ast.Tuple, ast.List))
                    and ast.unparse(loop.target) == ast.unparse(arg) and node in ast.walk(loop)):
                for item in loop.iter.elts:
                    print(item.value if isinstance(item, ast.Constant) else 'untracked dynamic parser input')
                break
        else:
            print('untracked dynamic parser input')
`;
  const parserReads = execFileSync('python3', ['-B', '-c', python], { cwd: root, encoding: 'utf8' }).trim();
  for (const name of parserReads.split('\n')) record(name, 'parser');
  assert.deepEqual([...missing], [], 'Add new settings to config/install.schema.json or document an exclusion:\n' + [...missing].join('\n'));
  for (const [name, rule] of Object.entries(props)) {
    assert.ok(seen.has(rule['x-binding']?.name ?? name), `No runtime read for ${name}`);
  }
});

test('recap modules default on and render independently of the retired adapter setting', () => {
  const legacyEnv = { ADAPTER_ENGINE: 'shadow' };
  const { settings } = JSON.parse(stdout(['print'], legacyEnv));
  assert.equal(settings.RECAP_MODULES, 'on');
  assert.ok(!Object.hasOwn(settings, 'ADAPTER_ENGINE'));
  for (const component of ['api', 'recap-job']) {
    const args = ['render', '--component', component];
    assert.equal(stdout(args, legacyEnv), '');
    for (const mode of ['on', 'off']) {
      const rendered = parseEnv(stdout(args, { ...legacyEnv, RECAP_MODULES: mode }));
      assert.deepEqual(rendered, { RECAP_MODULES: mode });
    }
  }
});
