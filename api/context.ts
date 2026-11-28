import type { FetchCreateContextFnOptions } from "@trpc/server/adapters/fetch";
import type { User } from "@db/pg-schema";
import { authenticateRequest } from "./kimi/auth";
import { authenticateKeycloakRequest } from "./keycloak-auth";

export type TrpcContext = {
  req: Request;
  resHeaders: Headers;
  user?: User;
};

export async function createContext(
  opts: FetchCreateContextFnOptions,
): Promise<TrpcContext> {
  const ctx: TrpcContext = { req: opts.req, resHeaders: opts.resHeaders };
  try {
    // Self-hosted deployments verify Keycloak JWTs locally even after APISIX.
    // The hosted preview continues to use its Kimi session cookie.
    ctx.user = await authenticateKeycloakRequest(opts.req.headers)
      ?? await authenticateRequest(opts.req.headers);
  } catch {
    // Authentication is optional here; protected procedures reject a missing user.
  }
  return ctx;
}
