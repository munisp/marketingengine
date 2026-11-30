import type { LaunchpadProfileView, PaymentMethod, SettlementStatus } from "./launchpad";

export const revenueChannels = [
  "google",
  "meta",
  "tiktok",
  "linkedin",
  "youtube",
  "whatsapp",
  "website",
  "email",
  "referral",
  "partner",
  "direct",
  "organic",
  "other",
] as const;
export type RevenueChannel = (typeof revenueChannels)[number];

export const agreementStatuses = ["draft", "accepted", "superseded", "terminated"] as const;
export type AgreementStatus = (typeof agreementStatuses)[number];
export const enquiryStages = ["new", "qualified", "opportunity", "won", "lost", "disqualified"] as const;
export type EnquiryStage = (typeof enquiryStages)[number];
export const customerClasses = ["new", "existing", "unknown"] as const;
export type CustomerClass = (typeof customerClasses)[number];
export const evidenceTiers = ["verified", "partially_supported", "insufficient"] as const;
export type EvidenceTier = (typeof evidenceTiers)[number];
export const assessmentStates = ["eligible", "pending_evidence", "ineligible", "disputed"] as const;
export type AssessmentState = (typeof assessmentStates)[number];
export const adjustmentTypes = ["refund", "chargeback", "tax", "pass_through"] as const;
export type AdjustmentType = (typeof adjustmentTypes)[number];
export const conversionProviders = ["google_ads", "meta_ads", "tiktok_ads", "linkedin_ads"] as const;
export type ConversionProvider = (typeof conversionProviders)[number];
export const experimentStatuses = ["draft", "running", "completed", "insufficient_data"] as const;
export type ExperimentStatus = (typeof experimentStatuses)[number];
export const experimentConclusions = ["not_evaluated", "insufficient_data", "inconclusive", "supports_hypothesis", "does_not_support_hypothesis"] as const;
export type ExperimentConclusion = (typeof experimentConclusions)[number];

export type CommercialRuleSet = {
  feeBasisPoints: number;
  attributionWindowDays: number;
  eligibleChannels: RevenueChannel[];
  repeatPurchasesEligible: boolean;
  processingFeesReduceBase: boolean;
  refundWindowDays: number;
  partialPaymentRule: "full_collection_only";
};

