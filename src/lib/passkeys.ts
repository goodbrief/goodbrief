import { signInWithCustomToken } from "firebase/auth";
import { auth } from "@/lib/firebase-auth";
import { http } from "@/lib/http";

export type Passkey = { id: string; name: string; created_at: string; last_used_at: string | null };

export function passkeysSupported() {
  return typeof window !== "undefined" && window.isSecureContext && typeof PublicKeyCredential !== "undefined";
}

function decode(value: string): ArrayBuffer {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0)).buffer;
}

function encode(value: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

type EncodedCredential = Omit<PublicKeyCredentialDescriptor, "id"> & { id: string };
type CreationOptions = Omit<PublicKeyCredentialCreationOptions, "challenge" | "user" | "excludeCredentials"> & {
  challenge: string;
  user: Omit<PublicKeyCredentialUserEntity, "id"> & { id: string };
  excludeCredentials?: EncodedCredential[];
};
type RequestOptions = Omit<PublicKeyCredentialRequestOptions, "challenge" | "allowCredentials"> & {
  challenge: string;
  allowCredentials?: EncodedCredential[];
};

export function creationOptions(options: CreationOptions): PublicKeyCredentialCreationOptions {
  return { ...options, challenge: decode(options.challenge), user: { ...options.user, id: decode(options.user.id) },
    excludeCredentials: options.excludeCredentials?.map((credential) => ({ ...credential, id: decode(credential.id) })) };
}

export function requestOptions(options: RequestOptions): PublicKeyCredentialRequestOptions {
  return { ...options, challenge: decode(options.challenge),
    allowCredentials: options.allowCredentials?.map((credential) => ({ ...credential, id: decode(credential.id) })) };
}

export function credentialJson(credential: PublicKeyCredential) {
  const response = credential.response;
  const base = { id: credential.id, rawId: encode(credential.rawId), type: credential.type,
    clientExtensionResults: credential.getClientExtensionResults(), authenticatorAttachment: credential.authenticatorAttachment };
  if (response instanceof AuthenticatorAttestationResponse) return { ...base, response: {
    clientDataJSON: encode(response.clientDataJSON), attestationObject: encode(response.attestationObject),
    transports: response.getTransports?.() || [],
  } };
  const assertion = response as AuthenticatorAssertionResponse;
  return { ...base, response: { clientDataJSON: encode(assertion.clientDataJSON), authenticatorData: encode(assertion.authenticatorData),
    signature: encode(assertion.signature), userHandle: assertion.userHandle ? encode(assertion.userHandle) : undefined } };
}

function requireSupport() {
  if (!passkeysSupported()) throw new Error("Passkeys need a supported browser and a secure connection.");
}

export async function signInWithPasskey(sameAccount = false) {
  requireSupport();
  const { id, options } = await http.post<{ id: string; options: RequestOptions }>(`/api/auth/security/passkeys/${sameAccount ? "reauthenticate" : "authenticate"}/options`, {}, { retry: false });
  let credential: PublicKeyCredential | null;
  try { credential = await navigator.credentials.get({ publicKey: requestOptions(options) }) as PublicKeyCredential | null; }
  catch { throw new Error("Passkey verification was cancelled or unavailable. You can try again."); }
  if (!credential) throw new Error("No passkey was selected.");
  const { token } = await http.post<{ token: string }>("/api/auth/security/passkeys/authenticate/verify", { id, credential: credentialJson(credential) }, { retry: false });
  await signInWithCustomToken(auth, token);
}

export async function registerPasskey(name: string) {
  requireSupport();
  const { id, options } = await http.post<{ id: string; options: CreationOptions }>("/api/auth/security/passkeys/register/options", {}, { retry: false });
  let credential: PublicKeyCredential | null;
  try { credential = await navigator.credentials.create({ publicKey: creationOptions(options) }) as PublicKeyCredential | null; }
  catch { throw new Error("Passkey creation was cancelled or unavailable. You can try again."); }
  if (!credential) throw new Error("No passkey was created.");
  const { token } = await http.post<{ token: string }>("/api/auth/security/passkeys/register/verify", { id, name, credential: credentialJson(credential) }, { retry: false });
  await signInWithCustomToken(auth, token);
}
