export const decisionUseCases = [
  "engager_triage",
  "seo_workflow",
  "video_moments",
  "creative_qa",
  "approval_triage",
  "kimi_routing",
  "local_service",
] as const;

export type DecisionUseCase = (typeof decisionUseCases)[number];
export type DecisionMode = "shadow" | "advisory";
export type DecisionRunStatus = "running" | "completed" | "blocked" | "failed";
export type ReviewDisposition = "pending" | "accepted" | "overridden";

export type JevQuestion =
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: [string, string, string] }
  | { type: "noul"; instructions: string };

export type JevAnswer =
  | { choice: string; probabilities?: Record<string, number>; confidence?: number }
  | { score: number; probabilities?: Record<string, number>; confidence?: number; legend?: string[] }
  | { noul: number };

export type DecisionAnswers = Record<string, JevAnswer>;
export type DecisionState = Record<string, string | number | boolean | null | string[]>;

export const decisionUseCaseLabels: Record<DecisionUseCase, string> = {
  engager_triage: "Engager & inbound lead",
  seo_workflow: "SEO workflow & quality",
  video_moments: "Video moment & storyboard",
  creative_qa: "Creative classification & QA",
  approval_triage: "Approval reviewer triage",
  kimi_routing: "Kimi task routing",
  local_service: "Local service & quote",
};

export const decisionUseCaseDescriptions: Record<DecisionUseCase, string> = {
  engager_triage: "Routes enquiries from people who gave permission, after checking the opt-out list. It never sends messages.",
  seo_workflow: "Selects refresh, consolidation, rewrite, evidence, or human routes. Search and ROI arithmetic stay in code.",
  video_moments: "Ranks supplied moments and flags storyboard risk. It does not clear rights or start media production.",
  creative_qa: "Classifies creative and identifies pre-flight review needs. It cannot declare assets legally cleared.",
  approval_triage: "Assigns review specialization and evidence gaps without changing approval or provider state.",
  kimi_routing: "Chooses no-model, evidence, Kimi, clarification, or specialist handling with bounded output checks.",
  local_service: "Works out what is being asked; fixed eligibility rules, price lists and zone rules calculate any quote.",
};

export const decisionRoutes: Record<DecisionUseCase, string[]> = {
  engager_triage: ["sales", "support", "nurture", "clarify", "other"],
  seo_workflow: ["refresh", "consolidate", "rewrite", "retrieve_evidence", "human_review"],
  video_moments: ["short_form", "storyboard", "human_review", "reject"],
  creative_qa: ["ready_for_review", "revise", "compliance_review", "unclear"],
  approval_triage: ["finance_review", "brand_review", "legal_review", "standard_review", "clarify"],
  kimi_routing: ["no_model", "retrieve_evidence", "kimi", "clarify", "specialist"],
  local_service: ["matched", "clarify", "unsupported"],
};

export const serviceCatalog = {
  plumbing: { label: "Plumbing", base: 80, hourly: 65, minimumHours: 1, urgentMultiplier: 1.35 },
  electrical: { label: "Electrical", base: 95, hourly: 75, minimumHours: 1, urgentMultiplier: 1.4 },
  cleaning: { label: "Cleaning", base: 45, hourly: 32, minimumHours: 2, urgentMultiplier: 1.2 },
  moving: { label: "Moving", base: 120, hourly: 70, minimumHours: 2, urgentMultiplier: 1.25 },
} as const;

export type ServiceType = keyof typeof serviceCatalog;
export const zoneMultipliers = { central: 1, suburban: 1.1, remote: 1.25 } as const;
export type ServiceZone = keyof typeof zoneMultipliers;

export function deterministicQuote(service: ServiceType, zone: ServiceZone, hours: number, urgent: boolean) {
  const rate = serviceCatalog[service];
  const billableHours = Math.max(rate.minimumHours, Math.min(12, Math.ceil(hours * 2) / 2));
  const subtotal = (rate.base + rate.hourly * billableHours) * zoneMultipliers[zone] * (urgent ? rate.urgentMultiplier : 1);
  return {
    currency: "USD",
    amount: Math.round(subtotal * 100) / 100,
    billableHours,
    formula: `(${rate.base} + ${rate.hourly} × ${billableHours}) × ${zoneMultipliers[zone]}${urgent ? ` × ${rate.urgentMultiplier}` : ""}`,
    service: rate.label,
    zone,
  };
}

export type DecisionSubjectView = { id: number; title: string; detail: string | null; status: string };
export type DecisionPolicyView = {
  id: number;
  workspaceId: number;
  useCase: string;
  mode: string;
  model: string;
  minConfidence: string;
  questionSetVersion: number;
  enabled: boolean;
  config: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
};
export type DecisionRunView = {
  id: number;
  workspaceId: number;
  policyId: number;
  requestedBy: number;
  useCase: string;
  subjectType: string;
  subjectId: string;
  idempotencyKey: string;
  stateHash: string;
  status: string;
  mode: string;
  requestedModel: string;
  resolvedModel: string | null;
  questionSetVersion: number;
  minConfidence: string;
  answers: Record<string, unknown> | null;
  recommendedRoute: string | null;
  confidence: string | null;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number | null;
  costUsd: string;
  externalCallMade: boolean;
  deterministicResult: Record<string, unknown> | null;
  error: string | null;
  reviewDisposition: string;
  finalRoute: string | null;
  reviewNotes: string | null;
  reviewedBy: number | null;
  createdAt: Date;
  reviewedAt: Date | null;
  completedAt: Date | null;
};
export type DecisionListView = {
  policies: DecisionPolicyView[];
  runs: DecisionRunView[];
  serviceRequests: unknown[];
  subjects: Record<DecisionUseCase, DecisionSubjectView[]>;
  summary: { runs: number; completed: number; pendingReview: number; overrides: number; overrideRate: number; inputTokens: number; costUsd: number; averageLatencyMs: number | null };
  labels: typeof decisionUseCaseLabels;
  descriptions: typeof decisionUseCaseDescriptions;
  serviceCatalog: typeof serviceCatalog;
  provider: { configured: boolean; defaultModel: string; inputUsdPerMillion: string };
};
