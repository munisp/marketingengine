import type { DomainBlueprint } from "./market-catalog";

export const growthPlatformIds = [
  "google_business",
  "whatsapp_business",
  "meta_instagram",
  "tiktok",
  "linkedin",
  "youtube",
  "website_measurement",
  "email_list",
] as const;

export type GrowthPlatformId = (typeof growthPlatformIds)[number];

export const advertisingPlatforms = ["google_ads", "meta_ads", "tiktok_ads", "linkedin_ads"] as const;
export type AdvertisingPlatform = (typeof advertisingPlatforms)[number];
export type AdObjective = "enquiries" | "website_visits" | "sales" | "awareness";

export type GrowthAction = {
  id: string;
  title: string;
  details: string;
};

export type OfficialLink = { label: string; url: string };

export type GrowthPlatformGuide = {
  id: GrowthPlatformId;
  name: string;
  purpose: string;
  prerequisites: string[];
  actions: GrowthAction[];
  bestPractices: string[];
  mistakes: string[];
  measurement: string;
  officialLinks: OfficialLink[];
};

export type AdvertisingGuide = {
  platform: AdvertisingPlatform;
  name: string;
  useWhen: string;
  objectiveGuidance: string;
  targetingGuidance: string;
  creativeGuidance: string;
  timingGuidance: string;
  measurement: string;
  officialLinks: OfficialLink[];
};

export type DraftAdPlan = {
  platform: AdvertisingPlatform;
  objective: AdObjective;
  offer: string;
  audience: string;
  locations: string;
  startDate: string;
  schedule: string;
  responseCapacity: string;
  creative: string;
  callToAction: string;
  destinationUrl: string | null;
  dailyBudgetMinor: number;
  durationDays: number;
  contributionPerSaleMinor: number | null;
  currency: string;
  status: "draft";
  externalCampaignCreated: false;
  updatedAt: string;
};

export type DraftAdPlanView = DraftAdPlan & {
  plannedSpendMinor: number;
  breakEvenSales: number | null;
};

