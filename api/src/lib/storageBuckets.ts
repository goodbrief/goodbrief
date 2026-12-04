import { invalidDeploymentSetting } from "./cloudResources.js";

// Resolve physical names at the point of use. The attachment clients historically
// used different environment variables even though they shared a default bucket.
const defaults = {
  STORAGE_BUCKET_ATTACHMENTS: "goodbrief-attachments",
  STORAGE_BUCKET_IMPORTS: "goodbrief-imports",
  STORAGE_BUCKET_PARSER_INPUTS: "goodbrief-parser-inputs",
  STORAGE_BUCKET_AUDIO: "goodbrief-podcast",
  STORAGE_BUCKET_BACKUPS: "goodbrief-backups",
  STORAGE_BUCKET_RECOVERY_VAULT: "goodbrief-recovery-vault",
} as const;

function resolveBucket(setting: keyof typeof defaults, ...legacy: string[]): string {
  const source = [setting, ...legacy].find(name => process.env[name]);
  if (!source) return defaults[setting];
  const value = process.env[source]!;
  if (/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/.test(value)
      && !/^goog|g[o0]{2}gle/.test(value) && !/^\d+(?:\.\d+){3}$/.test(value)) return value;

  return invalidDeploymentSetting(source,
    "a 3-63 character bucket name using lowercase letters, digits, dots, hyphens or underscores, " +
    "starting and ending with a letter or digit, without a goog prefix, reserved Google name or dotted IP address");
}

export const storageBuckets = {
  articleAttachments: () => resolveBucket("STORAGE_BUCKET_ATTACHMENTS", "GCS_ATTACHMENTS_BUCKET", "GCS_BUCKET"),
  attachments: () => resolveBucket("STORAGE_BUCKET_ATTACHMENTS", "GCS_ATTACHMENTS_BUCKET"),
  notesAndImages: () => resolveBucket("STORAGE_BUCKET_ATTACHMENTS", "GCS_BUCKET"),
  imports: () => resolveBucket("STORAGE_BUCKET_IMPORTS", "GCS_IMPORTS_BUCKET"),
  parserInputs: () => resolveBucket("STORAGE_BUCKET_PARSER_INPUTS"),
  audio: () => resolveBucket("STORAGE_BUCKET_AUDIO"),
  backups: () => resolveBucket("STORAGE_BUCKET_BACKUPS"),
  recoveryVault: () => resolveBucket("STORAGE_BUCKET_RECOVERY_VAULT"),
};

// Historically both proxy aliases used the note bucket. Only an explicit new
// imports binding moves proxy uploads and their owner-scoped cleanup elsewhere.
export function configuredImportUploadBucket(): string | undefined {
  return process.env.STORAGE_BUCKET_IMPORTS ? storageBuckets.imports() : undefined;
}

export function proxyBucket(logicalBucket: string): string {
  switch (logicalBucket) {
    case "note-attachments": return storageBuckets.notesAndImages();
    case "imports": return configuredImportUploadBucket() ?? storageBuckets.notesAndImages();
    default: throw new Error(`Invalid bucket: ${logicalBucket}`);
  }
}
