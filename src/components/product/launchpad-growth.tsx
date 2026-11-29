import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { ArrowRight, Check, ExternalLink, Mail, Megaphone, ShieldCheck } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, EmptyState, Field, Notice, Panel, StatusBadge } from "@/components/product/ui";
import { titleCase } from "@/lib/format";
import { amountToMinor, type LaunchpadListView } from "@contracts/launchpad";
import type { DomainBlueprint, MarketBlueprint } from "@contracts/market-catalog";
import { growthStepId, type AdObjective, type AdvertisingPlatform, type DraftAdPlanView } from "@contracts/growth-catalog";

type LaunchpadData = LaunchpadListView;
type Profile = NonNullable<LaunchpadData["profile"]>;

function planMoney(minor: number, currency: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100);
}

type PlanFormProps = {
  profile: Profile;
  market: MarketBlueprint;
  guide: LaunchpadData["growth"]["advertising"][number];
  existing: DraftAdPlanView | undefined;
  defaultOffer: string;
  defaultAudience: string;
};

function optionalMinor(value: string): number | null {
  if (!value) return null;
  try { return amountToMinor(value); } catch { return null; }
}

function AdPlanForm({ profile, market, guide, existing, defaultOffer, defaultAudience }: PlanFormProps) {
  const { workspaceId, canWrite, end } = useWorkspace();
  const utils = trpc.useUtils();
  const [objective, setObjective] = useState<AdObjective>(existing?.objective ?? "enquiries");
  const [offer, setOffer] = useState(existing?.offer ?? defaultOffer);
  const [audience, setAudience] = useState(existing?.audience ?? defaultAudience);
  const [locations, setLocations] = useState(existing?.locations ?? profile.location);
  const [startDate, setStartDate] = useState(existing?.startDate ?? end);
  const [schedule, setSchedule] = useState(existing?.schedule ?? "Run only during hours when a named person can answer and the business can fulfil the offer.");
  const [responseCapacity, setResponseCapacity] = useState(existing?.responseCapacity ?? "One named owner will answer enquiries, record the source and pause promotion if capacity is full.");
  const [creative, setCreative] = useState(existing?.creative ?? "Use one original image or short video showing the real offer. Add a clear headline, important conditions, service area and one next step.");
  const [callToAction, setCallToAction] = useState(existing?.callToAction ?? "Request a quote");
  const [destinationUrl, setDestinationUrl] = useState(existing?.destinationUrl ?? "");
  const [dailyBudget, setDailyBudget] = useState(existing ? String(existing.dailyBudgetMinor / 100) : "");
  const [durationDays, setDurationDays] = useState(existing?.durationDays ?? 7);
  const [contributionPerSale, setContributionPerSale] = useState(existing?.contributionPerSaleMinor ? String(existing.contributionPerSaleMinor / 100) : "");
  const [notice, setNotice] = useState("");
  const save = trpc.launchpad.saveAdPlan.useMutation({
    onSuccess: async (result) => {
      await utils.launchpad.list.invalidate();
      setNotice(`Draft saved in ${result.plan.currency}. No external account was connected, no advert was created and no money was spent.`);
    },
  });
  const dailyMinor = optionalMinor(dailyBudget);
  const contributionMinor = optionalMinor(contributionPerSale);
  const plannedMinor = dailyMinor === null ? null : dailyMinor * durationDays;
  const breakEven = plannedMinor !== null && contributionMinor ? Math.ceil(plannedMinor / contributionMinor) : null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    save.mutate({ workspaceId, profileId: profile.id, platform: guide.platform, objective, offer, audience, locations, startDate, schedule, responseCapacity, creative, callToAction, destinationUrl, dailyBudget, durationDays, contributionPerSale });
  };
  return (
    <div className="ad-plan-layout">
      <aside className="ad-channel-brief">
        <span className="eyebrow">Before you choose settings</span>
        <h3>{guide.name}</h3>
        <p>{guide.useWhen}</p>
        <dl>
          <div><dt>Objective</dt><dd>{guide.objectiveGuidance}</dd></div>
          <div><dt>Targeting</dt><dd>{guide.targetingGuidance}</dd></div>
          <div><dt>Creative</dt><dd>{guide.creativeGuidance}</dd></div>
          <div><dt>Timing</dt><dd>{guide.timingGuidance}</dd></div>
          <div><dt>Cost & measurement</dt><dd>{guide.measurement}</dd></div>
        </dl>
        <div className="official-links">{guide.officialLinks.map((link) => <a key={link.url} href={link.url} target="_blank" rel="noreferrer">{link.label}<ExternalLink className="size-3" /></a>)}</div>
      </aside>
      <Panel className="ad-plan-form-panel">
        <div className="launch-section-heading"><div><span className="eyebrow">Planning assumptions · {market.currency}</span><h2>Build the draft before opening the ad account</h2></div><StatusBadge value="draft only" /></div>
        <form className="form-stack" onSubmit={submit}>
          <div className="form-two">
            <Field label="What should this campaign help achieve?"><select value={objective} onChange={(event) => setObjective(event.target.value as AdObjective)}><option value="enquiries">Qualified enquiries</option><option value="website_visits">Relevant website visits</option><option value="sales">Completed sales</option><option value="awareness">Awareness (not sales)</option></select></Field>
            <Field label="Intended start date" hint="This does not schedule an external campaign."><input required type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} /></Field>
          </div>
          <Field label="One specific offer" hint="What is included, for whom, and under what important conditions?"><textarea required minLength={10} maxLength={1000} rows={3} value={offer} onChange={(event) => setOffer(event.target.value)} /></Field>
          <div className="form-two"><Field label="Audience to test"><textarea required minLength={10} maxLength={1000} rows={3} value={audience} onChange={(event) => setAudience(event.target.value)} /></Field><Field label="Locations genuinely served"><textarea required minLength={2} maxLength={500} rows={3} value={locations} onChange={(event) => setLocations(event.target.value)} /></Field></div>
          <Field label="Creative and copy brief"><textarea required minLength={20} maxLength={2000} rows={4} value={creative} onChange={(event) => setCreative(event.target.value)} /></Field>
          <div className="form-two"><Field label="Customer next action"><input required minLength={2} maxLength={120} value={callToAction} onChange={(event) => setCallToAction(event.target.value)} /></Field><Field label="Destination URL (optional)" hint="Use only a working page controlled by the business."><input type="url" maxLength={1000} placeholder="https://…" value={destinationUrl} onChange={(event) => setDestinationUrl(event.target.value)} /></Field></div>
          <div className="form-two"><Field label="Timing and operating hours"><textarea required minLength={10} maxLength={500} rows={3} value={schedule} onChange={(event) => setSchedule(event.target.value)} /></Field><Field label="Response and fulfilment capacity"><textarea required minLength={10} maxLength={500} rows={3} value={responseCapacity} onChange={(event) => setResponseCapacity(event.target.value)} /></Field></div>
          <div className="form-three">
            <Field label={`Daily planning budget (${market.currency})`} hint="Your assumption; not a platform quote."><input required inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={dailyBudget} onChange={(event) => setDailyBudget(event.target.value)} placeholder={market.currency === "NGN" ? "10000.00" : "25.00"} /></Field>
            <Field label="Duration in days" hint="1–90 days for this draft."><input required type="number" min={1} max={90} value={durationDays} onChange={(event) => setDurationDays(Number(event.target.value))} /></Field>
            <Field label={`Contribution per sale (${market.currency})`} hint="Optional: sale value minus variable costs, before advertising."><input inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={contributionPerSale} onChange={(event) => setContributionPerSale(event.target.value)} placeholder="Optional" /></Field>
          </div>
          <div className="plan-arithmetic" aria-live="polite">
            <div><span>Planned spend</span><strong>{plannedMinor === null ? "Enter a valid budget" : planMoney(plannedMinor, market.currency)}</strong><small>Daily budget × {durationDays} days. Not actual spend.</small></div>
            <div><span>Break-even completed sales</span><strong>{breakEven === null ? "Add contribution per sale" : breakEven}</strong><small>Planning arithmetic, not a sales or conversion forecast.</small></div>
          </div>
          <Notice title="Check the official account before spending">Auction prices, availability, eligibility, minimums, taxes, billing currency and review times can change. Saving this draft does not accept external terms, connect an account, create an advert, authorize payment or generate customers.</Notice>
          <ActionButton type="submit" loading={save.isPending} disabled={!canWrite || !dailyBudget}>Save {guide.name} locally<ArrowRight className="size-4" /></ActionButton>
        </form>
        {save.error ? <Notice tone="error" title="Draft could not be saved">{save.error.message}</Notice> : null}
        {notice ? <Notice tone="success" title="Local draft only">{notice}</Notice> : null}
      </Panel>
    </div>
  );
}