export const growthGuides: GrowthPlatformGuide[] = [
  {
    id: "google_business",
    name: "Google Business Profile",
    purpose: "Help eligible local customers understand your real business, service area, opening hours and contact route when they find you through Google.",
    prerequisites: ["A real business with accurate contact details and a customer-facing or eligible service-area presence.", "A Google account controlled by the business, plus any verification evidence Google currently requests."],
    actions: [
      { id: "create", title: "Start or claim the correct profile", details: "Use the official setup flow. Search for an existing profile before creating another; duplicates confuse customers and split reviews." },
      { id: "ownership", title: "Secure ownership and verification", details: "Use a business-owned login, complete the verification route offered, and add a backup owner. Do not buy verification or use a virtual address to appear eligible." },
      { id: "profile", title: "Complete the useful facts", details: "Choose the closest truthful category, service area, hours, phone and website. Add a concise description and original photos that show the real work or premises." },
      { id: "enquiry", title: "Test the customer route", details: "Search as a customer, check the contact link on a phone, and make a test enquiry. Confirm who answers and what information they record." },
      { id: "maintain", title: "Maintain and measure", details: "Update changed hours and services, answer reviews without exposing customer data, and compare profile interactions with actual enquiries and completed sales." },
    ],
    bestPractices: ["Use the same business name and contact details everywhere.", "Describe the areas genuinely served; never invent branches.", "Ask real customers for an honest review without scripting its sentiment."],
    mistakes: ["Keyword-stuffing the business name.", "Creating profiles for locations where the business is not eligible.", "Treating views, calls or direction requests as completed sales."],
    measurement: "Record qualified enquiries and completed sales separately. Google interactions are discovery signals, not revenue evidence.",
    officialLinks: [
      { label: "Official Business Profile setup", url: "https://support.google.com/business/answer/2911778" },
      { label: "Official verification guidance", url: "https://support.google.com/business/answer/7107242" },
      { label: "Official profile guidelines", url: "https://support.google.com/business/answer/3038177" },
    ],
  },
  {
    id: "whatsapp_business",
    name: "WhatsApp Business",
    purpose: "Give customers a clear, human-managed enquiry and service conversation route with a useful business profile and catalogue where relevant.",
    prerequisites: ["A phone number the business controls and can keep.", "A named person who can answer during the hours you publish."],
    actions: [
      { id: "create", title: "Install the official business app", details: "Use the official WhatsApp Business destination, register the controlled number and retain access to the device and recovery method." },
      { id: "ownership", title: "Protect the account", details: "Enable available account-security controls, limit device access and document who may answer. Never share one-time codes with a marketer or customer." },
      { id: "profile", title: "Complete the business profile", details: "Add the real name, category, description, location or service area, hours, website and email where applicable. Set honest response expectations." },
      { id: "catalogue", title: "Prepare useful responses", details: "Add accurate products or services where supported. Prepare greeting, away and qualification messages; keep prices, availability and exclusions current." },
      { id: "enquiry", title: "Run a test enquiry", details: "Send a test from another number, answer it using your qualification questions, and record the outcome without uploading unrelated contacts." },
    ],
    bestPractices: ["Ask only for details needed to serve the enquiry.", "Move complex quotations and payment records into the business ledger.", "Honor opt-outs and do not add enquirers to broadcasts without appropriate permission."],
    mistakes: ["Using a personal number the business cannot retain.", "Claiming a prepared link was delivered or read.", "Messaging scraped or purchased contact lists."],
    measurement: "Track prepared handoffs separately from actual replies, qualified opportunities and completed sales recorded by the business.",
    officialLinks: [{ label: "Official WhatsApp Business app", url: "https://business.whatsapp.com/products/business-app" }],
  },
  {
    id: "meta_instagram",
    name: "Facebook Page & Instagram professional account",
    purpose: "Create a credible Meta presence for visual proof, local discovery, messages and carefully planned paid campaigns when this audience fits.",
    prerequisites: ["A personal Facebook account for administration, a business email, and original logo and work images.", "The legal right to publish every image, testimonial and customer reference."],
    actions: [
      { id: "create", title: "Create the business assets", details: "Follow current Meta guidance to create the Facebook Page and set up or convert an Instagram professional account. Use the real business identity." },
      { id: "ownership", title: "Set business ownership and access", details: "Use Meta's business tools to keep assets under business control. Add only necessary admins, enable stronger authentication and keep a recovery route." },
      { id: "profile", title: "Complete both profiles", details: "Use consistent names, categories, contact details, service area and a clear next action. Link only to pages the business controls." },
      { id: "content", title: "Publish proof before promotion", details: "Prepare a pinned introduction, a clear offer, real examples and answers to common questions. Avoid unsupported before/after or earnings claims." },
      { id: "enquiry", title: "Test messages and measurement", details: "Send a test message, assign an owner and decide where qualified enquiries and completed sales will be recorded." },
    ],
    bestPractices: ["Show the actual service, team, product or location.", "Use captions and readable creative for silent and low-bandwidth viewing.", "Keep ad-account access separate from everyday staff access."],
    mistakes: ["Giving an agency personal ownership of business assets.", "Posting only generic stock designs with no useful offer.", "Counting likes, reach or messages as revenue."],
    measurement: "Use platform reporting for delivery and engagement; use launchpad records for completed sales and keep the attribution limitation visible.",
    officialLinks: [
      { label: "Official Meta Business Help Center", url: "https://www.facebook.com/business/help" },
      { label: "Official Instagram professional-account guidance", url: "https://help.instagram.com/502981923235522" },
    ],
  },
  {
    id: "tiktok",
    name: "TikTok business presence",
    purpose: "Show useful, original short-form video to an audience that already discovers comparable products, services or experiences there.",
    prerequisites: ["A phone capable of creating clear vertical video and a business-controlled login.", "Original footage or documented permission for every clip, sound and person shown."],
    actions: [
      { id: "create", title: "Create or convert the account", details: "Use TikTok's current official business setup route and select the closest truthful category. Keep the username consistent with the real business." },
      { id: "ownership", title: "Secure access and rights", details: "Use business-controlled recovery details, limit login sharing and keep evidence of permission for footage, music and endorsements." },
      { id: "profile", title: "Make the profile self-explanatory", details: "State what is offered, where it is available and the next step. Add only functioning contact or website links supported by the account." },
      { id: "content", title: "Prepare three useful videos", details: "Draft a problem/solution demonstration, a real process or proof example, and an answers-to-questions video. Lead with the subject, not a long logo animation." },
      { id: "enquiry", title: "Test viewing and response", details: "Watch on a ordinary phone with sound off, check text readability, then test the enquiry route and assign a response owner." },
    ],
    bestPractices: ["Teach or demonstrate something specific.", "Use simple captions and truthful, viewable proof.", "Save the source footage and rights evidence with the content record."],
    mistakes: ["Copying trends that do not fit the offer or usage rights.", "Using universal posting-time claims instead of testing your audience.", "Assuming views create customers."],
    measurement: "Compare qualified enquiries and recorded sales by period. Video views and follower growth remain audience diagnostics.",
    officialLinks: [{ label: "Official TikTok for Business", url: "https://www.tiktok.com/business/en-US" }],
  },
  {
    id: "linkedin",
    name: "LinkedIn personal profile & Company Page",
    purpose: "Support credible business-to-business expertise, partnerships and direct relationship building without automating unsolicited contact.",
    prerequisites: ["A real personal profile for the founder or representative and authority to represent the organization.", "A clear specialty, business logo and concise explanation of who the organization helps."],
    actions: [
      { id: "personal", title: "Complete the representative profile", details: "Use a real name, current role, clear headline and accurate experience. Explain the customer problem you solve without inflated titles or results." },
      { id: "create", title: "Create the Company Page", details: "Follow LinkedIn's current Page creation flow, confirm authority, and enter the organization name, website, industry, size and location accurately." },
      { id: "ownership", title: "Control administration", details: "Keep at least two appropriate admins where possible, review access when staff change and connect employees only to the correct organization." },
      { id: "content", title: "Publish useful expertise", details: "Prepare a pinned introduction and posts answering buyer questions, showing real process or explaining a responsible case example with identifying details removed." },
      { id: "enquiry", title: "Use human relationship follow-up", details: "Engage with relevant people individually, ask permission before detailed pitches and record the source and permission basis of any business contact." },
    ],
    bestPractices: ["Let real people demonstrate expertise alongside the Page.", "Publish specific answers for a defined professional audience.", "Use direct conversation rather than scraped-profile automation."],
    mistakes: ["Creating a fake personal profile.", "Sending mass connection pitches with no context or permission basis.", "Treating connections or impressions as sales opportunities automatically."],
    measurement: "Track relevant conversations, permissioned opportunities and completed sales. Followers and reactions are not pipeline evidence by themselves.",
    officialLinks: [
      { label: "Official LinkedIn Help", url: "https://www.linkedin.com/help/linkedin" },
      { label: "Official LinkedIn Pages", url: "https://www.linkedin.com/help/linkedin/answer/a543852" },
    ],
  },
  {
    id: "youtube",
    name: "YouTube channel",
    purpose: "Host durable demonstrations, explainers and customer-question videos when buyers benefit from more detail than a short post provides.",
    prerequisites: ["A business-controlled Google account, channel name and original or licensed video assets.", "A clear reason for video: demonstrations, training, tours, explanations or customer questions."],
    actions: [
      { id: "create", title: "Create the channel", details: "Follow YouTube's official channel setup instructions using the business-controlled account. Check the public channel name before publishing." },
      { id: "ownership", title: "Set permissions and recovery", details: "Keep primary ownership with the business, grant only required roles and enable account recovery and stronger authentication." },
      { id: "profile", title: "Complete the channel identity", details: "Add a readable picture, banner, description, links and contact route. Explain the content viewers can expect and the market served." },
      { id: "content", title: "Publish one useful foundation video", details: "Answer one real question with a clear title, accurate thumbnail, captions and a description containing the offer and next step. Do not reuse content without rights." },
      { id: "enquiry", title: "Check playback and destination", details: "Test on mobile and a constrained connection, verify captions and links, then record resulting enquiries rather than treating watch time as sales." },
    ],
    bestPractices: ["Organize videos around customer questions.", "Put the essential answer in the video, not only in the title or thumbnail.", "Add captions and avoid misleading claims."],
    mistakes: ["Starting a channel with no specific viewer question.", "Using copyrighted footage or music without permission.", "Promising that a posting cadence or video length guarantees reach."],
    measurement: "Use YouTube analytics for viewing behavior and the business ledger for enquiries and completed sales. Keep both definitions separate.",
    officialLinks: [{ label: "Official YouTube channel setup", url: "https://support.google.com/youtube/answer/1646861" }],
  },
  {
    id: "website_measurement",
    name: "Website, landing page & measurement",
    purpose: "Provide a fast, owned destination that explains one offer, captures a deliberate enquiry and supports measurement without inventing conversions.",
    prerequisites: ["A domain or controlled landing page, accurate offer details and a working mobile contact route.", "A named owner for content, analytics access and privacy disclosures."],
    actions: [
      { id: "page", title: "Build one focused landing page", details: "State the audience, problem, offer, real proof, service area, limitations and one next action. Use compressible media and avoid a heavy introduction." },
      { id: "contact", title: "Make contact and consent clear", details: "Provide a working form or contact link. Explain how submitted details will be used and collect marketing permission separately where required." },
      { id: "measurement", title: "Configure measurement deliberately", details: "Use the current official Search Console and analytics setup guidance. Define a real enquiry event and do not mark page views or button clicks as sales." },
      { id: "search", title: "Verify search ownership", details: "Verify only properties you control, inspect indexing and page experience reports, and correct material issues rather than chasing a score without customer impact." },
      { id: "test", title: "Test the whole journey", details: "On a phone and slower connection, open the page, submit a test enquiry, verify the owner receives it and confirm only the intended event is recorded." },
    ],
    bestPractices: ["Keep the primary action visible without hiding prices or conditions.", "Use first-party records to reconcile enquiries with completed sales.", "Document every analytics event and its business meaning."],
    mistakes: ["Launching ads before the destination and response route work.", "Calling every form start or click a lead.", "Collecting marketing consent through a pre-ticked or ambiguous box."],
    measurement: "Separate visits, valid enquiries, qualified opportunities and completed sales. Record unknown sources as unknown rather than inventing attribution.",
    officialLinks: [
      { label: "Official Search Console", url: "https://search.google.com/search-console/about" },
      { label: "Official Google Analytics setup", url: "https://support.google.com/analytics/answer/9304153" },
    ],
  },
  {
    id: "email_list",
    name: "Permission-based email list & sender setup",
    purpose: "Build an owned audience from people and businesses with a documented relationship, consent or other valid permission basis—never a bought or scraped list.",
    prerequisites: ["A clear reason to subscribe, a business sender identity and a way to record source and permission basis.", "An email provider or sending process with unsubscribe handling and appropriate security."],
    actions: [
      { id: "offer", title: "Define a useful sign-up reason", details: "Offer a relevant checklist, quote guide, availability update, training note or customer reminder. State what subscribers will receive and roughly how often." },
      { id: "capture", title: "Create permission-based capture points", details: "Invite existing customers, enquirers, event participants and referrals through a form or explicit opt-in. Record the source and exact permission basis." },
      { id: "provider", title: "Set up the sending identity", details: "Choose a suitable provider, use a business-controlled sender, complete its current domain/authentication steps and test delivery to an address you control." },
      { id: "import", title: "Import only supported contacts", details: "Use the existing Growth workspace for manual or CSV records. Include source and permission evidence; leave unsupported records out rather than guessing consent." },
      { id: "welcome", title: "Prepare a welcome and opt-out route", details: "Draft a concise welcome that repeats the value and sender identity. Honor unsubscribe or suppression immediately and do not message archived contacts." },
      { id: "review", title: "Review list quality", details: "Remove invalid or unsupported records, monitor replies and opt-outs, and connect resulting enquiries or sales to source evidence where known." },
    ],
    bestPractices: ["Collect only necessary details and retain the permission source.", "Make opting out as easy as joining.", "Send useful, expected content instead of frequent generic promotions."],
    mistakes: ["Buying, renting, scraping or swapping contact lists.", "Treating a social follow or public email address as blanket marketing consent.", "Continuing to contact an unsubscribed or suppressed person."],
    measurement: "Track permissioned records, valid enquiries, opt-outs and completed sales. List size alone is not a business outcome.",
    officialLinks: [{ label: "Existing provider documentation", url: "https://resend.com/docs" }],
  },
];

