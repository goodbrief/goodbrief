import { isEmailMarkdownHeading } from "../lib/html.js";
import { fenceUntrustedData, withUntrustedSystemRule } from "../lib/promptFence.js";
import { callLLM, type LLMRequest } from "../lib/llm.js";
import { markdownToSpeechText, MAX_TTS_CHARS, MAX_TTS_CHUNKS, TtsInputBudgetError } from "../lib/ttsAudio.js";
import { scriptContract, groundingContract, type AudioFormat } from "./config.js";
import type { SpeechNormalizer } from "./speech.js";

type Section = { heading: string; items: string[] };
type Turn = { speaker: string; section: number; text: string };

const stopWords = new Set([
  "with",
  "that",
  "from",
  "this",
  "they",
  "were",
  "their",
  "have",
  "about",
  "what",
  "which",
  "when",
]);

export function orderedSections(markdown: string, order: string[]): Section[] {
  const sections: Section[] = [];
  let pending: string[] = [];

  const flush = () => {
    const item = markdownToSpeechText(pending.join(" "));
    pending = [];
    if (!item) return;
    if (!sections.length) sections.push({ heading: "", items: [] });
    sections.at(-1)!.items.push(item);
  };

  for (const line of markdown.split("\n")) {
    // Markdown soft wraps are continuations. Only a block boundary can end an item.
    if (isEmailMarkdownHeading(line) || /^\s*#{5,6}\s/.test(line)) {
      flush();
      const heading = markdownToSpeechText(line);
      if (heading) sections.push({ heading, items: [] });
    } else {
      if (!line.trim() || /^\s*[-*]\s/.test(line)) flush();
      if (line.trim()) pending.push(line.trim());
    }
  }
  flush();

  const rank = (section: Section) => {
    const index = order.findIndex((name) => section.heading.toLowerCase().includes(name.toLowerCase()));
    return index < 0 ? order.length : index;
  };
  return sections.sort((a, b) => rank(a) - rank(b));
}

function reject(reason: string): never {
  throw new TtsInputBudgetError("discussion script " + reason);
}

function keywords(text: string): Set<string> {
  const matches = text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [];
  return new Set(matches.filter((token) => !stopWords.has(token)));
}

export function normalizeTurn(raw: string, normalize: SpeechNormalizer, index: number): string {
  try {
    return normalize(raw);
  } catch (error) {
    if (error instanceof TtsInputBudgetError) {
      throw new TtsInputBudgetError(
        `turn ${index} contains an unsafe number, abbreviation or symbol. Correct the text or pronunciation dictionary.`,
      );
    }
    throw error;
  }
}

