import { ErrorMessages } from "@contracts/constants";
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import { log } from "./lib/logger";
import { withSystemTransaction, withTenantTransaction } from "./queries/connection";

type ValidationIssue = { code?: string; path?: unknown[]; message?: string; format?: string; minimum?: number | bigint; maximum?: number | bigint; origin?: string; values?: unknown[]; input?: unknown };

function fieldLabel(path: unknown[] | undefined): string {
  const name = [...(path ?? [])].reverse().find(part => typeof part === "string") as string | undefined;
  if (!name) return "Input";
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function describeIssue(issue: ValidationIssue): string {
  const text = issue.origin === "string";
  switch (issue.code) {
    case "invalid_format":
      if (issue.format === "email") return "enter a valid email address";
      if (issue.format === "url") return "enter a full web address, starting with https://";
      return "is not in the expected format";
    case "too_small":
      return text ? `use at least ${issue.minimum} characters` : `must be at least ${issue.minimum}`;
    case "too_big":
      return text ? `use at most ${issue.maximum} characters` : `must be at most ${issue.maximum}`;
    case "invalid_value":
      return Array.isArray(issue.values) && issue.values.length <= 8 ? `choose one of: ${issue.values.join(", ")}` : "is not an allowed value";
    case "invalid_type":
      return issue.input === undefined ? "is required" : "has the wrong type";
    default:
      return issue.message ?? "is not valid";
  }
}

export function friendlyValidationMessage(issues: unknown[]): string {
  const parts = (issues as ValidationIssue[]).slice(0, 3).map(issue => `${fieldLabel(issue.path)}: ${describeIssue(issue)}`);
  return `Please check the form. ${parts.join(". ")}${issues.length > 3 ? ` (and ${issues.length - 3} more)` : ""}.`;
}

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
  // G9: a procedure that throws never reaches app.onError — the tRPC fetch
  // adapter catches it and returns its own 500 JSON, so the Hono error handler
  // is bypassed entirely. That left the most common real failure (a mutation
  // 500ing) with NO structured record in app.log on the server side; it only
  // appeared if the caller happened to log it in its own catch. This hook is the
  // missing server-side safety net. INTERNAL_SERVER_ERROR only: the TRPCErrors
  // thrown below (UNAUTHORIZED / FORBIDDEN) are deliberate business answers, not
  // crashes, and logging those would drown the file.
  errorFormatter({ shape, error }) {
    if (error.code === "INTERNAL_SERVER_ERROR") {
      log.error("trpc procedure failed", {
        path: shape.data?.path,
        code: error.code,
        error: error.message,
        stack: error.stack,
      });
    }
    // Input-validation failures used to reach the screen as raw schema JSON. Send one readable sentence
    // instead (the structured issues stay available in data.fields for forms that want them).
    const issues = (error.cause as { issues?: unknown } | undefined)?.issues;
    if (error.code === "BAD_REQUEST" && Array.isArray(issues) && issues.length) {
      return { ...shape, message: friendlyValidationMessage(issues), data: { ...shape.data, fields: issues.slice(0, 10) } };
    }
    return shape;
  },
});

const withControlPlaneTransaction = t.middleware(async ({ ctx, getRawInput, next }) => {
  const rawInput = await getRawInput();
  const candidate = typeof rawInput === "object" && rawInput !== null && "workspaceId" in rawInput
    ? rawInput.workspaceId
    : undefined;
  if (typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate > 0) {
    return withTenantTransaction(
      { workspaceId: candidate, userId: ctx.user?.id ?? null },
      next,
    );
  }
  return withSystemTransaction(ctx.user?.id ?? null, next);
});

export const createRouter = t.router;
export const publicQuery = t.procedure.use(withControlPlaneTransaction);

const requireAuth = t.middleware(async (opts) => {
  const { ctx, next } = opts;

  if (!ctx.user) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: ErrorMessages.unauthenticated,
    });
  }

  return next({ ctx: { ...ctx, user: ctx.user } });
});

function requireRole(role: string) {
  return t.middleware(async (opts) => {
    const { ctx, next } = opts;

    if (!ctx.user || ctx.user.role !== role) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: ErrorMessages.insufficientRole,
      });
    }

    return next({ ctx: { ...ctx, user: ctx.user } });
  });
}

export const authedQuery = t.procedure.use(requireAuth).use(withControlPlaneTransaction);
export const adminQuery = authedQuery.use(requireRole("admin"));
