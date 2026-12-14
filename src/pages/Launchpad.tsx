import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  CloudOff,
  Download,
  FileUp,
  Gauge,
  Globe2,
  HandCoins,
  MessageCircle,
  Megaphone,
  Play,
  Printer,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  SignalLow,
  Trash2,
  WalletCards,
  Wifi,
} from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useLocale } from "@/providers/locale";
import { useWorkspace } from "@/components/product/workspace-provider";
import { GrowthWorkspace } from "@/components/product/launchpad-growth";
import { LocalizedView } from "@/components/product/localized-view";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Notice, PageTitle, Panel, StatusBadge } from "@/components/product/ui";
import { money, titleCase } from "@/lib/format";
import { loadOfflineSaleDrafts, saveOfflineSaleDrafts, type OfflineSaleDraft } from "@/lib/offline-drafts";
import {
  csvTemplate,
  launchpadMeasureDefinitions,
  handoffPlaceholders,
  unknownHandoffPlaceholders,
  salesCsvHeaders,
  settlementCsvHeaders,
  whatsappHandoffUrl,
  type LaunchpadListView,
} from "@contracts/launchpad";
import { getDomainBlueprint, getMarketBlueprint, marketCatalog, type DomainBlueprint, type MarketBlueprint } from "@contracts/market-catalog";

type LaunchpadData = LaunchpadListView;
type Profile = NonNullable<LaunchpadData["profile"]>;
type Tab = "playbook" | "growth" | "sales" | "settlements" | "handoffs" | "results";

const tabs: Array<{ id: Tab; label: string; icon: typeof ClipboardCheck }> = [
  { id: "playbook", label: "1. Set up & launch", icon: ClipboardCheck },
  { id: "growth", label: "2. Accounts, ads & list", icon: Megaphone },
  { id: "sales", label: "3. Record sales", icon: ReceiptText },
  { id: "settlements", label: "4. Match payments", icon: WalletCards },
  { id: "handoffs", label: "5. Prepare enquiries", icon: MessageCircle },
  { id: "results", label: "6. Review results", icon: Gauge },
];

function downloadCsv(filename: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function marketMoney(minor: number, currency: string) {
  return money(minor / 100, currency);
}

function ActivationForm({ market, blueprint }: { market: MarketBlueprint; blueprint: DomainBlueprint }) {
  const { workspaceId, workspace, canWrite } = useWorkspace();
  const { t } = useLocale();
  const utils = trpc.useUtils();
  const [businessName, setBusinessName] = useState(workspace?.isDemo ? `${blueprint.label} demo business` : `${workspace?.name ?? "My business"}`);
  const [location, setLocation] = useState(market.locations[0]!);
  const activate = trpc.launchpad.activate.useMutation({ onSuccess: async () => { await utils.launchpad.list.invalidate(); } });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (workspaceId) activate.mutate({ workspaceId, countryCode: market.code, domainId: blueprint.id, businessName, location });
  };
  return (
    <Panel className="activation-panel">
      <div className="launch-section-heading"><div><span className="eyebrow">Ready in one deliberate step</span><h2>{t("Activate your {{category}} workspace", { category: blueprint.label.toLowerCase() })}</h2></div><Play className="size-5" /></div>
      <p>{t("You are activating the {{market}} · {{category}} guide.", { market: market.name, category: blueprint.label })} {t("Its sales records will use {{currency}}; your existing reports and other currencies don't change.", { currency: market.currency })}</p>
      <form className="activation-form" onSubmit={submit}>
        <Field label="Business name"><input required minLength={2} maxLength={160} value={businessName} onChange={(event) => setBusinessName(event.target.value)} /></Field>
        <Field label="Primary market"><select value={location} onChange={(event) => setLocation(event.target.value)}>{market.locations.map((item) => <option key={item}>{item}</option>)}</select></Field>
        <ActionButton type="submit" loading={activate.isPending} disabled={!canWrite}>{t("Use this guide ({{currency}})", { currency: market.currency })}<ArrowRight className="size-4" /></ActionButton>
      </form>
      {!canWrite ? <p className="form-hint">The public demo is read-only. Sign in to activate and change a workspace.</p> : null}
      {activate.error ? <Notice tone="error" title="Activation failed">{activate.error.message}</Notice> : null}
    </Panel>
  );
}

function SetupChecklist({ profile, blueprint }: { profile: Profile; blueprint: DomainBlueprint }) {
  const { workspaceId, canWrite } = useWorkspace();
  const utils = trpc.useUtils();
  const mutation = trpc.launchpad.setChecklistStep.useMutation({ onSuccess: async () => { await utils.launchpad.list.invalidate(); } });
  return (
    <section className="launch-checklist" aria-labelledby="setup-checklist-title">
      <div className="launch-section-heading"><div><span className="eyebrow">Your no-experience setup list</span><h2 id="setup-checklist-title">Complete one step at a time</h2></div><span className="completion-count">{blueprint.setup.filter((step) => profile.checklist[step.id] === true).length}/{blueprint.setup.length} complete</span></div>
      <div className="launch-step-list">{blueprint.setup.map((step, index) => {
        const complete = profile.checklist[step.id] === true;
        return <label className={complete ? "launch-step launch-step-complete" : "launch-step"} key={step.id}>
          <input type="checkbox" checked={complete} disabled={!canWrite || mutation.isPending} onChange={(event) => workspaceId && mutation.mutate({ workspaceId, profileId: profile.id, stepId: step.id, completed: event.target.checked })} />
          <span className="launch-step-index">{complete ? <Check className="size-4" /> : index + 1}</span>
          <span><strong>{step.title}</strong><small>{step.action}</small></span>
        </label>;
      })}</div>
      {mutation.error ? <Notice tone="error" title="Checklist update failed">{mutation.error.message}</Notice> : null}
    </section>
  );
}

