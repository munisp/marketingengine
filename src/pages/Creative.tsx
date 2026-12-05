import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Download, ExternalLink, FileUp, Heart, ImageIcon, Plus, Sparkles, Trash2 } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Modal, Notice, PageTitle, Panel, StatusBadge, Localized } from "@/components/product/ui";
import { dateLabel, titleCase } from "@/lib/format";

type Tab = "concepts" | "swipe" | "runs" | "files";
type FlyerRatio = "1:1" | "4:5" | "9:16";

/** Reads "Headline: …" style lines from an AI ad idea so the flyer form starts filled in. */
function briefLine(prompt: string, label: string) {
  const match = prompt.match(new RegExp(`^${label}:\\s*(.+)$`, "im"));
  return match?.[1]?.trim() ?? "";
}

function FlyerThumb({ workspaceId, fileKey, name }: { workspaceId: number; fileKey: string; name: string }) {
  const url = trpc.storage.url.useQuery({ workspaceId, key: fileKey }, { staleTime: 5 * 60_000 });
  if (!url.data?.url) return <span className="flyer-thumb flyer-thumb-empty" />;
  return <a className="flyer-thumb" href={url.data.url} target="_blank" rel="noreferrer" title={`Open ${name}`}><img src={url.data.url} alt={name} loading="lazy" /></a>;
}

