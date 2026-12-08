import { describe, expect, it } from "vitest";
import {
  amountToMinor,
  csvTemplate,
  fillHandoffTemplate,
  unknownHandoffPlaceholders,
  normalizePhone,
  parseSalesCsv,
  parseSettlementsCsv,
  paymentMethods,
  salesCsvHeaders,
  settlementCsvHeaders,
  whatsappHandoffUrl,
} from "@contracts/launchpad";
import { getDomainBlueprint, getMarketBlueprint, marketCatalog } from "@contracts/market-catalog";
import { advertisingGuides, draftPlanView, growthGuides, growthStepId, mailingListGuide, recommendedAdvertisingGuides, recommendedGrowthGuides, type DraftAdPlan } from "@contracts/growth-catalog";

const saleHeader = salesCsvHeaders.join(",");
const settlementHeader = settlementCsvHeaders.join(",");

describe("country and category launch catalog", () => {
  it("ships exactly ten complete, unique guided categories for Nigeria and Portugal", () => {
    expect(marketCatalog.map((market) => market.code)).toEqual(["NG", "PT"]);
    expect(new Set(marketCatalog.map((market) => market.code)).size).toBe(marketCatalog.length);
    for (const market of marketCatalog) {
      expect(market.domains).toHaveLength(10);
      expect(new Set(market.domains.map((domain) => domain.id)).size).toBe(10);
      expect(market.currency).toMatch(/^[A-Z]{3}$/);
      expect(market.locations.length).toBeGreaterThan(0);
      expect(market.paymentMethods.length).toBeGreaterThan(0);
      expect(market.paymentMethods.every((method) => paymentMethods.includes(method))).toBe(true);
      expect(market.intro.length).toBeGreaterThan(40);
      expect(market.paymentNote.length).toBeGreaterThan(40);
      expect(market.privacyNote.length).toBeGreaterThan(40);
      for (const domain of market.domains) {
        expect(domain.label.length).toBeGreaterThan(3);
        expect(domain.summary.length).toBeGreaterThan(40);
        expect(domain.idealFor.length).toBeGreaterThan(30);
        expect(domain.starterOffer.length).toBeGreaterThan(30);
        expect(domain.primaryAudience.length).toBeGreaterThan(20);
        expect(domain.channels.length).toBeGreaterThanOrEqual(2);
        expect(domain.setup.length).toBeGreaterThanOrEqual(5);
        expect(new Set(domain.setup.map((step) => step.id)).size).toBe(domain.setup.length);
        expect(domain.setup.every((step) => step.title && step.action)).toBe(true);
        expect(domain.campaign.length).toBeGreaterThanOrEqual(3);
        expect(domain.campaign.every((step) => step.title && step.action && step.measure)).toBe(true);
        expect(domain.enquiryQuestions.length).toBeGreaterThanOrEqual(4);
        expect(domain.handoffTemplate).toContain("{{customer_name}}");
        expect(domain.handoffTemplate).toContain("{{business_name}}");
        expect(domain.followUp.length).toBeGreaterThanOrEqual(3);
        expect(domain.saleFields.length).toBeGreaterThanOrEqual(5);
        expect(domain.safeguards.length).toBeGreaterThanOrEqual(3);
        expect(getDomainBlueprint(market.code, domain.id)).toBe(domain);
      }
    }
    expect(getMarketBlueprint("ng")?.currency).toBe("NGN");
    expect(getMarketBlueprint("pt")?.currency).toBe("EUR");
    expect(getMarketBlueprint("ZZ")).toBeUndefined();
  });

  it("contains a specific premium transport operating playbook rather than generic marketing copy", () => {
    const guide = getDomainBlueprint("PT", "premium_transport")!;
    const text = JSON.stringify(guide).toLowerCase();
    for (const concept of ["airport", "hourly", "roadshow", "hotel", "concierge", "licensing", "insurance", "flight", "gdpr", "waiting", "cancellation", "corporate"]) {
      expect(text, concept).toContain(concept);
    }
    expect(guide.setup.length).toBeGreaterThanOrEqual(6);
    expect(guide.campaign.length).toBeGreaterThanOrEqual(4);
    expect(guide.safeguards.join(" ")).not.toContain("guaranteed revenue");
  });
});

