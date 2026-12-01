const wordPattern = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

function words(value: string): string[] {
  return (value.toLocaleLowerCase().match(wordPattern) ?? []).filter(word => word.length > 1);
}

export function assessTranscript(expectedScript: string, transcript: string) {
  const expected = [...new Set(words(expectedScript))];
  const actual = new Set(words(transcript));
  const missing = expected.filter(word => !actual.has(word));
  const coverage = expected.length ? (expected.length - missing.length) / expected.length : 0;
  const expectedCharacters = expectedScript.trim().length;
  const transcriptCharacters = transcript.trim().length;
  const lengthRatio = expectedCharacters ? transcriptCharacters / expectedCharacters : 0;
  const flags: string[] = [];
  if (coverage < 0.9) flags.push("script_coverage_below_90_percent");
  if (lengthRatio < 0.65 || lengthRatio > 1.6) flags.push("transcript_length_mismatch");
  if (transcriptCharacters < 20) flags.push("transcript_too_short");
  return {
    status: flags.length ? "review_required" : "passed",
    scriptCoverage: Math.round(coverage * 10_000) / 10_000,
    missingTerms: missing.slice(0, 100),
    lengthRatio: Math.round(lengthRatio * 1000) / 1000,
    flags,
    method: "Deterministic unique-term coverage and length checks; not a claim of audiovisual quality or provider transcription.",
  };
}

export function measureBrandVisibility(brand: string, response: string, brandDomain?: string) {
  const mentionPattern = new RegExp(brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  const urls = response.match(/https?:\/\/[^\s)\]}>]+/gi) ?? [];
  const normalizedDomain = brandDomain?.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
  const ownDomainCited = normalizedDomain ? urls.some(url => {
    try {
      const hostname = new URL(url).hostname.toLowerCase();
      return hostname === normalizedDomain || hostname.endsWith(`.${normalizedDomain}`);
    } catch {
      return false;
    }
  }) : false;
  return {
    mentioned: mentionPattern.test(response),
    ownDomainCited,
    responseCharacters: response.length,
    detectedCitationCount: urls.length,
    methodology: "Deterministic brand mention and URL detection over one dated model response; not a market-wide visibility estimate.",
  };
}

export function sanitizedBusinessValue(value: unknown): unknown {
  const redact = (key: string) => /phone|personal.?email|home.?address|password|token|secret/i.test(key);
  if (Array.isArray(value)) return value.slice(0, 100).map(sanitizedBusinessValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !redact(key))
      .slice(0, 100)
      .map(([key, item]) => [key, sanitizedBusinessValue(item)]));
  }
  if (typeof value === "string") return value.slice(0, 4000);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  return null;
}
