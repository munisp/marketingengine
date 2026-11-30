import { useState, type FormEvent } from "react";
import { CalendarDays, Inbox, Send, ShieldCheck } from "lucide-react";
import { Link } from "react-router";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Notice, PageTitle, Panel, StatusBadge } from "@/components/product/ui";
import { dateLabel } from "@/lib/format";

type Tab = "compose" | "calendar" | "inbox";

function value(data: FormData, name: string) {
  return String(data.get(name) ?? "").trim();
}

export default function Social() {
  const { workspaceId, canWrite, readOnlyDemo } = useWorkspace();
  const utils = trpc.useUtils();
  const [tab, setTab] = useState<Tab>("compose");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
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
  const syncInbox = trpc.social.syncInbox.useMutation({ onSuccess: result => succeeded(result.message), onError });
  const cancel = trpc.social.cancel.useMutation({ onSuccess: result => succeeded(result.message), onError });

  if (overview.isLoading) return <LoadingState label="Loading social publishing evidence…" />;
  if (overview.error) return <ErrorState error={overview.error} />;
  const data = overview.data;
  if (!data || !workspaceId) return <EmptyState title="No workspace selected" description="Choose a workspace to manage social publishing." />;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const scheduled = value(form, "scheduledFor");
    create.mutate({
      workspaceId,
      connectionId: Number(value(form, "connectionId")),
      creativeId: Number(value(form, "creativeId")) || undefined,
      body: value(form, "body"),
      linkUrl: value(form, "linkUrl") || undefined,
      scheduledFor: scheduled ? new Date(scheduled).toISOString() : undefined,
      idempotencyKey: crypto.randomUUID(),
    });
    event.currentTarget.reset();
  };

  return (
    <div className="page-stack">
      <PageTitle
        eyebrow="Approval-gated social distribution"
        title="Publish deliberately. Read back separately."
        description="Facebook Page text and link publishing with tenant-owned encrypted credentials, independent review, one-attempt execution, and bounded comment synchronization. Provider acceptance is not audience engagement, a lead, a sale, or revenue."
        actions={<Link className="button button-secondary" to="/operations">Configure a Facebook Page</Link>}
      />
      {readOnlyDemo ? <Notice title="Read-only evidence view">The public demo cannot create drafts, approve posts, call Meta, or synchronize comments.</Notice> : null}
      <Notice title="Deliberately narrow channel support">Only Facebook Page text/link posts are implemented here. Instagram, LinkedIn, TikTok, X, and other networks are not shown as connected or supported. Each Page post has at most one publish attempt and no automatic provider retry.</Notice>
      {notice ? <Notice tone="info" title="Social operation">{notice}</Notice> : null}
      {error ? <Notice tone="error" title="Social operation did not complete">{error}</Notice> : null}

      <div className="seo-metric-strip">
        <div><span>Awaiting review</span><strong>{data.summary.awaitingReview}</strong></div>
        <div><span>Future scheduled</span><strong>{data.summary.scheduled}</strong></div>
        <div><span>Provider accepted</span><strong>{data.summary.providerAccepted}</strong></div>
        <div><span>Read-back verified</span><strong>{data.summary.verified}</strong></div>
      </div>
      <div className="tab-list" role="tablist" aria-label="Social publishing views">
        {(["compose", "calendar", "inbox"] as Tab[]).map(item => <button key={item} role="tab" aria-selected={tab === item} className={tab === item ? "tab-active" : ""} onClick={() => setTab(item)}>{item === "compose" ? "Compose" : item === "calendar" ? "Publishing calendar" : "Comment inbox"}</button>)}
      </div>

      {tab === "compose" ? <div className="seo-two-column">
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Draft → second-person approval → one deliberate attempt</span><h2>Create a Page post</h2></div><Send className="size-5 text-[var(--cyan)]" /></div>
          <form className="form-stack" onSubmit={submit}>
            <Field label="Tested Facebook Page" hint="Only connections whose numeric Page ID and encrypted Page token passed a real connection test appear here."><select name="connectionId" required disabled={!canWrite}><option value="">Choose a Page</option>{data.connections.filter(connection => connection.status === "connected").map(connection => <option key={connection.id} value={connection.id}>{connection.accountName} · Page {connection.externalAccountId}</option>)}</select></Field>
            <Field label="Approved creative (optional)" hint="Links an independently approved, rights-cleared local creative. It does not upload media to Meta."><select name="creativeId" disabled={!canWrite}><option value="">Text/link post only</option>{data.creatives.map(creative => <option key={creative.id} value={creative.id}>{creative.title}</option>)}</select></Field>
            <Field label="Post text"><textarea name="body" required minLength={2} maxLength={10000} rows={7} disabled={!canWrite} placeholder="Write the exact text that will be submitted to the selected Facebook Page." /></Field>
            <Field label="Public HTTPS link (optional)"><input name="linkUrl" type="url" pattern="https://.*" maxLength={2048} disabled={!canWrite} placeholder="https://example.com/offer" /></Field>
            <Field label="Future publication time (optional)" hint="Leave empty for deliberate manual dispatch after approval. Scheduled work is claimed by the authenticated, non-overlapping Temporal dispatcher."><input name="scheduledFor" type="datetime-local" disabled={!canWrite} /></Field>
            <ActionButton type="submit" loading={create.isPending} disabled={!canWrite || !data.connections.some(connection => connection.status === "connected")}>Save for independent review</ActionButton>
          </form>
        </Panel>
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Execution contract</span><h2>What each state means</h2></div><ShieldCheck className="size-5 text-[var(--cyan)]" /></div>
          <div className="evidence-list">
            <div className="evidence-row"><div><strong>Waiting review / approved</strong><p>Local workflow states only. Approval never creates a provider post.</p></div></div>
            <div className="evidence-row"><div><strong>Accepted</strong><p>Meta returned an external post ID after an actual request. Read-back is still separate.</p></div></div>
            <div className="evidence-row"><div><strong>Verified</strong><p>A separate Meta read returned the same external post identity. This does not prove engagement or business outcomes.</p></div></div>
            <div className="evidence-row"><div><strong>Blocked / failed</strong><p>Blocked means validation failed before request entry. Failed means the request boundary was crossed. Neither is retried automatically.</p></div></div>
          </div>
          <p className="selection-copy">Dispatch batch limit: {data.limits.dispatchBatch}. Comment read: at most one page of {data.limits.commentPageSize}. Automatic provider retries: {data.limits.automaticProviderRetries}.</p>
        </Panel>
      </div> : null}

      {tab === "calendar" ? <Panel>
        <div className="panel-heading"><div><span className="eyebrow">Local plans and normalized provider evidence</span><h2>Publishing ledger ({data.posts.length})</h2></div><CalendarDays className="size-5 text-[var(--cyan)]" /></div>
        {data.posts.length ? <div className="table-scroll"><table><thead><tr><th>Post</th><th>Schedule</th><th>Status</th><th>Provider evidence</th><th>Actions</th></tr></thead><tbody>{data.posts.map(post => <tr key={post.id}>
          <td><strong>#{post.id} · creator {post.createdBy}</strong><small>{post.body.slice(0, 180)}{post.body.length > 180 ? "…" : ""}</small>{post.linkUrl ? <a href={post.linkUrl} target="_blank" rel="noreferrer">Linked destination</a> : null}</td>
          <td>{post.scheduledFor ? dateLabel(post.scheduledFor) : "Manual after approval"}<small>Created {dateLabel(post.createdAt)}</small></td>
          <td><StatusBadge value={post.status} /><small>{post.approvedBy ? `Independent reviewer ${post.approvedBy}` : "No approval"}{post.error ? ` · ${post.error}` : ""}</small></td>
          <td><code>{post.externalPostId ?? "No external post ID"}</code><small>Attempts {post.attemptCount}/1 · request entered: {post.externalCallMade ? "yes" : "no"}{post.verifiedAt ? ` · verified ${dateLabel(post.verifiedAt)}` : ""}</small></td>
          <td><div className="inline-actions">
            {post.status === "waiting_review" ? <ActionButton variant="secondary" disabled={!canWrite} loading={approve.isPending && approve.variables?.postId === post.id} onClick={() => approve.mutate({ workspaceId, postId: post.id })}>Approve independently</ActionButton> : null}
            {post.status === "approved" ? <ActionButton variant="secondary" disabled={!canWrite} loading={dispatch.isPending && dispatch.variables?.postId === post.id} onClick={() => dispatch.mutate({ workspaceId, postId: post.id })}>Dispatch once</ActionButton> : null}
            {post.status === "accepted" ? <ActionButton variant="secondary" disabled={!canWrite} loading={verify.isPending && verify.variables?.postId === post.id} onClick={() => verify.mutate({ workspaceId, postId: post.id })}>Read back</ActionButton> : null}
            {["accepted", "verified"].includes(post.status) ? <ActionButton variant="ghost" disabled={!canWrite} loading={syncInbox.isPending && syncInbox.variables?.postId === post.id} onClick={() => syncInbox.mutate({ workspaceId, postId: post.id })}>Sync comments</ActionButton> : null}
            {["waiting_review", "approved"].includes(post.status) ? <ActionButton variant="danger" disabled={!canWrite} onClick={() => cancel.mutate({ workspaceId, postId: post.id })}>Cancel local request</ActionButton> : null}
          </div></td>
        </tr>)}</tbody></table></div> : <EmptyState title="No Page posts" description="Create a draft in Compose. Saving and approval remain local until deliberate dispatch." />}
      </Panel> : null}

      {tab === "inbox" ? <>
        <Notice title="Comments are not permission or revenue">Synchronized comments are stored as provider observations. They do not create CRM leads, marketing consent, customers, sales, revenue, or attribution.</Notice>
        <Panel>
          <div className="panel-heading"><div><span className="eyebrow">Bounded provider comment archive</span><h2>Comment inbox ({data.inbox.length})</h2></div><Inbox className="size-5 text-[var(--cyan)]" /></div>
          {data.inbox.length ? <div className="archive-list">{data.inbox.map(item => <div className="archive-row" key={item.id}><span><strong>{item.authorName ?? "Provider author name unavailable"}</strong><small>Post #{item.socialPostId} · {item.providerCreatedAt ? dateLabel(item.providerCreatedAt) : "Provider time unavailable"}</small><p>{item.message}</p></span><code>{item.externalCommentId}</code></div>)}</div> : <EmptyState title="No synchronized comments" description="Use Sync comments on a provider-accepted calendar entry. Only one bounded provider page is read per deliberate synchronization." />}
        </Panel>
      </> : null}
    </div>
  );
}
