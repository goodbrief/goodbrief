export interface NoteAttachment {
  name: string;
  path: string;
  size: number;
  mimeType: string;
}

const CLOSED_ATTACHMENT_COMMENT_RE = /<!--\s*attachments:[\s\S]*?-->/gi;
const OPEN_ATTACHMENT_COMMENT_RE = /<!--\s*attachments:/gi;
// Only the app-written trailing control comment at the end of a note is authoritative.
const TRAILING_ATTACHMENT_COMMENT_RE = /\s*<!--attachments:((?:(?!<!--)[\s\S])*?)-->\s*$/;

/** Remove all closed or unclosed attachment control comments from untrusted markdown. */
export function stripNoteAttachmentComments(content: string): string {
  let current = content;
  while (true) {
    const next = current
      .replace(CLOSED_ATTACHMENT_COMMENT_RE, "")
      .replace(OPEN_ATTACHMENT_COMMENT_RE, "");
    if (next === current) return current;
    current = next;
  }
}

function isValidNoteAttachment(value: unknown): value is NoteAttachment {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.name === "string"
    && typeof candidate.path === "string"
    && typeof candidate.size === "number"
    && Number.isFinite(candidate.size)
    && candidate.size >= 0
    && typeof candidate.mimeType === "string";
}

export function parseNoteAttachments(content: string | null | undefined): NoteAttachment[] {
  if (!content) return [];
  const match = content.match(TRAILING_ATTACHMENT_COMMENT_RE);
  if (!match) return [];
  try {
    const parsed = JSON.parse(match[1]);
    return Array.isArray(parsed) ? parsed.filter(isValidNoteAttachment) : [];
  } catch {
    return [];
  }
}

export function serializeNoteAttachments(content: string, attachments: NoteAttachment[]): string {
  const stripped = stripNoteAttachmentComments(content).trimEnd();
  if (attachments.length === 0) return stripped;
  const safeJson = JSON.stringify(attachments)
    .replace(/<!--/g, "\\u003c!--")
    .replace(/-->/g, "--\\u003e");
  return `${stripped}\n<!--attachments:${safeJson}-->`;
}