export const advertisingGuides: AdvertisingGuide[] = [
  {
    platform: "google_ads", name: "Google Ads draft",
    useWhen: "People actively search for the specific service or product and the business can answer and fulfil the resulting demand.",
    objectiveGuidance: "Choose the official campaign objective only after deciding whether a useful outcome is an enquiry, website visit or completed sale. Do not optimize for a click and call it a sale.",
    targetingGuidance: "Start with the locations genuinely served and a small set of high-intent themes from real customer wording. Review search terms and exclusions in the official account; avoid targeting places you cannot serve.",
    creativeGuidance: "Match the advert and landing page to one truthful offer. Include service area, meaningful differentiator, important conditions and a clear contact action without unsupported superlatives.",
    timingGuidance: "Run only when the destination works and someone can respond. Choose start date and hours from staffing and fulfilment capacity; there is no universal best time.",
    measurement: "Check current auction prices, billing currency, taxes, eligibility and review state in the official account. Import or enter actual costs and completed sales before assessing value.",
    officialLinks: [{ label: "Official Google Ads", url: "https://ads.google.com/" }, { label: "Official Google Ads Help", url: "https://support.google.com/google-ads/" }],
  },
  {
    platform: "meta_ads", name: "Meta Ads draft",
    useWhen: "The audience and offer fit Facebook or Instagram, the business assets are correctly owned, and original creative is ready.",
    objectiveGuidance: "Choose the available objective that most closely represents the intended outcome, then inspect the actual optimization and event settings in Meta before publishing.",
    targetingGuidance: "Define geography, plausible customer context and exclusions from first-party knowledge. Avoid sensitive-attribute assumptions and overly detailed audiences built from guesswork.",
    creativeGuidance: "Prepare legible mobile-first images or video showing the real offer. Test a small number of clearly different messages and retain rights for all media and testimonials.",
    timingGuidance: "Schedule around response coverage, product availability and real seasonal demand. Review delivery in the official account rather than relying on generic posting-time advice.",
    measurement: "Confirm asset ownership, pixel or event behavior where used, billing, taxes, review and delivery status in Meta. Platform-reported conversions require reconciliation with real sales.",
    officialLinks: [{ label: "Official Meta advertising", url: "https://www.facebook.com/business/ads" }, { label: "Official Meta Business Help", url: "https://www.facebook.com/business/help" }],
  },
  {
    platform: "tiktok_ads", name: "TikTok Ads draft",
    useWhen: "Short-form video fits the buyer journey, a suitable business/ad account is available in the market, and the team can produce original creative.",
    objectiveGuidance: "Select an official objective supported for the account and destination. Do not substitute video views for enquiries or purchases in the business case.",
    targetingGuidance: "Use real service geography and observed customer context. Keep the first draft understandable and avoid claiming that an interest or demographic guarantees buying intent.",
    creativeGuidance: "Draft native, vertical, captioned video that shows the offer immediately. Confirm music, footage and creator usage rights for paid advertising, not only organic posting.",
    timingGuidance: "Start when several usable creatives and daily response coverage exist. Refresh based on observed creative fatigue and customer outcomes, not an invented universal schedule.",
    measurement: "Check country availability, account eligibility, auction prices, minimums, taxes, review and billing in TikTok's official tools before spending.",
    officialLinks: [{ label: "Official TikTok Ads Manager", url: "https://ads.tiktok.com/business/" }, { label: "Official TikTok Business Help", url: "https://ads.tiktok.com/business/help" }],
  },
  {
    platform: "linkedin_ads", name: "LinkedIn Ads draft",
    useWhen: "A defined professional audience, high-consideration business offer and patient follow-up process justify testing paid distribution.",
    objectiveGuidance: "Use an objective aligned to a real business action and ensure any lead form or destination explains data use and follow-up clearly.",
    targetingGuidance: "Define geography, organization context, role or professional relevance from actual buyers. Keep the audience defensible and do not upload contacts without an appropriate basis.",
    creativeGuidance: "Lead with a specific business problem, useful evidence or practical resource. Avoid income promises, fake authority and generic corporate claims.",
    timingGuidance: "Allow time for considered B2B follow-up and ensure the responsible person can respond. Use actual sales cycles rather than expecting immediate purchases.",
    measurement: "Confirm account access, targeting availability, auction prices, billing currency, taxes, review and lead handling in LinkedIn before launch. Reconcile leads to completed sales.",
    officialLinks: [{ label: "Official LinkedIn advertising", url: "https://business.linkedin.com/marketing-solutions/ads" }, { label: "Official LinkedIn Marketing Help", url: "https://www.linkedin.com/help/lms" }],
  },
];

