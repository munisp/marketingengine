// Plain-language navigation and page headings (newwave dev). The pages keep their own detailed wording below
// the heading; this file only decides what a first-time user sees in the sidebar and at the top of each page.

export type NavGroup = "Results" | "Create" | "Reach customers" | "Review & AI" | "Setup";

export type PageCopy = {
  group: NavGroup;
  label: string;        // sidebar name
  title: string;        // page heading
  description: string;  // one line: what the page is for
};

export const PAGE_COPY: Record<string, PageCopy> = {
  "/": {
    group: "Results",
    label: "Money overview",
    title: "Money overview",
    description: "Your sales, ad spend and costs side by side, and what each channel brings back. Change the dates at the right.",
  },
  "/campaigns": {
    group: "Results",
    label: "Campaigns",
    title: "Campaigns",
    description: "The list of your campaigns: who owns each one, the channel and the daily budget. Sales and spend are recorded per campaign.",
  },
  "/owners": {
    group: "Results",
    label: "Results by person",
    title: "Results by person",
    description: "How much each campaign owner's campaigns brought in after their costs.",
  },
  "/geography": {
    group: "Results",
    label: "Results by region",
    title: "Results by region",
    description: "Where your sales come from, by country and region.",
  },
  "/revenue": {
    group: "Results",
    label: "Success-fee statements",
    title: "Success-fee statements",
    description: "Only needed if you are paid a percentage of the sales you bring a client: agree the terms, record proof and produce the statement.",
  },
  "/dashboards": {
    group: "Results",
    label: "Shareable dashboards",
    title: "Shareable dashboards",
    description: "Save a view of your numbers and share it as a read-only link, for example with a client or a manager.",
  },
  "/creative": {
    group: "Create",
    label: "Ad ideas & assets",
    title: "Ad ideas & assets",
    description: "Write a brief, let the AI suggest ad ideas, review them, and upload pictures and videos (for example a presenter photo).",
  },
  "/seo": {
    group: "Create",
    label: "Website articles",
    title: "Website articles (SEO)",
    description: "Find what people search for, let the AI draft an article, review it before it goes live, and see what it earns.",
  },
  "/video": {
    group: "Create",
    label: "Videos",
    title: "Videos",
    description: "Turn approved text into a short video: AI storyboard, a second person approves it, then voice-over, talking presenter and the final video.",
  },
  "/launchpad": {
    group: "Create",
    label: "Launch guide",
    title: "Launch guide",
    description: "Step-by-step guides for launching in a new country or business category, from the first offer to recording sales.",
  },
  "/social": {
    group: "Reach customers",
    label: "Social posts",
    title: "Social posts",
    description: "Write posts, get them approved and publish to Facebook and other connected social accounts.",
  },
  "/messaging": {
    group: "Reach customers",
    label: "Email & WhatsApp",
    title: "Email & WhatsApp messages",
    description: "Send email and WhatsApp campaigns to people who agreed to hear from you. Every send is reviewed first.",
  },
  "/growth": {
    group: "Reach customers",
    label: "Prospects & outreach",
    title: "Prospects & outreach",
    description: "Keep lists of businesses you want to reach and send reviewed outreach emails, with opt-out built in.",
  },
  "/acquisition": {
    group: "Reach customers",
    label: "Leads & enquiries",
    title: "Leads & enquiries",
    description: "Enquiries that come in from your campaigns and forms, and who is following them up.",
  },
  "/approvals": {
    group: "Review & AI",
    label: "Approvals",
    title: "Approvals",
    description: "Changes to ad budgets or campaigns wait here until a second person approves them. Nothing is spent without approval.",
  },
  "/automations": {
    group: "Review & AI",
    label: "AI assistants",
    title: "AI assistants",
    description: "Ask the AI to analyse your results, suggest ad ideas or review creative, and schedule those jobs to run regularly.",
  },
  "/decisions": {
    group: "Review & AI",
    label: "AI decision helper",
    title: "AI decision helper",
    description: "The AI sorts incoming items (for example leads or replies) and suggests the next step; a person decides.",
  },
  "/intelligence": {
    group: "Review & AI",
    label: "Competitor watch",
    title: "Competitor & market watch",
    description: "Track competitors' ads, how AI assistants talk about your brand, and competitors' search rankings, with the date each was seen.",
  },
  "/data": {
    group: "Setup",
    label: "Import data",
    title: "Import data",
    description: "Bring in daily sales, ad spend and costs from a CSV file or another system. The money pages are built from this.",
  },
  "/operations": {
    group: "Setup",
    label: "Connections",
    title: "Connections & schedules",
    description: "Connect ad, analytics and CRM accounts, and see when each one last synced.",
  },
  "/platform": {
    group: "Setup",
    label: "Plugins & advanced",
    title: "Plugins & advanced",
    description: "Workspace memory, Slack, plugins and other advanced options. Most teams do not need this page.",
  },
  "/settings": {
    group: "Setup",
    label: "Settings & team",
    title: "Settings & team",
    description: "Workspace name, team members and invitations, spend limits, API keys and the activity log.",
  },
};

export const NAV_GROUPS: NavGroup[] = ["Results", "Create", "Reach customers", "Review & AI", "Setup"];

// Plain tab names for tab lists that are built from internal values (Settings, Messaging, Intelligence, Data).
const TAB_LABELS: Record<string, string> = {
  general: "General",
  team: "Team & invites",
  tokens: "API keys",
  lifecycle: "Close or export workspace",
  audit: "Activity log",
  audience: "Contacts",
  templates: "Message templates",
  campaigns: "Campaigns",
  sequences: "Follow-up sequences",
  evidence: "Delivery results",
  observations: "Saved observations",
  live: "Check now",
  enrichment: "Look up companies",
  schedules: "Schedules",
  sources: "Connected sources",
  import: "Import CSV",
  costs: "Costs",
  ledger: "Payment records",
  schema: "Data fields",
};

export function tabLabel(value: string, fallback: (value: string) => string): string {
  return TAB_LABELS[value] ?? fallback(value);
}
