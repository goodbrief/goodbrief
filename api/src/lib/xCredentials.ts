import type { UserPreferences } from "./userPreferences.js";
import { getUserPrefs } from "./gemini.js";
import { decryptProviderKey } from "./providerKeyEncryption.js";

export class XKeyRequiredError extends Error {
  provider = "x";
  credentialContext?: {
    userId: string;
    keySource: "custom";
    keyId: "own-x-bearer";
    feature: string;
  };

  constructor(userId?: string, feature = "x-data", message = "Add your own X Bearer Token in Settings → AI → API Keys. GoodBrief does not provide a shared X key.") {
    super(message);
    this.name = "XKeyRequiredError";
    if (userId) {
      this.credentialContext = {
        userId,
        keySource: "custom",
        keyId: "own-x-bearer",
        feature,
      };
    }
  }
}

/** The single credential boundary for X data APIs. Every X data read is
 * charged to and governed by the affected user's saved bearer token. OAuth
 * client credentials are used only to complete an explicit user-authorized
 * following-list import and are never a data-API fallback. */
export async function resolveUserXBearerToken(userId: string, preferences?: UserPreferences): Promise<string> {
  if (!userId) throw new XKeyRequiredError();
  const prefs = preferences || await getUserPrefs(userId);
  const token = typeof prefs?.api_keys?.x_bearer === "string"
    ? (await decryptProviderKey(userId, "api_keys.x_bearer", prefs.api_keys.x_bearer)).trim()
    : "";
  if (!token) throw new XKeyRequiredError(userId);
  return token;
}
