import { isEmailMarkdownHeading } from "../lib/html.js";
import { fenceUntrustedData, withUntrustedSystemRule } from "../lib/promptFence.js";
import { callLLM, type LLMRequest } from "../lib/llm.js";
import {
  RECAP_AUDIO_REQUEST_SPEECH_RESERVE_MS,
  RECAP_AUDIO_REVIEW_RESERVE_MS,
  RECAP_AUDIO_SPEECH_RESERVE_MS,
  RECAP_BACKGROUND_WORK_MS,
  RECAP_MODEL_MS,
  RECAP_WORK_MS,
  recapModelBudget,
} from "../lib/recapExecution.js";
import { markdownToSpeechText, MAX_TTS_CHARS, MAX_TTS_CHUNKS, TtsInputBudgetError } from "../lib/ttsAudio.js";
import {
  MAX_TURN_CHARS,
  scriptContract,
  groundingContract,
  type AudioFormat,
  type ScriptBudget,
} from "./config.js";
import type { SpeechNormalizer } from "./speech.js";

const MIN_FIRST_SCRIPT_TIMEOUT_MS = 180_000;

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

class SourceFigureError extends TtsInputBudgetError {}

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
        `turn ${index} contains an unsafe number, abbreviation or symbol (unsafe_speech). Correct the text or pronunciation dictionary.`,
      );
    }
    throw error;
  }
}

export function scriptBudget(sections: Section[], format: AudioFormat): ScriptBudget {
  const sectionCount = sections.length;
  const itemCount = sections.reduce((sum, section) => sum + section.items.length, 0);
  const requiredSections = Math.ceil((format.coverage_target * sectionCount) / 100);
  const requiredItems = Math.ceil((format.coverage_target * itemCount) / 100);
  const minTurns = Math.max(format.hosts.length, requiredSections);
  return {
    sectionCount,
    itemCount,
    requiredSections,
    requiredItems,
    minTurns,
    maxTurns: MAX_TTS_CHUNKS,
    maxTurnChars: MAX_TURN_CHARS,
    coveragePercent: format.coverage_target,
  };
}

export function checkDiscussionFeasibility(sections: Section[], format: AudioFormat): { input: Section[]; budget: ScriptBudget } {
  const input = sections.filter((section) => section.items.length);
  if (!input.length) reject("needs recap text beneath its headings.");
  const budget = scriptBudget(input, format);
  if (budget.requiredSections > budget.maxTurns) {
    reject(
      `requires covering at least ${budget.requiredSections} of ${budget.sectionCount} sections (${budget.coveragePercent}%), which exceeds the ${budget.maxTurns}-turn limit. Lower the discussion coverage target or combine recap sections.`,
    );
  }
  return { input, budget };
}

export function discussionCallTimeoutMs(
  model: string,
  feature: "recap-audio-script" | "recap-audio-grounding",
  deadlineMs: number,
  isFirstScriptCall: boolean,
  nowMs = Date.now(),
): number {
  const modelBudgetMs = recapModelBudget(model, feature);
  const totalRemainingMs = deadlineMs - nowMs;
  if (totalRemainingMs <= 0) {
    reject("exceeded its generation time budget.");
  }
  const speechReserveMs =
    modelBudgetMs > RECAP_MODEL_MS ? RECAP_AUDIO_SPEECH_RESERVE_MS : RECAP_AUDIO_REQUEST_SPEECH_RESERVE_MS;
  const reviewReserveMs = feature === "recap-audio-script" ? RECAP_AUDIO_REVIEW_RESERVE_MS : 0;
  const remainingBeforeReserveMs = totalRemainingMs - speechReserveMs - reviewReserveMs;
  if (remainingBeforeReserveMs <= 0) {
    if (isFirstScriptCall) {
      return Math.min(modelBudgetMs, Math.min(totalRemainingMs, MIN_FIRST_SCRIPT_TIMEOUT_MS));
    }
    reject("exceeded its generation time budget before completing script.");
  }
  const boundedMs = Math.min(modelBudgetMs, remainingBeforeReserveMs);
  if (isFirstScriptCall) {
    return Math.min(modelBudgetMs, Math.min(totalRemainingMs, Math.max(MIN_FIRST_SCRIPT_TIMEOUT_MS, boundedMs)));
  }
  return boundedMs;
}

