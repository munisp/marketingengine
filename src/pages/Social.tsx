import { useEffect, useState, type FormEvent } from "react";
import { BarChart3, CalendarDays, Inbox, Link2, RefreshCw, Send, ShieldCheck, Webhook } from "lucide-react";
import { Link } from "react-router";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Notice, PageTitle, Panel, StatusBadge, Localized } from "@/components/product/ui";
import { dateLabel } from "@/lib/format";

type Tab = "compose" | "calendar" | "analytics" | "channels" | "inbox";

function value(data: FormData, name: string) {
  return String(data.get(name) ?? "").trim();
}

export default function Social() {
  const { workspaceId, canWrite, isAdmin, readOnlyDemo } = useWorkspace();
  const utils = trpc.useUtils();
  const [tab, setTab] = useState<Tab>("compose");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [destination, setDestination] = useState("");
  const [settingsText, setSettingsText] = useState("{}");
  const [webhookCallback, setWebhookCallback] = useState("");
  const overview = trpc.social.overview.useQuery(
    { workspaceId: workspaceId ?? 0 },
    { enabled: workspaceId !== null, retry: false },
  );
  const refresh = async () => { await utils.social.overview.invalidate(); };
  const onError = (failure: { message: string }) => { setError(failure.message); setNotice(""); };
  const succeeded = async (message: string) => { setNotice(message); setError(""); await refresh(); };
  const create = trpc.social.create.useMutation({
    onSuccess: result => succeeded(result.idempotent ? "The existing local request was reused; no provider request was made." : "Draft saved for independent review. No provider request was made."),
    onError,
  });
  const approve = trpc.social.approve.useMutation({ onSuccess: result => succeeded(result.message), onError });
  const dispatch = trpc.social.dispatch.useMutation({ onSuccess: result => succeeded(result.message), onError });
  const verify = trpc.social.verify.useMutation({ onSuccess: result => succeeded(result.message), onError });
  const reconcile = trpc.social.reconcilePostizPost.useMutation({ onSuccess: result => succeeded(result.message), onError });
  const syncInbox = trpc.social.syncInbox.useMutation({ onSuccess: result => succeeded(result.message), onError });
  const syncChannels = trpc.social.syncPostizChannels.useMutation({ onSuccess: result => succeeded(result.message), onError });
  const createWebhook = trpc.social.createPostizWebhook.useMutation({
    onSuccess: async result => {
      setWebhookCallback(`${window.location.origin}${result.callbackPath}`);
      await succeeded(result.message);
    },
    onError,
  });
  const revokeWebhook = trpc.social.revokePostizWebhook.useMutation({ onSuccess: result => succeeded(result.message), onError });
  const reconcileReceipt = trpc.social.reconcilePostizReceipt.useMutation({ onSuccess: result => succeeded(result.message), onError });
  const syncAnalytics = trpc.social.syncPostizAnalytics.useMutation({ onSuccess: result => succeeded(result.message), onError });
  const cancel = trpc.social.cancel.useMutation({ onSuccess: result => succeeded(result.message), onError });
  const [connectVia, setConnectVia] = useState<number | null>(null);
  const [connectWaiting, setConnectWaiting] = useState<{ connectionId: number; label: string } | null>(null);
  const platforms = trpc.social.connectablePlatforms.useQuery(
    { workspaceId: workspaceId ?? 0 },
    { enabled: workspaceId !== null && isAdmin && !readOnlyDemo, retry: false },
  );
  const startConnect = trpc.social.startChannelConnect.useMutation();
  // When the client comes back to this tab after signing in on the platform, pick up the new channel.
  useEffect(() => {
    if (!connectWaiting || workspaceId === null) return;
    const onFocus = () => {
      syncChannels.mutate({ workspaceId, connectionId: connectWaiting.connectionId }, {
        onSuccess: () => { setNotice(`Channels refreshed. If your ${connectWaiting.label} account is not listed yet, finish the steps in the other window and click Sync channels.`); setError(""); },
      });
      setConnectWaiting(null);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [connectWaiting, workspaceId]);

  if (overview.isLoading) return <LoadingState label="Loading social publishing evidence…" />;
  if (overview.error) return <ErrorState error={overview.error} />;
  const data = overview.data;
  if (!data || !workspaceId) return <EmptyState title="No workspace selected" description="Choose a workspace to manage social publishing." />;

  const selected = destination.startsWith("postiz:")
    ? (() => {
        const [, connectionId, channelId] = destination.split(":");
        const channel = data.channels.find(item => item.id === Number(channelId));
        return channel ? { kind: "postiz" as const, connectionId: Number(connectionId), channel } : null;
      })()
    : destination.startsWith("meta:")
      ? { kind: "meta" as const, connectionId: Number(destination.slice(5)), channel: null }
      : null;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected) return;
    const form = new FormData(event.currentTarget);
    const scheduled = value(form, "scheduledFor");
    let providerSettings: Record<string, unknown> | undefined;
    if (selected.kind === "postiz") {
      try {
        const parsed = JSON.parse(settingsText) as unknown;
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("Settings must be a JSON object");
        providerSettings = parsed as Record<string, unknown>;
      } catch (failure) {
        setError(failure instanceof Error ? `Channel settings: ${failure.message}` : "Channel settings must be valid JSON");
        setNotice("");
        return;
      }
    }
    create.mutate({
      workspaceId,
      connectionId: selected.connectionId,
      postizChannelId: selected.channel?.id,
      creativeId: Number(value(form, "creativeId")) || undefined,
      body: value(form, "body"),
      linkUrl: selected.kind === "meta" ? value(form, "linkUrl") || undefined : undefined,
      scheduledFor: scheduled ? new Date(scheduled).toISOString() : undefined,
      providerSettings,
      idempotencyKey: crypto.randomUUID(),
    });
    event.currentTarget.reset();
    setDestination("");
    setSettingsText("{}");
  };

  const connectablePostiz = data.postizConnections.filter(connection => connection.status === "connected");
  const connectConnectionId = connectVia ?? connectablePostiz[0]?.id ?? null;
  const connectPlatform = (platform: { id: string; label: string }) => {
    if (connectConnectionId === null) return;
    // Open the window during the click so pop-up blockers allow it, then point it at the platform's sign-in.
    const popup = window.open("", "_blank");
    if (popup) { popup.opener = null; popup.document.title = `Connecting ${platform.label}…`; }
    startConnect.mutate(
      { workspaceId, connectionId: connectConnectionId, provider: platform.id as never },
      {
        onSuccess: result => {
          if (popup && !popup.closed) popup.location.href = result.url;
          else window.location.assign(result.url);
          setConnectWaiting({ connectionId: connectConnectionId, label: platform.label });
          setNotice(`Sign in to ${platform.label} in the new window and allow access. When it says the channel was added, close it and come back here.`);
          setError("");
        },
        onError: failure => { popup?.close(); onError(failure); },
      },
    );
  };

  const connectedDestinations = data.connections.filter(connection => connection.status === "connected").length
    + data.channels.filter(channel => !channel.disabled && data.postizConnections.some(connection => connection.id === channel.connectionId && connection.status === "connected")).length;

  return (
    <div className="page-stack">
      <PageTitle
        eyebrow="Approval-gated social distribution"
        title="Publish deliberately. Reconcile the evidence."
        description="Direct Facebook Page publishing and discovered Postiz channels share tenant-owned encrypted credentials, independent review, one-attempt execution, and provider-labelled observations. Scheduling, engagement, leads, sales, and revenue are different facts."
        actions={<Link className="button button-secondary" to="/operations">Configure social providers</Link>}
      />
      {readOnlyDemo ? <Notice title="Read-only evidence view">The public demo cannot create drafts, approve posts, call providers, rotate webhooks, or synchronize observations.</Notice> : null}
      <Notice title="How publishing works"><Localized text="Connect your accounts under Connected accounts. A post goes out only after it is approved. Scheduled means the post is queued with the platform; Published means we checked that it is live." /></Notice>
      {notice ? <Notice tone="info" title="Social operation">{notice}</Notice> : null}
      {error ? <Notice tone="error" title="Social operation did not complete">{error}</Notice> : null}
      {webhookCallback ? <Notice tone="warning" title="One-time Postiz callback URL"><p>Postiz webhook signatures are not assumed. This secret-path receipt is only a hint; publication still requires API reconciliation.</p><code className="break-all">{webhookCallback}</code><div><ActionButton variant="secondary" onClick={async () => { await navigator.clipboard.writeText(webhookCallback); setNotice("Callback URL copied. It will not be shown again after this page state is cleared."); }}>Copy callback URL</ActionButton></div></Notice> : null}

      <div className="seo-metric-strip">
        <div><span>Awaiting review</span><strong>{data.summary.awaitingReview}</strong></div>
        <div><span>Scheduled</span><strong>{data.summary.scheduled}</strong></div>
        <div><span>Provider accepted</span><strong>{data.summary.providerAccepted}</strong></div>
        <div><span>Verified / published</span><strong>{data.summary.verified}</strong></div>
      </div>
      <div className="tab-list" role="tablist" aria-label="Social publishing views">
        {(["compose", "calendar", "analytics", "channels", "inbox"] as Tab[]).map(item => <button key={item} role="tab" aria-selected={tab === item} className={tab === item ? "tab-active" : ""} onClick={() => setTab(item)}><Localized text={item === "compose" ? "Compose" : item === "calendar" ? "Scheduled & published" : item === "analytics" ? "Post results" : item === "channels" ? "Connected accounts" : "Comment inbox"} /></button>)}
      </div>

      {tab === "compose" ? <div className="seo-two-column">
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Draft → second-person approval → one deliberate submission</span><h2>Create a social post</h2></div><Send className="size-5 text-[var(--cyan)]" /></div>
          <form className="form-stack" onSubmit={submit}>
            <Field label="Tested destination" hint="Direct Pages and active discovered Postiz channels appear only after their parent connection passed a provider test.">
              <select required disabled={!canWrite} value={destination} onChange={event => setDestination(event.target.value)}>
                <option value="">Choose a destination</option>
                <optgroup label="Direct Facebook Pages">{data.connections.filter(connection => connection.status === "connected").map(connection => <option key={connection.id} value={`meta:${connection.id}`}>{connection.accountName} · Page {connection.externalAccountId}</option>)}</optgroup>
                <optgroup label="Postiz channels">{data.channels.filter(channel => !channel.disabled && data.postizConnections.some(connection => connection.id === channel.connectionId && connection.status === "connected")).map(channel => <option key={channel.id} value={`postiz:${channel.connectionId}:${channel.id}`}>{channel.displayName} · {channel.identifier}{channel.profile ? ` · @${channel.profile}` : ""}</option>)}</optgroup>
              </select>
            </Field>
            <Field label="Approved creative (optional)" hint={selected?.kind === "postiz" ? "For Postiz, selecting a creative uploads its workspace-owned media object server-side. Approval and cleared rights are checked again before upload." : "Links approved local evidence; direct Meta publishing remains text/link only."}><select name="creativeId" disabled={!canWrite}><option value="">Text-only submission</option>{data.creatives.map(creative => <option key={creative.id} value={creative.id}>{creative.title}</option>)}</select></Field>
            <Field label="Post text" hint={selected?.channel?.maxLength ? `Discovered channel limit: ${selected.channel.maxLength} characters.` : "The provider may apply additional channel-specific validation."}><textarea name="body" required minLength={2} maxLength={selected?.channel?.maxLength ?? 10000} rows={7} disabled={!canWrite} placeholder={selected?.kind === "postiz" ? "Write the exact text, including any destination link." : "Write the exact text for the selected Facebook Page."} /></Field>
            {selected?.kind !== "postiz" ? <Field label="Public HTTPS link (optional)"><input name="linkUrl" type="url" pattern="https://.*" maxLength={2048} disabled={!canWrite} placeholder="https://example.com/offer" /></Field> : null}
            {selected?.kind === "postiz" ? <Field label="Channel settings JSON" hint="Discovered settings and rules are shown in Postiz channels. __type is always set from the discovered channel and cannot be overridden."><textarea value={settingsText} onChange={event => setSettingsText(event.target.value)} rows={6} maxLength={16384} disabled={!canWrite} spellCheck={false} /></Field> : null}
            <Field label={selected?.kind === "postiz" ? "Future Postiz publication time" : "Future publication time (optional)"} hint={selected?.kind === "postiz" ? "Approval submits this future schedule once to Postiz. A scheduled response is not a published post." : "Leave empty for deliberate manual dispatch after approval."}><input name="scheduledFor" type="datetime-local" required={selected?.kind === "postiz"} disabled={!canWrite} /></Field>
            <ActionButton type="submit" loading={create.isPending} disabled={!canWrite || !selected || !connectedDestinations}>Send for approval</ActionButton>
          </form>
        </Panel>
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Execution contract</span><h2>What each state means</h2></div><ShieldCheck className="size-5 text-[var(--cyan)]" /></div>
          <div className="evidence-list">
            <div className="evidence-row"><div><strong>Waiting review / approved</strong><p>Local workflow states only. Approval never creates a provider post.</p></div></div>
            <div className="evidence-row"><div><strong>Scheduled</strong><p>Postiz accepted one future schedule and returned an external ID. No publication timestamp is set.</p></div></div>
            <div className="evidence-row"><div><strong>Accepted / verified</strong><p>Direct Meta returned an external ID, then a separate read-back matched it.</p></div></div>
            <div className="evidence-row"><div><strong>Published</strong><p>A later Postiz API read returned PUBLISHED with a provider date. Webhook content alone cannot create this state.</p></div></div>
            <div className="evidence-row"><div><strong>Blocked / failed</strong><p>Blocked means validation failed before provider request entry. Failed means the boundary was crossed. Neither is retried automatically.</p></div></div>
          </div>
          <p className="selection-copy">Dispatch batch: {data.limits.dispatchBatch}. Channel discovery: {data.limits.channelDiscovery}. Automatic provider retries: {data.limits.automaticProviderRetries}.</p>
        </Panel>
      </div> : null}

      {tab === "calendar" ? <Panel>
        <div className="panel-heading"><div><span className="eyebrow">Local plans and normalized provider evidence</span><h2>Posts ({data.posts.length})</h2></div><CalendarDays className="size-5 text-[var(--cyan)]" /></div>
        {data.posts.length ? <div className="table-scroll"><table><thead><tr><th>Post</th><th>Schedule</th><th>Status</th><th>Provider evidence</th><th>Actions</th></tr></thead><tbody>{data.posts.map(post => <tr key={post.id}>
          <td><strong>#{post.id} · {post.postizChannelId ? `Postiz channel ${post.postizChannelId}` : "Direct Meta"}</strong><small>{post.body.slice(0, 180)}{post.body.length > 180 ? "…" : ""}</small>{post.linkUrl ? <a href={post.linkUrl} target="_blank" rel="noreferrer">Linked destination</a> : null}</td>
          <td>{post.scheduledFor ? dateLabel(post.scheduledFor) : "Manual after approval"}<small>Created {dateLabel(post.createdAt)}</small></td>
          <td><StatusBadge value={post.status} /><small>{post.approvedBy ? `Independent reviewer ${post.approvedBy}` : "No approval"}{post.error ? ` · ${post.error}` : ""}</small></td>
          <td><code>{post.externalPostId ?? "No external post ID"}</code><small>Attempts {post.attemptCount}/1 · request entered: {post.externalCallMade ? "yes" : "no"}{post.publishedAt ? ` · provider date ${dateLabel(post.publishedAt)}` : ""}{post.lastReconciledAt ? ` · reconciled ${dateLabel(post.lastReconciledAt)}` : ""}</small>{post.publicationUrl ? <a href={post.publicationUrl} target="_blank" rel="noreferrer">Provider publication URL</a> : null}</td>
          <td><div className="inline-actions">
            {post.status === "waiting_review" ? <ActionButton variant="secondary" disabled={!canWrite} loading={approve.isPending && approve.variables?.postId === post.id} onClick={() => approve.mutate({ workspaceId, postId: post.id })}>Approve post</ActionButton> : null}
            {post.status === "approved" ? <ActionButton variant="secondary" disabled={!canWrite} loading={dispatch.isPending && dispatch.variables?.postId === post.id} onClick={() => dispatch.mutate({ workspaceId, postId: post.id })}>{post.postizChannelId ? "Schedule post" : "Publish post"}</ActionButton> : null}
            {post.status === "accepted" ? <ActionButton variant="secondary" disabled={!canWrite} loading={verify.isPending && verify.variables?.postId === post.id} onClick={() => verify.mutate({ workspaceId, postId: post.id })}>Check it went live</ActionButton> : null}
            {post.postizChannelId && ["scheduled", "published", "failed"].includes(post.status) ? <ActionButton variant="secondary" disabled={!canWrite} loading={reconcile.isPending && reconcile.variables?.postId === post.id} onClick={() => reconcile.mutate({ workspaceId, postId: post.id })}>Check publish status</ActionButton> : null}
            {post.postizChannelId && post.status === "published" ? <ActionButton variant="ghost" disabled={!canWrite} onClick={() => syncAnalytics.mutate({ workspaceId, channelId: post.postizChannelId!, postId: post.id, days: 30 })}>Sync post analytics</ActionButton> : null}
            {["accepted", "verified"].includes(post.status) ? <ActionButton variant="ghost" disabled={!canWrite} loading={syncInbox.isPending && syncInbox.variables?.postId === post.id} onClick={() => syncInbox.mutate({ workspaceId, postId: post.id })}>Sync comments</ActionButton> : null}
            {["waiting_review", "approved"].includes(post.status) ? <ActionButton variant="danger" disabled={!canWrite} onClick={() => cancel.mutate({ workspaceId, postId: post.id })}>Cancel local request</ActionButton> : null}
          </div></td>
        </tr>)}</tbody></table></div> : <EmptyState title="No social posts" description="Create a draft in Compose. Saving and approval remain local until deliberate submission." />}
      </Panel> : null}

      {tab === "analytics" ? <>
        <Notice title="Post results are platform numbers"><Localized text="Likes, views and reach come from each platform as reported. They are shown here as they are, and are not counted as sales or revenue." /></Notice>
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Dated provider-labelled observations</span><h2>Social analytics ({data.metrics.length})</h2></div><BarChart3 className="size-5 text-[var(--cyan)]" /></div>
          <div className="button-row">{data.channels.filter(channel => !channel.disabled).map(channel => <ActionButton key={channel.id} variant="secondary" disabled={!canWrite} loading={syncAnalytics.isPending && syncAnalytics.variables?.channelId === channel.id && !syncAnalytics.variables.postId} onClick={() => syncAnalytics.mutate({ workspaceId, channelId: channel.id, days: 30 })}>Sync {channel.displayName} · 30 days</ActionButton>)}</div>
          {data.metrics.length ? <div className="table-scroll"><table><thead><tr><th>Date / observed</th><th>Scope</th><th>Provider metric</th><th>Value</th><th>Semantics</th></tr></thead><tbody>{data.metrics.map(metric => <tr key={metric.id}><td>{metric.metricDate}<small>{dateLabel(metric.observedAt)}</small></td><td>{metric.scopeType}<small>{metric.scopeId}</small></td><td>Postiz · {metric.metricKey}</td><td>{metric.metricValue}</td><td>{metric.aggregation}{metric.ratio ? " · ratio" : ""}{metric.notDaily ? " · non-daily" : ""}<small>No revenue fact created</small></td></tr>)}</tbody></table></div> : <EmptyState title="No synchronized social analytics" description="Use a channel button above, or Sync post analytics on a published post. If the platform returns nothing, nothing is shown." />}
        </Panel>
      </> : null}

      {tab === "channels" ? <>
        {isAdmin && !readOnlyDemo ? <Panel>
          <div className="panel-heading"><div><span className="eyebrow"><Localized text="Your own accounts, your own sign-in" /></span><h2><Localized text="Connect a social account" /></h2></div><Link2 className="size-5 text-[var(--cyan)]" /></div>
          <p className="selection-copy"><Localized text="Choose a platform, sign in with your own account on the platform's page and allow access. Your password is never shared with us, and you can disconnect at any time." /></p>
          {connectablePostiz.length > 1 ? <Field label="Publishing account"><select value={connectConnectionId ?? ""} onChange={event => setConnectVia(Number(event.target.value))}>{connectablePostiz.map(connection => <option key={connection.id} value={connection.id}>{connection.accountName}</option>)}</select></Field> : null}
          {!connectablePostiz.length ? <EmptyState title="Social publishing is not set up yet" description="The 54link team needs to switch on social publishing for this workspace before accounts can be connected." />
            : platforms.data?.length ? <div className="button-row">{platforms.data.map(platform => <ActionButton key={platform.id} variant="secondary" loading={startConnect.isPending && startConnect.variables?.provider === platform.id} onClick={() => connectPlatform(platform)}>Connect {platform.label}</ActionButton>)}</div>
            : <EmptyState title="No platforms switched on yet" description="The 54link team switches platforms on as their apps are approved." />}
          <p className="selection-copy"><Localized text="Telegram and Bluesky are connected by the 54link team for now." /></p>
        </Panel> : null}
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Find your channels</span><h2>Postiz connections</h2></div><Webhook className="size-5 text-[var(--cyan)]" /></div>
          {data.postizConnections.length ? <div className="table-scroll"><table><thead><tr><th>Connection</th><th>Channels</th><th>Discovery</th><th>Webhook tokens</th><th>Actions</th></tr></thead><tbody>{data.postizConnections.map(connection => <tr key={connection.id}><td><strong>{connection.accountName}</strong><StatusBadge value={connection.status} /></td><td>{data.channels.filter(channel => channel.connectionId === connection.id).length}</td><td>{connection.lastSyncAt ? dateLabel(connection.lastSyncAt) : "Never synchronized"}</td><td>{data.webhookTokens.filter(token => token.connectionId === connection.id && !token.revokedAt).map(token => <span key={token.id}>Active · {token.tokenPrefix}…<small>{token.lastReceivedAt ? `Last receipt ${dateLabel(token.lastReceivedAt)}` : "No receipt"}</small></span>)}{data.webhookTokens.every(token => token.connectionId !== connection.id || token.revokedAt) ? "No active token" : null}</td><td><div className="inline-actions"><ActionButton variant="secondary" disabled={!canWrite || connection.status !== "connected"} loading={syncChannels.isPending && syncChannels.variables?.connectionId === connection.id} onClick={() => syncChannels.mutate({ workspaceId, connectionId: connection.id })}><RefreshCw className="size-4" />Sync channels</ActionButton><ActionButton variant="secondary" disabled={!isAdmin || connection.status !== "connected"} onClick={() => createWebhook.mutate({ workspaceId, connectionId: connection.id })}>New callback link</ActionButton>{data.webhookTokens.filter(token => token.connectionId === connection.id && !token.revokedAt).map(token => <ActionButton key={token.id} variant="danger" disabled={!isAdmin} onClick={() => revokeWebhook.mutate({ workspaceId, tokenId: token.id })}>Revoke {token.tokenPrefix}…</ActionButton>)}</div></td></tr>)}</tbody></table></div> : <EmptyState title="No Postiz connection" description="Add your Postiz key in Operations, run its connection test, then find your channels here." />}
        </Panel>
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Actual integration records and settings schemas</span><h2>Discovered channels ({data.channels.length})</h2></div></div>
          {data.channels.length ? <div className="table-scroll"><table><thead><tr><th>Channel</th><th>Identity</th><th>Discovered rules</th><th>Last sync</th></tr></thead><tbody>{data.channels.map(channel => <tr key={channel.id}><td><strong>{channel.displayName}</strong><StatusBadge value={channel.disabled ? "disabled" : "active"} /></td><td>{channel.identifier}<small>{channel.profile ? `@${channel.profile} · ` : ""}{channel.externalIntegrationId}</small></td><td><small>Max length: {channel.maxLength ?? "not exposed"}</small><code>{JSON.stringify({ settings: channel.settings, rules: channel.rules }).slice(0, 700)}</code></td><td>{dateLabel(channel.lastSyncedAt)}</td></tr>)}</tbody></table></div> : <EmptyState title="No discovered channels" description="Run Sync channels on a tested Postiz connection. No fixed social-network count is assumed." />}
        </Panel>
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Hints, not publication proof</span><h2>Webhook receipts ({data.webhookReceipts.length})</h2></div></div>
          {data.webhookReceipts.length ? <div className="table-scroll"><table><thead><tr><th>Received</th><th>External post</th><th>Status</th><th>Action</th></tr></thead><tbody>{data.webhookReceipts.map(receipt => <tr key={receipt.id}><td>{dateLabel(receipt.receivedAt)}<small>{receipt.payloadHash.slice(0, 16)}…</small></td><td><code>{receipt.externalPostId ?? "No mappable ID"}</code></td><td><StatusBadge value={receipt.status} /><small>{receipt.error ?? "Persisted idempotently; no publication inferred from payload"}</small></td><td>{receipt.status === "received" ? <ActionButton variant="secondary" disabled={!canWrite} onClick={() => reconcileReceipt.mutate({ workspaceId, eventId: receipt.id })}>Check this update</ActionButton> : "Processed"}</td></tr>)}</tbody></table></div> : <EmptyState title="No webhook receipts" description="Configure the one-time callback URL in Postiz. The authenticated internal dispatcher can also process received receipts asynchronously." />}
        </Panel>
      </> : null}

      {tab === "inbox" ? <>
        <Notice title="Comments"><Localized text="Comments on your Facebook Page posts appear here. A comment is not a lead or a sale, and does not give permission to message the person." /></Notice>
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Bounded provider comment archive</span><h2>Comment inbox ({data.inbox.length})</h2></div><Inbox className="size-5 text-[var(--cyan)]" /></div>
          {data.inbox.length ? <div className="archive-list">{data.inbox.map(item => <div className="archive-row" key={item.id}><span><strong>{item.authorName ?? "Provider author name unavailable"}</strong><small>Post #{item.socialPostId} · {item.providerCreatedAt ? dateLabel(item.providerCreatedAt) : "Provider time unavailable"}</small><p>{item.message}</p></span><code>{item.externalCommentId}</code></div>)}</div> : <EmptyState title="No synchronized comments" description="Use Sync comments on a post published directly to Meta. Each sync reads one page of comments." />}
        </Panel>
      </> : null}
    </div>
  );
}
