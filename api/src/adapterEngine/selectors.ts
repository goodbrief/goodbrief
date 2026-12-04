import { invalid, safeName } from "./limits.js";

interface Test { kind: "type" | "id" | "class" | "attr" | "nth"; name: string; value?: string }
export interface Step { child: boolean; tests: Test[] }

// Consume tokens left to right. All token patterns are fixed in source. Evaluate
// the parsed steps on the inert DOM so descendant chains never backtrack.
export function parseSelector(selector: string, path: string): Step[] {
  const steps: Step[] = [];
  let rest = selector.trim();
  let child = false;
  const fail = () => invalid(path, "unsupported CSS selector");
  if (!rest || selector.length > 256) fail();
  while (rest) {
    const tests: Test[] = [];
    const tag = /^[A-Za-z][A-Za-z0-9-]*/.exec(rest);
    if (tag) {
      tests.push({ kind: "type", name: tag[0].toLowerCase() });
      rest = rest.slice(tag[0].length);
    }
    while (rest && rest[0] !== " " && rest[0] !== ">") {
      const token = /^([.#])([a-zA-Z_][\w-]*)/.exec(rest);
      const attr = /^\[([a-zA-Z][\w-]*)=(?:"([\w .:-]+)"|'([\w .:-]+)'|([a-zA-Z_][\w-]*))\]/.exec(rest);
      const nth = /^:nth-of-type\(([1-9][0-9]{0,3})\)/.exec(rest);
      if (token) tests.push({ kind: token[1] === "#" ? "id" : "class", name: token[2] });
      else if (attr) tests.push({ kind: "attr", name: attr[1], value: attr[2] ?? attr[3] ?? attr[4] });
      else if (nth) tests.push({ kind: "nth", name: nth[1] });
      else fail();
      rest = rest.slice((token ?? attr ?? nth)[0].length);
      if (tests.length > 8) fail();
    }
    if (!tests.length || steps.length >= 8) fail();
    steps.push({ child, tests });
    if (!rest) break;
    rest = rest.trimStart();
    child = rest.startsWith(">");
    if (child) rest = rest.slice(1).trimStart();
    if (!rest) fail();
  }
  return steps;
}

function matches(el: Element, nth: number, tests: Test[]) {
  return tests.every(test => {
    switch (test.kind) {
      case "type": return el.localName === test.name;
      case "class": return el.classList.contains(test.name);
      case "id": return el.id === test.name;
      case "attr": return el.getAttribute(test.name) === test.value;
      case "nth": return nth === Number(test.name);
    }
  });
}

// Recursion only sees trees that passed the DOM depth check. For each
// step, track whether the parent (>) or any ancestor (space) matched it.
export function select(root: Element, steps: Step[], visit: () => void, limit: number): Element[] {
  const found: Element[] = [];
  function walk(parent: Element, parentMatches: boolean[], ancestors: boolean[]) {
    const counts = new Map<string, number>();
    for (let el = parent.firstElementChild; el; el = el.nextElementSibling) {
      visit();
      const nth = (counts.get(el.localName) ?? 0) + 1;
      counts.set(el.localName, nth);
      const current = steps.map((step, i) => {
        const previous = step.child ? parentMatches : ancestors;
        return (i === 0 || previous[i - 1]) && matches(el, nth, step.tests);
      });
      if (current.at(-1)) found.push(el);
      if (found.length === limit) return;
      walk(el, current, current.map((matched, i) => matched || ancestors[i]));
      if (found.length === limit) return;
    }
  }
  walk(root, [], []);
  return found;
}

export function jsonPath(value: string, path: string, items: boolean): string[] {
  if (!/^\$(?:\.[a-zA-Z_][\w-]*|\[\*\])*$/.test(value)) invalid(path, "unsupported JSON path");
  const parts: string[] = value.slice(1).match(/[\w-]+|\*/g) ?? [];
  if (parts.length > 16 || !parts.every(safeName) || (!items && parts.includes("*"))) invalid(path, "unsupported JSON path");
  return parts;
}
