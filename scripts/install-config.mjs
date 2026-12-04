// Offline, single-process CLI. Node 24 can also load the dependency-free runtime
// origin and resource checks, keeping identity and endpoint decisions identical.
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { parseArgs, parseEnv } from 'node:util';
import { podcastApiOrigin, validateOrigin, webauthnConfig } from '../api/src/lib/publicOrigins.ts';
import { resolveScheduleTimeZone } from '../api/src/lib/scheduleTimeZone.ts';

const schema = JSON.parse(readFileSync(new URL('../config/install.schema.json', import.meta.url), 'utf8'));
const properties = schema.properties;
const singleLine = new RegExp(schema.$defs.envValue.pattern, 'u');
const entries = Object.entries(properties).filter(([, rule]) => !rule['x-secret']);
const components = new Set(entries.flatMap(([, rule]) => rule['x-components']));
const credentialNames = new Set(entries.flatMap(([, rule]) => rule['x-binding']?.name ?? []));
const prefixes = new Set(['GOODBRIEF', ...Object.keys(properties).map(name => name.split('_')[0])]);

function readEnvFile(path) {
  let source;
  try {
    source = readFileSync(path, 'utf8');
  } catch {
    throw new Error('Cannot read --env-file');
  }
  const env = Object.create(null);
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    // Single-line dotenv assignments, optional export, quotes and # comments.
    // No shell evaluation, interpolation or silent skipping of malformed lines.
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:'[^']*'|"[^"]*"|`[^`]*`|(?:[^#'"`\s][^#]*)?)\s*(?:#.*)?$/.exec(line);
    if (!match || /[\0\r]/.test(line)) throw new Error(`Invalid env-file assignment on line ${index + 1}`);
    const [, name] = match;
    if (Object.hasOwn(env, name)) throw new Error(`Duplicate setting ${name} on line ${index + 1}`);
    env[name] = parseEnv(line)[name];
  }
  return env;
}

function envLine(name, value) {
  for (const quote of ['', "'", '"', '`']) {
    if (quote && value.includes(quote)) continue;
    const line = `${name}=${quote}${value}${quote}`;
    if (parseEnv(line)[name] === value) return line;
  }
  throw new Error(`Invalid deployment setting ${name}: cannot quote this value on a single dotenv line`);
}

function validate(name, value, rule, isPdfWorkerUrl) {
  // Control characters could turn a rendered setting into multiple assignments.
  if (rule.type !== 'string' || typeof value !== 'string' || !singleLine.test(value)) return false;
  if (rule.maxLength && [...value].length > rule.maxLength) return false;
  if (rule.enum && !rule.enum.includes(value)) return false;
  if (rule.pattern && !new RegExp(rule.pattern).test(value)) return false;
  switch (rule.format) {
    case undefined: return true;
    case 'https-origin':
      return Boolean(validateOrigin(name, value));
    case 'https-origin-list':
      return value.split(',').every(origin => validateOrigin(name, origin.trim()));
    case 'parser-endpoint':
      return isPdfWorkerUrl(value);
    case 'iana-time-zone':
      return Boolean(resolveScheduleTimeZone(name, value));
    case 'nonnegative-number':
      return value.trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0;
    case 'port-list':
      return value.split(',').map(port => port.trim()).every(port => /^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535);
    case 'public-link': {
      // The reader accepts relative guide links as well as public web URLs.
      const url = URL.parse(value, 'https://example.com');
      return url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
    }
    default: throw new Error('Unsupported format in install.schema.json');
  }
}

function effectiveSettings(supplied) {
  const settings = {};
  for (const [name, rule] of entries) {
    if (Object.hasOwn(supplied, name)) {
      settings[name] = supplied[name];
      continue;
    }
    if (Object.hasOwn(rule, 'default')) settings[name] = rule.default;
    const from = rule['x-default-from'];
    if (from) {
      const value = settings[from] ?? properties[from]['x-delivery-default'];
      settings[name] = rule.format === 'https-origin' ? validateOrigin(name, value) : value;
    }
    const hostOf = rule['x-default-host-of'];
    if (hostOf) settings[name] = new URL(settings[hostOf]).hostname;
    const template = rule['x-default-template'];
    if (template) {
      const [placeholder, key] = /\$\{([A-Z_]+)\}/.exec(template);
      if (settings[key]) settings[name] = template.replace(placeholder, () => settings[key]);
    }
  }
  return settings;
}

// These lookups have different historical fallbacks within a single setting.
// Show the resolved destinations without converting implicit defaults to overrides.
function destinations(raw, settings) {
  const attachments = raw.STORAGE_BUCKET_ATTACHMENTS;
  const notes = attachments ?? raw.GCS_BUCKET ?? settings.STORAGE_BUCKET_ATTACHMENTS;
  return {
    articleAttachments: attachments ?? raw.GCS_ATTACHMENTS_BUCKET ?? notes,
    publicationAttachments: attachments ?? raw.GCS_ATTACHMENTS_BUCKET ?? settings.STORAGE_BUCKET_ATTACHMENTS,
    notesAndImages: notes,
    importProcessor: raw.STORAGE_BUCKET_IMPORTS ?? raw.GCS_IMPORTS_BUCKET ?? settings.STORAGE_BUCKET_IMPORTS,
    importProxy: raw.STORAGE_BUCKET_IMPORTS ?? notes,
    apiParserInputs: settings.STORAGE_BUCKET_PARSER_INPUTS,
    parserInputs: raw.STORAGE_BUCKET_PARSER_INPUTS ?? raw.INPUT_BUCKET ?? settings.STORAGE_BUCKET_PARSER_INPUTS,
    readerOrigin: validateOrigin('APP_ORIGIN', settings.APP_ORIGIN),
    imageApiOrigin: validateOrigin('PUBLIC_API_BASE', settings.PUBLIC_API_BASE),
    deliveryApiOrigin: podcastApiOrigin(),
    readerHeadersApiOrigin: raw.VITE_API_URL
      ? validateOrigin('VITE_API_URL', raw.VITE_API_URL) : properties.VITE_API_URL['x-headers-default'],
  };
}

