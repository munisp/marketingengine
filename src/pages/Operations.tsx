import { useState, type FormEvent } from "react";
import { KeyRound, Play, RefreshCw, ShieldCheck, TestTube2 } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Notice, PageTitle, Panel, StatusBadge } from "@/components/product/ui";
import { dateLabel } from "@/lib/format";
import { ReportingOperations } from "@/components/product/reporting-operations";

type DirectProvider = "stripe" | "resend" | "whatsapp" | "shopify" | "hubspot" | "klaviyo" | "meta_page" | "postiz";
type JobKind = "performance_snapshot" | "warehouse_sync" | "creative_review";

export default function Operations() {
  const { workspaceId, canWrite, isAdmin, readOnlyDemo } = useWorkspace();
  const utils = trpc.useUtils();
  const [params] = useSearchParams();
  const [message, setMessage] = useState("");
  const [provider, setProvider] = useState<DirectProvider>("stripe");
  const [accountName, setAccountName] = useState("Business Stripe account");
  const [externalAccountId, setExternalAccountId] = useState("");
  const [credential, setCredential] = useState("");
  const [credentialKind, setCredentialKind] = useState<"api_key" | "access_token">("api_key");
  const [shop, setShop] = useState("");
  const [postizBaseUrl, setPostizBaseUrl] = useState("https://api.postiz.com/public/v1");
  const [fromEmail, setFromEmail] = useState("");
  const [inboundEmail, setInboundEmail] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [verifyToken, setVerifyToken] = useState("");
  const [jobName, setJobName] = useState("Daily performance evidence");
  const [jobKind, setJobKind] = useState<JobKind>("performance_snapshot");
  const [frequency, setFrequency] = useState<"hourly" | "daily" | "weekly">("daily");
  const [jobConnectionId, setJobConnectionId] = useState("");
  const overview = trpc.connectivity.overview.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null, retry: false });
  const refresh = async () => { await utils.connectivity.overview.invalidate(); };
  const mutationOptions = {
    onSuccess: async (result: { message?: string | null }) => { setMessage(result.message ?? "Operation recorded."); await refresh(); },
    onError: (error: { message: string }) => setMessage(error.message),
  };
  const saveCredential = trpc.connectivity.saveDirectCredential.useMutation({
    onSuccess: async (result) => { setCredential(""); setWebhookSecret(""); setAppSecret(""); setVerifyToken(""); setMessage(result.message); await refresh(); },
    onError: mutationOptions.onError,
  });
  const startOAuth = trpc.connectivity.startOAuth.useMutation({ onSuccess: (result) => { window.location.assign(result.url); }, onError: mutationOptions.onError });
  const testConnection = trpc.connectivity.testConnection.useMutation({ onSuccess: async () => { setMessage("The provider responded to the tenant-owned credential. The connection is now marked connected."); await refresh(); }, onError: mutationOptions.onError });
  const refreshToken = trpc.connectivity.refresh.useMutation({ onSuccess: async () => { setMessage("The provider returned a refreshed access token. It was encrypted before persistence."); await refresh(); }, onError: mutationOptions.onError });
  const revoke = trpc.connectivity.revoke.useMutation(mutationOptions);
  const sync = trpc.connectivity.syncNow.useMutation(mutationOptions);
  const resolve = trpc.connectivity.resolveDeadLetter.useMutation(mutationOptions);
  const readNotification = trpc.connectivity.readNotification.useMutation({ onSuccess: refresh, onError: mutationOptions.onError });
  const createJob = trpc.connectivity.createJob.useMutation({ onSuccess: async () => { setMessage("Executable schedule saved. Run it now or let the authenticated Temporal dispatcher claim it when due."); await refresh(); }, onError: mutationOptions.onError });
  const runJob = trpc.connectivity.runJob.useMutation({ onSuccess: async (result) => { setMessage(result?.message ?? `Run ${result?.status ?? "recorded"}.`); await refresh(); }, onError: mutationOptions.onError });

  const submitCredential = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    saveCredential.mutate({
      workspaceId, provider, accountName, externalAccountId: externalAccountId || undefined, credential, credentialKind, shop: shop || undefined,
      postizBaseUrl: provider === "postiz" ? postizBaseUrl : undefined,
      fromEmail: provider === "resend" ? fromEmail : undefined,
      inboundEmail: provider === "resend" && inboundEmail ? inboundEmail : undefined,
      webhookSecret: provider === "resend" && webhookSecret ? webhookSecret : undefined,
      appSecret: provider === "whatsapp" && appSecret ? appSecret : undefined,
      verifyToken: provider === "whatsapp" && verifyToken ? verifyToken : undefined,
    });
  };
  const submitJob = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    createJob.mutate({ workspaceId, name: jobName, kind: jobKind, frequency, connectionId: jobKind === "warehouse_sync" ? Number(jobConnectionId) : undefined });
  };
  const busy = saveCredential.isPending || startOAuth.isPending || testConnection.isPending || refreshToken.isPending || revoke.isPending || sync.isPending || createJob.isPending || runJob.isPending;

  return (
    <div className="page-stack">
      <PageTitle eyebrow="Operating foundation" title="Connectivity & automation" description="Tenant-owned credentials, bounded source synchronization, executable schedules, quarantine, and operational evidence. A saved secret or queued run is never presented as provider acceptance." />
      {readOnlyDemo ? <Notice title="Read-only evidence view">The public demo exposes operational status but cannot store credentials, call providers, or execute workspace mutations.</Notice> : null}
      {params.get("oauth") ? <Notice tone={params.get("oauth") === "authorized" ? "success" : "warning"} title="OAuth handoff">{params.get("oauth") === "authorized" ? "Authorization tokens were encrypted and saved. Run the connection test before using the connection." : "The authorization was not completed. Start a new handoff; old state values are single-use and expire after ten minutes."}</Notice> : null}
      {message ? <Notice title="Operation result">{message}</Notice> : null}
      {overview.isLoading ? <LoadingState label="Loading connection and run evidence…" /> : null}
      {overview.error ? <ErrorState error={overview.error} /> : null}
      {overview.data ? (
        <>
          <div className="seo-metric-strip">
            <div><span>Connections</span><strong>{overview.data.connections.length}</strong></div>
            <div><span>Connected after provider test</span><strong>{overview.data.connections.filter((item) => item.status === "connected").length}</strong></div>
            <div><span>Open quarantine</span><strong>{overview.data.deadLetters.filter((item) => item.status === "open").length}</strong></div>
            <div><span>Failed runs</span><strong>{overview.data.automationRuns.filter((item) => item.status === "failed").length + overview.data.syncRuns.filter((item) => item.status === "failed").length}</strong></div>
          </div>
          <ReportingOperations workspaceId={workspaceId!} canWrite={canWrite} readOnlyDemo={readOnlyDemo} />
          <div className="seo-two-column">
            <Panel>
              <div className="panel-heading"><div><span className="eyebrow">Tenant-owned secrets</span><h2>Add a direct credential</h2></div><KeyRound className="size-5 text-[var(--cyan)]" /></div>
              <form className="form-stack" onSubmit={submitCredential}>
                <Field label="Provider"><select value={provider} onChange={(event) => { const value = event.target.value as DirectProvider; setProvider(value); setCredentialKind(["stripe", "resend", "klaviyo", "postiz"].includes(value) ? "api_key" : "access_token"); }} disabled={!isAdmin}>{(["stripe", "resend", "whatsapp", "shopify", "hubspot", "klaviyo", "meta_page", "postiz"] as DirectProvider[]).map((item) => <option key={item} value={item}>{item === "meta_page" ? "Facebook Page publishing" : item === "postiz" ? "Postiz social publishing" : item}</option>)}</select></Field>
                <Field label="Account label"><input value={accountName} onChange={(event) => setAccountName(event.target.value)} minLength={2} maxLength={180} required disabled={!isAdmin} /></Field>
                <Field label={provider === "whatsapp" ? "Phone number ID" : provider === "meta_page" ? "Numeric Facebook Page ID" : "External account ID (optional)"} hint={provider === "meta_page" ? "Copy the numeric ID for the exact Page. A profile, ad-account, or business ID is not a substitute." : undefined}><input value={externalAccountId} onChange={(event) => setExternalAccountId(event.target.value)} maxLength={255} pattern={provider === "meta_page" ? "[0-9]{3,30}" : undefined} required={provider === "whatsapp" || provider === "meta_page"} disabled={!isAdmin} /></Field>
                {provider === "shopify" ? <Field label="Shop domain" hint="Exact store.myshopify.com hostname"><input value={shop} onChange={(event) => setShop(event.target.value)} placeholder="store.myshopify.com" required disabled={!isAdmin} /></Field> : null}
                {provider === "postiz" ? <Field label="Postiz API base URL" hint="Cloud or self-hosted HTTPS API root ending in /public/v1. Credentials, query strings, and fragments are rejected."><input type="url" pattern="https://.*" value={postizBaseUrl} onChange={event => setPostizBaseUrl(event.target.value)} maxLength={500} required disabled={!isAdmin} /></Field> : null}
                {provider === "resend" ? <>
                  <Field label="Verified sender address" hint="Required for permissioned campaigns and statement delivery."><input type="email" value={fromEmail} onChange={event => setFromEmail(event.target.value)} required disabled={!isAdmin} /></Field>
                  <Field label="Inbound reply address (optional)" hint="Only signed Resend events addressed to this exact inbox are persisted."><input type="email" value={inboundEmail} onChange={event => setInboundEmail(event.target.value)} disabled={!isAdmin} /></Field>
                  <Field label="Resend webhook signing secret (optional)" hint="Svix whsec_ secret. Encrypted with the API key; required before signed delivery events can be accepted."><input type="password" autoComplete="off" value={webhookSecret} onChange={event => setWebhookSecret(event.target.value)} minLength={8} disabled={!isAdmin} /></Field>
                </> : null}
                {provider === "whatsapp" ? <>
                  <Field label="WhatsApp app secret (optional)" hint="Encrypted with the access token; required to verify X-Hub-Signature-256 on signed status and inbound events."><input type="password" autoComplete="off" value={appSecret} onChange={event => setAppSecret(event.target.value)} minLength={8} disabled={!isAdmin} /></Field>
                  <Field label="Webhook verify token (optional)" hint="For tenant records. The public GET challenge uses the deployment-level WHATSAPP_WEBHOOK_VERIFY_TOKEN."><input type="password" autoComplete="off" value={verifyToken} onChange={event => setVerifyToken(event.target.value)} minLength={16} disabled={!isAdmin} /></Field>
                </> : null}
                <Field label="Credential type"><select value={credentialKind} onChange={(event) => setCredentialKind(event.target.value as "api_key" | "access_token")} disabled={!isAdmin}><option value="api_key">API key</option><option value="access_token">Access token</option></select></Field>
                <Field label={provider === "meta_page" ? "Page access token" : "Secret"} hint={provider === "meta_page" ? "Use a Page access token for this exact Page with the read and publishing permissions granted by Meta. The token is encrypted and never returned; saving does not test it." : provider === "postiz" ? "Use an organization API key or a pos_ OAuth token. It is sent in the direct Authorization header, encrypted at rest, and never returned. Saving does not test it." : "Sent to the server over this authenticated request; encrypted with AES-256-GCM and never returned."}><input type="password" autoComplete="off" value={credential} onChange={(event) => setCredential(event.target.value)} minLength={8} maxLength={16384} required disabled={!isAdmin} /></Field>
                <ActionButton type="submit" loading={saveCredential.isPending} disabled={!isAdmin || busy}>Save login details</ActionButton>
              </form>
              <p className="selection-copy">Google Ads and Meta use OAuth from an existing connection. <Link to="/settings">Create the account shell in Settings</Link>, then authorize it below. Saving is not a successful connection test.</p>
            </Panel>
            <Panel>
              <div className="panel-heading"><div><span className="eyebrow">Durable work</span><h2>Create an executable schedule</h2></div><ShieldCheck className="size-5 text-[var(--cyan)]" /></div>
              <form className="form-stack" onSubmit={submitJob}>
                <Field label="Name"><input value={jobName} onChange={(event) => setJobName(event.target.value)} required minLength={2} maxLength={180} disabled={!canWrite} /></Field>
                <Field label="Executor"><select value={jobKind} onChange={(event) => setJobKind(event.target.value as JobKind)} disabled={!canWrite}><option value="performance_snapshot">Performance snapshot</option><option value="warehouse_sync">Warehouse sync</option><option value="creative_review">Creative rights review</option></select></Field>
                <Field label="Frequency"><select value={frequency} onChange={(event) => setFrequency(event.target.value as "hourly" | "daily" | "weekly")} disabled={!canWrite}><option>hourly</option><option>daily</option><option>weekly</option></select></Field>
                {jobKind === "warehouse_sync" ? <Field label="Connection"><select value={jobConnectionId} onChange={(event) => setJobConnectionId(event.target.value)} required disabled={!canWrite}><option value="">Choose a connection</option>{overview.data.connections.map((item) => <option key={item.id} value={item.id}>{item.accountName} · {item.provider}</option>)}</select></Field> : null}
                <ActionButton type="submit" loading={createJob.isPending} disabled={!canWrite || busy}>Save schedule</ActionButton>
              </form>
              <p className="selection-copy">Runs are idempotency-recorded, locked when claimed, and never automatically repeat an ambiguous provider side effect.</p>
            </Panel>
          </div>
          <Panel>
            <div className="panel-heading"><div><span className="eyebrow">Provider accounts</span><h2>Connection health</h2></div><ActionButton variant="ghost" onClick={refresh}><RefreshCw className="size-4" />Refresh</ActionButton></div>
            {overview.data.connections.length === 0 ? <EmptyState title="No provider accounts" description="Add a direct credential above or configure a Google Ads/Meta account shell in Workspace settings." /> : <div className="table-scroll"><table><thead><tr><th>Account</th><th>Status</th><th>Tenant credential</th><th>Last sync</th><th>Actions</th></tr></thead><tbody>{overview.data.connections.map((item) => <tr key={item.id}><td><strong>{item.accountName}</strong><small>{item.provider}{item.externalAccountId ? ` · ${item.externalAccountId}` : ""}</small></td><td><StatusBadge value={item.status} /></td><td>{item.credential ? <span>{item.credential.revokedAt ? "Revoked" : "Encrypted"} · key v{item.credential.keyVersion}<small>{item.credential.expiresAt ? `Expires ${dateLabel(item.credential.expiresAt)}` : "No expiry supplied"}</small></span> : <span>Not stored</span>}</td><td>{item.lastSyncAt ? dateLabel(item.lastSyncAt) : "Never"}</td><td><div className="button-row">{item.oauthSupported ? <ActionButton variant="secondary" disabled={!isAdmin || busy} onClick={() => startOAuth.mutate({ workspaceId: workspaceId!, connectionId: item.id })}>Authorize</ActionButton> : null}{item.credential && !item.credential.revokedAt ? <><ActionButton variant="secondary" disabled={!isAdmin || busy} onClick={() => testConnection.mutate({ workspaceId: workspaceId!, connectionId: item.id })}><TestTube2 className="size-4" />Test</ActionButton>{item.provider === "google_ads" ? <ActionButton variant="ghost" disabled={!isAdmin || busy} onClick={() => refreshToken.mutate({ workspaceId: workspaceId!, connectionId: item.id })}>Renew Google Ads login</ActionButton> : null}{item.provider === "stripe" ? <ActionButton variant="ghost" disabled={!canWrite || busy} onClick={() => sync.mutate({ workspaceId: workspaceId!, connectionId: item.id, mode: "incremental", idempotencyKey: crypto.randomUUID() })}>Sync now</ActionButton> : null}<ActionButton variant="danger" disabled={!isAdmin || busy} onClick={() => revoke.mutate({ workspaceId: workspaceId!, connectionId: item.id })}>Disconnect</ActionButton></> : null}</div></td></tr>)}</tbody></table></div>}
          </Panel>
          <div className="seo-two-column">
            <Panel>
              <div className="panel-heading"><div><span className="eyebrow">Run ledger</span><h2>Synchronization evidence</h2></div></div>
              {overview.data.syncRuns.length === 0 ? <EmptyState title="No sync runs" description="Run a Stripe sync after its tenant credential passes the provider test." /> : <div className="table-scroll"><table><thead><tr><th>Run</th><th>Status</th><th>Rows</th><th>Evidence</th></tr></thead><tbody>{overview.data.syncRuns.map((run) => <tr key={run.id}><td>#{run.id}<small>{run.mode} · {dateLabel(run.startedAt)}</small></td><td><StatusBadge value={run.status} /></td><td>{run.rowsRead} read / {run.rowsWritten} changed<small>{run.pagesRead} pages · source total {run.sourceRows ?? "not exposed"}</small></td><td>{run.message}<small>External call: {run.externalCallMade ? "yes" : "no"}</small></td></tr>)}</tbody></table></div>}
            </Panel>
            <Panel>
              <div className="panel-heading"><div><span className="eyebrow">Recovery</span><h2>Quarantine & notifications</h2></div></div>
              <div className="evidence-list">{overview.data.deadLetters.filter((item) => item.status === "open").map((item) => <div className="evidence-row" key={item.id}><div><strong>{item.externalReference ?? `Dead letter #${item.id}`}</strong><p>{item.reason}</p></div><ActionButton variant="secondary" disabled={!isAdmin} onClick={() => resolve.mutate({ workspaceId: workspaceId!, deadLetterId: item.id })}>Close without replay</ActionButton></div>)}{overview.data.notifications.filter((item) => !item.readAt).slice(0, 8).map((item) => <button className="evidence-row text-left" key={item.id} onClick={() => canWrite && readNotification.mutate({ workspaceId: workspaceId!, notificationId: item.id })} disabled={!canWrite}><div><strong>{item.title}</strong><p>{item.body}</p></div><StatusBadge value={item.severity} /></button>)}{overview.data.deadLetters.every((item) => item.status !== "open") && overview.data.notifications.every((item) => item.readAt) ? <EmptyState title="No open recovery items" description="New sync validation failures and automation notifications appear here." /> : null}</div>
            </Panel>
          </div>
          <Panel>
            <div className="panel-heading"><div><span className="eyebrow">Automation ledger</span><h2>Schedules and actual runs</h2></div></div>
            {overview.data.jobs.length === 0 ? <EmptyState title="No general schedules" description="Create a performance, synchronization, or creative review executor above." /> : <div className="table-scroll"><table><thead><tr><th>Schedule</th><th>Next run</th><th>Latest execution</th><th>Action</th></tr></thead><tbody>{overview.data.jobs.filter((job) => job.kind !== "seo_audit").map((job) => { const latest = overview.data!.automationRuns.find((run) => run.jobId === job.id); return <tr key={job.id}><td><strong>{job.name}</strong><small>{job.kind} · {job.frequency}</small></td><td>{dateLabel(job.nextRunAt)}</td><td>{latest ? <><StatusBadge value={latest.status} /><small>{latest.message}</small></> : "Not run"}</td><td><ActionButton variant="secondary" disabled={!canWrite || busy} loading={runJob.isPending && runJob.variables?.jobId === job.id} onClick={() => runJob.mutate({ workspaceId: workspaceId!, jobId: job.id, idempotencyKey: crypto.randomUUID() })}><Play className="size-4" />Run now</ActionButton></td></tr>; })}</tbody></table></div>}
          </Panel>
        </>
      ) : null}
    </div>
  );
}
