import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireAuth } from "../middleware/auth.js";
import { LLMKeyRequiredError } from "../lib/llmCredentials.js";
import { LLMBudgetError } from "../lib/llmUsage.js";
import { listGeminiVoices, previewGeminiTts, TtsProviderError } from "../lib/ttsGemini.js";
import { TtsValidationError } from "../lib/ttsConfig.js";

export const ttsRoutes = new Hono();
ttsRoutes.use("*", requireAuth);
ttsRoutes.use("*", async (c, next) => { c.header("Cache-Control", "private, no-store"); await next(); });
ttsRoutes.onError((error, c) => {
  if (error instanceof TtsValidationError) return c.json({ error: error.message }, 400);
  if (error instanceof LLMKeyRequiredError || error instanceof LLMBudgetError) return c.json({ error: error.message }, 403);
  // Not HTTP 429: the client retries those automatically; previews must not rebill.
  if (error instanceof TtsProviderError) return c.json({ error: error.message }, 422);
  console.error("TTS request failed", error.name);
  return c.json({ error: "Speech request failed. Please try again or check your saved Gemini key in AI Settings." }, 500);
});
ttsRoutes.get("/voices", async (c) => {
  const filters = Object.fromEntries(["search", "language", "accent", "page_token"].map(k => [k, c.req.query(k) || ""]));
  if (Object.entries(filters).some(([k, v]) => v.length > (k === "page_token" ? 4096 : 100))) return c.json({ error: "Voice search is too long." }, 400);
  return c.json(await listGeminiVoices(c.get("userId"), filters));
});
ttsRoutes.post("/preview", bodyLimit({ maxSize: 8192, onError: c => c.json({ error: "Preview request is too large." }, 413) }), async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body.text !== "string" || !body.text.trim() || body.text.length > 400) return c.json({ error: "Preview text must be between 1 and 400 characters." }, 400);
  // Allow only the speech selection: never accept keys or a caller-supplied user ID.
  const { provider, model, voice, style } = body;
  const audio = await previewGeminiTts(c.get("userId"), { provider, model, voice, style }, body.text);
  return new Response(new Uint8Array(audio), { headers: { "Content-Type": "audio/wav", "Cache-Control": "private, no-store" } });
});