function Playbook({ data, blueprint }: { data: LaunchpadData; blueprint: DomainBlueprint }) {
  const profile = data.profile;
  return (
    <LocalizedView><div className="launch-playbook">
      <section className="offer-brief">
        <div><span className="eyebrow">Start here · your first offer</span><h2>{blueprint.starterOffer}</h2><p>{blueprint.summary}</p></div>
        <dl><div><dt>Best for</dt><dd>{blueprint.idealFor}</dd></div><div><dt>First audience</dt><dd>{blueprint.primaryAudience}</dd></div><div><dt>Channels to start</dt><dd>{blueprint.channels.join(" · ")}</dd></div></dl>
      </section>
      {profile ? <SetupChecklist profile={profile} blueprint={blueprint} /> : null}
      <section className="campaign-sequence" aria-labelledby="campaign-sequence-title">
        <div className="launch-section-heading"><div><span className="eyebrow">Do this in order</span><h2 id="campaign-sequence-title">Your first demand sequence</h2></div><span>Measure outcomes, not posting volume</span></div>
        {blueprint.campaign.map((step, index) => <article className="campaign-step" key={step.title}><span className="campaign-step-number">{index + 1}</span><div><h3>{step.title}</h3><p>{step.action}</p><small><strong>Measure:</strong> {step.measure}</small></div></article>)}
      </section>
      <div className="launch-two-column">
        <section className="script-panel"><span className="eyebrow">Ask before you sell</span><h2>Five enquiry questions</h2><ol>{blueprint.enquiryQuestions.map((question) => <li key={question}>{question}</li>)}</ol></section>
        <section className="script-panel"><span className="eyebrow">Your editable starting script</span><h2>One-to-one handoff</h2><p className="script-copy">{blueprint.handoffTemplate}</p><small>Use the Handoffs tab to insert real details and prepare a user-driven WhatsApp link. Nothing is sent automatically.</small></section>
      </div>
      <div className="launch-two-column">
        <section className="followup-panel"><span className="eyebrow">Do not let enquiries go cold</span><h2>Follow-up rhythm</h2>{blueprint.followUp.map((step) => <div className="followup-row" key={step.when}><strong>{step.when}</strong><p>{step.action}</p></div>)}</section>
        <section className="sales-fields-panel"><span className="eyebrow">Keep every sale comparable</span><h2>Record these fields</h2><ul>{blueprint.saleFields.map((field) => <li key={field}><CheckCircle2 className="size-4" />{field}</li>)}</ul></section>
      </div>
      <section className="safeguard-panel"><ShieldCheck className="size-5" /><div><span className="eyebrow">Before you publish or promise</span><h2>Category safeguards</h2><ul>{blueprint.safeguards.map((item) => <li key={item}>{item}</li>)}</ul></div></section>
    </div></LocalizedView>
  );
}

