export function expectedCards(subject: string): number | "invalid" | undefined {
  const text = subject.trimStart();
  if (!/^\d/.test(text)) return;
  const match = /^(\d{1,9})(?:\s|$)/.exec(text);
  return match ? Number(match[1]) : "invalid";
}