export function validateScript(
  value: unknown,
  sections: Section[],
  format: AudioFormat,
  normalize: SpeechNormalizer,
): Turn[] {
  const budget = scriptBudget(sections, format);
  if (!Array.isArray(value) || value.length > MAX_TTS_CHUNKS) {
    reject("has an invalid turn count.");
  }
  if (value.length < budget.minTurns) {
    reject(
      `returned too few turns. Include at least ${budget.minTurns} turns covering all ${format.hosts.length} configured speakers and at least ${budget.requiredSections} of ${budget.sectionCount} sections.`,
    );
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
      turn.text.length <= MAX_TURN_CHARS &&
      /[.!?]["”’)]?$/.test(turn.text.trim());

    if (!isValidShape) {
      reject(`has an invalid speaker, section or incomplete sentence at turn ${turnNumber}.`);
    }

    if (!evidence.has(turn.section)) {
      const source = sections[turn.section];
      try {
        evidence.set(turn.section, [source.heading, ...source.items].flatMap(normalize.sourceFacts));
      } catch (error) {
        if (!(error instanceof TtsInputBudgetError)) throw error;
        throw new SourceFigureError(`source section ${turn.section + 1} could not be checked for figures (source_figures).`);
      }
    }

    const text = normalizeTurn(turn.text, normalize, turnNumber);
    const supported = [...evidence.get(turn.section)!];
    for (const fact of normalize.facts(text)) {
      const index = supported.indexOf(fact);
      if (index < 0) reject(`turn ${turnNumber} contains unsupported figures (unsupported_figure).`);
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
  deadlineMs?: number,
): Promise<Turn[]> {
  const { input, budget } = checkDiscussionFeasibility(sections, format);
  const effectiveDeadlineMs =
    deadlineMs ??
    Date.now() +
      (recapModelBudget(model, "recap-audio-script") > RECAP_MODEL_MS ? RECAP_BACKGROUND_WORK_MS : RECAP_WORK_MS);

  const request = async (
    feature: "recap-audio-script" | "recap-audio-grounding",
    system: string,
    data: unknown,
    responseSchema: LLMRequest["responseSchema"],
    isFirstScriptCall = false,
  ) => {
    await checkLease();
    const callTimeoutMs = discussionCallTimeoutMs(model, feature, effectiveDeadlineMs, isFirstScriptCall);
    const totalRemainingMs = Math.max(1, effectiveDeadlineMs - Date.now());
    const result = await callLLM({
      userId,
      model,
      feature,
      credentialPolicy: "user-only",
      system: withUntrustedSystemRule(system),
      messages: [{ role: "user", content: fenceUntrustedData("recap", data) }],
      responseSchema,
      useProviderOutputLimit: true,
      longRunning: true,
      maxRetries: 0,
      generationTimeoutMs: callTimeoutMs,
      signal: AbortSignal.timeout(totalRemainingMs),
    });
    const incomplete =
      (result.finishReason && result.finishReason.toLowerCase() !== "stop") ||
      result.text.length > MAX_TTS_CHARS * 2;
    let parsed: Record<string, unknown> | null = null;
    let parseError = false;
    if (!incomplete) {
      try {
        parsed = JSON.parse(result.text);
      } catch {
        parseError = true;
      }
    }
    const turnCount =
      feature === "recap-audio-script"
        ? Array.isArray(parsed?.turns)
          ? parsed.turns.length
          : null
        : undefined;
    const warn = Boolean(
      incomplete ||
        parseError ||
        (feature === "recap-audio-script" && (turnCount === null || turnCount < budget.minTurns)),
    );
    const diagnostic = JSON.stringify({
      event: "recap_audio_model_call",
      feature,
      model,
      finish_reason: result.finishReason ?? null,
      visible_chars: result.text.length,
      ...(feature === "recap-audio-script" ? { turn_count: turnCount } : {}),
      ...(result.usage?.promptTokens !== undefined ? { prompt_tokens: result.usage.promptTokens } : {}),
      ...(result.usage?.visibleTokens !== undefined ? { visible_tokens: result.usage.visibleTokens } : {}),
      ...(result.usage?.thinkingTokens !== undefined ? { thinking_tokens: result.usage.thinkingTokens } : {}),
    });
    if (warn) console.warn(diagnostic);
    else console.info(diagnostic);

    if (incomplete) reject("was incomplete.");
    if (parseError) reject("was invalid.");
    return parsed;
  };

  const requestScript = (correction = "", isFirst = false) =>
    request(
      "recap-audio-script",
      format.prompt + scriptContract(budget) + correction,
      {
        hosts: format.hosts.map(({ name, role }) => ({ name, role })),
        coverage_percent: format.coverage_target,
        section_count: budget.sectionCount,
        item_count: budget.itemCount,
        min_turns: budget.minTurns,
        max_turns: budget.maxTurns,
        max_turn_chars: budget.maxTurnChars,
        sections: input,
      },
      {
        type: "object",
        properties: {
          turns: {
            type: "array",
            minItems: budget.minTurns,
            maxItems: budget.maxTurns,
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
      isFirst,
    );

  let script = await requestScript("", true);
  let turns: Turn[];
  try {
    turns = validateScript(script?.turns, input, format, normalize);
  } catch (error) {
    if (!(error instanceof TtsInputBudgetError) || error instanceof SourceFigureError) throw error;
    script = await requestScript(`\nCorrect the following validation failure in the new script. ${error.message}`, false);
    turns = validateScript(script?.turns, input, format, normalize);
  }

  // Independent grounding review for relationships, unsupported claims and attribution.
  const review = await request(
    "recap-audio-grounding",
    groundingContract,
    {
      coverage_percent: format.coverage_target,
      section_count: budget.sectionCount,
      item_count: budget.itemCount,
      sections: input,
      turns: script?.turns,
    },
    {
      type: "object",
      properties: { grounded: { type: "boolean" } },
      required: ["grounded"],
    },
    false,
  );
  if (review?.grounded !== true) reject("did not pass factual review.");
  return turns;
}