function SalesWorkspace({ data, market }: { data: LaunchpadData; market: MarketBlueprint }) {
  const profile = data.profile!;
  const { workspaceId, canWrite, end } = useWorkspace();
  const { t } = useLocale();
  const utils = trpc.useUtils();
  const [saleReference, setSaleReference] = useState(() => `SALE-${Date.now()}`);
  const [saleDate, setSaleDate] = useState(end);
  const [amount, setAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<(typeof market.paymentMethods)[number]>(market.paymentMethods[0]!);
  const [paymentReference, setPaymentReference] = useState("");
  const [customerReference, setCustomerReference] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [description, setDescription] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [notice, setNotice] = useState("");
  const [drafts, setDrafts] = useState<OfflineSaleDraft[]>(() => workspaceId ? loadOfflineSaleDrafts(workspaceId, profile.id) : []);
  const [online, setOnline] = useState(() => navigator.onLine);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, [workspaceId, profile.id]);
  const receipts = trpc.launchpad.offlineReceipts.useQuery({ workspaceId: workspaceId ?? 0, profileId: profile.id }, { enabled: workspaceId !== null, retry: false });
  const syncOfflineSale = trpc.launchpad.syncOfflineSale.useMutation();
  const record = trpc.launchpad.recordSale.useMutation({
    onSuccess: async (result) => {
      await utils.launchpad.list.invalidate();
      setNotice(result.reused ? "The identical sale reference already existed. No duplicate was recorded." : "Sale recorded. Its settlement status is shown separately from gross sales.");
      setSaleReference(`SALE-${Date.now()}`);
      setAmount(""); setPaymentReference(""); setCustomerReference(""); setDescription("");
    },
  });
  const importSales = trpc.launchpad.importSales.useMutation({
    onSuccess: async (result) => {
      await utils.launchpad.list.invalidate();
      setNotice(`${result.rows} rows validated: ${result.inserted} added and ${result.reused} identical rows reused. Reconciliation completed.`);
      setFile(null);
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    record.mutate({ workspaceId, profileId: profile.id, saleReference, saleDate, amount, paymentMethod, paymentReference, customerReference, campaignId: campaignId ? Number(campaignId) : null, description });
  };
  const persistDrafts = (next: OfflineSaleDraft[]) => {
    if (!workspaceId) return;
    saveOfflineSaleDrafts(workspaceId, profile.id, next);
    setDrafts(next);
  };
  const currentDraft = (): OfflineSaleDraft => ({
    clientDraftId: crypto.randomUUID(), saleReference, saleDate, amount, paymentMethod,
    paymentReference, customerReference, campaignId: campaignId ? Number(campaignId) : null,
    description, createdAt: new Date().toISOString(), conflict: null,
  });
  const saveOffline = () => {
    if (!workspaceId || !formRef.current?.reportValidity()) return;
    try {
      persistDrafts([currentDraft(), ...drafts]);
      setSaleReference(`SALE-${Date.now()}`);
      setAmount(""); setPaymentReference(""); setCustomerReference(""); setDescription("");
      setNotice("Saved only in this browser outbox. It is not on the server and is not included in server sales totals until synchronization succeeds.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "The offline draft could not be saved"); }
  };
  const synchronizeDrafts = async () => {
    if (!workspaceId || !online) return;
    let synchronized = 0;
    let receiptRefreshNeeded = false;
    let conflictEncountered = false;
    const queue = drafts;
    let remaining = drafts;
    for (const draft of queue) {
      if (draft.conflict) continue;
      try {
        const result = await syncOfflineSale.mutateAsync({ workspaceId, profileId: profile.id, ...draft });
        receiptRefreshNeeded = true;
        if (result.outcome === "conflict") {
          conflictEncountered = true;
          remaining = remaining.map(row => row.clientDraftId === draft.clientDraftId ? { ...row, conflict: result.detail } : row);
          persistDrafts(remaining);
          setNotice("A synchronization conflict needs human review. The server ledger was not overwritten and the device draft was retained.");
          break;
        }
        synchronized += 1;
        remaining = remaining.filter(row => row.clientDraftId !== draft.clientDraftId);
        persistDrafts(remaining);
      } catch {
        setNotice("Synchronization did not complete. The unresolved drafts remain only in this browser outbox; no server persistence is claimed.");
        break;
      }
    }
    if (synchronized) await utils.launchpad.list.invalidate();
    if (receiptRefreshNeeded) await receipts.refetch();
    if (synchronized && !conflictEncountered) {
      setNotice(`${synchronized} offline draft${synchronized === 1 ? "" : "s"} synchronized with an immutable server receipt. Review the sales ledger and settlement status separately.`);
    }
  };
  const removeDraft = (clientDraftId: string) => persistDrafts(drafts.filter(row => row.clientDraftId !== clientDraftId));
  const retryConflict = (clientDraftId: string) => persistDrafts(drafts.map(row => row.clientDraftId === clientDraftId ? { ...row, clientDraftId: crypto.randomUUID(), conflict: null } : row));
  const submitFile = async (event: FormEvent) => {
    event.preventDefault();
    if (workspaceId && file) importSales.mutate({ workspaceId, profileId: profile.id, csv: await file.text() });
  };
  const template = csvTemplate(salesCsvHeaders, ["SALE-001", end, market.currency === "NGN" ? "25000.00" : "480.00", market.currency, market.paymentMethods.find((method) => method !== "cash") ?? "transfer", "PAYMENT-001", "CUSTOMER-001", data.campaigns[0]?.id.toString() ?? "", "Completed sale description"]);
  const error = record.error ?? importSales.error ?? syncOfflineSale.error;
  return (
    <LocalizedView><div className="ledger-workspace">
      <Notice title="One sale reference, one completed revenue event">Amounts are gross {market.currency}. Campaign linkage is an attribution label, not proof of incrementality. Cash needs no settlement; other methods remain pending until a deterministic match.</Notice>
      <div className="launch-tool-grid">
        <Panel><div className="launch-section-heading"><div><span className="eyebrow">No integration needed</span><h2>Record a completed sale</h2></div><ReceiptText className="size-5" /></div>
          <form ref={formRef} className="form-stack" onSubmit={submit}>
            <div className="form-two"><Field label="Sale reference"><input required maxLength={120} value={saleReference} onChange={(event) => setSaleReference(event.target.value)} /></Field><Field label="Sale date"><input required type="date" max={end} value={saleDate} onChange={(event) => setSaleDate(event.target.value)} /></Field></div>
            <div className="form-two"><Field label={t("Gross amount ({{currency}})", { currency: market.currency })} hint="Plain amount, without currency symbols."><input required inputMode="decimal" pattern="\d+(\.\d{1,2})?" placeholder={market.currency === "NGN" ? "25000.00" : "480.00"} value={amount} onChange={(event) => setAmount(event.target.value)} /></Field><Field label="Payment method"><select value={paymentMethod} onChange={(event) => { const value = event.target.value as typeof paymentMethod; setPaymentMethod(value); if (value === "cash") setPaymentReference(""); }}>{market.paymentMethods.map((method) => <option key={method} value={method}>{titleCase(method.replace("_", " "))}</option>)}</select></Field></div>
            {paymentMethod !== "cash" ? <Field label="Payment reference" hint="Use the exact provider, transfer or POS reference so settlement matching can work."><input maxLength={160} value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} placeholder="Optional until a reference is issued" /></Field> : null}
            <div className="form-two"><Field label="Customer or booking reference" hint="Use an internal reference; do not enter sensitive identity data."><input maxLength={120} value={customerReference} onChange={(event) => setCustomerReference(event.target.value)} /></Field><Field label="Originating campaign" hint="Leave blank when the source is unknown."><select value={campaignId} onChange={(event) => setCampaignId(event.target.value)}><option value="">Not assigned</option>{data.campaigns.map((campaign) => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}</select></Field></div>
            <Field label="Sale description"><textarea rows={3} maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Service/product, completion status, approved extras or refund notes…" /></Field>
            <div className="form-actions"><ActionButton type="submit" loading={record.isPending} disabled={!canWrite || !amount}>{t("Record {{currency}} sale", { currency: market.currency })}</ActionButton><ActionButton type="button" variant="secondary" disabled={!canWrite || !amount} onClick={saveOffline}><CloudOff className="size-4" />Save offline draft</ActionButton></div>
          </form>
        </Panel>
        <Panel><div className="launch-section-heading"><div><span className="eyebrow">Bulk entry</span><h2>Import your sales CSV</h2></div><FileUp className="size-5" /></div>
          <form className="form-stack" onSubmit={submitFile}><Field label="Sales CSV" hint="Maximum 5 MB and 5,000 rows. The whole file is rejected if any row is invalid."><input required type="file" accept=".csv,text/csv" onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></Field>{file ? <p className="selection-copy">{file.name} · {(file.size / 1024).toFixed(1)} KB</p> : null}<ActionButton type="submit" loading={importSales.isPending} disabled={!canWrite || !file}>Import sales</ActionButton></form>
          <button className="text-action" type="button" onClick={() => downloadCsv(`${market.code.toLowerCase()}-sales-template.csv`, template)}><Download className="size-4" />{t("Download {{currency}} sales template", { currency: market.currency })}</button>
          <details className="csv-columns"><summary>Show required and optional columns</summary><pre>{salesCsvHeaders.join(",")}</pre><p>Required: sale_reference, sale_date, amount and payment_method. Currency defaults to {market.currency}; if supplied, it must match. Cash rows cannot include payment_reference.</p></details>
        </Panel>
      </div>
      <Panel className="offline-outbox"><div className="launch-section-heading"><div><span className="eyebrow">Device-local · explicit synchronization</span><h2>Offline sales outbox</h2></div>{online ? <Wifi className="size-5" /> : <CloudOff className="size-5" />}</div>
        <Notice title={online ? "Online; drafts still require your action" : "Offline; server synchronization unavailable"}>Drafts stay in this browser on this device. They are not server-persisted, backed up, included in server reports, or proof of a completed sale. Avoid sensitive identity data on shared devices. Sync attempts are single, idempotent requests; financial conflicts are never overwritten.</Notice>
        <div className="offline-outbox-actions"><ActionButton variant="secondary" loading={syncOfflineSale.isPending} disabled={!canWrite || !online || !drafts.some(row => !row.conflict)} onClick={synchronizeDrafts}>Sync unresolved drafts</ActionButton><span>{drafts.length} device-local draft{drafts.length === 1 ? "" : "s"} · {receipts.data?.length ?? 0} recent server receipts</span></div>
        {drafts.length ? <div className="offline-draft-list">{drafts.map(draft => <article key={draft.clientDraftId} className={draft.conflict ? "offline-draft-conflict" : ""}><div><strong>{draft.saleReference}</strong><small>{draft.saleDate} · {marketMoney(Number(draft.amount) * 100, market.currency)} · {draft.conflict ? "Conflict—review required" : "Unsynced device draft"}</small>{draft.conflict ? <p>{draft.conflict}</p> : null}</div><div className="offline-draft-actions">{draft.conflict ? <button className="button button-secondary" type="button" onClick={() => retryConflict(draft.clientDraftId)}>Retry as new draft</button> : null}<button className="icon-button" type="button" aria-label={`Delete unsynced draft ${draft.saleReference}`} title="Delete only this device draft" onClick={() => removeDraft(draft.clientDraftId)}><Trash2 className="size-4" /></button></div></article>)}</div> : <EmptyState title="No device-local drafts" description="Use Save offline draft when connectivity is unreliable. Saving the form online records directly to the server ledger instead." />}
        {receipts.data?.length ? <details className="offline-receipts"><summary>Recent immutable synchronization receipts</summary>{receipts.data.slice(0, 10).map(receipt => <div key={receipt.id}><StatusBadge value={receipt.outcome} /><span>{receipt.detail}</span><code>{receipt.clientDraftId}</code></div>)}</details> : null}
      </Panel>
      {error ? <Notice tone="error" title="Sale operation failed">{error.message}</Notice> : null}
      {notice ? <Notice tone="success" title="Sales updated">{notice}</Notice> : null}
      <section className="market-ledger"><div className="launch-section-heading"><div><span className="eyebrow">Most recent first · {data.liteMode ? "lite five-row view" : "latest 25 rows"}</span><h2>Sales and settlement status</h2></div><span>{data.summary.saleCount} sales in selected period</span></div>
        {data.sales.length ? <div className="market-ledger-list">{data.sales.map((sale) => <article key={sale.id}><div><strong>{sale.saleReference}</strong><small>{sale.saleDate} · {titleCase(sale.paymentMethod.replace("_", " "))} · {sale.source === "seed" ? "synthetic sample" : sale.source}</small><p>{sale.description || "No description supplied"}</p></div><div><strong>{marketMoney(sale.amountMinor, sale.currency)}</strong><StatusBadge value={sale.settlementStatus} /><small>{sale.campaignId ? `Campaign #${sale.campaignId}` : "No campaign assigned"}</small></div></article>)}</div> : <EmptyState title="No sales in this period" description="Record a completed sale or import the template. Quotes, enquiries and promises are not inserted as sales." />}
      </section>
    </div></LocalizedView>
  );
}

function SettlementsWorkspace({ data, market }: { data: LaunchpadData; market: MarketBlueprint }) {
  const profile = data.profile!;
  const { workspaceId, canWrite, end } = useWorkspace();
  const { t } = useLocale();
  const utils = trpc.useUtils();
  const [file, setFile] = useState<File | null>(null);
  const [notice, setNotice] = useState("");
  const importSettlements = trpc.launchpad.importSettlements.useMutation({ onSuccess: async (result) => { await utils.launchpad.list.invalidate(); setNotice(`${result.rows} rows validated: ${result.inserted} added and ${result.reused} reused. ${result.reconciliation.matched} matched, ${result.reconciliation.mismatched} mismatched and ${result.reconciliation.unmatched} unmatched settlements across the full playbook.`); setFile(null); } });
  const reconcile = trpc.launchpad.reconcile.useMutation({ onSuccess: async (result) => { await utils.launchpad.list.invalidate(); setNotice(`Reconciliation complete: ${result.matched} matched, ${result.mismatched} mismatched, ${result.pending} pending sales and ${result.unmatched} unmatched settlements.`); } });
  const submit = async (event: FormEvent) => { event.preventDefault(); if (workspaceId && file) importSettlements.mutate({ workspaceId, profileId: profile.id, csv: await file.text() }); };
  const template = csvTemplate(settlementCsvHeaders, ["SETTLEMENT-001", end, market.currency === "NGN" ? "24625.00" : "466.08", market.currency === "NGN" ? "375.00" : "13.92", market.currency, market.currency === "NGN" ? "Paystack export" : "Stripe export", "PAYMENT-001"]);
  const error = importSettlements.error ?? reconcile.error;
  return (
    <LocalizedView><div className="ledger-workspace">
      <Notice title="Matching the payments you import">A payment matches a sale when the payment reference is the same and the <strong>amount received plus the provider's fee equals the sale amount</strong>. Unmatched payments are never counted as cash received. {market.paymentNote}</Notice>
      <div className="launch-tool-grid">
        <Panel><div className="launch-section-heading"><div><span className="eyebrow">Provider or POS export</span><h2>Import net settlements</h2></div><FileUp className="size-5" /></div><form className="form-stack" onSubmit={submit}><Field label="Settlement CSV" hint="Amount is net cash; fee is the provider charge in the same currency."><input required type="file" accept=".csv,text/csv" onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></Field>{file ? <p className="selection-copy">{file.name} · {(file.size / 1024).toFixed(1)} KB</p> : null}<ActionButton type="submit" loading={importSettlements.isPending} disabled={!canWrite || !file}>Import and match payments</ActionButton></form><button className="text-action" type="button" onClick={() => downloadCsv(`${market.code.toLowerCase()}-settlements-template.csv`, template)}><Download className="size-4" />{t("Download {{currency}} settlement template", { currency: market.currency })}</button></Panel>
        <Panel className="reconcile-panel"><div className="launch-section-heading"><div><span className="eyebrow">Code owns the arithmetic</span><h2>Review every reference again</h2></div><RefreshCw className="size-5" /></div><p>Run this after correcting an external ledger export or when you want to recheck all rows. It does not contact Paystack, Flutterwave, Stripe, a bank, POS, MB Way or Multibanco.</p><ActionButton variant="secondary" loading={reconcile.isPending} disabled={!canWrite} onClick={() => workspaceId && reconcile.mutate({ workspaceId, profileId: profile.id })}>Re-check all payments</ActionButton><dl><div><dt>Matched net</dt><dd>{marketMoney(data.summary.matchedSettlementMinor, market.currency)}</dd></div><div><dt>Imported fees</dt><dd>{marketMoney(data.summary.providerFeesMinor, market.currency)}</dd></div><div><dt>Exception rows</dt><dd>{data.summary.exceptionCount}</dd></div></dl></Panel>
      </div>
      {error ? <Notice tone="error" title="Reconciliation failed">{error.message}</Notice> : null}{notice ? <Notice tone="success" title="Payments updated">{notice}</Notice> : null}
      <section className="market-ledger"><div className="launch-section-heading"><div><span className="eyebrow">Review exceptions before trusting cash</span><h2>Settlement evidence</h2></div><span>{data.liteMode ? "Latest 5" : "Latest 25"}</span></div>{data.settlements.length ? <div className="market-ledger-list">{data.settlements.map((settlement) => <article key={settlement.id}><div><strong>{settlement.settlementReference}</strong><small>{settlement.settlementDate} · {settlement.provider} · {settlement.source === "seed" ? "synthetic sample" : "CSV"}</small><p>{settlement.matchReason ?? "Awaiting reconciliation"}</p><code>{settlement.paymentReference}</code></div><div><strong>{marketMoney(settlement.amountMinor, settlement.currency)}</strong><small>Fee {marketMoney(settlement.feeMinor, settlement.currency)}</small><StatusBadge value={settlement.status} /></div></article>)}</div> : <EmptyState title="No settlements in this period" description="Import a provider or POS CSV. This platform does not fabricate live settlement records." />}</section>
    </div></LocalizedView>
  );
}

function HandoffMessageEditor({ profile, blueprint }: { profile: NonNullable<LaunchpadData["profile"]>; blueprint: DomainBlueprint }) {
  const { workspaceId, canWrite } = useWorkspace();
  const utils = trpc.useUtils();
  const current = profile.handoffTemplate ?? blueprint.handoffTemplate;
  const [text, setText] = useState(current);
  const [notice, setNotice] = useState("");
  useEffect(() => { setText(current); }, [current]);
  const save = trpc.launchpad.setHandoffTemplate.useMutation({
    onSuccess: async (result) => {
      await utils.launchpad.list.invalidate();
      setNotice(result.handoffTemplate === null ? "Back to the standard message for this category." : "Your message is saved. New WhatsApp messages use it.");
    },
  });
  const unknown = unknownHandoffPlaceholders(text);
  const changed = text.trim() !== current.trim();
  return (
    <Panel><div className="launch-section-heading"><div><span className="eyebrow">{profile.handoffTemplate ? "Your own words" : `Standard message for ${blueprint.label.toLowerCase()}`}</span><h2>Your WhatsApp message</h2></div><MessageCircle className="size-5" /></div>
      <form className="form-stack" onSubmit={(event) => { event.preventDefault(); if (workspaceId) save.mutate({ workspaceId, profileId: profile.id, template: text.trim() }); }}>
        <Field label="Message" hint={`Write it the way you speak to your customers. These words are filled in for you: ${handoffPlaceholders.map((key) => `{{${key}}}`).join(", ")}.`}>
          <textarea required minLength={20} maxLength={1000} rows={5} value={text} onChange={(event) => { setText(event.target.value); setNotice(""); }} />
        </Field>
        {unknown.length ? <Notice tone="warning" title="Some words can't be filled in">{unknown.map((key) => `{{${key}}}`).join(", ")} isn't one of the words the app fills in. Use only {handoffPlaceholders.map((key) => `{{${key}}}`).join(", ")}.</Notice> : null}
        <div className="modal-actions">
          {profile.handoffTemplate ? <ActionButton type="button" variant="ghost" loading={save.isPending && save.variables?.template === null} disabled={!canWrite} onClick={() => workspaceId && save.mutate({ workspaceId, profileId: profile.id, template: null })}>Use the standard message</ActionButton> : null}
          <ActionButton type="submit" loading={save.isPending && save.variables?.template !== null} disabled={!canWrite || !changed || unknown.length > 0 || text.trim().length < 20}>Save message</ActionButton>
        </div>
      </form>
      {save.error ? <Notice tone="error" title="The message wasn't saved">{save.error.message}</Notice> : null}
      {notice ? <Notice tone="success" title="Saved">{notice}</Notice> : null}
    </Panel>
  );
}

function HandoffsWorkspace({ data, blueprint }: { data: LaunchpadData; blueprint: DomainBlueprint }) {
  const profile = data.profile!;
  const { workspaceId, canWrite } = useWorkspace();
  const utils = trpc.useUtils();
  const [customerName, setCustomerName] = useState("");
  const [phone, setPhone] = useState("");
  const [enquiryContext, setEnquiryContext] = useState("");
  const [permission, setPermission] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [notice, setNotice] = useState("");
  const prepare = trpc.launchpad.prepareHandoff.useMutation({
    onSuccess: async (result) => {
      await utils.launchpad.list.invalidate();
      setNotice(result.reused ? "The existing prepared handoff was reused. No external request was made." : "Handoff prepared locally. Review it, then deliberately open WhatsApp. No message was sent by this platform.");
      if (!result.reused) setIdempotencyKey(crypto.randomUUID());
    },
  });
  const markClicked = trpc.launchpad.markLinkClicked.useMutation({ onSuccess: async () => { await utils.launchpad.list.invalidate(); } });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (workspaceId && permission) prepare.mutate({ workspaceId, profileId: profile.id, customerName, phone, enquiryContext, contactPermissionConfirmed: true, idempotencyKey });
  };
  const prepared = prepare.data?.handoff;
  return (
    <LocalizedView><div className="ledger-workspace">
      <Notice title="This opens WhatsApp; it does not send for you">We write the message and make a WhatsApp link. You check it and send it yourself. We can't see whether it was delivered or read, or whether it led to a sale.</Notice>
      <div className="launch-tool-grid handoff-grid">
        <Panel><div className="launch-section-heading"><div><span className="eyebrow">Human-reviewed, one-to-one contact</span><h2>Prepare the customer handoff</h2></div><MessageCircle className="size-5" /></div>
          <form className="form-stack" onSubmit={submit}>
            <div className="form-two"><Field label="Customer name"><input required minLength={2} maxLength={120} value={customerName} onChange={(event) => setCustomerName(event.target.value)} /></Field><Field label="International WhatsApp number" hint={profile.countryCode === "NG" ? "Example: +2348012345678" : "Example: +351912345678"}><input required type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder={profile.countryCode === "NG" ? "+2348012345678" : "+351912345678"} /></Field></div>
            <Field label="What does the customer need?" hint={blueprint.enquiryQuestions[0]}><textarea required minLength={2} maxLength={1000} rows={4} value={enquiryContext} onChange={(event) => setEnquiryContext(event.target.value)} placeholder="Summarize only the service details needed for this conversation…" /></Field>
            <label className="permission-check"><input required type="checkbox" checked={permission} onChange={(event) => setPermission(event.target.checked)} /><span>The customer expects this one-to-one service conversation. I will honor any objection or opt-out.</span></label>
            <ActionButton type="submit" loading={prepare.isPending} disabled={!canWrite || !permission}>Prepare WhatsApp handoff<ArrowRight className="size-4" /></ActionButton>
          </form>
          {prepare.error ? <Notice tone="error" title="Handoff could not be prepared">{prepare.error.message}</Notice> : null}{markClicked.error ? <Notice tone="error" title="Link click could not be recorded">{markClicked.error.message}</Notice> : null}{notice ? <Notice tone="success" title="WhatsApp links updated">{notice}</Notice> : null}
        </Panel>
        <Panel className="handoff-preview"><div className="launch-section-heading"><div><span className="eyebrow">Review before opening</span><h2>Message preview</h2></div><StatusBadge value={prepared?.status ?? "not prepared"} /></div>
          {prepared ? <><p>{prepared.message}</p><a className="button button-primary whatsapp-link" href={prepared.handoffUrl} target="_blank" rel="noreferrer" onClick={() => workspaceId && markClicked.mutate({ workspaceId, profileId: profile.id, handoffId: prepared.id })}>Open WhatsApp handoff<ArrowRight className="size-4" /></a><small>Clicking records only that this link was clicked. It does not update sent, delivered, read or booking status.</small></> : <><p>{profile.handoffTemplate ?? blueprint.handoffTemplate}</p><small>Complete the form to replace placeholders with the active business and customer enquiry.</small></>}
        </Panel>
      </div>
      <HandoffMessageEditor profile={profile} blueprint={blueprint} />
      <section className="market-ledger"><div className="launch-section-heading"><div><span className="eyebrow">Preparation evidence, not delivery evidence</span><h2>Recent handoffs</h2></div><span>{data.summary.handoffLinksClicked} all-time link clicks</span></div>{data.handoffs.length ? <div className="market-ledger-list">{data.handoffs.map((handoff) => <article key={handoff.id}><div><strong>{handoff.customerName}</strong><small>{handoff.phoneE164} · {handoff.status === "link_clicked" ? "link clicked" : "prepared"} · no external call</small><p>{handoff.enquiryContext}</p></div><div><a className="text-action" href={handoff.handoffUrl || whatsappHandoffUrl(handoff.phoneE164, handoff.message)} target="_blank" rel="noreferrer" onClick={() => workspaceId && markClicked.mutate({ workspaceId, profileId: profile.id, handoffId: handoff.id })}>Open link<ArrowRight className="size-4" /></a><StatusBadge value={handoff.status} /></div></article>)}</div> : <EmptyState title="No handoffs prepared" description="Create a user-reviewed link when a customer expects a direct service conversation." />}</section>
    </div></LocalizedView>
  );
}

function ResultsWorkspace({ data, market, blueprint }: { data: LaunchpadData; market: MarketBlueprint; blueprint: DomainBlueprint }) {
  const { start, end } = useWorkspace();
  const nextAction = data.summary.checklistCompleted < data.summary.checklistTotal
    ? `Complete the next setup step: ${blueprint.setup.find((step) => data.profile?.checklist[step.id] !== true)?.title ?? "review your checklist"}.`
    : data.summary.saleCount === 0
      ? "Record your first completed sale so the guide becomes a measurement workflow rather than a publishing checklist."
      : data.summary.exceptionCount > 0
        ? "Resolve settlement exceptions before using matched cash as an operating figure."
        : "Review which activities have campaign-linked completed sales, then repeat only what the business can fulfil profitably.";
  return (
    <LocalizedView><div className="results-workspace">
      <section className="next-action-panel"><div><span className="eyebrow">Your next useful action · {start} to {end}</span><h2>{nextAction}</h2><p>Results are limited to this activated {market.name} / {blueprint.label} ledger and its {market.currency} records. The general executive analytics remain unchanged.</p></div><Gauge className="size-8" /></section>
      <div className="result-definition-grid"><section><span className="eyebrow">Commercial snapshot</span><h2>What is measured</h2><dl><div><dt>Gross recorded sales</dt><dd>{marketMoney(data.summary.recordedSalesMinor, market.currency)}</dd></div><div><dt>Campaign-linked completed sales</dt><dd>{marketMoney(data.summary.campaignSalesMinor, market.currency)}</dd></div><div><dt>Matched net settlements</dt><dd>{marketMoney(data.summary.matchedSettlementMinor, market.currency)}</dd></div><div><dt>Imported provider fees</dt><dd>{marketMoney(data.summary.providerFeesMinor, market.currency)}</dd></div><div><dt>Pending non-cash sales</dt><dd>{marketMoney(data.summary.pendingSalesMinor, market.currency)}</dd></div><div><dt>Mismatched sales</dt><dd>{marketMoney(data.summary.mismatchSalesMinor, market.currency)}</dd></div></dl></section><section><span className="eyebrow">Operating adoption</span><h2>What is not a revenue claim</h2><dl><div><dt>Checklist completion</dt><dd>{data.summary.checklistCompleted}/{data.summary.checklistTotal}</dd></div><div><dt>Prepared handoffs</dt><dd>{data.summary.handoffsPrepared}</dd></div><div><dt>Link clicks</dt><dd>{data.summary.handoffLinksClicked}</dd></div><div><dt>Return ratio</dt><dd>Not calculated across unlike currencies or cost bases</dd></div></dl><p>Sales and settlements use the selected reporting period. Checklist progress and handoff counts are all-time. Prepared links and link clicks show workflow usage only; they are not leads, delivered messages or customers.</p></section></div>
      <section className="measurement-definitions"><span className="eyebrow">Shared definitions for every category</span><h2>Know exactly what each number means</h2>{launchpadMeasureDefinitions.map((measure) => <div key={measure.label}><strong>{measure.label}</strong><p>{measure.definition}</p></div>)}</section>
      <Notice title="A defensible business claim">The platform can help a business organize offers, prepare customer handoffs, record completed sales and reconcile imported settlements. It cannot guarantee customers, revenue growth or profit. Establish a baseline and compare equivalent periods before making uplift claims.</Notice>
    </div></LocalizedView>
  );
}

export default function Launchpad() {
  const { workspaceId, workspace, canWrite, start, end } = useWorkspace();
  const { t } = useLocale();
  const [countryCode, setCountryCode] = useState("NG");
  const [domainId, setDomainId] = useState("plumbing");
  const [tab, setTab] = useState<Tab>("playbook");
  const market = getMarketBlueprint(countryCode)!;
  const blueprint = getDomainBlueprint(countryCode, domainId)!;
  const query = trpc.launchpad.list.useQuery({ workspaceId: workspaceId ?? 0, countryCode, domainId, start, end }, { enabled: workspaceId !== null, staleTime: 60_000, refetchOnWindowFocus: false, retry: false });
  const liteMutation = trpc.launchpad.setLiteMode.useMutation({ onSuccess: async () => { await query.refetch(); } });
  // Open on the guide this workspace activated (most recent first), not on the first category of the list.
  // Only once per workspace, so a person who then picks another category is not pulled back.
  const [openedFor, setOpenedFor] = useState<number | null>(null);
  const activatedProfiles = query.data?.profiles;
  // Adjust selection before rendering children when a different workspace finishes loading.
  if (activatedProfiles && workspaceId !== null && openedFor !== workspaceId) {
    setOpenedFor(workspaceId);
    const active = activatedProfiles.filter((item) => item.status === "active" && getDomainBlueprint(item.countryCode, item.domainId));
    const selected = active.find((item) => item.countryCode === countryCode && item.domainId === domainId)
      ?? active.sort((a, b) => new Date(b.activatedAt ?? 0).getTime() - new Date(a.activatedAt ?? 0).getTime())[0];
    if (selected) {
      setCountryCode(selected.countryCode);
      setDomainId(selected.domainId);
    }
  }
  if (query.isLoading) return <LoadingState label="Loading your guided market workspace…" />;
  if (query.error) return <ErrorState error={query.error} />;
  if (!query.data) return null;
  const data = query.data;
  const profile = data.profile;
  const setMarket = (code: string) => {
    const nextMarket = getMarketBlueprint(code)!;
    const activated = data.profiles.find((item) => item.countryCode === code);
    setCountryCode(code);
    setDomainId(activated?.domainId ?? nextMarket.domains[0]!.id);
    setTab("playbook");
  };
  const setDomain = (id: string) => { setDomainId(id); setTab("playbook"); };
  const printPlaybook = () => { setTab("playbook"); window.setTimeout(() => window.print(), 50); };
  return (
    <LocalizedView><div className={data.liteMode ? "page-stack launchpad-page launchpad-lite" : "page-stack launchpad-page"}>
      <PageTitle eyebrow="Guided market launch · 20 category blueprints" title="From first offer to recorded revenue." description="Choose a country and business category. Follow plain-language steps, prepare customer conversations, record completed sales and reconcile imported payments without needing marketing experience." actions={<div className="launch-title-actions"><button className="button button-secondary" onClick={printPlaybook}><Printer className="size-4" />Print guide</button>{profile ? <button className={data.liteMode ? "button button-primary" : "button button-secondary"} onClick={() => workspaceId && liteMutation.mutate({ workspaceId, profileId: profile.id, enabled: !data.liteMode })} disabled={!canWrite || liteMutation.isPending}><SignalLow className="size-4" />{data.liteMode ? "Lite mode on" : "Use lite mode"}</button> : null}</div>} />
      <Notice title="Curated launch categories, not a market-size ranking">Ten practical categories per country are ready. None comes with a promise of demand or extra revenue. We add markets and categories; setup, imports, records and reports work the same everywhere.</Notice>
      <div className="market-country-tabs" role="tablist" aria-label="Launch market">{marketCatalog.map((item) => <button key={item.code} role="tab" aria-selected={countryCode === item.code} className={countryCode === item.code ? "active" : ""} onClick={() => setMarket(item.code)}><Globe2 className="size-4" /><span>{item.name}</span><small>{item.currency} · {item.domains.length} guides</small></button>)}</div>
      <p className="market-intro">{market.intro}</p>
      <div className="launchpad-layout">
        <aside className="domain-navigation" aria-label={`${market.name} business categories`}><div className="domain-navigation-heading"><span className="eyebrow">Choose your business</span><strong>{market.domains.length} ready-to-use guides</strong></div>{market.domains.map((item) => { const activated = data.profiles.some((profileRow) => profileRow.countryCode === market.code && profileRow.domainId === item.id); return <button key={item.id} className={domainId === item.id ? "selected" : ""} onClick={() => setDomain(item.id)}><span><strong>{item.label}</strong><small>{activated ? "Activated in this workspace" : "Ready to activate"}</small></span>{activated ? <CheckCircle2 className="size-4" /> : <ChevronRight className="size-4" />}</button>; })}</aside>
        <div className="launchpad-main">
          <div className="selected-domain-heading"><div><span className="eyebrow">{market.name} · {market.currency} · {market.timeZone}</span><h2>{blueprint.label}</h2><p>{blueprint.summary}</p></div>{profile ? <StatusBadge value={profile.status} /> : <StatusBadge value="not activated" />}</div>
          {!profile ? <ActivationForm key={`${countryCode}-${domainId}-${workspace?.id}`} market={market} blueprint={blueprint} /> : <>
            <section className="activated-business"><div><span className="eyebrow">Active business workspace</span><h2>{profile.businessName}</h2><p>{profile.location} · {profile.currency} ledger · {start} to {end}</p></div><button className="icon-button" onClick={() => query.refetch()} aria-label="Refresh launchpad results" title="Refresh results"><RefreshCw className="size-4" /></button></section>
            <div className="metric-grid launchpad-metrics"><div className="metric metric-emphasis"><span>{t("Recorded {{currency}} sales", { currency: profile.currency })}</span><strong>{marketMoney(data.summary.recordedSalesMinor, profile.currency)}</strong><small>{data.summary.saleCount} completed records</small></div><div className="metric"><span>Campaign-linked sales</span><strong>{marketMoney(data.summary.campaignSalesMinor, profile.currency)}</strong><small>Attribution, not incrementality</small></div><div className="metric"><span>Matched settlements</span><strong>{marketMoney(data.summary.matchedSettlementMinor, profile.currency)}</strong><small>Net imported cash only</small></div><div className="metric"><span>Pending / mismatch</span><strong>{marketMoney(data.summary.pendingSalesMinor + data.summary.mismatchSalesMinor, profile.currency)}</strong><small>{data.summary.exceptionCount} exception rows</small></div>{!data.liteMode ? <><div className="metric"><span>Checklist</span><strong>{data.summary.checklistCompleted}/{data.summary.checklistTotal}</strong><small>Setup steps complete</small></div><div className="metric"><span>Handoffs prepared</span><strong>{data.summary.handoffsPrepared}</strong><small>Not delivered messages</small></div></> : null}</div>
          </>}
          <div className="launch-stage-tabs" role="tablist" aria-label="Launch workflow">{tabs.map(({ id, label, icon: Icon }) => <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "active" : ""} onClick={() => setTab(id)}><Icon className="size-4" /><span>{label}</span></button>)}</div>
          {tab === "playbook" ? <Playbook data={data} blueprint={blueprint} /> : null}
          {profile && tab === "growth" ? <GrowthWorkspace data={data} market={market} blueprint={blueprint} /> : null}
          {profile && tab === "sales" ? <SalesWorkspace key={`sales-${profile.id}`} data={data} market={market} /> : null}
          {profile && tab === "settlements" ? <SettlementsWorkspace key={`settlements-${profile.id}`} data={data} market={market} /> : null}
          {profile && tab === "handoffs" ? <HandoffsWorkspace key={`handoffs-${profile.id}`} data={data} blueprint={blueprint} /> : null}
          {profile && tab === "results" ? <ResultsWorkspace data={data} market={market} blueprint={blueprint} /> : null}
          {!profile && tab !== "playbook" ? <EmptyState title="Activate this playbook first" description="Activation sets up a separate sales record for this currency and saves your checklist progress in this workspace." /> : null}
        </div>
      </div>
      <footer className="launchpad-boundary"><HandCoins className="size-5" /><p><strong>Measurement boundary:</strong> {market.paymentNote} {market.privacyNote}</p></footer>
      {liteMutation.error ? <Notice tone="error" title="Lite mode update failed">{liteMutation.error.message}</Notice> : null}
    </div></LocalizedView>
  );
}
