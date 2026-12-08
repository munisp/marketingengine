/**
 * Models sometimes write maths notation in plain copy ("Pending $\rightarrow$ Confirmed"). People read that as
 * garbage, so AI text is cleaned before it is saved: LaTeX arrows and symbols become the real characters and the
 * surrounding $…$ is dropped. Applies to every string inside an AI result, at any depth.
 */
const SYMBOLS: Record<string, string> = {
  rightarrow: "→", to: "→", longrightarrow: "→", Rightarrow: "⇒", leftarrow: "←", Leftarrow: "⇐",
  leftrightarrow: "↔", uparrow: "↑", downarrow: "↓", times: "×", cdot: "·", div: "÷", pm: "±",
  approx: "≈", neq: "≠", ne: "≠", leq: "≤", le: "≤", geq: "≥", ge: "≥", checkmark: "✓", bullet: "•",
  ldots: "…", dots: "…", degree: "°", infty: "∞", "%": "%",
};

// JSON decoding turns "\rightarrow" into a carriage return + "ightarrow" and "\times" / "\to" into a tab + "imes" / "o".
const CONTROL: Record<string, string> = { "\r": "\\r", "\t": "\\t", "\f": "\\f", "\b": "\\b" };
const restoreEscapes = (text: string) =>
  text.replace(/[\r\t\f\b](?=(ightarrow|imes|o|rac|eq|ullet|egree)\b)/g, ch => CONTROL[ch] ?? ch);

export function cleanAiString(input: string): string {
  const text = restoreEscapes(input);
  const replaceCommands = (value: string) =>
    value.replace(/\\(rightarrow|longrightarrow|Rightarrow|leftarrow|Leftarrow|leftrightarrow|uparrow|downarrow|times|cdot|div|pm|approx|neq|ne|leq|le|geq|ge|checkmark|bullet|ldots|dots|degree|infty|to|%)(?![A-Za-z])/g,
      (_, name: string) => SYMBOLS[name] ?? "");
  // $…$ spans that held only notation: drop the dollars once the commands are replaced. Money such as "$5" is kept.
  let out = text.replace(/\$([^$\n]{1,40})\$/g, (whole, inner: string) =>
    /\\[A-Za-z%]/.test(inner) ? replaceCommands(inner).trim() : whole);
  out = replaceCommands(out);
  return out.replace(/ {2,}/g, " ");
}

export function cleanAiText<T>(value: T): T {
  if (typeof value === "string") return cleanAiString(value) as T;
  if (Array.isArray(value)) return value.map(item => cleanAiText(item)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, cleanAiText(item)])) as T;
  }
  return value;
}
