import type { PaymentMethod } from "./launchpad";

export type LaunchStep = { id: string; title: string; action: string };
export type CampaignStep = { title: string; action: string; measure: string };
export type FollowUpStep = { when: string; action: string };

export type DomainBlueprint = {
  id: string;
  label: string;
  summary: string;
  idealFor: string;
  starterOffer: string;
  primaryAudience: string;
  channels: string[];
  setup: LaunchStep[];
  campaign: CampaignStep[];
  enquiryQuestions: string[];
  handoffTemplate: string;
  followUp: FollowUpStep[];
  saleFields: string[];
  safeguards: string[];
};

export type MarketBlueprint = {
  code: string;
  name: string;
  currency: string;
  locale: string;
  timeZone: string;
  locations: string[];
  paymentMethods: PaymentMethod[];
  intro: string;
  paymentNote: string;
  privacyNote: string;
  domains: DomainBlueprint[];
};

type DomainInput = Omit<DomainBlueprint, "setup" | "campaign" | "followUp"> & {
  setup: Array<[string, string, string]>;
  campaign: Array<[string, string, string]>;
  followUp: Array<[string, string]>;
};

function domain(input: DomainInput): DomainBlueprint {
  return {
    ...input,
    setup: input.setup.map(([id, title, action]) => ({ id, title, action })),
    campaign: input.campaign.map(([title, action, measure]) => ({ title, action, measure })),
    followUp: input.followUp.map(([when, action]) => ({ when, action })),
  };
}

