import { TRPCError } from "@trpc/server";
import {
  AiInvalidRequest,
  AiMisconfigured,
  AiTransient,
  AiUnavailable,
  ContentRejected,
  classifyAiError,
} from "./ai-client";

export function publicAiError(error: unknown): TRPCError {
  const classified = classifyAiError(error);
  if (classified instanceof AiUnavailable) {
    return new TRPCError({ code: "PRECONDITION_FAILED", message: "Kimi AI is unavailable because the site owner's AI quota or entitlement is exhausted. The rest of the workspace remains available." });
  }
  if (classified instanceof AiMisconfigured) {
    return new TRPCError({ code: "PRECONDITION_FAILED", message: "Kimi AI is not provisioned for this deployment. Publish or reopen the site once, then retry. No fallback model was used." });
  }
  if (classified instanceof ContentRejected) {
    return new TRPCError({ code: "BAD_REQUEST", message: "Kimi could not process this brief. Revise the supplied content and try again." });
  }
  if (classified instanceof AiTransient) {
    return new TRPCError({ code: "TIMEOUT", message: "Kimi is temporarily unavailable. Retry deliberately when ready; the request was not automatically repeated." });
  }
  if (classified instanceof AiInvalidRequest) {
    return new TRPCError({ code: "BAD_REQUEST", message: "The AI request was invalid. No provider retry was attempted." });
  }
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Kimi analysis failed. No alternate model or fabricated result was used." });
}
