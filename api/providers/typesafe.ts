import { createHash } from "node:crypto";
import { z } from "zod";
import type { DecisionAnswers, DecisionState, JevQuestion } from "@contracts/decisions";
import { ProviderRequestError, providerEnv, requestProviderJson } from "./http";

const answerSchema = z.union([
  z.object({ choice: z.string(), probabilities: z.record(z.string(), z.number()).optional(), confidence: z.number().min(0).max(1).optional() }).strict(),
  z.object({ score: z.number(), probabilities: z.record(z.string(), z.number()).optional(), confidence: z.number().min(0).max(1).optional(), legend: z.array(z.string()).optional() }).strict(),
  z.object({ noul: z.number().min(0).max(1) }).strict(),
]);

const responseSchema = z.object({
  model: z.string().min(1).max(160),
  usage: z.object({ input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative().default(0) }).passthrough(),
  answers: z.record(z.string(), answerSchema),
}).passthrough();

export type TypeSafeDecisionResult = {
  answers: DecisionAnswers;
  requestedModel: string;
  resolvedModel: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  costUsd: number;
  stateHash: string;
};

function validateState(state: DecisionState) {
  const encoded = JSON.stringify(state);
  if (encoded.length > 24_000) throw new Error("Decision state exceeds the compact-state limit. Supply bounded excerpts, not a full record or conversation.");
  return createHash("sha256").update(encoded).digest("hex");
}

function validateAnswers(questions: Record<string, JevQuestion>, answers: DecisionAnswers) {
  for (const [name, question] of Object.entries(questions)) {
    const answer = answers[name];
    if (!answer) throw new ProviderRequestError("TypeSafe", 200, `TypeSafe omitted the required answer '${name}'. No route was accepted.`);
    if ("choice" in answer) {
      if (question.type !== "choice" || !(answer.choice in question.criteria)) {
        throw new ProviderRequestError("TypeSafe", 200, `TypeSafe returned an unsupported choice for '${name}'. No route was accepted.`);
      }
    } else if ("score" in answer) {
      if (question.type !== "score" || !Number.isFinite(answer.score)) {
        throw new ProviderRequestError("TypeSafe", 200, `TypeSafe returned an invalid score for '${name}'.`);
      }
    } else if (question.type !== "noul") {
      throw new ProviderRequestError("TypeSafe", 200, `TypeSafe returned an invalid Noul answer for '${name}'.`);
    }
  }
}

export async function decideWithTypeSafe(input: {
  state: DecisionState;
  questions: Record<string, JevQuestion>;
  model?: string;
}): Promise<TypeSafeDecisionResult> {
  const config = providerEnv("TypeSafe", ["TYPESAFE_API_KEY"]);
  const stateHash = validateState(input.state);
  const requestedModel = input.model || process.env.TYPESAFE_MODEL?.trim() || "jev-latest";
  const inputTokenPricePerMillion = Number(process.env.TYPESAFE_INPUT_USD_PER_MILLION || "0.042");
  if (!Number.isFinite(inputTokenPricePerMillion) || inputTokenPricePerMillion < 0 || inputTokenPricePerMillion > 1000) {
    throw new Error("TYPESAFE_INPUT_USD_PER_MILLION must be a non-negative finite number no greater than 1000.");
  }
  const startedAt = Date.now();
  const raw = await requestProviderJson<unknown>({
    provider: "TypeSafe",
    url: "https://api.typesafe.ai/v1/systemone",
    method: "POST",
    headers: { authorization: `Bearer ${config.TYPESAFE_API_KEY}` },
    body: { model: requestedModel, state: input.state, questions: input.questions },
    timeoutMs: 30_000,
    maxBytes: 1_000_000,
  });
  const parsed = responseSchema.safeParse(raw);
  if (!parsed.success) throw new ProviderRequestError("TypeSafe", 200, "TypeSafe returned a response that failed the decision contract. No route was accepted.");
  const answers = parsed.data.answers as DecisionAnswers;
  validateAnswers(input.questions, answers);
  return {
    answers,
    requestedModel,
    resolvedModel: parsed.data.model,
    inputTokens: parsed.data.usage.input_tokens,
    outputTokens: parsed.data.usage.output_tokens,
    latencyMs: Date.now() - startedAt,
    costUsd: Math.round((parsed.data.usage.input_tokens * inputTokenPricePerMillion / 1_000_000) * 100_000_000) / 100_000_000,
    stateHash,
  };
}
