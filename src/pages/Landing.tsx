import {
  ArrowUpRight,
  BarChart3,
  CircleGauge,
  Database,
  FolderKanban,
  Handshake,
  LayoutDashboard,
  MessagesSquare,
  Palette,
  ShieldCheck,
  Warehouse,
  UsersRound,
} from "lucide-react";
import { LOGIN_PATH, SIGNUP_PATH } from "@/const";
import "./landing.css";

// Public page for visitors who are not signed in (Keycloak mode). Sign-in is a full page load
// so the gateway can run the Keycloak flow.

const principles = [
  {
    icon: Warehouse,
    title: "Warehouse-first",
    body: "Revenue comes from your own warehouse facts, not from what each ad platform claims. Missing days stay missing; nothing is filled in.",
  },
  {
    icon: ShieldCheck,
    title: "Approval-gated",
    body: "Creative and campaign agents prepare the work. People approve it before anything is published, sent or spent.",
  },
  {
    icon: UsersRound,
    title: "Owner-level returns",
    body: "See what each owner, channel and market really returns once media spend and operating cost are counted.",
  },
];

const features = [
  { icon: LayoutDashboard, title: "Executive ledger", body: "Warehouse revenue, media spend, operating cost, ROI and cost per acquisition in one view, by period, owner and channel." },
  { icon: Handshake, title: "Revenue assurance", body: "Agreements, evidence and statements, so the revenue you report can be traced back." },
  { icon: FolderKanban, title: "Campaigns and launches", body: "Plan campaigns and market launches, then compare returns by owner and geography." },
  { icon: Palette, title: "Creative, SEO and video", body: "A creative studio, SEO and AI content, and video production in the same workspace." },
  { icon: MessagesSquare, title: "Messaging and social", body: "Permissioned messaging, social publishing and outbound, with consent kept on record." },
  { icon: CircleGauge, title: "Decision gateway", body: "Proposed actions go through a decision gateway and an approvals queue before they run." },
  { icon: Database, title: "Data and connectors", body: "Bring in sources, build dashboards and connect the tools your team already uses." },
  { icon: BarChart3, title: "Exports", body: "Export the ledger as CSV whenever finance needs the numbers." },
];

function SignIn({ className = "", secondary = false }: { className?: string; secondary?: boolean }) {
  return (
    <a href={LOGIN_PATH} className={`action-button ${secondary ? "landing-secondary" : "action-primary landing-cta"} ${className}`}>
      Sign in{secondary ? null : <ArrowUpRight className="size-4" />}
    </a>
  );
}

function CreateAccount({ className = "" }: { className?: string }) {
  return (
    <a href={SIGNUP_PATH} className={`action-button action-primary landing-cta ${className}`}>
      Create account<ArrowUpRight className="size-4" />
    </a>
  );
}

export default function Landing() {
  return (
    <div className="landing">
      <header className="landing-header">
        <a href="/" className="brand" aria-label="Marketing Engine home">
          <span className="brand-symbol" aria-hidden="true"><i /><i /><i /></span>
          <span>MARKETING<br />ENGINE</span>
        </a>
        <div className="landing-actions">
          <SignIn secondary />
          <CreateAccount />
        </div>
      </header>

      <main>
        <section className="landing-hero">
          <span className="eyebrow">Executive growth ledger</span>
          <h1>Growth, reconciled.</h1>
          <p>
            Measure warehouse revenue, operating cost and owner-level returns in one place, and let creative and
            campaign agents help without giving them unrestricted write access.
          </p>
          <div className="landing-actions">
            <CreateAccount />
            <SignIn secondary />
            <a href="#features" className="action-button landing-secondary">See what's inside</a>
          </div>
        </section>

        <section className="landing-principles" aria-label="How it works">
          {principles.map(({ icon: Icon, title, body }) => (
            <article key={title}>
              <Icon className="landing-icon" aria-hidden="true" />
              <h2>{title}</h2>
              <p>{body}</p>
            </article>
          ))}
        </section>

        <section id="features" className="landing-features">
          <span className="eyebrow">In the workspace</span>
          <h2>Everything from the ledger to the launch.</h2>
          <div className="landing-grid">
            {features.map(({ icon: Icon, title, body }) => (
              <article key={title}>
                <Icon className="landing-icon" aria-hidden="true" />
                <h3>{title}</h3>
                <p>{body}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="landing-close">
          <h2>Start with your own workspace.</h2>
          <p>Create a free account with your email. Your team can join by invitation.</p>
          <div className="landing-actions">
            <CreateAccount />
            <SignIn secondary />
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <span>Marketing Engine</span>
        <span>Warehouse-first. Approval-gated.</span>
      </footer>
    </div>
  );
}
