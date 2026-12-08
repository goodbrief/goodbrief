export const MAX_CHAT_MESSAGES = 50;
export const MAX_CHAT_MESSAGE_CHARS = 32_000;
export const MAX_CHAT_TOTAL_CHARS = 120_000;
export const MAX_ARTICLE_CHAT_CONTEXT_CHARS = 400_000;
export const MAX_STORY_CHAT_CONTEXT_CHARS = 500_000;

export const MAX_FACT_CHECK_TITLE_CHARS = 1_000;
export const MAX_FACT_CHECK_URL_CHARS = 4_000;
export const MAX_FACT_CHECK_RAW_CHARS = 500_000;
export const MAX_FACT_CHECK_TEXT_CHARS = 150_000;

export const MAX_SUGGEST_ARTICLE_CHARS = 24_000;
export const MAX_SUGGEST_STORIES = 200;

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ChatValidationResult {
  messages?: ChatTurn[];
  status?: 400 | 413;
  error?: string;
}

/** Validate conversation structure and bound per-message and total input size. */
export function validateChatMessages(messages: unknown): ChatValidationResult {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_CHAT_MESSAGES) {
    return { status: 400, error: "Invalid messages" };
  }
  let totalChars = 0;
  const normalized: ChatTurn[] = [];
  for (const item of messages) {
    if (!item || typeof item !== "object") {
      return { status: 400, error: "Invalid message format" };
    }
    const { role, content } = item as { role?: unknown; content?: unknown };
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") {
      return { status: 400, error: "Invalid message format" };
    }
    if (content.length > MAX_CHAT_MESSAGE_CHARS) {
      return {
        status: 413,
        error: `Chat message exceeds the ${MAX_CHAT_MESSAGE_CHARS.toLocaleString("en-US")}-character limit.`,
      };
    }
    totalChars += content.length;
    if (totalChars > MAX_CHAT_TOTAL_CHARS) {
      return {
        status: 413,
        error: `Conversation history exceeds the ${MAX_CHAT_TOTAL_CHARS.toLocaleString("en-US")}-character limit; start a new chat.`,
      };
    }
    normalized.push({ role, content });
  }
  return { messages: normalized };
}