const guideById = new Map(growthGuides.map((guide) => [guide.id, guide]));
const adGuideByPlatform = new Map(advertisingGuides.map((guide) => [guide.platform, guide]));

export function recommendedGrowthGuides(blueprint: DomainBlueprint): GrowthPlatformGuide[] {
  const channels = blueprint.channels.join(" ").toLowerCase();
  const ids: GrowthPlatformId[] = ["website_measurement", "email_list"];
  if (/google|local search|search content/.test(channels)) ids.unshift("google_business");
  if (channels.includes("whatsapp")) ids.unshift("whatsapp_business");
  if (channels.includes("instagram")) ids.unshift("meta_instagram");
  if (channels.includes("tiktok")) ids.unshift("tiktok");
  if (channels.includes("linkedin")) ids.unshift("linkedin");
  if (["education", "fashion_beauty", "restaurant_hospitality", "premium_transport", "tours_experiences", "beauty_wellness", "professional_training"].includes(blueprint.id)) ids.push("youtube");
  return [...new Set(ids)].map((id) => guideById.get(id)!).filter(Boolean);
}

export function recommendedAdvertisingGuides(blueprint: DomainBlueprint): AdvertisingGuide[] {
  const guides = recommendedGrowthGuides(blueprint);
  const platforms: AdvertisingPlatform[] = [];
  if (guides.some((guide) => guide.id === "google_business")) platforms.push("google_ads");
  if (guides.some((guide) => guide.id === "meta_instagram")) platforms.push("meta_ads");
  if (guides.some((guide) => guide.id === "tiktok")) platforms.push("tiktok_ads");
  if (guides.some((guide) => guide.id === "linkedin")) platforms.push("linkedin_ads");
  return platforms.map((platform) => adGuideByPlatform.get(platform)!);
}

