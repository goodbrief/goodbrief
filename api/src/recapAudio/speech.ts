import type { Pronunciation } from "./config.js";
import { TtsInputBudgetError } from "../lib/ttsAudio.js";

const small =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const tens = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const scales = ["", "thousand", "million", "billion", "trillion", "quadrillion"];
const commonTerms: Record<string, string> = {
  YC: "Y C", DAU: "D A U", MAU: "M A U", ARR: "A R R", MRR: "M R R", SAFE: "safe",
  GPU: "G P U", CPU: "C P U", COO: "C O O", CEO: "C E O", CTO: "C T O", CFO: "C F O",
  AI: "A I", API: "A P I", B2B: "B to B", B2C: "B to C", SaaS: "sass", "M&A": "M and A",
};
const shortcuts: Record<string, string> = {
  k: "thousand",
  m: "million",
  mn: "million",
  b: "billion",
  bn: "billion",
  t: "trillion",
  tn: "trillion",
};

const numericWords = new Set([
  ...small,
  ...tens,
  ...scales,
  "hundred",
  "point",
  "percent",
  "plus",
  "minus",
  "half",
  "double",
  "triple",
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
  "ninth",
  "tenth",
  "eleventh",
  "twelfth",
  "hundredth",
  "about",
  "more_than",
  "less_than",
  ...small.slice(13).map((word) => word + "th"),
  ...scales.slice(1).map((word) => word + "th"),
  ...tens.slice(2).map((word) => word.replace(/y$/, "ieth")),
  ...tens.slice(2).map((word) => word.replace(/y$/, "ies")),
]);

const amountPattern = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const scalePattern = "thousand|million|billion|trillion|[kK]|[mM][nN]?|[bB][nN]?|[tT][nN]?";

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const choices = (values: string[]) =>
  [...values].sort((a, b) => b.length - a.length).map(escaped).join("|");
const sameName = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function integer(n: number): string {
  if (n < 20) return small[n];
  if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? " " + small[n % 10] : "");
  const group = n < 1000 ? 0 : Math.floor((String(n).length - 1) / 3);
  const divisor = group ? 1000 ** group : 100;
  return (
    integer(Math.floor(n / divisor)) +
    " " +
    (scales[group] || "hundred") +
    (n % divisor ? " " + integer(n % divisor) : "")
  );
}

function unsafe(): never {
  throw new TtsInputBudgetError(
    "unrecognized number, symbol or abbreviation. Spell it out or add a pronunciation in Recaps settings.",
  );
}

function numberWords(raw: string): string {
  const [whole, fraction] = raw.replaceAll(",", "").split(".");
  if (!Number.isSafeInteger(Number(whole)) || /^0\d/.test(whole) || (fraction && fraction.length > 12)) {
    unsafe();
  }
  return integer(Number(whole)) + (fraction ? " point " + [...fraction].map((d) => small[Number(d)]).join(" ") : "");
}

function singularizeWord(word: string): string {
  if (
    word.length > 3 &&
    word.endsWith("s") &&
    !word.endsWith("ss") &&
    !word.endsWith("us") &&
    !word.endsWith("is")
  ) {
    return word.slice(0, -1);
  }
  return word;
}

function spokenWords(spoken: string): string[] {
  return spoken.toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];
}

function canonicalLabel(spoken: string): string {
  return spokenWords(spoken).map(singularizeWord).join("_");
}

function labelPattern(spoken: string): string {
  return spokenWords(spoken)
    .map((word) => {
      const singular = singularizeWord(word);
      return singular !== word ? `${escaped(singular)}s?` : escaped(word);
    })
    .join("\\s+");
}

export interface SpeechNormalizer {
  (raw: string, transcript?: boolean): string;
  tokens(text: string): string[];
  facts(text: string): string[];
  sourceFacts(raw: string): string[];
}