describe("launchpad amount and CSV contracts", () => {
  it("converts NGN and EUR major amounts to safe integer minor units", () => {
    expect(amountToMinor("12500")).toBe(1_250_000);
    expect(amountToMinor("12500.75")).toBe(1_250_075);
    expect(amountToMinor("0.01")).toBe(1);
    expect(amountToMinor("0", "fee", true)).toBe(0);
    for (const invalid of ["-1", "1.234", "1,000", "1e3", "NaN", ""]) {
      expect(() => amountToMinor(invalid)).toThrow();
    }
    expect(() => amountToMinor("0")).toThrow();
  });

  it("parses quoted NGN sales and defaults an omitted currency to the active ledger", () => {
    const rows = parseSalesCsv(`${saleHeader}\nNG-1,2026-11-01,12500.50,,paystack,PAY-1,CUST-1,42,"Executive, quoted sale"\nNG-2,2026-11-02,2500,NGN,cash,,,,Walk-in sale`, "NGN");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ saleReference: "NG-1", amountMinor: 1_250_050, currency: "NGN", paymentMethod: "paystack", campaignId: 42, description: "Executive, quoted sale" });
    expect(rows[1]).toMatchObject({ saleReference: "NG-2", amountMinor: 250_000, paymentReference: null, campaignId: null });
  });

  it("parses EUR settlements with zero and non-zero fees", () => {
    const rows = parseSettlementsCsv(`${settlementHeader}\nPT-SET-1,2026-11-03,2475.00,25.00,EUR,Stripe,PT-PAY-1\nPT-SET-2,2026-11-04,90,,,MB Way,PT-PAY-2`, "EUR");
    expect(rows[0]).toMatchObject({ amountMinor: 247_500, feeMinor: 2_500, currency: "EUR", provider: "Stripe" });
    expect(rows[1]).toMatchObject({ amountMinor: 9_000, feeMinor: 0, currency: "EUR", provider: "MB Way" });
  });

  it("rejects mixed currencies, invalid dates, amounts, campaigns and payment methods", () => {
    expect(() => parseSalesCsv(`${saleHeader}\nNG-1,2026-11-01,100,EUR,cash,,,,`, "NGN")).toThrow("no FX conversion");
    expect(() => parseSettlementsCsv(`${settlementHeader}\nPT-1,2026-11-01,100,0,NGN,Stripe,REF`, "EUR")).toThrow("no FX conversion");
    expect(() => parseSalesCsv(`${saleHeader}\nNG-1,2026-02-30,100,NGN,cash,,,,`, "NGN")).toThrow("calendar date");
    expect(() => parseSalesCsv(`${saleHeader}\nNG-1,2026-11-01,1.234,NGN,cash,,,,`, "NGN")).toThrow("at most two decimals");
    expect(() => parseSalesCsv(`${saleHeader}\nNG-1,2026-11-01,100,NGN,crypto,,,,`, "NGN")).toThrow("unsupported payment_method");
    expect(() => parseSalesCsv(`${saleHeader}\nNG-1,2026-11-01,100,NGN,cash,,,-2,`, "NGN")).toThrow("positive integer");
    expect(() => parseSalesCsv("sale_reference,sale_date\nNG-1,2026-11-01", "NGN")).toThrow("Missing required column");
  });

  it("enforces the cash/payment-reference boundary and creates escaped CSV templates", () => {
    expect(() => parseSalesCsv(`${saleHeader}\nNG-1,2026-11-01,100,NGN,cash,CASH-REF,,,`, "NGN")).toThrow("must not have a payment_reference");
    const template = csvTemplate(["reference", "description"], ["A-1", "Airport, hotel \"executive\""]);
    expect(template).toContain('"Airport, hotel ""executive"""');
    expect(parseSalesCsv(`${saleHeader}\n${csvTemplate(salesCsvHeaders, ["NG-1", "2026-11-01", "100", "NGN", "cash", "", "", "", "Quoted, description"]).split("\n")[1]}`, "NGN")[0]?.description).toBe("Quoted, description");
  });
});

describe("WhatsApp handoff contract", () => {
  it("normalizes international numbers and creates a real encoded deep link without delivery state", () => {
    expect(normalizePhone("+234 (801) 234-5678")).toBe("+2348012345678");
    expect(normalizePhone("+351 912 345 678")).toBe("+351912345678");
    for (const invalid of ["08012345678", "+012345678", "+23480abc", "+3519123456789012345"]) {
      expect(() => normalizePhone(invalid)).toThrow("international phone");
    }
    const message = fillHandoffTemplate("Hello {{customer_name}}, {{business_name}} received: {{enquiry}}", { customer_name: "Ada", business_name: "Lagos Executive", enquiry: "Airport transfer" });
    const url = whatsappHandoffUrl("+2348012345678", message);
    expect(url).toBe(`https://wa.me/2348012345678?text=${encodeURIComponent(message)}`);
    expect(message).not.toContain("{{");
    expect(fillHandoffTemplate("{{customer_name}}: {{enquiry}}", { customer_name: "Ada" })).toBe("Ada: not provided");
  });
});


