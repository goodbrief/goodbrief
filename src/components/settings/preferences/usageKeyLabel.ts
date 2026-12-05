export function usageKeyLabel(keyId: string, provider: string): string {
  const labels: Record<string, string> = {
    "own-gemini": "Your Gemini key",
    "own-gemini-grounding": "Your Gemini grounding key",
    "own-openrouter": "Your OpenRouter key",
    "own-xai": "Your xAI key",
    "shared-free-gemini": "Shared free Gemini key (historical)",
    "shared-paid-gemini": "Shared paid Gemini key (historical)",
  };
  return labels[keyId] || `${provider || "AI"} key (historical)`;
}
