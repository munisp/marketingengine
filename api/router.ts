import { authRouter } from "./auth-router";
import { workspaceRouter } from "./workspace-router";
import { dataRouter } from "./data-router";
import { creativeRouter } from "./creative-router";
import { approvalRouter } from "./approval-router";
import { agentRouter } from "./agent-router";
import { toolRouter } from "./tool-router";
import { storageRouter } from "./storage-router";
import { tokenRouter } from "./token-router";
import { seoRouter } from "./seo-router";
import { videoRouter } from "./video-router";
import { likenessRouter } from "./likeness-router";
import { growthRouter } from "./growth-router";
import { decisionRouter } from "./decision-router";
import { launchpadRouter } from "./launchpad-router";
import { revenueRouter } from "./revenue-router";
import { advancedSeoRouter } from "./advanced-seo-router";
import { connectivityRouter } from "./connectivity-router";
import { acquisitionRouter } from "./acquisition-router";
import { conciergeLinkRouter } from "./concierge-link";
import { revenueClosureRouter } from "./revenue-closure-router";
import { messagingRouter } from "./messaging-router";
import { socialRouter } from "./social-router";
import { reportingRouter } from "./reporting-router";
import { evaluationRouter } from "./evaluation-router";
import { lifecycleRouter } from "./lifecycle-router";
import { intelligenceRouter } from "./intelligence-router";
import { platformRouter } from "./platform-router";
import { createRouter, publicQuery } from "./middleware";

export const appRouter = createRouter({
  ping: publicQuery.query(() => ({ ok: true, ts: Date.now() })),
  auth: authRouter,
  workspace: workspaceRouter,
  data: dataRouter,
  creative: creativeRouter,
  approval: approvalRouter,
  agent: agentRouter,
  tool: toolRouter,
  storage: storageRouter,
  token: tokenRouter,
  seo: seoRouter,
  video: videoRouter,
  likeness: likenessRouter,
  growth: growthRouter,
  decision: decisionRouter,
  launchpad: launchpadRouter,
  revenue: revenueRouter,
  seoAdvanced: advancedSeoRouter,
  connectivity: connectivityRouter,
  acquisition: acquisitionRouter,
  conciergeLink: conciergeLinkRouter,
  revenueClosure: revenueClosureRouter,
  messaging: messagingRouter,
  social: socialRouter,
  reporting: reportingRouter,
  evaluation: evaluationRouter,
  lifecycle: lifecycleRouter,
  intelligence: intelligenceRouter,
  platform: platformRouter,
});

export type AppRouter = typeof appRouter;