describe("novice external setup and advertising catalog", () => {
  it("ships complete official-link guides and recommends a small relevant stack for every category", () => {
    expect(new Set(growthGuides.map((guide) => guide.id)).size).toBe(growthGuides.length);
    expect(new Set(advertisingGuides.map((guide) => guide.platform)).size).toBe(advertisingGuides.length);
    const officialHosts = ["google.com", "whatsapp.com", "facebook.com", "instagram.com", "tiktok.com", "linkedin.com", "resend.com"];
    for (const guide of growthGuides) {
      expect(guide.actions.length).toBeGreaterThanOrEqual(5);
      expect(new Set(guide.actions.map((action) => action.id)).size).toBe(guide.actions.length);
      expect(guide.prerequisites.length).toBeGreaterThanOrEqual(2);
      expect(guide.bestPractices.length).toBeGreaterThanOrEqual(3);
      expect(guide.mistakes.length).toBeGreaterThanOrEqual(3);
      expect(guide.officialLinks.length).toBeGreaterThan(0);
      for (const link of guide.officialLinks) {
        const url = new URL(link.url);
        expect(url.protocol).toBe("https:");
        expect(officialHosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))).toBe(true);
      }
    }
    for (const market of marketCatalog) {
      for (const domain of market.domains) {
        const recommended = recommendedGrowthGuides(domain);
        expect(recommended.length).toBeGreaterThanOrEqual(2);
        expect(recommended.length).toBeLessThanOrEqual(6);
        expect(recommended.some((guide) => guide.id === "website_measurement")).toBe(true);
        expect(recommended.some((guide) => guide.id === "email_list")).toBe(true);
        expect(new Set(recommended.map((guide) => guide.id)).size).toBe(recommended.length);
        expect(recommendedAdvertisingGuides(domain).length).toBeGreaterThan(0);
      }
    }
    expect(recommendedGrowthGuides(getDomainBlueprint("NG", "plumbing")!).map((guide) => guide.id)).toContain("whatsapp_business");
    expect(recommendedGrowthGuides(getDomainBlueprint("PT", "premium_transport")!).map((guide) => guide.id)).toEqual(expect.arrayContaining(["google_business", "whatsapp_business", "linkedin", "youtube"]));
    expect(growthStepId("google_business", "create")).toBe("growth_google_business_create");
  });

  it("calculates planned spend and contribution break-even without forecasting customers", () => {
    const plan: DraftAdPlan = {
      platform: "google_ads", objective: "enquiries", offer: "A fixed-scope plumbing assessment", audience: "Property managers in the real service area", locations: "Lagos",
      startDate: "2026-12-01", schedule: "Only staffed response hours", responseCapacity: "One coordinator answers and records enquiries", creative: "Original repair footage and an accurate fixed-scope offer", callToAction: "Request an assessment",
      destinationUrl: "https://example.com/assessment", dailyBudgetMinor: 1_000_000, durationDays: 7, contributionPerSaleMinor: 300_000,
      currency: "NGN", status: "draft", externalCampaignCreated: false, updatedAt: "2026-11-30T00:00:00.000Z",
    };
    expect(draftPlanView(plan)).toMatchObject({ plannedSpendMinor: 7_000_000, breakEvenSales: 24, status: "draft", externalCampaignCreated: false });
    expect(draftPlanView({ ...plan, contributionPerSaleMinor: null }).breakEvenSales).toBeNull();
    expect(mailingListGuide.safeguards.join(" ")).toContain("Do not buy, rent, scrape");
  });
});

describe("hand-off message fixes (2026-12-08)", () => {
  it("does not double the full stop when the enquiry already ends with one", () => {
    const message = fillHandoffTemplate("Your enquiry is: {{enquiry}}. Please confirm.", { enquiry: "Saw the launch ad and asked how to start." });
    expect(message).toBe("Your enquiry is: Saw the launch ad and asked how to start. Please confirm.");
  });
  it("keeps the enquiry's own punctuation when the message carries on without any", () => {
    expect(fillHandoffTemplate("About {{enquiry}} we will reply", { enquiry: "prices?" })).toBe("About prices? we will reply");
  });
  it("names placeholders the app cannot fill", () => {
    expect(unknownHandoffPlaceholders("Hi {{customer_name}}, about {{ product }} from {{business_name}}")).toEqual(["product"]);
    expect(unknownHandoffPlaceholders("Hi {{customer_name}} at {{location}}: {{enquiry}}")).toEqual([]);
  });
});