export type CommercialAgreementView = CommercialRuleSet & {
  id: number;
  marketProfileId: number;
  version: number;
  status: AgreementStatus;
  currency: string;
  effectiveDate: string;
  newCustomerDefinition: string;
  eligibleRevenueDefinition: string;
  exclusions: string;
  invoiceTerms: string;
  disputeProcedure: string;
  createdBy: number;
  acceptedBy: number | null;
  acceptedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type RevenueReadinessInput = {
  contributionPerSaleMinor: number;
  monthlyCapacitySales: number;
  responseOwner: string;
  responseHours: string;
  expectedMonthlyEligibleRevenueMinor: number;
  monthlyOperatingCostMinor: number;
  lawfulFulfilmentConfirmed: boolean;
  accurateRecordsConfirmed: boolean;
  mediaSpendSeparateConfirmed: boolean;
};

export type RevenueReadinessView = RevenueReadinessInput & {
  id: number;
  marketProfileId: number;
  currency: string;
  ready: boolean;
  missingRequirements: string[];
  projectedSuccessFeeMinor: number | null;
  projectedPlatformContributionMinor: number | null;
  updatedAt: Date;
};

export type RevenueEnquiryView = {
  id: number;
  agreementId: number;
  campaignId: number | null;
  enquiryReference: string;
  customerReference: string;
  sourceChannel: RevenueChannel;
  enquiryDate: string;
  customerClass: CustomerClass;
  permissionBasis: string;
  responseOwner: string;
  stage: EnquiryStage;
  qualificationNote: string;
  lostReason: string;
  respondedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type RevenueAdjustmentView = {
  id: number;
  assessmentId: number;
  type: AdjustmentType;
  amountMinor: number;
  externalReference: string;
  occurredDate: string;
  note: string;
  createdBy: number;
  createdAt: Date;
};

export type RevenueAssessmentView = {
  id: number;
  agreementId: number;
  agreementVersion: number;
  enquiryId: number | null;
  enquiryReference: string | null;
  saleId: number;
  saleReference: string;
  settlementId: number | null;
  cashCollectionConfirmed: boolean;
  state: AssessmentState;
  evidenceTier: EvidenceTier;
  customerClass: CustomerClass;
  grossMinor: number;
  processingFeeMinor: number;
  adjustmentMinor: number;
  eligibleMinor: number;
  feeMinor: number;
  currency: string;
  reasonCodes: string[];
  explanation: string;
  disputeReason: string;
  assessedBy: number;
  assessedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  adjustments: RevenueAdjustmentView[];
  chargedFeeMinor: number;
  creditedFeeMinor: number;
  outstandingFeeDeltaMinor: number;
};

export type RevenueStatementLineView = {
  id: number;
  assessmentId: number;
  saleReference: string;
  agreementVersion: number;
  direction: "charge" | "credit";
  grossMinor: number;
  adjustmentMinor: number;
  eligibleMinor: number;
  feeMinor: number;
  explanation: string;
};

export type RevenueStatementView = {
  id: number;
  statementReference: string;
  periodStart: string;
  periodEnd: string;
  currency: string;
  status: "issued" | "partially_paid" | "disputed" | "paid" | "void";
  eligibleMinor: number;
  feeMinor: number;
  notes: string;
  createdBy: number;
  issuedAt: Date;
  dueAt: Date | null;
  collectionUpdatedAt: Date | null;
  lines: RevenueStatementLineView[];
};

export type ConversionFeedbackView = {
  id: number;
  assessmentId: number;
  provider: ConversionProvider;
  conversionName: string;
  idempotencyKey: string;
  payloadHash: string;
  status: "prepared" | "blocked" | "sending" | "accepted" | "failed";
  externalCallMade: boolean;
  providerAccepted: boolean;
  providerReference: string | null;
  responseEvidence: Record<string, unknown> | null;
  attemptedAt: Date | null;
  reconciledAt: Date | null;
  reconciliationNote: string;
  blockedReason: string;
  createdBy: number;
  createdAt: Date;
};

export type ExperimentDiagnostics = {
  minimumSamplesMet: boolean;
  controlledDesignConfirmed: boolean;
  difference: number | null;
  confidenceInterval: {
    lower: number;
    upper: number;
    level: 0.95;
    method: "Newcombe hybrid score";
  } | null;
  uncertaintyNote: string;
  requestedConclusionIgnored: true;
};

export type ExperimentAssignmentEvidence = {
  totalAssignments: number;
  baselineAssignments: number;
  comparisonAssignments: number;
  baselineExposedSubjects: number;
  comparisonExposedSubjects: number;
  totalExposureEvents: number;
};

export type RevenueExperimentView = {
  id: number;
  name: string;
  hypothesis: string;
  baselineDescription: string;
  comparisonDescription: string;
  startDate: string;
  endDate: string;
  stoppingRule: string;
  minimumEnquiriesPerGroup: number;
  comparisonBasisPoints: number;
  baselineEnquiries: number;
  comparisonEnquiries: number;
  baselineSales: number;
  comparisonSales: number;
  controlledDesignConfirmed: boolean;
  status: ExperimentStatus;
  conclusion: ExperimentConclusion;
  resultNote: string;
  diagnostics: ExperimentDiagnostics | null;
  assignmentEvidence: ExperimentAssignmentEvidence;
  baselineConversionRate: number | null;
  comparisonConversionRate: number | null;
  createdBy: number;
  createdAt: Date;
  updatedAt: Date;
};

export type RevenueSummary = {
  currency: string;
  eligibleRevenueMinor: number;
  currentSuccessFeesMinor: number;
  issuedFeesMinor: number;
  pendingAssessmentCount: number;
  disputedCount: number;
  ineligibleCount: number;
  adjustmentMinor: number;
  newCustomerEnquiries: number;
  wonEnquiries: number;
  performanceGuaranteed: false;
  incrementalityProven: false;
};

export type RevenueWorkspaceView = {
  profile: LaunchpadProfileView | null;
  profiles: LaunchpadProfileView[];
  campaigns: Array<{ id: number; name: string; channel: string }>;
  sales: Array<{
    id: number;
    saleReference: string;
    saleDate: string;
    amountMinor: number;
    currency: string;
    paymentMethod: PaymentMethod;
    paymentReference: string | null;
    customerReference: string;
    campaignId: number | null;
    settlementStatus: SettlementStatus;
  }>;
  readiness: RevenueReadinessView | null;
  agreements: CommercialAgreementView[];
  enquiries: RevenueEnquiryView[];
  assessments: RevenueAssessmentView[];
  statements: RevenueStatementView[];
  feedback: ConversionFeedbackView[];
  experiments: RevenueExperimentView[];
  summary: RevenueSummary;
  external: {
    conversionFeedbackSent: boolean;
    providerAcceptanceClaimed: boolean;
    livePaymentSync: boolean;
    performanceGuaranteed: false;
    incrementalityProven: false;
  };
};

export const revenuePracticeGuide = [
  { title: "Capture existing high-intent demand", detail: "Start with accurate business profiles, specific search demand, service-specific pages and tracked calls or WhatsApp enquiries before broad audience buying." },
  { title: "Respond and qualify consistently", detail: "Name a response owner, publish staffed hours, record qualification and lost reasons, and pause demand when fulfilment capacity is full." },
  { title: "Use selected demand creation", detail: "Add Meta, Instagram, TikTok, YouTube or LinkedIn only when the category, audience, creative and response capacity fit." },
  { title: "Build referral and permissioned retention", detail: "Use customers, partners, events, referrals and useful sign-up offers. Never buy or scrape contact lists." },
  { title: "Optimize for collected contribution", detail: "Review qualified opportunities, completed sales, collected revenue, refunds and customer contribution—not clicks or raw lead counts." },
  { title: "Test causality separately", detail: "Use a defined baseline, comparison and stopping rule. Small samples return insufficient data; contractual attribution is not incrementality." },
] as const;

export const defaultCommercialTerms = {
  newCustomerDefinition: "A customer reference with no completed sale in this market profile before the attributed enquiry. Existing, duplicate and unknown customer references are excluded.",
  eligibleRevenueDefinition: "Only qualifying new-customer sales actually collected in full are eligible. Refunds, chargebacks, taxes and explicitly excluded pass-through charges reduce the fee base. Processing fees reduce it only when this agreement says so.",
  exclusions: "Existing customers, duplicate sales, direct or organic demand outside eligible channels, already-in-negotiation opportunities, out-of-window sales, unpaid or partly paid sales, mismatched settlements and unsupported cash evidence are excluded.",
  invoiceTerms: "Statements are issued deliberately after collection evidence and the configured refund window. Advertising spend is paid by the business directly to providers and is separate from the platform success fee.",
  disputeProcedure: "A tenant can dispute an assessment or statement with a reason. Disputed amounts are excluded from new statements until recalculated; issued lines remain immutable and later corrections appear as explicit credit lines.",
} as const;

export function addCalendarDays(date: string, days: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00.000Z`))) throw new Error("Invalid calendar date");
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function withinAttributionWindow(enquiryDate: string, saleDate: string, windowDays: number): boolean {
  return saleDate >= enquiryDate && saleDate <= addCalendarDays(enquiryDate, windowDays);
}

export function successFeeMinor(eligibleMinor: number, feeBasisPoints: number): number {
  if (!Number.isSafeInteger(eligibleMinor) || eligibleMinor < 0) throw new Error("Eligible revenue must be a non-negative integer minor-unit amount");
  if (!Number.isSafeInteger(feeBasisPoints) || feeBasisPoints < 1 || feeBasisPoints > 5000) throw new Error("Fee rate must be between 1 and 5000 basis points");
  return Math.floor((eligibleMinor * feeBasisPoints + 5000) / 10000);
}

export function calculateFeeAmounts(input: {
  grossMinor: number;
  processingFeeMinor: number;
  processingFeesReduceBase: boolean;
  adjustmentMinor: number;
  feeBasisPoints: number;
}) {
  const values = [input.grossMinor, input.processingFeeMinor, input.adjustmentMinor];
  if (values.some((value) => !Number.isSafeInteger(value) || value < 0) || input.grossMinor <= 0) throw new Error("Money values must be safe non-negative minor-unit integers and gross must be positive");
  if (input.processingFeeMinor + input.adjustmentMinor > input.grossMinor) throw new Error("Processing fees and adjustments cannot exceed gross collected revenue");
  const deductibleProcessingMinor = input.processingFeesReduceBase ? input.processingFeeMinor : 0;
  const eligibleMinor = Math.max(0, input.grossMinor - deductibleProcessingMinor - input.adjustmentMinor);
  return {
    deductibleProcessingMinor,
    eligibleMinor,
    feeMinor: successFeeMinor(eligibleMinor, input.feeBasisPoints),
  };
}

export function feeExplanation(input: {
  agreementVersion: number;
  grossMinor: number;
  deductibleProcessingMinor: number;
  adjustmentMinor: number;
  eligibleMinor: number;
  feeBasisPoints: number;
  feeMinor: number;
  currency: string;
}): string {
  return `Agreement v${input.agreementVersion}: ${input.grossMinor} ${input.currency} gross minor units − ${input.deductibleProcessingMinor} deductible processing fees − ${input.adjustmentMinor} refunds/chargebacks/tax/pass-through adjustments = ${input.eligibleMinor} eligible minor units. ${input.eligibleMinor} × ${input.feeBasisPoints / 100}% = ${input.feeMinor} minor units, rounded half up. This is contractual attribution, not proof of incrementality.`;
}

export function evaluateExperiment(input: {
  minimumEnquiriesPerGroup: number;
  baselineEnquiries: number;
  comparisonEnquiries: number;
  baselineSales: number;
  comparisonSales: number;
  controlledDesignConfirmed: boolean;
}) {
  const minimumSamplesMet = input.baselineEnquiries >= input.minimumEnquiriesPerGroup
    && input.comparisonEnquiries >= input.minimumEnquiriesPerGroup
    && input.baselineEnquiries > 0
    && input.comparisonEnquiries > 0;
  const insufficient = !input.controlledDesignConfirmed || !minimumSamplesMet;
  const baselineConversionRate = input.baselineEnquiries > 0 ? input.baselineSales / input.baselineEnquiries : null;
  const comparisonConversionRate = input.comparisonEnquiries > 0 ? input.comparisonSales / input.comparisonEnquiries : null;
  const wilson = (successes: number, total: number) => {
    const z = 1.959963984540054;
    const proportion = successes / total;
    const denominator = 1 + (z * z) / total;
    const center = (proportion + (z * z) / (2 * total)) / denominator;
    const margin = (z * Math.sqrt((proportion * (1 - proportion) + (z * z) / (4 * total)) / total)) / denominator;
    return { lower: Math.max(0, center - margin), upper: Math.min(1, center + margin) };
  };
  let difference: number | null = null;
  let confidenceInterval: { lower: number; upper: number; level: 0.95; method: "Newcombe hybrid score" } | null = null;
  let conclusion: ExperimentConclusion = "insufficient_data";
  if (!insufficient && baselineConversionRate !== null && comparisonConversionRate !== null) {
    const baseline = wilson(input.baselineSales, input.baselineEnquiries);
    const comparison = wilson(input.comparisonSales, input.comparisonEnquiries);
    difference = comparisonConversionRate - baselineConversionRate;
    const lower = difference - Math.sqrt(
      (comparisonConversionRate - comparison.lower) ** 2 + (baseline.upper - baselineConversionRate) ** 2,
    );
    const upper = difference + Math.sqrt(
      (comparison.upper - comparisonConversionRate) ** 2 + (baselineConversionRate - baseline.lower) ** 2,
    );
    confidenceInterval = { lower, upper, level: 0.95, method: "Newcombe hybrid score" };
    conclusion = lower > 0 ? "supports_hypothesis" : upper < 0 ? "does_not_support_hypothesis" : "inconclusive";
  }
  return {
    status: insufficient ? "insufficient_data" as const : "completed" as const,
    conclusion,
    baselineConversionRate,
    comparisonConversionRate,
    diagnostics: {
      minimumSamplesMet,
      controlledDesignConfirmed: input.controlledDesignConfirmed,
      difference,
      confidenceInterval,
      uncertaintyNote: insufficient
        ? "The controlled design and minimum group sizes are required before a diagnostic interval is calculated."
        : "The interval describes uncertainty in this observed comparison; it does not by itself prove incrementality or future performance.",
      requestedConclusionIgnored: true as const,
    },
  };
}