export function speechNormalizer(
  entries: Pronunciation[] = [],
  overrides: Pronunciation[] = [],
): SpeechNormalizer {
  const dict = new Map<string, Pronunciation>();
  for (const [token, spoken] of Object.entries(commonTerms)) dict.set(token, { token, spoken, category: "term" });
  for (const entry of entries) dict.set(entry.token, entry);
  for (const entry of overrides) dict.set(entry.token, entry);

  const currencyEntries: Pronunciation[] = [];
  const unitEntries: Pronunciation[] = [];
  const termEntries: Pronunciation[] = [];
  const handleEntries: Pronunciation[] = [];

  for (const entry of dict.values()) {
    if (entry.category === "currency") currencyEntries.push(entry);
    else if (entry.category === "unit") unitEntries.push(entry);
    else if (entry.category === "handle") handleEntries.push(entry);
    else termEntries.push(entry);
  }

  const currencyMap = new Map(currencyEntries.map((entry) => [entry.token, entry.spoken]));
  const unitMap = new Map(unitEntries.map((entry) => [entry.token, entry.spoken]));
  const lookupQuantityLabel = (key: string) => currencyMap.get(key) ?? unitMap.get(key) ?? unsafe();

  const currencyTokens = currencyEntries.map((entry) => entry.token);
  const unitTokens = unitEntries.map((entry) => entry.token);
  const termTokens = termEntries.map((entry) => entry.token);

  const money = currencyTokens.length ? choices(currencyTokens) : null;
  const unit = unitTokens.length ? choices(unitTokens) : null;

  const operatorTarget = money ? String.raw`(?:[\d+−-]|(?:${money})\s*\d)` : String.raw`[\d+−-]`;
  const operatorRegex = new RegExp(String.raw`([~≈><])\s*(?=${operatorTarget})`, "gu");

  const moneyRange = money
    ? new RegExp(
        String.raw`(?<![\p{L}\p{N}])(${money})\s*(${amountPattern})\s*[-–—]\s*(${amountPattern})(?:\s*(${scalePattern}))?(?![\p{L}\p{N}])`,
        "gu",
      )
    : null;

  const rangeSuffixParts = [scalePattern, "%", ...(unit ? [unit] : [])];
  const rangePrefixLookahead = money ? String.raw`(?:${money})?\s*` : "";
  const rangeRegex = new RegExp(
    String.raw`(\d(?:\s*(?:${rangeSuffixParts.join("|")}))?)\s*[-–—]\s*(?=${rangePrefixLookahead}\d)`,
    "gu",
  );

  // Unknown currency symbols must reach label lookup, never count as unitless evidence.
  const currency = money ? String.raw`${money}|\p{Sc}` : String.raw`\p{Sc}`;
  const suffixParts = ["%", currency, ...(unit ? [unit] : [])];
  // Unexpanded identifiers such as X-12 must retain their digits for the
  // speech check without providing evidence for a standalone quantity.
  const quantityRegex = new RegExp(
    String.raw`(?<![\p{L}\p{N}_]|\p{L}-)([+−-]?)\s*(${currency})?\s*(${amountPattern})(?:\s*(${scalePattern})(?![\p{L}\p{N}]))?(?:\s*(${suffixParts.join("|")}))?(?![\p{L}\p{N}_])`,
    "gu",
  );

  const standaloneTokens = [
    ...unitTokens,
    ...currencyTokens.filter((token) => /^[\p{L}\p{N}_]+$/u.test(token)),
  ];
  const standaloneRegex = standaloneTokens.length
    ? new RegExp(
        String.raw`(?<![\p{L}\p{N}_])(?:${choices(standaloneTokens)})(?![\p{L}\p{N}_])`,
        "gu",
      )
    : null;

  // Protect explicit dictionary expansions from being parsed again as scales or identifiers.
  const termPlaceholder = new Map<string, string>();
  const handlePlaceholder = new Map<string, string>();
  const placeholderSpoken = new Map<string, string>();
  let nextPlaceholder = 0xe000;

  for (const entry of termEntries) {
    const marker = String.fromCharCode(nextPlaceholder++);
    termPlaceholder.set(entry.token, marker);
    placeholderSpoken.set(marker, entry.spoken);
  }
  for (const entry of handleEntries) {
    const marker = String.fromCharCode(nextPlaceholder++);
    handlePlaceholder.set(entry.token.replace(/^@/, ""), marker);
    placeholderSpoken.set(marker, entry.spoken);
  }

  const termRegex = termTokens.length
    ? new RegExp(String.raw`(?<![\p{L}\p{N}_@])(?:${choices(termTokens)})(?![\p{L}\p{N}_\p{Sc}])`, "gu")
    : null;

  // Derive spoken currency/unit labels for fact and transcript verification directly from the dictionary.
  const labelSpoken = [...new Set([...currencyEntries, ...unitEntries].map((entry) => entry.spoken))].sort(
    (a, b) => b.length - a.length,
  );
  const labelTokens = new Set(labelSpoken.map(canonicalLabel).filter(Boolean));
  const labelPatterns = [...new Set(labelSpoken.map(labelPattern).filter(Boolean))];
  const labelRegex = labelPatterns.length
    ? new RegExp(String.raw`\b(?:${labelPatterns.join("|")})\b`, "g")
    : null;

  function expand(raw: string): string {
    let text = raw.normalize("NFC").replace(/\s+/g, " ").trim();

    // Remove only handles that duplicate the immediately preceding display name.
    text = text.replace(/\s*\(@([\p{L}\p{N}_]+)\)/gu, (match, handle: string, offset: number) => {
      const before = text.slice(Math.max(0, offset - 160), offset).split(/\s+/).slice(-6);
      return before.some((_, i) => sameName(before.slice(i).join("")) === sameName(handle)) ? "" : match;
    });

    if (/[\ue000-\uf8ff]/.test(text)) unsafe();

    text = text.replace(/\s*\/\s*/g, "/");
    if (termRegex) {
      text = text.replace(termRegex, (key) => termPlaceholder.get(key) ?? unsafe());
    }

    text = text.replace(/(?<![\p{L}\p{N}])@([\p{L}\p{N}_]+)/gu, (_, name: string) => {
      const handleMarker = handlePlaceholder.get(name);
      if (handleMarker) return handleMarker;
      const termMarker = termPlaceholder.get(name);
      if (termMarker) return termMarker;
      // Leave an unspeakable marker without turning handle digits into evidence.
      if (/\d/.test(name) || !/\p{L}/u.test(name)) return "@";
      return name.replaceAll("_", " ").replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());
    });

    // Expand complete forms before the numeric guards. Keep slash pairs literal
    // so neither a locale nor a fractional value is inferred.
    text = text
      .replace(/\bv(\d+(?:\.\d+){1,3})\b(?!\.\d)/gi, (_, version: string) =>
        "version " + version.split(".").map(numberWords).join(" point "),
      )
      .replace(/(\b[A-Z]{2,5}|[\ue000-\uf8ff])-(\d{1,3})\b(?![.-]\d)/g, (_, name: string, n: string) =>
        name.split("").join(" ") + " " + numberWords(n),
      )
      .replace(/\b(early|mid|late|end)-((?:19|20)\d{2})\b/gi, "$1 $2")
      .replace(/(?<![\d.:/])\b([01]?\d|2[0-3]):([0-5]\d)\b(?![:/]|\.\d)/g, (_, h: string, m: string) =>
        integer(+h) + " " + (m === "00" ? "zero zero" : +m < 10 ? "oh " + integer(+m) : integer(+m)),
      )
      .replace(/(?<![\d.:/\p{Sc}-])\b([1-9]\d?)\/([1-9]\d?)\b(?![:/%\p{Sc}]|[.-]\d)/gu, "$1 slash $2");

    if (/\d[.,]\d+(?:st|nd|rd|th|s)\b/.test(text)) unsafe();

    text = text
      .replace(operatorRegex, (_, op: string) => {
        const spoken: Record<string, string> = {
          "~": "about ",
          "≈": "about ",
          ">": "more than ",
          "<": "less than ",
        };
        return spoken[op];
      })
      .replace(/\b(\d{2})00s\b/g, (_, century: string) =>
        +century % 10 === 0 ? integer(+century / 10) + " thousands" : integer(+century) + " hundreds",
      )
      .replace(
        /\b(\d{2})([1-9])0s\b/g,
        (_, century: string, decade: string) => integer(+century) + " " + tens[+decade].replace(/y$/, "ies"),
      )
      .replace(/\b(\d+)(st|nd|rd|th)\b/g, (_, n: string, suffix: string) => {
        const last = +n % 100;
        const expected = last >= 11 && last <= 13 ? "th" : (["th", "st", "nd", "rd"][last % 10] ?? "th");
        if (suffix !== expected) unsafe();
        const irregular: Record<string, string> = {
          one: "first",
          two: "second",
          three: "third",
          five: "fifth",
          eight: "eighth",
          nine: "ninth",
          twelve: "twelfth",
        };
        return numberWords(n).replace(/[a-z]+$/, (word) => irregular[word] ?? word.replace(/y$/, "ie") + "th");
      });

    if (/\d,\d{1,2}(?!\d)|\d,\d{4}|\d\.\d+\.\d|\d\s*[-–—]\s*\d+\s*[-–—]\s*\d|(?<!\d)\.\d/.test(text)) {
      unsafe();
    }
    if (/[\ue000-\uf8ff]-\d|\p{L}-\d+[.,-]\d|\d[-.]\p{Lu}|\d[\\:]\d|\d\/|\/\d|\d\s*[-–—]\s*$|\d{1,3},\d{3}\.\d+,\d/u.test(text)) {
      unsafe();
    }

    if (moneyRange) {
      text = text.replace(
        moneyRange,
        (_, currency: string, low: string, high: string, magnitude?: string) =>
          `${low} to ${currency} ${high}${magnitude ? " " + magnitude : ""}`,
      );
    }
    text = text.replace(rangeRegex, "$1 to ");

    text = text
      .replace(
        quantityRegex,
        (_match, sign: string, prefix: string | undefined, n: string, magnitude?: string, suffix?: string) => {
          if (prefix && suffix) unsafe();
          const spoken = numberWords(n);
          const size = magnitude ? shortcuts[magnitude.toLowerCase()] || magnitude : "";
          const label = suffix === "%" ? "percent" : prefix || suffix ? lookupQuantityLabel(prefix || suffix!) : "";
          const parts = [sign === "+" ? "plus" : sign ? "minus" : "", spoken, size, label].filter(Boolean);
          return " " + parts.join(" ");
        },
      )
      .trim()
      .replace(/\s+/g, " ");

    if (standaloneRegex) {
      text = text.replace(standaloneRegex, lookupQuantityLabel);
    }
    return text
      .replace(/[\ue000-\uf8ff]/g, (marker) => placeholderSpoken.get(marker) ?? unsafe())
      .replace(/(?<=\p{L})\/(?=\p{L})/gu, " slash ");
  }

  function normalize(raw: string, transcript = false): string {
    const text = expand(raw);

    // Reject unknown acronyms and identifiers. Recognition can itself capitalize words.
    if (
      !text ||
      !/\p{L}/u.test(text) ||
      /[^\p{L}\p{M}\s.,!?;:'"()“”‘’…–—-]/u.test(text) ||
      (!transcript && /\b[A-Z]{2,}\b/.test(text))
    ) {
      unsafe();
    }
    return text;
  }

  function tokens(text: string): string[] {
    let normalized = text
      .toLowerCase()
      .replace(/(?:\b[a-z]\.){2,}/g, (match) => match.replaceAll(".", " ").trim())
      .replace(/\bper cent\b/g, "percent")
      .replace(/\b(more|less) than\b/g, "$1_than")
      .replace(/\b(?:around|approximately|roughly)\b/g, "about");
    if (labelRegex) {
      normalized = normalized.replace(labelRegex, (match) => canonicalLabel(match));
    }
    return normalized.match(/[\p{L}\p{M}_]+/gu) ?? [];
  }

  function facts(text: string): string[] {
    const groups: string[][] = [];
    let current: string[] = [];
    const words = tokens(text);
    for (const [i, token] of words.entries()) {
      if (["about", "more_than", "less_than"].includes(token) && !numericWords.has(words[i + 1])) {
        current = [];
        continue;
      }
      const connector = (token === "slash" || token === "oh") && current.length > 0 && numericWords.has(words[i + 1]);
      if (numericWords.has(token) || labelTokens.has(token) || connector) {
        if (!current.length) groups.push(current);
        current.push(token);
      } else if (token !== "and" || current.at(-1) !== "hundred") {
        current = [];
      }
    }
    return groups.map((group) => group.join(" "));
  }

  // Only spoken text must pass the final alphabet and abbreviation checks.
  return Object.assign(normalize, { tokens, facts, sourceFacts: (raw: string) => facts(expand(raw)) });
}

