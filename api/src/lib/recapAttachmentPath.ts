// Only this exact relative path may be fetched with the reader's credentials.
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const imagePath = new RegExp(`^/api/articles/(${uuid})/attachments/(${uuid})/recap-image$`);

export function parseRecapAttachmentPath(value: string) {
  const match = imagePath.exec(value);
  return match && { article: match[1], attachment: match[2] };
}

export function recapAttachmentPath(article: string, attachment: string) {
  return `/api/articles/${article}/attachments/${attachment}/recap-image`;
}