export function GrowthWorkspace({ data, market, blueprint }: { data: LaunchpadData; market: MarketBlueprint; blueprint: DomainBlueprint }) {
  const profile = data.profile!;
  const { workspaceId, canWrite } = useWorkspace();
  const utils = trpc.useUtils();
  const [platform, setPlatform] = useState<AdvertisingPlatform>(data.growth.advertising[0]?.platform ?? "google_ads");
  const checklist = trpc.launchpad.setChecklistStep.useMutation({ onSuccess: async () => { await utils.launchpad.list.invalidate(); } });
  const selectedGuide = data.growth.advertising.find((guide) => guide.platform === platform) ?? data.growth.advertising[0];
  const completedGrowth = Object.entries(profile.checklist).filter(([key, complete]) => key.startsWith("growth_") && complete).length;
  const totalGrowth = data.growth.guides.reduce((total, guide) => total + guide.actions.length, 0);
  return (
    <div className="growth-workspace">
      <Notice title="A small relevant stack—not every possible account">These recommendations follow the selected category. Complete one guide at a time. Checking a step records your own progress; it does not verify an external account or make this platform the account owner.</Notice>
      <section className="growth-setup-section" aria-labelledby="growth-setup-title">
        <div className="launch-section-heading"><div><span className="eyebrow">Beginner walkthrough · persistent progress</span><h2 id="growth-setup-title">Set up the channels that fit this business</h2></div><span className="completion-count">{completedGrowth}/{totalGrowth} complete</span></div>
        <div className="growth-guide-list">{data.growth.guides.map((guide, index) => {
          const complete = guide.actions.filter((action) => profile.checklist[growthStepId(guide.id, action.id)] === true).length;
          return <details className="growth-guide" key={guide.id} open={index === 0}>
            <summary><span className="growth-guide-number">{String(index + 1).padStart(2, "0")}</span><span><strong>{guide.name}</strong><small>{guide.purpose}</small></span><StatusBadge value={`${complete}/${guide.actions.length}`} /></summary>
            <div className="growth-guide-body">
              <div className="official-links">{guide.officialLinks.map((link) => <a key={link.url} href={link.url} target="_blank" rel="noreferrer">{link.label}<ExternalLink className="size-3" /></a>)}</div>
              <section><h3>Prepare these first</h3><ul>{guide.prerequisites.map((item) => <li key={item}>{item}</li>)}</ul></section>
              <div className="growth-action-list">{guide.actions.map((action, actionIndex) => {
                const stepId = growthStepId(guide.id, action.id);
                const checked = profile.checklist[stepId] === true;
                return <label className={checked ? "growth-action complete" : "growth-action"} key={action.id}><input type="checkbox" checked={checked} disabled={!canWrite || checklist.isPending} onChange={(event) => workspaceId && checklist.mutate({ workspaceId, profileId: profile.id, stepId, completed: event.target.checked })} /><span className="growth-action-index">{checked ? <Check className="size-4" /> : actionIndex + 1}</span><span><strong>{action.title}</strong><small>{action.details}</small></span></label>;
              })}</div>
              <div className="growth-advice-grid"><section><h3>Good practice</h3><ul>{guide.bestPractices.map((item) => <li key={item}>{item}</li>)}</ul></section><section><h3>Avoid these mistakes</h3><ul>{guide.mistakes.map((item) => <li key={item}>{item}</li>)}</ul></section></div>
              <p className="growth-measurement"><strong>Measure honestly:</strong> {guide.measurement}</p>
              <small className="form-hint">External screens and eligibility rules change. Follow the current official flow if its labels differ; never invent verification or ownership evidence.</small>
            </div>
          </details>;
        })}</div>
        {checklist.error ? <Notice tone="error" title="Setup progress was not saved">{checklist.error.message}</Notice> : null}
      </section>
      <section className="advertising-workspace" aria-labelledby="advertising-title">
        <div className="launch-section-heading"><div><span className="eyebrow">Draft advertising · targeting, creative, timing and cost</span><h2 id="advertising-title">Plan value before committing spend</h2></div><Megaphone className="size-5" /></div>
        {selectedGuide ? <>
          <div className="ad-platform-tabs" role="tablist" aria-label="Relevant advertising channels">{data.growth.advertising.map((guide) => <button key={guide.platform} role="tab" aria-selected={guide.platform === selectedGuide.platform} className={guide.platform === selectedGuide.platform ? "active" : ""} onClick={() => setPlatform(guide.platform)}>{guide.name.replace(" draft", "")}{data.growth.plans.some((plan) => plan.platform === guide.platform) ? <span>Saved draft</span> : <span>Not drafted</span>}</button>)}</div>
          <AdPlanForm key={`${profile.id}-${selectedGuide.platform}`} profile={profile} market={market} guide={selectedGuide} existing={data.growth.plans.find((plan) => plan.platform === selectedGuide.platform)} defaultOffer={blueprint.starterOffer} defaultAudience={blueprint.primaryAudience} />
          {data.growth.plans.length ? <div className="saved-plan-strip"><strong>Saved locally</strong>{data.growth.plans.map((plan) => <button key={plan.platform} onClick={() => setPlatform(plan.platform)}><span>{titleCase(plan.platform.replace("_", " "))}</span><small>{planMoney(plan.plannedSpendMinor, plan.currency)} planned · no external campaign</small></button>)}</div> : null}
        </> : <EmptyState title="No paid channel recommended yet" description="Complete the organic and direct-enquiry foundations first. A paid account is not a prerequisite for recording real sales." />}
      </section>
      <section className="mailing-list-workspace" aria-labelledby="mailing-list-title">
        <div className="launch-section-heading"><div><span className="eyebrow">Owned audience · permission and suppression</span><h2 id="mailing-list-title">{data.growth.mailingList.title}</h2><p>{data.growth.mailingList.intro}</p></div><Mail className="size-5" /></div>
        <div className="mailing-step-grid">{data.growth.mailingList.steps.map((step, index) => <article key={step.title}><span>{index + 1}</span><h3>{step.title}</h3><p>{step.action}</p></article>)}</div>
        <div className="mailing-actions"><div><ShieldCheck className="size-5" /><ul>{data.growth.mailingList.safeguards.map((item) => <li key={item}>{item}</li>)}</ul></div><Panel><span className="eyebrow">Use the existing permissioned contact ledger</span><h3>Add supported contacts and drafts</h3><p>Growth supports manual entry and CSV import with source, engagement and permission basis. Unsubscribe and suppression controls remain authoritative. Adding a record does not prove consent or send a message.</p><Link className="button button-primary" to="/growth">Open permissioned Growth workspace<ArrowRight className="size-4" /></Link></Panel></div>
      </section>
    </div>
  );
}