const nigeria: MarketBlueprint = {
  code: "NG",
  name: "Nigeria",
  currency: "NGN",
  locale: "en-NG",
  timeZone: "Africa/Lagos",
  locations: ["Lagos", "Abuja", "Port Harcourt", "Ibadan", "Benin City", "Other Nigerian market"],
  paymentMethods: ["cash", "pos", "transfer", "paystack", "flutterwave", "other"],
  intro: "A WhatsApp-first, low-bandwidth launch path for Nigerian SMEs. Start with one offer, one service area and one sales record you can measure; add channels only once follow-up and record-keeping work.",
  paymentNote: "Record NGN gross sales separately from imported net settlements and fees. Paystack, Flutterwave, transfer and POS rows are reconciled from your CSV exports; no live provider synchronization is implied.",
  privacyNote: "Use permission-based contact, identify the business, honor opt-outs and collect only the customer details needed for the enquiry. Confirm current Nigeria Data Protection Act and sector obligations with a qualified local adviser.",
  domains: [
    domain({
      id: "plumbing",
      label: "Plumbing & repairs",
      summary: "Turn urgent local problems into qualified call-outs, documented quotes and recorded completed jobs.",
      idealFor: "Independent plumbers and small repair teams serving homes, landlords, short-let operators and facilities managers.",
      starterOffer: "A clearly bounded inspection or standard repair package with call-out fee, service area and response window stated before the customer enquires.",
      primaryAudience: "Residents, property managers and small businesses within a travel area the team can serve reliably.",
      channels: ["Google Business Profile", "WhatsApp Business", "Estate and facility referrals", "Local search"],
      setup: [
        ["offer", "Publish one bookable offer", "Name the inspection or repair, what is included, the call-out fee and any parts exclusion. Do not advertise an all-in price before diagnosis unless the scope is truly fixed."],
        ["area", "Set the service boundary", "List covered districts and the genuine urgent-response window. Avoid city-wide promises that create late arrivals and wasted enquiries."],
        ["proof", "Prepare three proof examples", "Use your own before-and-after photos, job notes and permissioned customer feedback. Record the problem and result without inventing reviews."],
        ["enquiry", "Configure the enquiry script", "Save the five qualification questions below in WhatsApp quick replies and assign one person to respond during stated hours."],
        ["measurement", "Open the NGN job ledger", "Use one sale reference per completed job, separate parts from labour in the description, and record the campaign only when the customer came from that activity."],
      ],
      campaign: [
        ["Be findable for urgent intent", "Complete the business profile with service area, real photos, phone and opening hours; publish one page matching the starter offer.", "Qualified enquiries by service district and offer; calls alone are not completed sales."],
        ["Ask for permissioned proof", "After a completed job, request an honest review and permission to reuse photos. Never make a discount conditional on a positive rating.", "Review requests sent, reviews received and subsequent enquiries mentioning proof."],
        ["Build repeat property referrals", "Contact known estate caretakers and facility managers with the exact response process and a simple job-reference routine.", "Referral enquiries, completed jobs and recorded gross job value by partner."],
      ],
      enquiryQuestions: ["Which district and property type needs help?", "What is leaking, blocked or not working, and when did it start?", "Is water currently causing damage or is the supply switched off?", "Which photos or short video can you share?", "What access time works, and who can approve the quote?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for contacting {{business_name}} about your plumbing job in {{location}}. You described: {{enquiry}}. Please share the property district, a photo if useful, and your preferred access time. We will confirm availability and any call-out fee before you book.",
      followUp: [["Within business hours", "Acknowledge with the qualification questions and realistic response window; do not promise instant arrival."], ["After diagnosis", "Send a written labour/parts scope and ask for explicit approval before extra work."], ["One day after completion", "Confirm the repair is holding, then request an honest review and permission for any photo use."]],
      saleFields: ["Job reference", "District and property type", "Labour and parts description", "Gross NGN collected", "Payment reference or cash status", "Originating campaign or referral"],
      safeguards: ["Do not claim fixed repair costs before scope is known.", "Obtain property access and approval for additional work.", "Do not publish identifiable property images without permission.", "Recorded job revenue is not profit; parts, labour and transport costs remain separate."],
    }),
    domain({
      id: "electrical",
      label: "Electrical & power",
      summary: "Win qualified fault, installation and maintenance work without understating safety or scope.",
      idealFor: "Electricians, inverter and backup-power installers, and small maintenance teams with verifiable competence.",
      starterOffer: "A paid safety inspection or clearly scoped installation assessment with testing, certification and equipment costs explicitly separated where applicable.",
      primaryAudience: "Homeowners, tenants, offices, retailers, schools and property managers in supported districts.",
      channels: ["Local search", "WhatsApp Business", "Property partnerships", "Facility-manager outreach"],
      setup: [
        ["qualification", "Verify operating credentials", "Record the qualifications, supervised competencies and permissions required for the work actually offered; remove services the team cannot safely deliver."],
        ["offer", "Define the assessment", "State inspection coverage, testing deliverables, call-out fee and how equipment or remedial work is quoted."],
        ["proof", "Document safe past work", "Prepare permissioned examples showing the initial fault, compliant correction and testing outcome without exposing customer addresses."],
        ["enquiry", "Create triage replies", "Use the questions below to identify immediate hazards, power source, equipment and access before scheduling."],
        ["measurement", "Define a completed sale", "Record only accepted and completed work, with assessment, labour and equipment identifiable in the description."],
      ],
      campaign: [
        ["Answer high-intent safety searches", "Publish separate, plain-language service information for faults, inspections and backup-power assessments.", "Qualified enquiries by service type; never treat page visits as booked jobs."],
        ["Demonstrate the process", "Share original short explanations of inspection and testing steps, with dangerous live-work details excluded.", "Enquiries that mention the exact process or proof item."],
        ["Develop property accounts", "Offer property managers a repeatable inspection and job-reference workflow rather than an unsupported cheapest-price claim.", "Approved assessments, completed jobs and repeat-account sales."],
      ],
      enquiryQuestions: ["Which district and site needs service?", "Is there smoke, sparking, exposed wiring or another immediate hazard?", "Which circuits, appliances or backup system are affected?", "When did the fault begin and was any recent work done?", "Who can provide safe access and approve the assessment?"],
      handoffTemplate: "Hello {{customer_name}}, this is {{business_name}}. We received your electrical enquiry for {{location}}: {{enquiry}}. If there is smoke, sparking or exposed wiring, keep people clear and use the appropriate emergency isolation or local emergency support. Otherwise, please share the affected equipment, district and safe access time so we can confirm an assessment.",
      followUp: [["Immediately for hazards", "Prioritize safety instructions and qualified human triage; the platform does not diagnose electrical faults."], ["After assessment", "Issue an itemized scope and obtain approval before equipment purchase or remedial work."], ["After completion", "Provide the agreed test or handover record and request a factual review."]],
      saleFields: ["Job reference", "Fault or installation category", "Assessment/labour/equipment description", "Gross NGN collected", "Payment reference", "Campaign or property partner"],
      safeguards: ["Never let marketing copy override qualified safety judgment.", "Do not promise power uptime or equipment performance without evidence.", "Keep customer site details out of public creative.", "Do not treat deposits as settled cash until reconciliation supports them."],
    }),
    domain({
      id: "cleaning",
      label: "Cleaning & facilities",
      summary: "Package repeatable cleaning work, qualify the site and measure one-off versus recurring revenue.",
      idealFor: "Home, office, post-construction, short-let and specialist cleaning teams.",
      starterOffer: "A fixed-scope cleaning checklist for one property type, with rooms, exclusions, supplies, access and team-size assumptions visible.",
      primaryAudience: "Households, offices, estate managers, short-let hosts and project managers within the service area.",
      channels: ["Instagram proof", "Google Business Profile", "WhatsApp Business", "Host and estate referrals"],
      setup: [
        ["package", "Choose one cleaning package", "Define property type, included tasks, exclusions, expected duration and whether materials/equipment are included."],
        ["price", "Set quote rules", "List the factors that change price: size, condition, access, specialist waste and urgency. Use estimates only where the final scope is uncertain."],
        ["proof", "Create a permissioned checklist gallery", "Show real completed checklists and non-sensitive before/after evidence; never stage fake transformations."],
        ["enquiry", "Prepare site qualification", "Save the questions below and a booking template covering access, water, power, parking and key handover."],
        ["measurement", "Separate repeat revenue", "Include one-off or recurring plan in each sale description so repeat sales can be reviewed without inventing lifetime value."],
      ],
      campaign: [
        ["Show one exact outcome", "Publish a real checklist and permissioned proof for the chosen package, with a direct enquiry handoff.", "Qualified enquiries by package and district."],
        ["Capture move and turnover intent", "Create a page or profile post for move-out, short-let or post-construction needs with scope boundaries.", "Booked assessments and completed jobs by property type."],
        ["Ask hosts for repeat schedules", "After successful work, offer a calendar and consolidated sale-reference process for repeat cleans.", "Repeat bookings and recorded recurring NGN sales."],
      ],
      enquiryQuestions: ["What property type and approximate size is it?", "Which district and preferred date/time?", "Is this routine, deep, move-out, post-construction or specialist cleaning?", "Are water, power, parking and secure access available?", "Which surfaces, items or areas need special attention or exclusion?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for your cleaning enquiry to {{business_name}} in {{location}}. You need: {{enquiry}}. Please confirm property type, approximate size, preferred date and access arrangements. We will review the checklist and confirm scope, price and availability before booking.",
      followUp: [["Before quoting", "Resolve size, condition and access gaps; request only necessary photos."], ["One day before", "Confirm the checklist, arrival window, contact person and any customer preparation."], ["After service", "Close the checklist with the customer and invite the next booking or honest review."]],
      saleFields: ["Job or contract reference", "Property and package type", "One-off or recurring", "Gross NGN collected", "Payment reference", "Campaign or referral source"],
      safeguards: ["Do not publish customer premises or possessions without permission.", "Exclude hazardous or specialist work the team is not equipped to perform.", "Confirm keys, access and valuables procedures directly.", "Recurring bookings are not contracted lifetime value unless the agreement supports it."],
    }),
    domain({
      id: "moving",
      label: "Moving & relocation",
      summary: "Convert local moves through inventory-led quotes, dependable scheduling and job-level sales tracking.",
      idealFor: "Household movers, office relocation teams and small vehicle operators offering packing or storage coordination.",
      starterOffer: "A survey-led local move with a written inventory, vehicle/labour assumptions, access constraints and optional packing clearly priced.",
      primaryAudience: "Households, students, small offices and property managers moving within confirmed routes.",
      channels: ["Local search", "WhatsApp Business", "Estate referrals", "Community partnerships"],
      setup: [
        ["route", "Define supported moves", "State origin/destination coverage, vehicle classes, floors/access constraints and whether inter-state work is accepted."],
        ["survey", "Create the inventory step", "Require an item list, photos or survey before a firm quote; identify fragile, heavy and high-value exclusions."],
        ["proof", "Prepare handling evidence", "Show real packing materials, vehicle and team processes with customer details removed."],
        ["enquiry", "Save the move questionnaire", "Use the questions below, then confirm date flexibility, inventory and both addresses privately."],
        ["measurement", "Create a job ledger", "Assign one reference to each move and record approved extras in the description rather than silently changing the original amount."],
      ],
      campaign: [
        ["Publish the quote process", "Explain inventory, access, labour, vehicle and packing inputs so a first-time customer knows what happens next.", "Completed quote requests versus vague price-only messages."],
        ["Target moving moments", "Build estate, student and office referrals around genuine moving dates and service routes.", "Qualified surveys and completed moves by referral partner."],
        ["Close the follow-up loop", "Confirm arrival and contact roles before moving day, then request a factual review after delivery.", "Completed jobs, approved extras and review requests."],
      ],
      enquiryQuestions: ["What are the origin and destination districts?", "What is the preferred date and access window at both ends?", "Which rooms, major items and fragile items are included?", "Are there stairs, lifts, parking or long-carry constraints?", "Do you need packing, dismantling, storage or disposal, and who approves changes?"],
      handoffTemplate: "Hello {{customer_name}}, {{business_name}} received your moving enquiry: {{enquiry}}. To prepare a responsible quote for {{location}}, please confirm both districts, preferred date, inventory and access at each property. Do not send sensitive documents here. We will confirm the survey, scope and price before you accept.",
      followUp: [["Before quote", "Resolve inventory and access omissions; mark uncertain costs explicitly."], ["Two days before", "Reconfirm inventory, timing, contacts and approved extras."], ["After delivery", "Complete the handover, record any issue and request an honest review."]],
      saleFields: ["Move reference", "Route and vehicle class", "Base move plus approved extras", "Gross NGN collected", "Payment reference", "Campaign or estate partner"],
      safeguards: ["Do not give a firm quote from an incomplete inventory.", "Set out loss, damage, delays and high-value-item terms before booking.", "Protect exact addresses and access details.", "Never describe a prepared WhatsApp link as a confirmed booking."],
    }),
    domain({
      id: "fashion_beauty",
      label: "Fashion, beauty & grooming",
      summary: "Turn visual discovery into appointments or orders with clear fit, availability and fulfilment follow-up.",
      idealFor: "Tailors, fashion sellers, salons, barbers, makeup artists and independent beauty professionals.",
      starterOffer: "One signature style, service slot or curated bundle with real photos, starting price, duration, sizes/shades and booking or delivery terms.",
      primaryAudience: "A defined style, occasion, location or customer need rather than an undifferentiated mass audience.",
      channels: ["Instagram", "TikTok", "WhatsApp Business catalogue", "Customer referrals"],
      setup: [
        ["offer", "Select one sellable item or slot", "Use original product/service images and state price basis, variants, duration, availability and fulfilment boundaries."],
        ["catalogue", "Make the catalogue accurate", "Record sizes, shades, fit, preparation, aftercare and lead time where relevant; remove unavailable variants."],
        ["booking", "Set booking and cancellation rules", "State deposit, rescheduling, arrival and delivery expectations before payment; keep payment proof tied to a sale reference."],
        ["enquiry", "Prepare qualification replies", "Use the questions below to resolve occasion, variant, fit, timing and location without requesting unnecessary personal data."],
        ["measurement", "Record orders and appointments", "Use a unique sale reference and distinguish product, service, delivery and deposit amounts in the description."],
      ],
      campaign: [
        ["Lead with one real transformation or item", "Publish original work with the exact offer and availability; disclose material filters or edits where needed.", "Qualified enquiries and completed sales for that item or service."],
        ["Use occasion-based follow-up", "Build a permissioned audience around weddings, workwear, appointments or seasonal needs without assuming demand.", "Enquiries and recorded sales by occasion."],
        ["Request a useful next action", "After fulfilment, ask for honest feedback, care confirmation or a rebooking rather than generic posting.", "Repeat appointments/orders and referral-linked sales."],
      ],
      enquiryQuestions: ["Which item or service and variant do you want?", "What date or occasion is it for?", "What size, fit, shade, hair/skin needs or inspiration should we consider?", "Do you need collection, delivery or an appointment at a specific location?", "Do you understand the deposit, lead time and reschedule terms before payment?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for contacting {{business_name}}. Your fashion or beauty enquiry is: {{enquiry}}. Please confirm the item/service, variant, required date and collection, delivery or appointment location. We will confirm availability, total price and booking terms before requesting payment.",
      followUp: [["Before payment", "Confirm variant, fit or service suitability, timing and total amount."], ["Before fulfilment", "Send the agreed preparation, arrival or delivery detail and use the same sale reference."], ["After fulfilment", "Check satisfaction, share relevant aftercare and invite a rebooking or honest review."]],
      saleFields: ["Order or appointment reference", "Item/service and variant", "Product/service/delivery description", "Gross NGN collected", "Payment reference", "Campaign or referral"],
      safeguards: ["Use only original or licensed images and honest representation.", "Avoid unsupported treatment, complexion or body-outcome claims.", "Do not request sensitive health details in a public thread.", "A deposit is not the full order value unless the sale definition explicitly says so."],
    }),
    domain({
      id: "restaurant_hospitality",
      label: "Restaurants & hospitality",
      summary: "Convert discovery into measured reservations, orders and repeat visits with an offer the team can fulfil.",
      idealFor: "Restaurants, cafés, caterers, grills, bakeries and small hospitality operators.",
      starterOffer: "One bookable table occasion, set menu, catering package or pickup bundle with price basis, portions, availability and service area stated.",
      primaryAudience: "Nearby workers, households, event organizers, visitors and existing customers with a relevant occasion.",
      channels: ["Instagram", "Google Business Profile", "WhatsApp ordering", "Office and event partnerships"],
      setup: [
        ["offer", "Choose one profitable-to-serve occasion", "Define the menu or package, portions, price basis, order cutoff, fulfilment method and capacity cap; do not use an unavailable loss-leader."],
        ["proof", "Photograph the actual offer", "Use current food, venue and packaging images with portion size and key ingredients represented honestly."],
        ["operations", "Set ordering boundaries", "Confirm preparation time, allergens process, payment reference, collection/delivery detail and cancellation rules before accepting an order."],
        ["enquiry", "Prepare reservation and order replies", "Use the questions below to capture party size, date, budget, fulfilment and dietary needs without promising allergen-free preparation."],
        ["measurement", "Connect order references", "Give each reservation, catering job or bundle a sale reference; record only completed sales and keep platform commissions/fees separate."],
      ],
      campaign: [
        ["Sell one specific occasion", "Publish the exact offer, current availability and a handoff that opens the qualification script.", "Orders or reservations by offer; views are not sales."],
        ["Capture nearby intent", "Keep hours, menu, location and contact details consistent across the profile and your own page.", "Direction/contact actions followed by completed recorded orders where known."],
        ["Develop repeat office and event orders", "Offer a reliable cutoff, invoice/reference process and capacity check to known organizers.", "Repeat completed orders and gross NGN by account."],
      ],
      enquiryQuestions: ["What date and time, and how many people or portions?", "Is this dine-in, pickup, delivery or catering?", "Which menu/package and budget range?", "What allergies or dietary requirements must the kitchen review?", "What is the fulfilment location, contact and payment reference process?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for your enquiry to {{business_name}}: {{enquiry}}. Please confirm date, party size or portions, dine-in/pickup/delivery and location. Tell us any allergy or dietary needs for kitchen review; we cannot assume an allergen-free environment. We will confirm availability, total NGN amount and preparation time before payment.",
      followUp: [["Before confirmation", "Check kitchen capacity, dietary requests, fulfilment and total price with a human."], ["Before service", "Reconfirm time, order reference, contact and any balance due."], ["After completion", "Record the completed sale and invite honest feedback or the next relevant occasion."]],
      saleFields: ["Order/reservation reference", "Offer and occasion", "Completed covers/portions", "Gross NGN collected", "Payment reference and provider", "Campaign or account"],
      safeguards: ["Never guarantee allergen-free service without an appropriate controlled process.", "Keep claimed capacity within real kitchen and delivery limits.", "Do not count a reservation as sales before the agreed revenue event occurs.", "Keep commissions, discounts and provider fees out of gross/net confusion."],
    }),
    domain({
      id: "education",
      label: "Training, education & schools",
      summary: "Move parents and learners from a clear programme offer to qualified enquiries, enrolment and recorded fees.",
      idealFor: "Private schools, tutors, vocational trainers, test-preparation providers and cohort-course operators.",
      starterOffer: "One defined programme or assessment with audience, curriculum outcome, schedule, class size, total fees and admission requirements visible.",
      primaryAudience: "Parents, guardians, adult learners, employers or school decision-makers with a specific learning need and feasible schedule.",
      channels: ["Parent/community referrals", "WhatsApp Business", "Local search", "Employer or school partnerships"],
      setup: [
        ["programme", "Define one enrolment offer", "State level, prerequisites, learning outcomes, schedule, delivery mode, class capacity, fees and what certification is or is not awarded."],
        ["evidence", "Publish verifiable learning evidence", "Use real curriculum samples, instructor credentials and permissioned outcomes; do not fabricate pass rates or placements."],
        ["admission", "Document the admission path", "Explain assessment, guardian consultation, required records, accessibility needs and acceptance decision before requesting fees."],
        ["enquiry", "Prepare learner qualification", "Use the questions below and route safeguarding, learning-support or credential questions to a responsible human."],
        ["measurement", "Record enrolled learners and fees", "Use an enrolment reference, distinguish registration/tuition/materials and record actual receipts separately from promised instalments."],
      ],
      campaign: [
        ["Explain one learner outcome", "Publish the exact programme, suitable audience, schedule and admission step using evidence you can support.", "Qualified applications and enrolments by programme."],
        ["Run a useful assessment or open session", "Offer a bounded assessment or information session with a clear follow-up owner and no guaranteed admission.", "Attended sessions, qualified applications and completed enrolments."],
        ["Build trusted referral routes", "Give parents, schools and employers accurate programme facts and an enquiry reference process.", "Referral applications, enrolments and received NGN fees."],
      ],
      enquiryQuestions: ["Which programme and learner level is this for?", "What learning goal or problem should the programme address?", "What schedule, location or online access is feasible?", "Are there prerequisites, accessibility or learning-support needs to discuss privately?", "Who makes the enrolment decision and which fee schedule have they reviewed?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for contacting {{business_name}} about {{enquiry}}. Please share the programme, learner level, preferred schedule and learning goal. Sensitive learner or support records should be exchanged only through the school's approved private process. We will confirm suitability, availability and the full NGN fee schedule before enrolment.",
      followUp: [["Before application", "Answer programme and schedule questions and arrange any genuine assessment."], ["After assessment/open session", "Provide the admission decision or next step and complete fee information without pressure."], ["After enrolment", "Record actual receipts, share onboarding and schedule the agreed progress communication."]],
      saleFields: ["Enrolment reference", "Programme and cohort", "Registration/tuition/materials received", "Actual gross NGN receipt", "Payment reference", "Campaign or referral"],
      safeguards: ["Do not guarantee admission, examination results, certification or employment.", "Protect children's and learners' data and use appropriate guardian/safeguarding processes.", "Use only permissioned learner images and testimonials.", "Promised instalments are not recorded revenue until received."],
    }),
    domain({
      id: "marketing_agencies",
      label: "Marketing & creative agencies",
      summary: "Package a narrow business outcome, qualify fit and measure signed work without claiming guaranteed client growth.",
      idealFor: "Freelancers and small agencies offering content, paid media, SEO, design, video or measurement services to SMEs.",
      starterOffer: "A fixed-scope marketing diagnostic or launch sprint with deliverables, client inputs, timeline, exclusions and fee stated.",
      primaryAudience: "Businesses in one understood sector with a real offer, capacity to respond and a named decision-maker.",
      channels: ["LinkedIn founder proof", "Permissioned email", "Client referrals", "Educational search content"],
      setup: [
        ["niche", "Choose sector and problem", "Select a client type you understand and one measurable operational problem, such as untracked enquiries or inconsistent follow-up."],
        ["offer", "Package the first engagement", "Define audit/sprint deliverables, client responsibilities, timeline, fee and exclusions; avoid open-ended 'full marketing' promises."],
        ["proof", "Create an evidence-safe case example", "Use real permissioned work or clearly labeled synthetic demonstrations, including baseline, activity and limitations."],
        ["enquiry", "Qualify readiness", "Use the questions below to establish offer, capacity, decision rights, data access and expected measurement before proposing."],
        ["measurement", "Track signed and delivered work", "Give each engagement a reference and separate signed value, invoices and actual receipts; do not report client sales as agency revenue."],
      ],
      campaign: [
        ["Publish a diagnostic artifact", "Show a concise example of the exact business problem and measurement method, with no unsupported benchmark.", "Qualified diagnostic requests from the chosen sector."],
        ["Use permissioned direct outreach", "Contact relevant known business decision-makers with a specific observation and easy opt-out.", "Replies, diagnostics and signed engagements by source."],
        ["Measure your own delivery", "Record the agency sale and reconcile its receipts; keep client campaign results in the client's measurement ledger.", "Signed work, delivered milestones and collected NGN fees."],
      ],
      enquiryQuestions: ["What product/service and customer segment are already working?", "Which business problem should marketing improve?", "Who responds to enquiries and what capacity exists?", "What baseline sales, channel and cost evidence is available?", "Who approves scope, budget, claims and access?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for contacting {{business_name}} about {{enquiry}}. To assess fit, please describe your offer, target customer, current follow-up process and available baseline evidence. We will confirm scope, responsibilities, timeline and NGN fees in a written proposal; we do not guarantee customers or revenue.",
      followUp: [["Before proposal", "Resolve baseline, capacity, access and decision-maker gaps; decline unsupported outcomes."], ["After diagnostic", "Present findings, prioritized scope and measurement definitions for explicit approval."], ["At each milestone", "Record delivery and receipts, review evidence and agree the next scope separately."]],
      saleFields: ["Engagement reference", "Sector and package", "Milestone/deliverable", "Actual gross NGN fee receipt", "Payment reference", "Campaign or referral"],
      safeguards: ["Never guarantee client revenue, rankings or lead volume.", "Separate agency fees from client attributed revenue.", "Use access, claims approval and asset-rights boundaries.", "Clearly label synthetic portfolio examples."],
    }),
    domain({
      id: "retail_ecommerce",
      label: "Retail & social commerce",
      summary: "Make one product group easy to buy, fulfil and reconcile across social, store and online orders.",
      idealFor: "Neighbourhood retailers, Instagram vendors, specialty stores and small ecommerce operators.",
      starterOffer: "A tightly defined in-stock product bundle or category with genuine photos, variants, total price, delivery zones and return terms.",
      primaryAudience: "Customers with a specific product need, location and delivery or collection preference.",
      channels: ["WhatsApp catalogue", "Instagram", "Google Business Profile", "Existing-customer referrals"],
      setup: [
        ["stock", "Confirm sellable inventory", "Choose available products, variants and quantities; remove out-of-stock items and define substitution rules."],
        ["offer", "Set the landed price", "State product, delivery and optional costs, payment method, collection point, delivery area and returns."],
        ["proof", "Use accurate product evidence", "Show current original images, dimensions and features; distinguish illustrations from the actual item."],
        ["enquiry", "Create an order script", "Capture product, variant, quantity, fulfilment and contact confirmation without collecting card credentials in chat."],
        ["measurement", "Issue order references", "Record completed orders, discounts and delivery in the description; reconcile provider or POS receipts by payment reference."],
      ],
      campaign: [
        ["Promote one available bundle", "Use current stock, exact price and a handoff with product qualification already prepared.", "Completed paid orders by product and source."],
        ["Build local product intent", "Keep collection location, hours, delivery boundary and contact current in search profiles.", "Qualified product enquiries and completed orders."],
        ["Use permissioned restock follow-up", "Tell interested customers about relevant availability only with a lawful contact basis and opt-out.", "Repeat completed orders and settled NGN by cohort."],
      ],
      enquiryQuestions: ["Which product, variant and quantity?", "Is stock currently required by a particular date?", "Collection or delivery, and to which district?", "Have you reviewed the total product/delivery price and return terms?", "Which payment reference should be attached to the order?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for shopping with {{business_name}}. Your enquiry is: {{enquiry}}. Please confirm product, variant, quantity and collection or delivery district. Never send card PINs or full card details. We will confirm stock, total NGN price, fulfilment and return terms before payment.",
      followUp: [["Before payment", "Confirm stock, variant, total price and fulfilment; issue the order reference."], ["At dispatch/collection", "Share the same reference and honest status without marking an unverified delivery complete."], ["After fulfilment", "Resolve issues and request a factual review or permissioned restock preference."]],
      saleFields: ["Order reference", "Product, variant and quantity", "Discount/delivery description", "Completed gross NGN sale", "Payment reference", "Campaign or referral"],
      safeguards: ["Never request card PINs or full payment credentials in chat.", "Do not advertise unavailable stock or false scarcity.", "Use accurate delivery and return terms.", "An order message is not a completed sale until the defined fulfilment/revenue event."],
    }),
    domain({
      id: "logistics_delivery",
      label: "Logistics & delivery",
      summary: "Win repeatable delivery work with route-level qualification, clear proof and completed-delivery measurement.",
      idealFor: "Dispatch riders, courier teams, last-mile operators and small delivery fleets serving merchants or consumers.",
      starterOffer: "A defined pickup-and-delivery zone with parcel limits, cutoff, price basis, proof-of-delivery process and restricted-item terms.",
      primaryAudience: "Social sellers, retailers, restaurants, offices and households with deliveries on supported routes.",
      channels: ["Merchant outreach", "WhatsApp Business", "Local search", "Seller/community partnerships"],
      setup: [
        ["route", "Publish the delivery map", "State supported zones, cutoffs, parcel size/weight, vehicle type and restricted goods; avoid unsupported nationwide claims."],
        ["price", "Define the quote basis", "List distance/zone, waiting, return, fragile and bulk factors, and who approves changes."],
        ["proof", "Document reliable handover", "Show real dispatch, package-care and proof-of-delivery processes with addresses and personal data removed."],
        ["enquiry", "Create merchant and one-off scripts", "Qualify pickup, destination, parcel, timing and recipient contact before accepting the job."],
        ["measurement", "Track completed deliveries", "Use one sale reference per job or agreed batch, record approved extras and separate merchant invoices from receipts."],
      ],
      campaign: [
        ["Target one merchant delivery problem", "Offer a clear route/cutoff and reference process to sellers already receiving orders.", "Qualified merchant trials and completed delivery sales."],
        ["Show operational evidence", "Publish truthful coverage and handover processes rather than unsupported fastest or safest claims.", "Qualified enquiries by route and merchant segment."],
        ["Review route economics separately", "Compare completed gross delivery revenue with your own operating records; the launchpad does not calculate profit.", "Completed jobs, settled NGN and exceptions by merchant/route."],
      ],
      enquiryQuestions: ["What are the pickup and delivery districts?", "What parcel type, quantity, size and approximate weight?", "What pickup and delivery deadline is required?", "Are there fragile, restricted, cash-on-delivery or return instructions?", "Who are the pickup/recipient contacts and who approves waiting or reroute charges?"],
      handoffTemplate: "Hello {{customer_name}}, {{business_name}} received your delivery enquiry: {{enquiry}}. Please confirm pickup/delivery districts, parcel details, required timing and any special handling. Do not send card details or unnecessary recipient data. We will confirm route coverage, NGN price and job reference before acceptance.",
      followUp: [["Before acceptance", "Confirm parcel eligibility, route, contacts, charges and responsible approver."], ["At handover", "Record factual pickup/delivery status and any exception; never auto-mark completion."], ["After completion", "Record the sale and review repeat route or merchant needs with evidence."]],
      saleFields: ["Delivery or batch reference", "Route and merchant", "Base fee plus approved extras", "Completed gross NGN sale", "Payment reference", "Campaign or merchant source"],
      safeguards: ["Do not accept prohibited or undeclared goods.", "Protect addresses, recipient contacts and proof-of-delivery data.", "Do not promise delivery times outside verified operating capability.", "Cash collected on behalf of a merchant is not automatically your delivery revenue."],
    }),
  ],
};

const portugal: MarketBlueprint = {
  code: "PT",
  name: "Portugal",
  currency: "EUR",
  locale: "pt-PT",
  timeZone: "Europe/Lisbon",
  locations: ["Lisbon", "Porto", "Cascais / Estoril", "Algarve", "Braga", "Other Portuguese market"],
  paymentMethods: ["cash", "pos", "transfer", "stripe", "mb_way", "multibanco", "other"],
  intro: "A guided path for Portuguese SMEs serving local residents, companies and visitors. Lead with a precise service and proof, record EUR sales and settlements separately, and keep consent and human service confirmation visible.",
  paymentNote: "Record EUR gross sales separately from net settlements and fees. Import Stripe, bank, POS, MB Way, Multibanco or other exports available to your business; no live provider connection or SEPA reconciliation is claimed.",
  privacyNote: "Use a lawful basis, provide appropriate privacy information, minimize traveler/customer data and honor objections or opt-outs. Confirm GDPR, Portuguese marketing rules, cookies and sector licensing with qualified local counsel or the competent authority.",
  domains: [
    domain({
      id: "premium_transport",
      label: "Premium & executive transport",
      summary: "Win and measure airport transfers, executive journeys, roadshows, events and partner-referred bookings without turning premium service into generic price-led advertising.",
      idealFor: "Licensed chauffeur companies, executive fleets and high-end transport operators serving business travelers, hotels, venues, event planners and discerning visitors.",
      starterOffer: "A written, fixed-scope airport or executive transfer proposal with pickup coverage, vehicle class, passenger/luggage capacity, waiting policy, meet-and-greet detail, cancellation terms and EUR price confirmed by a human.",
      primaryAudience: "Executive assistants, corporate travel buyers, hotel concierges, event planners, luxury travel designers and visitors who value reliability, discretion and a documented service standard.",
      channels: ["Google high-intent search", "Hotel and concierge partnerships", "LinkedIn corporate outreach", "Travel and event partners", "WhatsApp or direct booking handoff"],
      setup: [
        ["service", "Define the operating promise", "Confirm applicable passenger-transport licensing, insurance, driver standards, vehicle classes, geographic coverage, languages, accessibility and hours. Publish only what operations can deliver every time."],
        ["offer", "Build three bookable journey types", "Separate airport transfer, hourly/as-directed service and event/roadshow coordination. State inclusions, capacity, waiting, tolls/parking, changes and cancellation for each."],
        ["proof", "Prepare discreet service evidence", "Use licensed fleet images, chauffeur standards and permissioned testimonials. Remove number plates, passenger identities, trip details and confidential client names unless explicit rights exist."],
        ["partners", "Create a partner-ready rate process", "Prepare a human-reviewed hotel, concierge, event and corporate proposal covering booking references, service recovery, billing and any disclosed commercial terms. Do not imply a live affiliate integration."],
        ["enquiry", "Standardize trip qualification", "Capture flight/train details only when necessary, passenger count, luggage, route, service class, accessibility, timing and billing contact. A person must verify availability and flight information."],
        ["measurement", "Define booking and revenue events", "Use a unique booking reference; distinguish quoted, confirmed, completed, cancelled and refunded work. Record completed gross EUR booking value and actual settlement, never all quotes as revenue."],
      ],
      campaign: [
        ["Capture high-intent airport and executive demand", "Create focused search landing content for Lisbon, Porto, Cascais or Algarve only where service is available. Match copy to vehicle class, meet-and-greet, capacity and clear enquiry action; avoid unsupported 'best' or guaranteed pickup claims.", "Qualified trip requests, confirmed bookings and completed EUR booking value by journey type and service area."],
        ["Build concierge and venue referral routes", "Give selected hotels, villas, venues and event planners a concise service sheet, escalation contact and booking-reference routine. Agree attribution and any commercial disclosure before launch.", "Partner enquiries, confirmed/completed bookings, cancellation reasons and settled EUR by partner reference."],
        ["Develop corporate and event accounts", "Use permissioned LinkedIn or email outreach to executive assistants and planners with a specific roadshow, board visit or event-transport capability. Include duty-of-care, consolidated billing and change-control process.", "Qualified account meetings, approved travel policies, completed bookings and actual account receipts; not message volume alone."],
        ["Recover service-ready future demand", "After a completed journey and with an appropriate contact basis, offer a direct rebooking path for the return leg or next visit. Suppress customers who object and never expose trip history in advertising audiences.", "Repeat completed bookings and settled EUR by consent-aware customer or account cohort."],
      ],
      enquiryQuestions: ["What are the pickup date/time, exact route and destination, and is a return or multi-stop journey required?", "How many passengers, child seats, accessibility needs and luggage items must be accommodated?", "Which vehicle/service class, language and meet-and-greet standard are expected?", "If relevant, what flight/train reference should a human verify, and what waiting or delay instructions apply?", "Who is the passenger, booker and billing contact, and which cancellation, purchase-order or corporate approval terms apply?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for contacting {{business_name}} regarding {{enquiry}}. To prepare a confirmed proposal for {{location}}, please provide pickup date/time, route, passenger and luggage count, vehicle preference, and any flight or accessibility detail necessary for service. Please avoid sending passports or payment credentials here. Our team will verify availability, total EUR price, waiting and cancellation terms before confirmation.",
      followUp: [["Before confirmation", "A dispatcher verifies route, availability, passenger requirements, flight information where supplied, total price and service terms; the platform does not check flights automatically."], ["Before pickup", "Send only the confirmed chauffeur/contact, vehicle, meeting point and support detail through the approved channel. Record changes against the booking reference."], ["After completion", "Record actual completed EUR value and settlement, handle any service issue discreetly, then request honest feedback or a return booking with an appropriate contact basis."]],
      saleFields: ["Booking reference and journey type", "Service date, route and partner/account reference", "Vehicle class and completed/cancelled status", "Completed gross EUR booking value", "Provider fee and net settlement", "Campaign, hotel, concierge or corporate source"],
      safeguards: ["Verify all passenger-transport licences, insurance and local operating requirements before advertising.", "Never claim flight tracking, availability, pickup timing or chauffeur assignment unless the operational system actually confirms it.", "Apply GDPR data minimization and strict retention to passenger identities, routes, flight details and corporate account data.", "Disclose partner commercial terms where required and never publish passenger or client identities without explicit rights.", "Keep quoted, confirmed, completed and settled values separate; attributed bookings do not prove incremental profit."],
    }),
    domain({
      id: "tours_experiences",
      label: "Tours & local experiences",
      summary: "Sell distinctive, capacity-controlled experiences and trace bookings by language, route and partner.",
      idealFor: "Licensed or permitted guides, boutique tour operators, food/wine experiences and activity providers.",
      starterOffer: "One small-group or private experience with duration, meeting point, language, inclusions, accessibility, weather and cancellation terms clearly stated.",
      primaryAudience: "Visitors, residents and travel partners seeking a specific theme, language, pace or private group.",
      channels: ["Experience search content", "Hotel/guide partnerships", "Instagram proof", "Direct WhatsApp enquiry"],
      setup: [
        ["permits", "Verify experience requirements", "Confirm guiding, activity, transport, insurance and venue permissions relevant to the exact offer."],
        ["offer", "Define one bookable experience", "State duration, capacity, language, inclusions, meeting point, accessibility and weather alternatives."],
        ["proof", "Create original experience evidence", "Show the real route, host and included elements with participant consent and no copied destination imagery."],
        ["enquiry", "Prepare guest qualification", "Capture date, party, language, mobility, dietary and private/group preferences before confirmation."],
        ["measurement", "Separate booking and completion", "Use a booking reference and record completed gross EUR value, provider commission and net settlement separately."],
      ],
      campaign: [
        ["Own one specific experience query", "Publish useful, original content answering the exact visitor need and linking to the real offer.", "Qualified requests and completed bookings by theme and language."],
        ["Equip local referral partners", "Give hotels and travel planners accurate capacity, meeting and booking-reference instructions.", "Partner bookings and settled EUR after commissions."],
        ["Use seasonal evidence", "Adjust availability and messaging to real capacity and weather rather than manufactured scarcity.", "Bookings, cancellations and completed value by period."],
      ],
      enquiryQuestions: ["What date, party size and private/group preference?", "Which language and experience theme?", "Are there mobility, accessibility, dietary or age requirements?", "Have guests reviewed meeting point, duration, inclusions and weather policy?", "Who should receive confirmation and which booking reference applies?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for your experience enquiry to {{business_name}}: {{enquiry}}. Please confirm date, party size, language and any mobility or dietary needs. We will check availability and confirm the meeting point, inclusions, total EUR price and cancellation/weather terms before booking.",
      followUp: [["Before booking", "Verify capacity, suitability, meeting logistics and full terms."], ["Before the experience", "Send confirmed host/meeting information and weather updates through the agreed channel."], ["After completion", "Record the actual booking value and request an honest review without exposing guest details."]],
      saleFields: ["Booking reference", "Experience/date/language", "Party size and partner", "Completed gross EUR value", "Commission/fee and settlement", "Campaign or referral"],
      safeguards: ["Confirm all activity, transport and venue permissions.", "Do not use visitor images without appropriate rights.", "Represent accessibility and weather limitations honestly.", "Gross booking value is not net revenue after commissions and refunds."],
    }),
    domain({
      id: "guest_hospitality",
      label: "Boutique stays & guest hospitality",
      summary: "Generate qualified direct stay enquiries while keeping licensing, availability and booking value truthful.",
      idealFor: "Guesthouses, boutique hotels, rural tourism and legally operating accommodation providers.",
      starterOffer: "One clearly defined stay package or direct-booking benefit with property, dates, occupancy, inclusions, taxes and cancellation terms visible.",
      primaryAudience: "Couples, families, business travelers, retreats or long-stay guests matched to the property's actual strengths.",
      channels: ["Search content", "Google Business Profile", "Direct email/WhatsApp", "Local experience partnerships"],
      setup: [
        ["licence", "Verify property operating status", "Confirm current accommodation registration, municipal constraints, insurance and guest obligations before promotion."],
        ["offer", "Define a direct stay proposition", "State room/unit, occupancy, date constraints, inclusions, tourist taxes, deposits and cancellation accurately."],
        ["proof", "Audit property representation", "Use current original images and precise location/access information; avoid misleading views or proximity claims."],
        ["enquiry", "Prepare stay qualification", "Capture dates, guests, room needs, arrival and purpose without collecting identity documents in an unsecured thread."],
        ["measurement", "Define direct-booking value", "Record only the agreed completed revenue event and keep OTA gross, commissions, refunds and direct settlements separate."],
      ],
      campaign: [
        ["Publish useful stay intent pages", "Answer property-specific location, access, workation, family or event questions using current facts.", "Qualified direct enquiries and completed stays."],
        ["Build compatible local packages", "Partner with real restaurants, transport or experiences with clear responsibility and availability.", "Package enquiries and completed EUR value by partner."],
        ["Encourage permissioned return stays", "Use an appropriate basis to contact past guests with relevant availability and opt-out.", "Repeat completed stays and actual receipts."],
      ],
      enquiryQuestions: ["What arrival/departure dates and guest count?", "Which room, bedding, workspace or accessibility needs?", "What arrival time and transport support is needed?", "Have guests reviewed total price, taxes, deposit and cancellation terms?", "Which booking reference and secure registration process apply?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for contacting {{business_name}} about {{enquiry}}. Please confirm dates, guest count and room or accessibility needs. Do not send identity documents or card details here. We will verify availability and confirm the total EUR price, taxes and cancellation terms before booking.",
      followUp: [["Before booking", "Verify availability, fit, total price and terms with a responsible person."], ["Before arrival", "Send confirmed check-in, access and payment instructions through approved channels."], ["After departure", "Record the completed stay and invite honest feedback or a permissioned return offer."]],
      saleFields: ["Stay reference", "Dates, unit and guest segment", "Completed gross EUR stay value", "Taxes/commissions/refunds description", "Net settlement", "Campaign or partner"],
      safeguards: ["Verify local accommodation licensing and containment rules before investment or promotion.", "Never request identity documents through an unapproved chat workflow.", "Represent property, location and availability accurately.", "Do not mix OTA gross value and direct net receipts."],
    }),
    domain({
      id: "restaurants_cafes",
      label: "Restaurants, cafés & catering",
      summary: "Turn local and visitor discovery into measured covers, bookings and completed catering orders.",
      idealFor: "Independent restaurants, cafés, bakeries, wine bars, caterers and food operators.",
      starterOffer: "One bookable menu, event, lunch or catering package with portions, dietary process, availability, total price basis and fulfilment terms.",
      primaryAudience: "Nearby residents, workers, visitors, companies and event planners matched to real capacity.",
      channels: ["Google Business Profile", "Instagram", "Direct reservation handoff", "Office and venue partnerships"],
      setup: [
        ["offer", "Choose one service occasion", "Define menu, price, dates, capacity and collection/delivery or dine-in assumptions."],
        ["proof", "Use current food and venue proof", "Publish real dishes, portions and space; keep hours, location and booking route current."],
        ["operations", "Set booking and dietary controls", "Confirm party size, cutoff, allergies process, cancellation and payment steps with staff."],
        ["enquiry", "Prepare quick replies", "Use a short form for date, guests, menu, dietary needs and fulfilment."],
        ["measurement", "Record completed orders", "Use a booking/order reference and keep discounts, commissions, fees and net receipts distinguishable."],
      ],
      campaign: [
        ["Promote one specific occasion", "Match an actual menu or experience to nearby search and social discovery.", "Qualified reservations and completed sales by offer."],
        ["Build company catering trials", "Offer offices a bounded menu, cutoff, invoicing and order-reference process.", "Completed company orders and settled EUR."],
        ["Use post-visit follow-up carefully", "Request honest reviews and use only a valid basis for future marketing.", "Repeat completed visits/orders and review response."],
      ],
      enquiryQuestions: ["What date, time and party size or portions?", "Which menu, occasion and budget?", "Dine-in, collection, delivery or catering?", "What dietary or allergy needs must staff review?", "Which booking reference, deposit and cancellation terms apply?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for contacting {{business_name}}: {{enquiry}}. Please confirm date, party size or portions, menu and dine-in/collection/delivery. Tell us any allergy needs for staff review; no allergen-free environment is assumed. We will confirm availability and total EUR price before booking.",
      followUp: [["Before confirmation", "Check capacity, menu, dietary requests and full terms."], ["Before service", "Reconfirm booking reference, time, party and balance."], ["After completion", "Record the completed sale and invite factual feedback."]],
      saleFields: ["Booking/order reference", "Menu and occasion", "Completed covers/portions", "Gross EUR sale", "Commission/fee and settlement", "Campaign or account"],
      safeguards: ["Do not make unverified allergen or health claims.", "Keep capacity and availability current.", "Reservations are not sales before completion under the chosen definition.", "Separate delivery-platform commissions from net receipts."],
    }),
    domain({
      id: "beauty_wellness",
      label: "Beauty & wellbeing",
      summary: "Convert local discovery into suitable appointments, rebooking and measured completed services.",
      idealFor: "Salons, barbers, aestheticians, massage and non-regulated wellbeing providers with appropriate qualifications.",
      starterOffer: "One clearly defined appointment with duration, practitioner, preparation, starting price, suitability boundaries and cancellation policy.",
      primaryAudience: "Local residents, visitors and professionals seeking a specific service and schedule.",
      channels: ["Instagram original work", "Local search", "WhatsApp booking", "Hotel and resident referrals"],
      setup: [
        ["scope", "Confirm practitioner scope", "Verify required qualifications, insurance and regulated-treatment boundaries; remove unsupported health claims."],
        ["offer", "Define one appointment", "State service, duration, practitioner, starting price, preparation and cancellation."],
        ["proof", "Prepare consent-aware images", "Use real work with explicit image rights and honest disclosure of edits."],
        ["enquiry", "Create suitability screening", "Collect only necessary booking details and route sensitive questions to an approved private process."],
        ["measurement", "Record completed appointments", "Use one sale reference, distinguish no-shows and deposits, and record actual completed service revenue."],
      ],
      campaign: [
        ["Show one real service result", "Publish original work with duration, maintenance and price basis, then open the qualification script.", "Qualified bookings and completed services."],
        ["Build local referral routines", "Provide hotels, residents and compatible professionals with accurate service boundaries and availability.", "Partner bookings and completed EUR value."],
        ["Set a useful rebooking interval", "Offer a relevant reminder only with an appropriate contact basis and opt-out.", "Repeat completed appointments and receipts."],
      ],
      enquiryQuestions: ["Which service and preferred date/time?", "Is this a first visit or maintenance appointment?", "What style, outcome or practical constraint should the practitioner know?", "Are there suitability questions requiring a private professional consultation?", "Have you reviewed duration, starting price and cancellation terms?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for contacting {{business_name}} about {{enquiry}}. Please confirm service and preferred date/time. Do not send sensitive medical information here; the practitioner will provide an appropriate private process if needed. We will confirm suitability, duration and total EUR price before booking.",
      followUp: [["Before booking", "Resolve suitability, practitioner, timing and price questions."], ["Before appointment", "Send confirmed preparation and cancellation details."], ["After completion", "Record the completed service and offer aftercare or a permissioned rebooking reminder."]],
      saleFields: ["Appointment reference", "Service and practitioner", "Completed/no-show status", "Completed gross EUR sale", "Payment reference", "Campaign or referral"],
      safeguards: ["Stay within professional and regulated scope.", "Do not collect health details in a general marketing thread.", "Obtain explicit rights for client images.", "Deposits and no-show fees require their own accurate revenue definition."],
    }),
    domain({
      id: "home_trades",
      label: "Home & skilled trades",
      summary: "Turn local repair and maintenance intent into scoped visits, approved work and recorded completed jobs.",
      idealFor: "Qualified plumbers, electricians, HVAC technicians, locksmiths, painters and multi-trade microbusinesses.",
      starterOffer: "A paid diagnostic or fixed-scope maintenance visit with coverage, response hours, inclusions and parts/remedial-work boundaries.",
      primaryAudience: "Homeowners, tenants, landlords, property managers and small premises within a confirmed service area.",
      channels: ["Local search", "Google Business Profile", "Property-manager referrals", "Direct enquiry handoff"],
      setup: [
        ["credentials", "Confirm trade credentials", "Verify required qualifications, insurance and safe operating scope for each advertised service."],
        ["offer", "Define the first visit", "State diagnostic coverage, call-out fee, service area and how parts and remedial work are priced."],
        ["proof", "Prepare non-sensitive job evidence", "Use real permissioned work and testing/handover records without exposing addresses or security details."],
        ["enquiry", "Prepare fault triage", "Capture location, issue, hazards, access and approval responsibility before dispatch."],
        ["measurement", "Use job-level records", "Record completed work and actual receipts, separating call-out, labour, parts and approved extras in the description."],
      ],
      campaign: [
        ["Match one service to local intent", "Publish accurate service-area and diagnostic information for the highest-confidence work.", "Qualified visits and completed jobs by trade and district."],
        ["Create a property referral process", "Give managers clear response hours, quote approval and job-reference steps.", "Partner jobs, repeat accounts and settled EUR."],
        ["Offer relevant maintenance", "After completion, suggest only appropriate maintenance with a valid contact basis.", "Repeat completed work and actual receipts."],
      ],
      enquiryQuestions: ["Which property district and trade is needed?", "What fault or maintenance outcome is required?", "Is there an immediate safety issue requiring emergency isolation or local emergency support?", "What access time and site constraints apply?", "Who approves the diagnostic and any additional work?"],
      handoffTemplate: "Hello {{customer_name}}, {{business_name}} received your trade enquiry for {{location}}: {{enquiry}}. Please confirm the property district, issue and safe access time. If there is an immediate hazard, keep people clear and contact the appropriate qualified emergency support. We will confirm the diagnostic scope, availability and EUR call-out fee before booking.",
      followUp: [["Before dispatch", "Verify safety, access, scope and call-out terms."], ["After diagnosis", "Provide a written remedial scope and obtain approval before extras."], ["After completion", "Record the job and handover evidence, then request honest feedback."]],
      saleFields: ["Job reference and trade", "District and property type", "Labour/parts/extras description", "Completed gross EUR sale", "Payment reference", "Campaign or property partner"],
      safeguards: ["Do not advertise work beyond verified qualifications.", "Keep addresses, access and security details private.", "Do not quote unknown remedial scope as fixed.", "Recorded sales exclude operating costs and are not profit."],
    }),
    domain({
      id: "renovation_maintenance",
      label: "Renovation & property maintenance",
      summary: "Qualify higher-value projects through surveys, scope control and milestone-based revenue records.",
      idealFor: "Renovation contractors, maintenance firms, carpenters, flooring, painting and small construction teams.",
      starterOffer: "A paid site survey and written scope for one project type with assumptions, exclusions, timeline inputs and quotation validity stated.",
      primaryAudience: "Property owners, landlords, small hospitality operators, architects and property managers with feasible projects.",
      channels: ["Project search content", "Original project proof", "Architect/property referrals", "Permissioned direct outreach"],
      setup: [
        ["scope", "Choose one project category", "Confirm technical, licensing, insurance and subcontractor capability before accepting that category."],
        ["survey", "Define survey and quote inputs", "List measurements, access, existing condition, design decisions, permissions and customer selections needed."],
        ["proof", "Document real project stages", "Use permissioned scope, process and completion evidence; never invent budgets, timelines or transformations."],
        ["enquiry", "Qualify project readiness", "Capture location, property status, desired outcome, budget range, timing and decision roles before a site visit."],
        ["measurement", "Define milestone revenue", "Use project and milestone references; distinguish signed contract value, invoiced milestones and actual receipts."],
      ],
      campaign: [
        ["Publish one useful project guide", "Explain scope choices, preparation and evidence for a specific project type without universal price claims.", "Qualified survey requests by project category."],
        ["Build professional referrals", "Provide architects and property managers a reliable survey, change-control and reference process.", "Survey-to-project progression and actual EUR receipts."],
        ["Report milestones accurately", "Review completed work and reconcile actual payments; keep contract pipeline outside realized sales.", "Completed milestones, settled EUR and exceptions."],
      ],
      enquiryQuestions: ["What property, district and project category?", "What outcome, approximate area and current condition?", "What target timing, budget range and design status?", "Are permissions, surveys, occupants or access constraints known?", "Who owns design, selection, budget and change approval?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for your project enquiry to {{business_name}}: {{enquiry}}. Please confirm property district, project type, target timing and decision stage. We will first assess whether a site survey is appropriate, then agree its scope and EUR fee. No project price or schedule is final before survey and written scope.",
      followUp: [["Before survey", "Qualify fit, decision roles, property status and survey scope."], ["After survey", "Issue written assumptions, options, exclusions and quote validity for approval."], ["At each milestone", "Record approved changes, completed work and actual receipts separately from total contract value."]],
      saleFields: ["Project and milestone reference", "Project category and scope", "Approved changes description", "Actual gross EUR receipt", "Payment reference", "Campaign or referral"],
      safeguards: ["Do not promise planning, licensing, budget or schedule outcomes before verification.", "Use written scope and change approval.", "Protect property plans, addresses and occupant data.", "Signed contract value is not recorded revenue or cash."],
    }),
    domain({
      id: "real_estate_relocation",
      label: "Real estate & relocation",
      summary: "Organize high-consideration property and relocation enquiries around verified scope and responsible advice.",
      idealFor: "Licensed real-estate professionals, buyer representatives, relocation coordinators and bilingual property-service consultants.",
      starterOffer: "A fixed-scope orientation, property brief or relocation coordination package with deliverables, exclusions, professional referrals and EUR fee.",
      primaryAudience: "Residents, buyers, tenants, relocating families, remote workers and small investors with a defined location and need.",
      channels: ["Bilingual search content", "LinkedIn/community proof", "Professional referrals", "Direct consultation handoff"],
      setup: [
        ["licence", "Verify professional boundaries", "Confirm required real-estate licences and separate legal, tax, immigration and financial advice to qualified professionals."],
        ["offer", "Define the first paid step", "State consultation/orientation deliverables, service area, languages, timeline and exclusions."],
        ["proof", "Use verifiable local evidence", "Publish current process guidance and permissioned examples; do not fabricate listings, yields or success rates."],
        ["enquiry", "Create a confidential brief", "Capture goals, timing, broad budget and decision roles; route identity and financial records to an approved secure process."],
        ["measurement", "Separate service fees and property value", "Record only your business's earned fee or completed service revenue, never the property transaction value as your sales."],
      ],
      campaign: [
        ["Answer one relocation or buyer question", "Publish a current, source-checked guide with professional-review boundaries and a clear consultation action.", "Qualified consultations by need, language and location."],
        ["Build accountable referral routes", "Agree scope and disclosure with legal, tax, mortgage, inspection and property professionals.", "Qualified referrals and completed fee receipts."],
        ["Track the actual engagement", "Record consultation/package completion and collected fees, not property prices or promised savings.", "Completed engagements and settled EUR by service."],
      ],
      enquiryQuestions: ["Which location, language and relocation/property goal?", "What target timing and broad decision stage?", "Which service scope is needed and which regulated advisers are already involved?", "Who makes the decision and what practical constraints matter?", "Have you reviewed the service fee, exclusions and secure document process?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for contacting {{business_name}} about {{enquiry}}. Please confirm location, goal, preferred language and target timing. Do not send identity, banking or tax documents here. We will explain our service scope, EUR fee and which legal, tax, immigration or financial questions require a qualified independent professional.",
      followUp: [["Before engagement", "Confirm scope, licence/professional boundaries, deliverables and fee."], ["During the engagement", "Use agreed secure document channels and record professional referrals transparently."], ["After completion", "Record only earned service revenue and request honest feedback without publishing client affairs."]],
      saleFields: ["Engagement reference", "Service package and language", "Completed deliverable", "Earned gross EUR service fee", "Payment reference", "Campaign or professional referral"],
      safeguards: ["Do not provide regulated legal, tax, immigration or investment advice outside competence.", "Never record property transaction value as the agency's own revenue.", "Use secure channels for identity and financial documents.", "Verify listing, yield and availability claims before publication."],
    }),
    domain({
      id: "professional_training",
      label: "Professional services & training",
      summary: "Package expertise into a bounded first engagement and measure consultations, delivery and collected fees.",
      idealFor: "Consultants, accountants, HR and IT providers, translators, trainers and specialist B2B microbusinesses operating within their qualifications.",
      starterOffer: "A fixed-scope diagnostic, workshop or implementation sprint with audience, deliverables, client inputs, timeline, fee and exclusions.",
      primaryAudience: "Portuguese SMEs, international founders, teams and associations with a defined operational or learning problem.",
      channels: ["LinkedIn expertise", "Bilingual search content", "Association referrals", "Permissioned email"],
      setup: [
        ["scope", "Choose one buyer and problem", "Define sector, role, problem and the professional qualifications required; keep regulated advice within scope."],
        ["offer", "Package the first step", "State diagnostic/workshop outputs, participants, client inputs, timeline, language and EUR fee."],
        ["proof", "Prepare evidence-safe examples", "Use permissioned cases or clearly labeled synthetic samples without exposing client data or promising outcomes."],
        ["enquiry", "Qualify fit and decision rights", "Capture current process, desired outcome, participants, evidence and approver before proposing."],
        ["measurement", "Record delivered engagements", "Separate proposals, signed value, invoices and actual receipts; use one reference per engagement or milestone."],
      ],
      campaign: [
        ["Publish a practical diagnostic artifact", "Show a useful framework or checklist for the chosen buyer with no unsupported performance guarantee.", "Qualified consultations by sector and problem."],
        ["Build association and partner referrals", "Offer a clearly scoped session or second-opinion process with transparent responsibilities.", "Qualified sessions and completed paid engagements."],
        ["Measure collection and delivery", "Record milestone completion and reconcile actual EUR receipts rather than reporting pipeline as revenue.", "Completed deliverables, settled fees and exceptions."],
      ],
      enquiryQuestions: ["Which organisation, role and problem is this for?", "What current process, evidence and constraints exist?", "What deliverable or learning outcome would be useful?", "Who participates and who approves scope and budget?", "Are there regulated, confidentiality or data-access requirements?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for contacting {{business_name}} about {{enquiry}}. Please describe the organisation, current process, desired outcome and decision timeline. Do not send confidential records here. We will confirm fit, deliverables, responsibilities, timeline and EUR fee in a written scope without guaranteeing business outcomes.",
      followUp: [["Before proposal", "Resolve fit, evidence, access, participant and approval questions."], ["After diagnostic/session", "Present agreed findings and obtain explicit approval for any next scope."], ["At delivery", "Record the milestone and actual fee receipt, then review evidence with the client."]],
      saleFields: ["Engagement reference", "Service/training package", "Milestone or participant cohort", "Actual gross EUR fee receipt", "Payment reference", "Campaign or referral"],
      safeguards: ["Keep regulated work within verified qualifications.", "Do not expose client confidential information in proof or chat.", "Do not guarantee financial, ranking or operating outcomes.", "Signed proposals and invoices are not settled cash."],
    }),
    domain({
      id: "local_products",
      label: "Portuguese products & specialist retail",
      summary: "Sell a differentiated local product collection with accurate provenance, fulfilment and order reconciliation.",
      idealFor: "Makers and retailers of ceramics, textiles, food, wine-adjacent gifts, cork, design and other lawful specialist products.",
      starterOffer: "A small in-stock collection or gift bundle with maker/provenance, materials/contents, variants, total EUR price, shipping markets and return terms.",
      primaryAudience: "Local customers, visitors, corporate gift buyers and diaspora or international customers where lawful fulfilment is supported.",
      channels: ["Instagram original product stories", "Google/search content", "Hotel and concept-store partners", "Direct order handoff"],
      setup: [
        ["compliance", "Verify product and sales requirements", "Confirm labelling, food/alcohol, shipping, consumer and marketplace rules for the products and markets actually served."],
        ["offer", "Curate one available collection", "State maker, materials/contents, stock, variants, bundle price, shipping and return details."],
        ["proof", "Create original product evidence", "Show the real item, scale, packaging and maker process with accurate provenance and licensed images."],
        ["enquiry", "Prepare order and corporate-gift scripts", "Capture item, quantity, required date, destination and invoice needs without collecting payment credentials in chat."],
        ["measurement", "Issue order references", "Record completed orders, discounts, shipping and refunds accurately, then reconcile actual net settlements and fees."],
      ],
      campaign: [
        ["Tell one specific product story", "Pair original making/provenance evidence with an exact in-stock offer and purchase path.", "Completed orders by collection and source."],
        ["Develop visitor and corporate gifting", "Offer hotels, venues and companies a realistic quantity, cutoff, branding and invoice process.", "Qualified gift enquiries and completed EUR orders."],
        ["Use permissioned collection updates", "Notify interested customers of relevant new stock with an appropriate basis and opt-out.", "Repeat completed orders and settled receipts."],
      ],
      enquiryQuestions: ["Which product, variant and quantity?", "What required date and delivery country/region?", "Is this personal, visitor or corporate gifting, and is an invoice needed?", "Have you reviewed contents/materials, total shipping price and return terms?", "Which order and payment reference should be used?"],
      handoffTemplate: "Hello {{customer_name}}, thank you for your product enquiry to {{business_name}}: {{enquiry}}. Please confirm item, variant, quantity and delivery country/region. Never send full card details here. We will confirm stock, fulfilment eligibility, total EUR price and return terms before payment.",
      followUp: [["Before payment", "Confirm stock, destination eligibility, total price and order reference."], ["At fulfilment", "Provide factual dispatch/collection status and any tracking supplied by the actual carrier."], ["After completion", "Record the order and net settlement, resolve issues and invite honest feedback."]],
      saleFields: ["Order reference", "Collection/product and quantity", "Discount/shipping/refund description", "Completed gross EUR sale", "Provider fee and net settlement", "Campaign or partner"],
      safeguards: ["Verify product, labelling, consumer and cross-border shipping requirements.", "Do not claim protected origin, handmade status or sustainability without evidence.", "Never collect full payment credentials in chat.", "Keep gross orders, refunds, commissions, fees and net cash distinct."],
    }),
  ],
};

// Add a country by registering a MarketBlueprint; add a category with one domain
// object. Database rows, UI, CSV templates and reconciliation consume this catalog.
export const marketCatalog: MarketBlueprint[] = [nigeria, portugal];

export function getMarketBlueprint(countryCode: string): MarketBlueprint | undefined {
  return marketCatalog.find((market) => market.code === countryCode.toUpperCase());
}

export function getDomainBlueprint(countryCode: string, domainId: string): DomainBlueprint | undefined {
  return getMarketBlueprint(countryCode)?.domains.find((domain) => domain.id === domainId);
}

export function getDefaultDomain(countryCode: string): DomainBlueprint {
  const market = getMarketBlueprint(countryCode);
  const domain = market?.domains[0];
  if (!market || !domain) throw new Error(`Unsupported market ${countryCode}`);
  return domain;
}