export default function Creative() {
  const { workspaceId, canWrite, isAuthenticated, user, workspace } = useWorkspace();
  const utils = trpc.useUtils();
  const query = trpc.creative.list.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null });
  const campaigns = trpc.workspace.campaigns.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null });
  const files = trpc.storage.list.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: isAuthenticated && workspaceId !== null, retry: false });
  const [tab, setTab] = useState<Tab>("concepts");
  const [createOpen, setCreateOpen] = useState(false);
  const [swipeOpen, setSwipeOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadCreativeId, setUploadCreativeId] = useState<number | undefined>();
  const [assetError, setAssetError] = useState("");
  const [reviewId, setReviewId] = useState<number | null>(null);
  const [title, setTitle] = useState("");
  const [format, setFormat] = useState<"static" | "ugc" | "video" | "email" | "landing_page">("static");
  const [campaignId, setCampaignId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [message, setMessage] = useState("");
  const [reviewStatus, setReviewStatus] = useState<"draft" | "in_review" | "approved" | "published" | "archived">("in_review");
  const [rightsStatus, setRightsStatus] = useState<"unknown" | "cleared" | "restricted">("unknown");
  const [reviewNotes, setReviewNotes] = useState("");
  const [scores, setScores] = useState([80, 75, 80, 85, 80]);
  const [swipeTitle, setSwipeTitle] = useState("");
  const [swipePlatform, setSwipePlatform] = useState("Meta reference");
  const [swipeUrl, setSwipeUrl] = useState("");
  const [swipeTags, setSwipeTags] = useState("hook, saas");
  const [swipeRights, setSwipeRights] = useState("Reference only. Obtain asset rights before reuse.");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [flyerFor, setFlyerFor] = useState<number | null>(null);
  const [flyer, setFlyer] = useState({ aspectRatio: "1:1" as FlyerRatio, brandName: "", headline: "", body: "", callToAction: "", link: "", primaryColor: "#102A43", accentColor: "#F4B942", picturePrompt: "", logoKey: "" });
  const invalidate = async () => { await utils.creative.list.invalidate(); };
  const create = trpc.creative.create.useMutation({ onSuccess: async () => { await invalidate(); setCreateOpen(false); setTitle(""); setPrompt(""); setMessage("Human creative brief saved as a draft. No media was generated."); } });
  const review = trpc.creative.review.useMutation({ onSuccess: async () => { await invalidate(); setReviewId(null); setMessage("Creative review and rights decision recorded."); } });
  const addSwipe = trpc.creative.addSwipe.useMutation({ onSuccess: async () => { await invalidate(); setSwipeOpen(false); setSwipeTitle(""); setSwipeUrl(""); setMessage("Swipe reference saved with its rights note."); } });
  const favorite = trpc.creative.toggleSwipe.useMutation({ onSuccess: invalidate });
  const upload = trpc.storage.upload.useMutation({ onSuccess: async () => { await Promise.all([files.refetch(), invalidate()]); setUploadOpen(false); setSelectedFile(null); setMessage("Asset uploaded to object storage. Only its object key was persisted."); } });
  const remove = trpc.storage.remove.useMutation({ onSuccess: async () => { await Promise.all([files.refetch(), invalidate()]); setMessage("Asset and its workspace ownership record were deleted."); } });
  const makeFlyer = trpc.creative.makeFlyer.useMutation({ onSuccess: async () => { await files.refetch(); setFlyerFor(null); setMessage("Flyer made and saved with this idea. Open it from the card or the Assets tab."); } });
  const openFlyer = (id: number) => {
    const row = query.data?.creatives.find((item) => item.creative.id === id)?.creative;
    if (!row) return;
    const prompt = row.prompt ?? "";
    setFlyerFor(id);
    setFlyer((current) => ({
      ...current,
      brandName: current.brandName || (workspace?.name ?? ""),
      headline: briefLine(prompt, "Headline") || row.title,
      body: briefLine(prompt, "Body"),
      callToAction: (briefLine(prompt, "Call to action") || current.callToAction || "Learn more").replace(/[.!]+$/, "").slice(0, 40),
      link: current.link || (workspace?.brandUrl ?? ""),
      picturePrompt: briefLine(prompt, "Visual") || briefLine(prompt, "Picture") || prompt.slice(0, 600),
    }));
  };
  const openAsset = async (key: string) => {
    if (!workspaceId) return;
    setAssetError("");
    try {
      const result = await utils.storage.url.fetch({ workspaceId, key });
      window.open(result.url, "_blank", "noopener,noreferrer");
    } catch (error) {
      setAssetError(error instanceof Error ? error.message : "The short-lived asset URL could not be created.");
    }
  };
  const openReview = (id: number) => {
    const row = query.data?.creatives.find((item) => item.creative.id === id)?.creative;
    if (!row) return;
    setReviewId(id);
    setReviewStatus(row.status);
    setRightsStatus(row.rightsStatus);
    setReviewNotes(row.reviewNotes ?? "Reviewed against the supplied brief and evidence.");
    setScores([row.clarityScore ?? 80, row.evidenceScore ?? 75, row.distinctivenessScore ?? 80, row.brandScore ?? 85, row.landingMatchScore ?? 80]);
  };
  if (query.isLoading) return <LoadingState />;
  if (query.error) return <ErrorState error={query.error} />;
  const data = query.data;
  const reviewedCreative = data?.creatives.find((row) => row.creative.id === reviewId)?.creative;
  const submitFile = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId || !selectedFile) return;
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = String(reader.result).split(",")[1];
      if (base64) upload.mutate({ workspaceId, name: selectedFile.name, contentBase64: base64, contentType: selectedFile.type || "application/octet-stream", creativeId: uploadCreativeId });
    };
    reader.readAsDataURL(selectedFile);
  };
  return (
    <div className="page-stack">
      <PageTitle eyebrow="Creative operations" title="Research. Create. Review." description="Concepts, prompts, UGC stages, rights, review scores and object-key assets stay in one tenant-scoped run ledger." actions={<><Link to="/automations" className="action-button action-secondary"><Sparkles className="size-4" /><Localized text="Get AI ad ideas" /></Link><ActionButton onClick={() => setCreateOpen(true)} disabled={!canWrite}><Plus className="size-4" />New brief</ActionButton></>} />
      {message ? <Notice tone="success" title="Creative updated">{message}</Notice> : null}
      {!canWrite ? <Notice title="Review mode">The public demo is read-only. Sign in to create briefs, upload assets or record reviews in your own workspace.</Notice> : null}
      <div className="tab-list" role="tablist" aria-label="Creative workspace views">{(["concepts", "swipe", "runs", "files"] as Tab[]).map((value) => <button key={value} role="tab" aria-selected={tab === value} className={tab === value ? "tab-active" : ""} onClick={() => setTab(value)}>{value === "concepts" ? `Ad ideas (${data?.creatives.length ?? 0})` : value === "swipe" ? `Saved competitor ads (${data?.swipe.length ?? 0})` : value === "runs" ? `AI run history (${data?.runs.length ?? 0})` : `Assets (${files.data?.length ?? 0})`}</button>)}</div>
      {tab === "concepts" ? <div className="creative-grid">{data?.creatives.map(({ creative, campaignName, ownerName }) => <Panel as="article" key={creative.id} className="creative-card"><div className="creative-card-top"><span className="format-label">{titleCase(creative.format)}</span><StatusBadge value={creative.status} /></div><h2>{creative.title}</h2><p>{creative.prompt}</p><dl><div><dt>Campaign</dt><dd>{campaignName ?? "Unassigned"}</dd></div><div><dt>Owner</dt><dd>{ownerName ?? "Unassigned"}</dd></div><div><dt>Rights</dt><dd><StatusBadge value={creative.rightsStatus} /></dd></div></dl>{creative.clarityScore !== null ? <div className="score-row"><span>Clarity <strong>{creative.clarityScore}</strong></span><span>Evidence <strong>{creative.evidenceScore}</strong></span><span>Brand <strong>{creative.brandScore}</strong></span></div> : null}<details><summary>Concept and review detail</summary><pre>{JSON.stringify(creative.concept, null, 2)}</pre><p>{creative.reviewNotes ?? "No review notes recorded."}</p></details><div className="card-actions"><ActionButton variant="secondary" onClick={() => openReview(creative.id)} disabled={!canWrite}>Score this idea</ActionButton><ActionButton variant="secondary" onClick={() => openFlyer(creative.id)} disabled={!canWrite}><ImageIcon className="size-4" />Make a flyer</ActionButton><ActionButton variant="ghost" onClick={() => { setUploadCreativeId(creative.id); setUploadOpen(true); }} disabled={!canWrite}><FileUp className="size-4" />Upload file</ActionButton></div>{workspaceId && files.data?.some((file) => file.creativeId === creative.id && file.fileName.startsWith("flyer-")) ? <div className="flyer-row">{files.data.filter((file) => file.creativeId === creative.id && file.fileName.startsWith("flyer-")).map((file) => <FlyerThumb key={file.key} workspaceId={workspaceId} fileKey={file.key} name={file.fileName} />)}</div> : null}</Panel>)}</div> : null}
      {tab === "concepts" && data?.creatives.length === 0 ? <EmptyState title="No creative briefs" description="Start with a human brief or generate five evidence-bound concepts with AI." /> : null}
      {tab === "swipe" ? <><div className="section-action-row"><p>References keep source, rights, tags and performance caveats attached.</p><ActionButton variant="secondary" onClick={() => setSwipeOpen(true)} disabled={!canWrite}><Plus className="size-4" />Add reference</ActionButton></div><div className="creative-grid">{data?.swipe.map(({ item, creatorName }) => <Panel as="article" key={item.id} className="creative-card"><div className="creative-card-top"><span className="format-label">{item.platform}</span><button className={item.isFavorite ? "favorite favorite-active" : "favorite"} onClick={() => workspaceId && favorite.mutate({ workspaceId, itemId: item.id, favorite: !item.isFavorite })} disabled={!canWrite} aria-label={item.isFavorite ? "Remove favorite" : "Mark favorite"}><Heart className="size-4" fill={item.isFavorite ? "currentColor" : "none"} /></button></div><h2>{item.title}</h2><div className="tag-row">{item.tags.map((tag) => <span key={tag}>{tag}</span>)}</div><p>{item.notes}</p><dl><div><dt>Performance</dt><dd>{item.performanceNote}</dd></div><div><dt>Rights</dt><dd>{item.rightsNote}</dd></div><div><dt>Added by</dt><dd>{creatorName}</dd></div></dl><a className="text-link" href={item.sourceUrl} target="_blank" rel="noreferrer">Open source reference<ExternalLink className="size-3.5" /></a></Panel>)}</div></> : null}
      {tab === "runs" ? <Panel><div className="panel-heading"><div><span className="eyebrow">Agent provenance</span><h2>Runs, models and honest outcomes</h2></div></div><div className="table-scroll"><table><thead><tr><th>Run</th><th>Creator</th><th>Status</th><th>Model</th><th>Created</th><th>Output</th></tr></thead><tbody>{data?.runs.map(({ run, creatorName }) => <tr key={run.id}><td><strong>{titleCase(run.kind)}</strong><small>#{run.id}</small></td><td>{creatorName}</td><td><StatusBadge value={run.status} /></td><td>{run.modelId ?? "Seeded / no model call"}</td><td>{dateLabel(run.createdAt)}</td><td><details><summary>Inspect</summary><pre>{JSON.stringify(run.output ?? run.error, null, 2)}</pre></details></td></tr>)}</tbody></table></div></Panel> : null}
      {tab === "files" ? <><div className="section-action-row"><p>Object keys persist; short-lived URLs are minted only when opened. Files up to 25 MB.</p><ActionButton variant="secondary" onClick={() => { setUploadCreativeId(undefined); setUploadOpen(true); }} disabled={!canWrite}><FileUp className="size-4" />Upload asset</ActionButton></div>{!isAuthenticated ? <Notice title="Sign in to see file details">Only members of this workspace can see file details.</Notice> : <Panel>{files.data?.length ? <div className="table-scroll"><table><thead><tr><th>File</th><th>Type</th><th>Size</th><th>Uploaded</th><th>Actions</th></tr></thead><tbody>{files.data.map((file) => <tr key={file.id}><td><strong>{file.fileName}</strong><small className="key-text">{file.key}</small></td><td>{file.contentType}</td><td>{(file.size / 1024).toFixed(1)} KB</td><td>{dateLabel(file.createdAt)}</td><td><div className="inline-actions"><button className="icon-button" onClick={() => void openAsset(file.key)} title="Open short-lived asset URL" aria-label={`Open ${file.fileName}`}><Download className="size-4" /></button><button className="icon-button" onClick={() => { if (workspaceId && window.confirm(`Delete ${file.fileName}?`)) remove.mutate({ workspaceId, key: file.key }); }} disabled={!canWrite} title="Delete asset" aria-label={`Delete ${file.fileName}`}><Trash2 className="size-4" /></button></div></td></tr>)}</tbody></table></div> : <EmptyState title="No stored assets" description="Upload a creative file through the authenticated, workspace-checked storage path." />}</Panel>}</> : null}
      {create.error || review.error || addSwipe.error || upload.error || remove.error || makeFlyer.error || assetError ? <Notice tone="error" title="Creative operation failed">{assetError || (create.error ?? review.error ?? addSwipe.error ?? upload.error ?? remove.error ?? makeFlyer.error)?.message}</Notice> : null}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="New human creative brief" description="This saves a brief only. AI and media providers run through separate, visible workflows."><form className="form-stack" onSubmit={(event) => { event.preventDefault(); if (workspaceId) create.mutate({ workspaceId, title, format, campaignId: campaignId ? Number(campaignId) : undefined, prompt }); }}><Field label="Title"><input required minLength={3} value={title} onChange={(event) => setTitle(event.target.value)} /></Field><div className="form-two"><Field label="Format"><select value={format} onChange={(event) => setFormat(event.target.value as typeof format)}>{["static", "ugc", "video", "email", "landing_page"].map((value) => <option key={value} value={value}>{titleCase(value)}</option>)}</select></Field><Field label="Campaign"><select value={campaignId} onChange={(event) => setCampaignId(event.target.value)}><option value="">Unassigned</option>{campaigns.data?.map(({ campaign }) => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}</select></Field></div><Field label="Brief and supplied evidence"><textarea required minLength={10} rows={6} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Audience, pain point, substantiated product evidence, landing-page promise…" /></Field><div className="modal-actions"><ActionButton type="button" variant="ghost" onClick={() => setCreateOpen(false)}>Cancel</ActionButton><ActionButton type="submit" loading={create.isPending}>Save draft</ActionButton></div></form></Modal>
      <Modal open={reviewId !== null} onClose={() => setReviewId(null)} title={`Review · ${reviewedCreative?.title ?? "Creative"}`} description="Approval and publication require cleared rights and a second workspace member who does not own the creative. Scores guide review; they do not predict performance." wide><form className="form-stack" onSubmit={(event) => { event.preventDefault(); if (workspaceId && reviewId) review.mutate({ workspaceId, creativeId: reviewId, status: reviewStatus, rightsStatus, reviewNotes, clarityScore: scores[0]!, evidenceScore: scores[1]!, distinctivenessScore: scores[2]!, brandScore: scores[3]!, landingMatchScore: scores[4]! }); }}><div className="form-two"><Field label="Workflow status"><select value={reviewStatus} onChange={(event) => setReviewStatus(event.target.value as typeof reviewStatus)}>{["draft", "in_review", "approved", "published", "archived"].map((value) => <option key={value}>{value}</option>)}</select></Field><Field label="Rights status"><select value={rightsStatus} onChange={(event) => setRightsStatus(event.target.value as typeof rightsStatus)}>{["unknown", "cleared", "restricted"].map((value) => <option key={value}>{value}</option>)}</select></Field></div><div className="score-input-grid">{["Clarity", "Evidence", "Distinctiveness", "Brand fit", "Landing match"].map((label, index) => <Field key={label} label={label}><input type="number" min="0" max="100" value={scores[index]} onChange={(event) => setScores(scores.map((score, position) => position === index ? Number(event.target.value) : score))} /></Field>)}</div><Field label="Review notes"><textarea required minLength={4} rows={5} value={reviewNotes} onChange={(event) => setReviewNotes(event.target.value)} /></Field><div className="modal-actions"><ActionButton type="button" variant="ghost" onClick={() => setReviewId(null)}>Cancel</ActionButton><ActionButton type="submit" loading={review.isPending} disabled={["approved", "published"].includes(reviewStatus) && reviewedCreative?.ownerId === user?.id && user?.role !== "admin"}>Record review</ActionButton></div></form></Modal>
      <Modal open={swipeOpen} onClose={() => setSwipeOpen(false)} title="Add a swipe reference" description="Save the provenance and rights boundary with the inspiration."><form className="form-stack" onSubmit={(event) => { event.preventDefault(); if (workspaceId) addSwipe.mutate({ workspaceId, title: swipeTitle, platform: swipePlatform, sourceUrl: swipeUrl, tags: swipeTags.split(",").map((tag) => tag.trim()).filter(Boolean), rightsNote: swipeRights }); }}><Field label="Title"><input required minLength={3} value={swipeTitle} onChange={(event) => setSwipeTitle(event.target.value)} /></Field><div className="form-two"><Field label="Platform"><input required value={swipePlatform} onChange={(event) => setSwipePlatform(event.target.value)} /></Field><Field label="Tags"><input value={swipeTags} onChange={(event) => setSwipeTags(event.target.value)} /></Field></div><Field label="Source URL"><input required type="url" value={swipeUrl} onChange={(event) => setSwipeUrl(event.target.value)} placeholder="https://" /></Field><Field label="Rights note"><textarea required minLength={4} rows={3} value={swipeRights} onChange={(event) => setSwipeRights(event.target.value)} /></Field><div className="modal-actions"><ActionButton type="button" variant="ghost" onClick={() => setSwipeOpen(false)}>Cancel</ActionButton><ActionButton type="submit" loading={addSwipe.isPending}>Save reference</ActionButton></div></form></Modal>
      <Modal open={flyerFor !== null} onClose={() => setFlyerFor(null)} title="Make a flyer" description="An AI picture on top, your words in your brand colours below. Takes about 10 seconds. Check every word before you share it." wide><form className="form-stack" onSubmit={(event) => { event.preventDefault(); if (workspaceId && flyerFor) makeFlyer.mutate({ workspaceId, creativeId: flyerFor, ...flyer, logoKey: flyer.logoKey || undefined }); }}>
        <div className="form-two"><Field label="Shape"><select value={flyer.aspectRatio} onChange={(event) => setFlyer({ ...flyer, aspectRatio: event.target.value as FlyerRatio })}><option value="1:1">Square (1:1), feed posts</option><option value="4:5">Portrait (4:5), feed ads</option><option value="9:16">Tall (9:16), Status and Stories</option></select></Field><Field label="Brand name"><input required maxLength={60} value={flyer.brandName} onChange={(event) => setFlyer({ ...flyer, brandName: event.target.value })} /></Field></div>
        <Field label="Headline"><input required minLength={3} maxLength={140} value={flyer.headline} onChange={(event) => setFlyer({ ...flyer, headline: event.target.value })} /></Field>
        <Field label="Supporting line" hint="Optional. One or two short sentences."><textarea rows={2} maxLength={400} value={flyer.body} onChange={(event) => setFlyer({ ...flyer, body: event.target.value })} /></Field>
        <div className="form-two"><Field label="Button text"><input required minLength={2} maxLength={40} value={flyer.callToAction} onChange={(event) => setFlyer({ ...flyer, callToAction: event.target.value })} /></Field><Field label="Link shown"><input required minLength={3} maxLength={200} value={flyer.link} onChange={(event) => setFlyer({ ...flyer, link: event.target.value })} placeholder="yourshop.com" /></Field></div>
        <div className="form-two"><Field label="Main colour"><input type="color" value={flyer.primaryColor} onChange={(event) => setFlyer({ ...flyer, primaryColor: event.target.value.toUpperCase() })} /></Field><Field label="Accent colour"><input type="color" value={flyer.accentColor} onChange={(event) => setFlyer({ ...flyer, accentColor: event.target.value.toUpperCase() })} /></Field></div>
        <Field label="Picture" hint="Describe the photo you want. People in it are AI-made, not real customers."><textarea required minLength={10} maxLength={1500} rows={3} value={flyer.picturePrompt} onChange={(event) => setFlyer({ ...flyer, picturePrompt: event.target.value })} /></Field>
        <Field label="Logo" hint="Optional: a PNG or JPEG you uploaded in Assets."><select value={flyer.logoKey} onChange={(event) => setFlyer({ ...flyer, logoKey: event.target.value })}><option value="">No logo</option>{files.data?.filter((file) => /^image\/(png|jpeg|webp)$/.test(file.contentType) && !file.fileName.startsWith("flyer-")).map((file) => <option key={file.key} value={file.key}>{file.fileName}</option>)}</select></Field>
        <div className="modal-actions"><ActionButton type="button" variant="ghost" onClick={() => setFlyerFor(null)}>Cancel</ActionButton><ActionButton type="submit" loading={makeFlyer.isPending}>Make flyer</ActionButton></div></form></Modal>
      <Modal open={uploadOpen} onClose={() => setUploadOpen(false)} title="Upload a creative asset" description="The server checks workspace access and file ownership. Object storage use consumes the site owner's quota."><form className="form-stack" onSubmit={submitFile}><Field label="Creative file" hint="Images, video, audio and documents are supported; maximum 25 MB."><input required type="file" onChange={(event) => setSelectedFile(event.target.files?.[0] ?? null)} /></Field>{selectedFile ? <p className="selection-copy">{selectedFile.name} · {(selectedFile.size / 1024 / 1024).toFixed(2)} MB</p> : null}<div className="modal-actions"><ActionButton type="button" variant="ghost" onClick={() => setUploadOpen(false)}>Cancel</ActionButton><ActionButton type="submit" loading={upload.isPending} disabled={!selectedFile || selectedFile.size > 25 * 1024 * 1024}>Upload to object storage</ActionButton></div></form></Modal>
    </div>
  );
}
