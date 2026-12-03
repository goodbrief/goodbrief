import { DEFAULT_AI_MODEL } from "./preferencesApi";

export const PODCAST_STT_MODELS = {
  gemini: [
    { id: DEFAULT_AI_MODEL, label: "Gemini 3.8 Flash · general audio model", detail: "Prompts for speaker turns and approximate segment timestamps, not word timestamps. Long transcripts can exceed the output limit; incomplete responses are rejected." },
    { id: "gemini-3.5-transcribe", label: "Gemini 3.5 Transcribe · dedicated speech-to-text", detail: "Word timestamps and speaker labels. Up to 30 minutes per episode; a known duration is required. Three or more speakers are experimental. Vocabulary hints cannot be combined with diarization." },
  ],
  openrouter: [
    { id: "openai/gpt-4o-mini-transcribe", label: "GPT-4o Mini Transcribe · text only", detail: "Dedicated transcription; plain text without timestamps or speaker labels." },
    { id: "openai/gpt-4o-transcribe", label: "GPT-4o Transcribe · text only", detail: "Dedicated transcription; plain text without timestamps or speaker labels." },
    { id: "openai/whisper-large-v3-turbo", label: "Whisper Large V3 Turbo · fast, low cost", detail: "Requests word and segment timestamps. No speaker diarization." },
    { id: "openai/whisper-large-v3", label: "Whisper Large V3 · multilingual", detail: "Requests word and segment timestamps. No speaker diarization." },
    { id: "mistralai/voxtral-mini-transcribe", label: "Voxtral Mini Transcribe · Mistral", detail: "Requests word and segment timestamps. Speaker labels are not requested. Provider upload and timeout limits apply." },
    { id: "deepgram/nova-3", label: "Deepgram Nova-3 · speaker labels", detail: "Requests word timestamps and diarization through Deepgram's provider options. Available detail depends on the serving endpoint." },
  ],
};

export function podcastSttModelHelp(provider: "gemini" | "openrouter", model: string): string {
  return PODCAST_STT_MODELS[provider].find(m => m.id === model)?.detail || (provider === "gemini"
    ? "Custom native Gemini audio model using GenerateContent, with prompted speaker turns. Use the dedicated Transcribe option for native word timestamps."
    : "Custom transcription model slug, not a chat model. Uses portable JSON text output; timestamps and diarization are not requested for unrecognized models.");
}
