import { GoogleAuth } from "google-auth-library";
import type { AuthRecoverySnapshot } from "./firebaseBackup.js";
import { requiredEnv } from "./deploymentEnv.js";

const FORMAT = "goodbrief-auth-recovery-kms-v1";
const CHUNK_SIZE = 48 * 1024; // Below the Cloud KMS software-key 64 KiB input limit.
const MAX_BYTES = 64 * 1024 * 1024; // Keep the existing operator recovery bound.
const OBJECT_PATH = /^auth-recovery\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/;
const KMS_KEY = /^projects\/[a-z0-9-]+\/locations\/[a-z0-9-]+\/keyRings\/[A-Za-z0-9_-]+\/cryptoKeys\/[A-Za-z0-9_-]+$/;
const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] });

type Encrypt = (key: string, plaintext: string, aad: string) => Promise<string>;

export function authRecoveryChunkAad(project: string, objectName: string, count: number, index: number): string {
  return Buffer.from(JSON.stringify([FORMAT, project, objectName, count, index])).toString("base64");
}

async function encryptKms(key: string, plaintext: string, aad: string): Promise<string> {
  const client = await auth.getClient();
  const { data } = await client.request<{ ciphertext?: string }>({
    url: `https://cloudkms.googleapis.com/v1/${key}:encrypt`,
    method: "POST", timeout: 20_000, retry: false,
    data: { plaintext, additionalAuthenticatedData: aad },
  });
  return data.ciphertext || "";
}

/** Use Cloud KMS authenticated encryption (no app-managed key material).
 * Bind every chunk to the project, full object name, count and position so
 * old, truncated or reordered chunks cannot be accepted as this snapshot.
 * The API has encrypt-only access; recovery uses a separate operator identity.
 */
export async function encryptAuthRecovery(
  snapshot: AuthRecoverySnapshot, objectName: string, encrypt: Encrypt = encryptKms,
): Promise<{ format: typeof FORMAT; chunks: string[] }> {
  let plaintext: Buffer | undefined;
  try {
    const project = requiredEnv("GCP_PROJECT");
    const key = requiredEnv("AUTH_RECOVERY_KMS_KEY");
    if (snapshot.project !== project || !/^[a-z0-9-]+$/.test(project) || !OBJECT_PATH.test(objectName) ||
      !KMS_KEY.test(key) || key === process.env.PROVIDER_KEYS_KMS_KEY) throw new Error();
    plaintext = Buffer.from(JSON.stringify(snapshot));
    if (plaintext.length > MAX_BYTES) throw new Error();
    const count = Math.ceil(plaintext.length / CHUNK_SIZE);
    const chunks: string[] = [];
    for (let i = 0; i < count; i++) {
      const aad = authRecoveryChunkAad(project, objectName, count, i);
      const ciphertext = await encrypt(key, plaintext.subarray(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE).toString("base64"), aad);
      if (ciphertext.length > 70_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(ciphertext) || ciphertext.length % 4) throw new Error();
      chunks.push(ciphertext);
    }
    return { format: FORMAT, chunks };
  } catch {
    // SDK exceptions can include plaintext REST request parameters.
    throw new Error("Authentication recovery encryption unavailable");
  } finally {
    plaintext?.fill(0);
  }
}