export function checkTranscript(
  expected: string,
  raw: string,
  normalize: SpeechNormalizer,
): "pass" | "mismatch" | "inconclusive" {
  if (!raw?.trim() || raw.length > 32_000 || /(?:…|\.{3,})["”’)]?\s*$/.test(raw)) {
    return "inconclusive";
  }

  let heard: string;
  try {
    heard = normalize(raw, true);
  } catch {
    return "inconclusive";
  }

  const expectedTokens = normalize.tokens(expected);
  const heardTokens = normalize.tokens(heard);
  if (
    !heardTokens.length ||
    (heardTokens.length < expectedTokens.length && heardTokens.every((word, i) => word === expectedTokens[i])) ||
    heardTokens.length < expectedTokens.length * 0.85 ||
    expectedTokens.slice(-2).join(" ") !== heardTokens.slice(-Math.min(expectedTokens.length, 2)).join(" ")
  ) {
    return "inconclusive";
  }

  const negations = (words: string[]) =>
    words.filter((word) => ["no", "not", "never", "without"].includes(word)).join("|");
  if (
    negations(expectedTokens) !== negations(heardTokens) ||
    normalize.facts(expected).join("|") !== normalize.facts(heard).join("|")
  ) {
    return "mismatch";
  }

  const names = new Set((expected.match(/(?<!\p{L})\p{Lu}[\p{L}\p{M}]*/gu) ?? []).map((s) => s.toLowerCase()));
  // Monotone alignment prevents a bag of the right words masking reordered names and amounts.
  let matched = 0;
  let cursor = 0;
  for (const word of expectedTokens) {
    let i = cursor;
    while (i < heardTokens.length && i < cursor + 6 && heardTokens[i] !== word) i++;
    if (heardTokens[i] === word) {
      matched++;
      cursor = i + 1;
    } else if (names.has(word) || word === "not" || word === "no") {
      return "mismatch";
    }
  }
  if (matched < expectedTokens.length * 0.85 || matched < heardTokens.length * 0.85) {
    return "inconclusive";
  }
  return "pass";
}
