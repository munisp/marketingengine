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
    return new TRPCError({ code: "PRECONDITION_FAILED", message: "The AI assistant is unavailable because the site owner's AI quota or entitlement is exhausted. The rest of the workspace remains available." });
  }
  if (classified instanceof AiMisconfigured) {
    return new TRPCError({ code: "PRECONDITION_FAILED", message: "The AI assistant is not set up for this deployment yet. No fallback model was used." });
  }
  if (classified instanceof ContentRejected) {
    return new TRPCError({ code: "BAD_REQUEST", message: "The AI assistant could not process this brief. Revise the supplied content and try again." });
  }
  if (classified instanceof AiTransient) {
    return new TRPCError({ code: "TIMEOUT", message: "The AI assistant is temporarily unavailable. Retry deliberately when ready; the request was not automatically repeated." });
  }
  if (classified instanceof AiInvalidRequest) {
    return new TRPCError({ code: "BAD_REQUEST", message: "The AI request was invalid. No provider retry was attempted." });
  }
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The AI analysis failed. No alternate model or fabricated result was used." });
}