export function growthStepId(platform: GrowthPlatformId, action: string): string {
  return `growth_${platform}_${action}`;
}

export function getGrowthStep(stepId: string, blueprint: DomainBlueprint): GrowthAction | null {
  for (const guide of recommendedGrowthGuides(blueprint)) {
    for (const action of guide.actions) {
      if (growthStepId(guide.id, action.id) === stepId) return action;
    }
  }
  return null;
}

export function draftPlanView(plan: DraftAdPlan): DraftAdPlanView {
  const plannedSpendMinor = plan.dailyBudgetMinor * plan.durationDays;
  return {
    ...plan,
    plannedSpendMinor,
    breakEvenSales: plan.contributionPerSaleMinor && plan.contributionPerSaleMinor > 0
      ? Math.ceil(plannedSpendMinor / plan.contributionPerSaleMinor)
      : null,
  };
}

export const mailingListGuide = {
  title: "Earn a mailing list; never buy or scrape one",
  intro: "Start with people who already know the business or deliberately ask for useful updates. Record the source and permission basis for every contact.",
  steps: [
    { title: "Ask completed customers", action: "At a natural service moment, offer a relevant reminder, care guide or availability update. Explain what they will receive and let them decline." },
    { title: "Invite genuine enquirers", action: "After answering an enquiry, offer the useful resource or update separately. A service conversation is not automatic permission for unrelated promotions." },
    { title: "Use events and partnerships", action: "Use a clear sign-up form at a real event, training session or partner activity. Identify the sender and retain the sign-up source." },
    { title: "Encourage referrals", action: "Ask satisfied customers to share a sign-up link, not to hand over another person's contact details without their knowledge." },
    { title: "Offer something useful", action: "Use a category-specific checklist, buying guide, appointment reminder or practical update. Do not disguise a vague promotional list as a free resource." },
    { title: "Maintain suppression", action: "Honor every opt-out and keep unsubscribed or archived records out of future outreach. Review invalid addresses and missing permission evidence." },
  ],
  safeguards: ["Do not buy, rent, scrape, harvest or exchange lists.", "Do not assume a public email address or social follow is marketing consent.", "Keep an audit trail of source, permission basis and opt-out status.", "Follow the privacy and direct-marketing rules that apply to the sender and recipients."],
} as const;