async function main() {
  let args;
  try {
    args = parseArgs({ allowPositionals: true, options: { component: { type: 'string' }, 'env-file': { type: 'string' } } });
  } catch {
    throw new Error('Invalid install-config arguments');
  }
  const [command] = args.positionals;
  const component = args.values.component;
  if (args.positionals.length !== 1 || !['print', 'validate', 'render'].includes(command)
      || (command === 'render' ? !components.has(component) : component !== undefined)) {
    throw new Error('Usage: install-config.mjs validate|print|render [--env-file path] (render requires --component api|recap-job|parser|reader-build|backup-job)');
  }

  const file = args.values['env-file'];
  const input = file === undefined ? process.env : readEnvFile(file);
  const supplied = Object.create(null);
  const errors = new Set();
  for (const name of Object.keys(input)) {
    if (Object.hasOwn(properties, name)) {
      if (input[name] === '') continue;
      if (properties[name]['x-secret']) errors.add(`Invalid deployment setting ${name}: use a secret reference`);
      else supplied[name] = input[name];
    } else if (Object.hasOwn(schema['x-excluded'], name)) {
      if (input[name] && (credentialNames.has(name) || file !== undefined)) {
        errors.add(`Invalid deployment setting ${name}: excluded from install config`);
      }
    } else if (file !== undefined || (/^[A-Z][A-Z0-9_]*$/.test(name) && prefixes.has(name.split('_')[0]))) {
      console.error(`Warning: unknown installation setting ${name}`);
    }
  }

  // Limit the real hosted resolvers to this invocation's input. In particular,
  // an --env-file never inherits a project, origin or emulator from the caller.
  process.env.NODE_ENV = 'production';
  // cloudResources snapshots the server zone on import. Load it with its default
  // so both supplied zones can be validated alongside all other settings below.
  delete process.env.SCHEDULE_TIME_ZONE;
  // The API writes sibling imports with the compiled .js extension. Plain Node
  // runs the TypeScript sources here, without an API build or a package loader.
  const lib = new URL('../api/src/lib/', import.meta.url).href;
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.startsWith(lib) && /^\.\/[\w-]+\.js$/.test(specifier)) {
        return nextResolve(specifier.slice(0, -3) + '.ts', context);
      }
      return nextResolve(specifier, context);
    },
  });
  const { isPdfWorkerUrl, schedulerServiceAccount } = await import('../api/src/lib/cloudResources.ts');
  const { apiIngress, loadBalancerApiUrl } = await import('../api/src/lib/apiIngress.ts');
  hook.deregister();
  for (const [name] of entries) {
    if (Object.hasOwn(supplied, name)) process.env[name] = supplied[name];
    else delete process.env[name];
  }
  for (const [name, value] of Object.entries(supplied)) {
    const property = properties[name];
    const rule = property.$ref ? { ...schema.$defs[property.$ref.split('/').pop()], ...property } : property;
    try {
      if (validate(name, value, rule, isPdfWorkerUrl)) {
        envLine(name, value);
        continue;
      }
    } catch {
      // Origin validators already report the setting name without the input.
    }
    const form = rule['x-binding'] ? 'a Secret Manager version reference'
      : rule.format ?? rule.enum?.join(' or ') ?? rule.pattern ?? 'a single-line environment value';
    errors.add(`Invalid deployment setting ${name}: expected ${form}`);
  }
  for (const check of [webauthnConfig, podcastApiOrigin]) {
    try { check(); } catch (error) { errors.add(error.message); }
  }
  try {
    if (apiIngress() === 'load-balancer') loadBalancerApiUrl();
  } catch (error) { errors.add(error.message); }
  if (supplied.GCP_PROJECT || supplied.SCHEDULER_SERVICE_ACCOUNT) {
    try { schedulerServiceAccount(supplied.GCP_PROJECT); } catch (error) {
      errors.add(supplied.SCHEDULER_SERVICE_ACCOUNT ? error.message : 'Cannot derive SCHEDULER_SERVICE_ACCOUNT from deployment setting GCP_PROJECT');
    }
  }
  if (supplied.AUTH_RECOVERY_KMS_KEY && supplied.AUTH_RECOVERY_KMS_KEY === supplied.PROVIDER_KEYS_KMS_KEY) {
    errors.add('Invalid deployment setting AUTH_RECOVERY_KMS_KEY: must differ from PROVIDER_KEYS_KMS_KEY');
  }
  if (errors.size) throw new Error([...errors].join('\n'));

  if (command === 'validate') {
    console.log('Valid installation settings');
  } else if (command === 'print') {
    const settings = effectiveSettings(supplied);
    console.log(JSON.stringify({ settings, destinations: destinations(supplied, settings) }, null, 2));
  } else {
    const lines = [];
    for (const [name, rule] of entries) {
      if (!Object.hasOwn(supplied, name) || !rule['x-components'].includes(component)) continue;
      const binding = rule['x-binding'];
      if (binding) lines.push(`# Bind ${binding.name} via ${binding.via} from ${supplied[name]}`);
      else lines.push(envLine(name, supplied[name]));
    }
    if (lines.length) console.log(lines.join('\n'));
  }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