export function validateScript(
  value: unknown,
  sections: Section[],
  format: AudioFormat,
  normalize: SpeechNormalizer,
): Turn[] {
  if (!Array.isArray(value) || value.length > MAX_TTS_CHUNKS) {
    reject("has an invalid turn count.");
  }
  if (value.length < format.hosts.length) {
    reject(`returned too few turns. Include at least ${format.hosts.length} turns, one for each configured speaker.`);
  }

  const speakers = new Set(format.hosts.map((host) => host.name));
  const seen = new Set<string>();
  const bySection = new Map<number, string[]>();
  const turns: Turn[] = [];
  const evidence = new Map<number, string[]>();

  for (const turn of value) {
    const turnNumber = turns.length + 1;
    const isValidShape =
      turn &&
      typeof turn === "object" &&
      speakers.has(turn.speaker) &&
      Object.keys(turn).every((key) => key === "speaker" || key === "section" || key === "text") &&
      Number.isInteger(turn.section) &&
      Boolean(sections[turn.section]) &&
      turn.section >= (turns.at(-1)?.section ?? 0) &&
      typeof turn.text === "string" &&
      Boolean(turn.text.trim()) &&
      turn.text.length <= 4000 &&
      /[.!?]["”’)]?$/.test(turn.text.trim());

    if (!isValidShape) {
      reject(`has an invalid speaker, section or incomplete sentence at turn ${turnNumber}.`);
    }

    const text = normalizeTurn(turn.text, normalize, turnNumber);
    const source = sections[turn.section];
    if (!evidence.has(turn.section)) {
      const sourceText = normalizeTurn([source.heading, ...source.items].join(" "), normalize, turnNumber);
      evidence.set(turn.section, normalize.facts(sourceText));
    }

    const supported = [...evidence.get(turn.section)!];
    for (const fact of normalize.facts(text)) {
      const index = supported.indexOf(fact);
      if (index < 0) reject(`contains unsupported figures at turn ${turnNumber}.`);
      supported.splice(index, 1);
    }

    const group = bySection.get(turn.section) ?? [];
    group.push(turn.text);
    bySection.set(turn.section, group);
    seen.add(turn.speaker);
    turns.push({ section: turn.section, speaker: turn.speaker, text });
  }

  if (seen.size !== speakers.size) {
    const missing = [...speakers].filter((name) => !seen.has(name));
    reject(`is missing configured speakers: ${missing.join(", ")}.`);
  }

  let covered = 0;
  let total = 0;
  let represented = 0;
  for (const [i, section] of sections.entries()) {
    const words = keywords((bySection.get(i) ?? []).join(" "));
    let matches = 0;
    for (const item of section.items) {
      const terms = [...keywords(item)];
      if (terms.length && terms.filter((term) => words.has(term)).length >= Math.ceil(terms.length * 0.3)) {
        matches++;
      }
    }
    covered += matches;
    total += section.items.length;
    if (matches) represented++;
  }

  if (
    !total ||
    100 * covered < format.coverage_target * total ||
    100 * represented < format.coverage_target * sections.length
  ) {
    reject("fell below the configured item or section coverage target.");
  }
  return turns;
}

export async function discussion(
  userId: string,
  model: string,
  sections: Section[],
  format: AudioFormat,
  normalize: SpeechNormalizer,
  checkLease: () => Promise<void>,
): Promise<Turn[]> {
  const input = sections.filter((section) => section.items.length);
  if (!input.length) reject("needs recap text beneath its headings.");

  const request = async (system: string, data: unknown, responseSchema: LLMRequest["responseSchema"]) => {
    await checkLease();
    const result = await callLLM({
      userId,
      model,
      feature: "recap-audio-script",
      credentialPolicy: "user-only",
      system: withUntrustedSystemRule(system),
      messages: [{ role: "user", content: fenceUntrustedData("recap", data) }],
      responseSchema,
      maxTokens: 32768,
      signal: AbortSignal.timeout(180_000),
    });
    if ((result.finishReason && result.finishReason.toLowerCase() !== "stop") || result.text.length > MAX_TTS_CHARS * 2) {
      reject("was incomplete.");
    }
    try {
      return JSON.parse(result.text);
    } catch {
      reject("was invalid.");
    }
  };

  const requestScript = (correction = "") => request(
    format.prompt + scriptContract(MAX_TTS_CHUNKS) + correction,
    {
      hosts: format.hosts.map(({ name, role }) => ({ name, role })),
      coverage_percent: format.coverage_target,
      sections: input,
    },
    {
      type: "object",
      properties: {
        turns: {
          type: "array",
          minItems: format.hosts.length,
          maxItems: MAX_TTS_CHUNKS,
          items: {
            type: "object",
            properties: {
              speaker: { type: "string", enum: format.hosts.map(({ name }) => name) },
              section: { type: "integer", minimum: 0, maximum: input.length - 1 },
              text: { type: "string" },
            },
            required: ["speaker", "section", "text"],
          },
        },
      },
      required: ["turns"],
    },
  );

  let script = await requestScript();
  let turns: Turn[];
  try {
    turns = validateScript(script?.turns, input, format, normalize);
  } catch (error) {
    if (!(error instanceof TtsInputBudgetError)) throw error;
    script = await requestScript(`\nCorrect the following validation failure in the new script. ${error.message}`);
    turns = validateScript(script?.turns, input, format, normalize);
  }

  // Independent grounding review for relationships, unsupported claims and attribution.
  const review = await request(
    groundingContract,
    {
      coverage_percent: format.coverage_target,
      sections: input,
      turns: script.turns,
    },
    {
      type: "object",
      properties: { grounded: { type: "boolean" } },
      required: ["grounded"],
    },
  );
  if (review?.grounded !== true) reject("did not pass factual review.");
  return turns;
}
