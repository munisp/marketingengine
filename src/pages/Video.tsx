import { useState } from "react";
import {
  Clapperboard,
  Download,
  Plus,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { Link } from "react-router";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import {
  ActionButton,
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  Modal,
  Notice,
  PageTitle,
  Panel,
  StatusBadge,
} from "@/components/product/ui";
import { dateLabel, titleCase } from "@/lib/format";
import { LikenessLibrary } from "@/components/product/likeness-library";
import { defaultVoiceId, findVoice, narrationLanguageNames, presenterLooks, voiceChoices, type NarrationLanguage } from "@contracts/voices";

type Stage =
  | "image"
  | "avatar"
  | "voice"
  | "transcription"
  | "motion_edit"
  | "final_render";
type Ratio = "9:16" | "16:9" | "1:1" | "4:5";

// MEDIA_BACKEND=local on the server: voice, image cards and the final render are made on our
// own machines, and the final render is composed from the storyboard (no source asset).
const LOCAL_MEDIA = import.meta.env.VITE_MEDIA_BACKEND === "local";
const SOURCE_REQUIRED = LOCAL_MEDIA
  ? ["avatar", "transcription", "motion_edit"]
  : ["transcription", "motion_edit", "final_render"];

/** Older storyboards (and reused runs) carry the AI run's token usage, which is not something to edit. */
function withoutUsage(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const rest = { ...(value as Record<string, unknown>) };
  delete rest.usage;
  return rest;
}

/** One presenter version; clicking it makes it the presenter photo. */
function PresenterChoice({ workspaceId, fileKey, index, selected, onPick }: { workspaceId: number; fileKey: string; index: number; selected: boolean; onPick: () => void }) {
  const url = trpc.storage.url.useQuery({ workspaceId, key: fileKey }, { staleTime: 10 * 60_000, retry: false });
  return (
    <button type="button" className={selected ? "presenter-choice presenter-choice-selected" : "presenter-choice"} onClick={onPick} aria-pressed={selected} title={`Use version ${index + 1}`}>
      {url.data?.url ? <img src={url.data.url} alt={`Presenter version ${index + 1}`} /> : <span className="presenter-choice-empty" />}
      <small>{selected ? "Chosen" : `Version ${index + 1}`}</small>
    </button>
  );
}

const VOICE_LANGUAGES: NarrationLanguage[] = ["en", "pcm", "yo", "ig", "ha"];

const LOOK_PRESETS = [
  { label: "Business suit, modern office", text: "wearing a smart navy business suit, in a bright modern office" },
  { label: "Ankara outfit, sunny street", text: "wearing a colourful ankara print outfit, outdoors on a sunny Lagos street" },
  { label: "Casual, bright café", text: "wearing a plain casual t-shirt, sitting in a bright café" },
  { label: "Traditional attire, celebration", text: "wearing elegant Nigerian traditional attire, at a festive celebration" },
  { label: "Shop owner, behind the counter", text: "wearing a neat shirt with a shop apron, standing behind the counter of a small shop with shelves of goods" },
];

function finalSpecTemplate(storyboardText: string, ratio: Ratio): string {
  let scenes: Array<{
    number?: number;
    narration?: string;
    durationSeconds?: number;
  }> = [];
  try {
    const parsed = JSON.parse(storyboardText) as { scenes?: typeof scenes };
    scenes = Array.isArray(parsed.scenes) ? parsed.scenes : [];
  } catch {
    /* The existing storyboard editor reports malformed JSON before saving. */
  }
  const dimensions = {
    "9:16": [1080, 1920],
    "16:9": [1920, 1080],
    "1:1": [1080, 1080],
    "4:5": [1080, 1350],
  }[ratio];
  return JSON.stringify(
    {
      sceneCoverage: scenes.map((scene, index) => scene.number ?? index + 1),
      captions: {
        language: "en",
        text: scenes
          .map(scene => scene.narration ?? "")
          .filter(Boolean)
          .join("\n"),
        burnedIn: true,
      },
      accessibility: {
        contrastChecked: false,
        textReadable: false,
        audioDescription:
          "Describe the visual information and confirm it during final review.",
      },
      metadata: {
        durationSeconds:
          scenes.reduce(
            (total, scene) => total + (scene.durationSeconds ?? 0),
            0
          ) || 15,
        width: dimensions[0],
        height: dimensions[1],
        frameRate: 30,
      },
    },
    null,
    2
  );
}

export default function Video() {
  const { workspaceId, canWrite, isAdmin, isAuthenticated } = useWorkspace();
  const utils = trpc.useUtils();
  const query = trpc.video.list.useQuery(
    { workspaceId: workspaceId ?? 0 },
    { enabled: workspaceId !== null }
  );
  const files = trpc.storage.list.useQuery(
    { workspaceId: workspaceId ?? 0 },
    { enabled: isAuthenticated && workspaceId !== null, retry: false }
  );
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [runOpen, setRunOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [title, setTitle] = useState("");
  const [sourceContent, setSourceContent] = useState("");
  const [aspectRatio, setAspectRatio] = useState<Ratio>("9:16");
  const [storyboard, setStoryboard] = useState("");
  const [rightsStatus, setRightsStatus] = useState<
    "unknown" | "cleared" | "restricted"
  >("unknown");
  const [stage, setStage] = useState<Stage>("image");
  const [prompt, setPrompt] = useState("");
  const [sourceStorageKey, setSourceStorageKey] = useState("");
  const [renderSpec, setRenderSpec] = useState("");
  const [presenterLook, setPresenterLook] = useState(presenterLooks[0]!.id);
  const [presenterDescription, setPresenterDescription] = useState(presenterLooks[0]!.description);
  const [presenterKeys, setPresenterKeys] = useState<string[]>([]);
  const [voiceId, setVoiceId] = useState(() => {
    try {
      const saved = localStorage.getItem("me-voice");
      return saved?.startsWith("clone:") ? saved : findVoice(saved).id;
    } catch {
      return defaultVoiceId;
    }
  });
  const [translate, setTranslate] = useState(true);
  const [faceLikenessId, setFaceLikenessId] = useState<number | null>(null);
  const [lookText, setLookText] = useState(LOOK_PRESETS[0]!.text);
  const [lookJobId, setLookJobId] = useState<string | null>(null);
  const makeLooks = trpc.video.makeLooks.useMutation({ onSuccess: result => setLookJobId(result.jobId) });
  const lookJob = trpc.video.lookJob.useQuery(
    { workspaceId: workspaceId ?? 0, jobId: lookJobId ?? "00000000-0000-0000-0000-000000000000" },
    { enabled: workspaceId !== null && lookJobId !== null, refetchInterval: query => (query.state.data?.status === "running" || !query.state.data ? 5000 : false) }
  );
  const likenessList = trpc.likeness.list.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null && isAuthenticated, retry: false });
  const clonedVoices = (likenessList.data ?? []).filter(item => item.kind === "voice" && item.status === "approved");
  const realFaces = (likenessList.data ?? []).filter(item => item.kind === "face" && item.status === "approved");
  const [sampleUrl, setSampleUrl] = useState<{ voiceId: string; url: string } | null>(null);
  const isClone = voiceId.startsWith("clone:");
  const voice = isClone ? { ...findVoice("ng-en-idera"), language: "en" as NarrationLanguage, gender: "woman" as const } : findVoice(voiceId);
  const chooseVoice = (id: string) => {
    setVoiceId(id);
    setSampleUrl(null);
    try {
      localStorage.setItem("me-voice", id);
    } catch {
      /* remembered for this visit only */
    }
  };
  const [finalRunId, setFinalRunId] = useState(0);
  const [captionsConfirmed, setCaptionsConfirmed] = useState(false);
  const [accessibilityConfirmed, setAccessibilityConfirmed] = useState(false);
  const selected =
    query.data?.projects.find(project => project.id === selectedId) ?? null;
  const invalidate = async () => {
    await utils.video.list.invalidate();
  };
  const makePresenter = trpc.video.makePresenter.useMutation({
    onSuccess: async result => {
      await files.refetch();
      setPresenterKeys(result.photos.map(photo => photo.key));
      setSourceStorageKey(result.key);
    },
  });
  const voiceSample = trpc.video.voiceSample.useMutation({
    onSuccess: result => {
      setSampleUrl({ voiceId: result.voiceId, url: result.dataUrl });
      void new Audio(result.dataUrl).play().catch(() => undefined);
    },
  });
  const create = trpc.video.create.useMutation({
    onSuccess: async result => {
      await invalidate();
      setCreateOpen(false);
      setSelectedId(result.id);
      setMessage(
        "Video source project created. No storyboard or media was generated."
      );
    },
  });
  const save = trpc.video.save.useMutation({
    onSuccess: async () => {
      await invalidate();
      setMessage("Source and human-edited storyboard saved.");
    },
  });
  const generate = trpc.video.generateStoryboard.useMutation({
    onSuccess: async result => {
      await invalidate();
      if (result.output) setStoryboard(JSON.stringify(withoutUsage(result.output), null, 2));
      setMessage(
        `AI storyboard ${result.reused ? "reused from its idempotent run" : "generated"}. Human and rights review remain mandatory.`
      );
    },
  });
  const review = trpc.video.review.useMutation({
    onSuccess: async () => {
      await invalidate();
      setMessage("Independent video review and rights decision recorded.");
    },
  });
  const startRun = trpc.video.startRun.useMutation({
    onSuccess: async result => {
      await invalidate();
      setRunOpen(false);
      setMessage(
        result.run?.status === "completed"
          ? "Provider media completed and was persisted by object key."
          : result.run?.status === "queued"
            ? `Provider accepted task ${result.run.externalRunId}. Refresh its real status; no media completion is claimed yet.`
            : (result.run?.error ?? "Media run did not complete.")
      );
    },
  });
  const refreshRun = trpc.video.refreshRun.useMutation({
    onSuccess: async run => {
      await invalidate();
      setMessage(
        run?.status === "completed"
          ? "Provider output completed and persisted."
          : run?.status === "running"
            ? "The provider job is still running. No new generation was submitted."
            : (run?.error ?? "Media status refreshed.")
      );
    },
  });
  const complete = trpc.video.complete.useMutation({
    onSuccess: async () => {
      await invalidate();
      setMessage(
        "Video project completed after real output and active-job checks."
      );
    },
  });

  const selectProject = (projectId: number) => {
    setSelectedId(projectId);
    const project = query.data?.projects.find(item => item.id === projectId);
    if (!project) return;
    setTitle(project.title);
    setSourceContent(project.sourceContent);
    setAspectRatio(project.aspectRatio as Ratio);
    setStoryboard(
      project.storyboard ? JSON.stringify(withoutUsage(project.storyboard), null, 2) : ""
    );
    setRightsStatus(project.rightsStatus as typeof rightsStatus);
  };

  if (query.isLoading)
    return <LoadingState label="Loading video production ledger…" />;
  if (query.error) return <ErrorState error={query.error} />;
  const projects = query.data?.projects ?? [];
  const runs = query.data?.runs ?? [];
  const selectedRuns = runs.filter(run => run.projectId === selectedId);
  const finalRuns = selectedRuns.filter(
    run =>
      run.stage === "final_render" &&
      run.status === "completed" &&
      run.storageKey
  );
  const activeError =
    create.error ??
    save.error ??
    generate.error ??
    review.error ??
    complete.error;
  const openAsset = async (key: string) => {
    if (!workspaceId) return;
    const result = await utils.storage.url.fetch({ workspaceId, key });
    window.open(result.url, "_blank", "noopener,noreferrer");
  };
  const saveProject = (status?: "draft" | "in_review" | "archived") => {
    if (!workspaceId || !selected) return;
    let parsed: Record<string, unknown> | undefined;
    if (storyboard.trim()) {
      try {
        parsed = JSON.parse(storyboard) as Record<string, unknown>;
      } catch {
        setMessage("Storyboard edits must be valid JSON before saving.");
        return;
      }
    }
    save.mutate({
      workspaceId,
      projectId: selected.id,
      title,
      sourceContent,
      aspectRatio,
      storyboard: parsed,
      status,
    });
  };

  return (
    <div className="page-stack">
      <PageTitle
        eyebrow="Post-to-video production"
        title="Approved content into auditable media runs."
        description="The AI creates an editable storyboard; a second administrator clears rights before any billable image, avatar, voice, transcription or motion-edit request. Object keys persist instead of expiring media URLs."
        actions={
          <ActionButton
            onClick={() => setCreateOpen(true)}
            disabled={!canWrite}
          >
            <Plus className="size-4" />
            New video project
          </ActionButton>
        }
      />
      {!canWrite ? (
        <Notice title="Read-only production archive">
          Sign in to create projects or make videos in your own workspace.
        </Notice>
      ) : null}
      {message ? (
        <Notice tone="info" title="Video updated">
          {message}
        </Notice>
      ) : null}
      {activeError ? (
        <Notice tone="error" title="Video operation did not complete">
          {activeError.message}
        </Notice>
      ) : null}
      <div className="seo-content-layout">
        <Panel>
          <div className="panel-heading">
            <div>
              <span className="eyebrow">
                Source → storyboard → rights → production
              </span>
              <h2>Video projects</h2>
            </div>
            <Clapperboard className="size-5 text-[var(--cyan)]" />
          </div>
          {projects.length ? (
            <div className="archive-list">
              {projects.map(project => (
                <button
                  key={project.id}
                  className={
                    project.id === selectedId
                      ? "archive-row archive-selected"
                      : "archive-row"
                  }
                  onClick={() => selectProject(project.id)}
                >
                  <span>
                    <strong>{project.title}</strong>
                    <small>
                      {project.aspectRatio} · {project.rightsStatus} rights
                    </small>
                  </span>
                  <StatusBadge value={project.status} />
                  <span className="archive-metric">
                    {
                      runs.filter(
                        run =>
                          run.projectId === project.id &&
                          run.status === "completed"
                      ).length
                    }{" "}
                    completed outputs
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <EmptyState
              title="No video projects"
              description="Add at least 30 characters of owned or approved source content to begin."
            />
          )}
        </Panel>
        <Panel className="sticky-inspector">
          {selected ? (
            <>
              <div className="panel-heading">
                <div>
                  <span className="eyebrow">
                    Production inspector · #{selected.id}
                  </span>
                  <h2>{selected.title}</h2>
                </div>
                <StatusBadge value={selected.status} />
              </div>
              <div className="inspector-actions">
                <ActionButton
                  variant="secondary"
                  onClick={() =>
                    workspaceId &&
                    generate.mutate({
                      workspaceId,
                      projectId: selected.id,
                      idempotencyKey: crypto.randomUUID(),
                    })
                  }
                  loading={generate.isPending}
                  disabled={!canWrite}
                >
                  <Sparkles className="size-4" />
                  AI storyboard
                </ActionButton>
                <ActionButton
                  onClick={() => setRunOpen(true)}
                  disabled={
                    !canWrite ||
                    !["approved", "in_production"].includes(selected.status)
                  }
                >
                  <Plus className="size-4" />
                  Make media
                </ActionButton>
              </div>
              <form
                className="form-stack"
                onSubmit={event => {
                  event.preventDefault();
                  saveProject("in_review");
                }}
              >
                <Field label="Title">
                  <input
                    required
                    value={title}
                    onChange={event => setTitle(event.target.value)}
                    disabled={!canWrite}
                  />
                </Field>
                <Field label="Aspect ratio">
                  <select
                    value={aspectRatio}
                    onChange={event =>
                      setAspectRatio(event.target.value as Ratio)
                    }
                    disabled={!canWrite}
                  >
                    {["9:16", "16:9", "1:1", "4:5"].map(value => (
                      <option key={value}>{value}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Approved source content">
                  <textarea
                    required
                    minLength={30}
                    rows={7}
                    value={sourceContent}
                    onChange={event => setSourceContent(event.target.value)}
                    disabled={!canWrite}
                  />
                </Field>
                <Field
                  label="Human-editable storyboard JSON"
                  hint="Edit scenes, narration, visual prompts, accessibility and rights notes. Invalid JSON is rejected before saving."
                >
                  <textarea
                    rows={15}
                    value={storyboard}
                    onChange={event => setStoryboard(event.target.value)}
                    disabled={!canWrite}
                    placeholder="Generate a storyboard or paste a reviewed storyboard object."
                  />
                </Field>
                <div className="card-actions">
                  <ActionButton
                    type="button"
                    variant="secondary"
                    onClick={() => saveProject()}
                    loading={save.isPending}
                    disabled={!canWrite}
                  >
                    Save edits
                  </ActionButton>
                  <ActionButton
                    type="submit"
                    disabled={!canWrite || !storyboard.trim()}
                  >
                    Send for approval
                  </ActionButton>
                </div>
              </form>
              <div className="review-strip">
                <span>Independent rights and production review</span>
                <Field label="Rights decision">
                  <select
                    value={rightsStatus}
                    onChange={event =>
                      setRightsStatus(event.target.value as typeof rightsStatus)
                    }
                    disabled={!isAdmin}
                  >
                    {["unknown", "cleared", "restricted"].map(value => (
                      <option key={value}>{value}</option>
                    ))}
                  </select>
                </Field>
                <div className="inline-actions">
                  <ActionButton
                    variant="secondary"
                    onClick={() =>
                      workspaceId &&
                      review.mutate({
                        workspaceId,
                        projectId: selected.id,
                        decision: "approved",
                        rightsStatus,
                      })
                    }
                    disabled={!isAdmin}
                  >
                    Approve storyboard
                  </ActionButton>
                  <ActionButton
                    variant="ghost"
                    onClick={() => {
                      if (!workspaceId || !finalRunId) return;
                      complete.mutate({
                        workspaceId,
                        projectId: selected.id,
                        finalRunId,
                        captionsConfirmed,
                        accessibilityConfirmed,
                      });
                    }}
                    disabled={
                      !isAdmin ||
                      !finalRunId ||
                      !captionsConfirmed ||
                      !accessibilityConfirmed
                    }
                  >
                    Mark video as finished
                  </ActionButton>
                </div>
                <Field
                  label="Completed final-render artifact"
                  hint="Only a provider-backed final render with an object key and SHA-256 checksum can complete the project."
                >
                  <select
                    value={finalRunId}
                    onChange={event =>
                      setFinalRunId(Number(event.target.value))
                    }
                    disabled={!isAdmin || !finalRuns.length}
                  >
                    <option value={0}>Select a completed final render</option>
                    {finalRuns.map(run => (
                      <option key={run.id} value={run.id}>
                        Final render #{run.id} · {run.externalRunId}
                      </option>
                    ))}
                  </select>
                </Field>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={captionsConfirmed}
                    onChange={event =>
                      setCaptionsConfirmed(event.target.checked)
                    }
                    disabled={!isAdmin}
                  />{" "}
                  I reviewed the final captions against the approved narration.
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={accessibilityConfirmed}
                    onChange={event =>
                      setAccessibilityConfirmed(event.target.checked)
                    }
                    disabled={!isAdmin}
                  />{" "}
                  I checked contrast, readable text, audio description, and
                  final playback.
                </label>
                <small>
                  The reviewer must differ from the creator. Clearing rights and
                  confirming final accessibility are human decisions; AI cannot
                  supply them.
                </small>
              </div>
            </>
          ) : (
            <EmptyState
              title="Select a video project"
              description="Review its source, storyboard, rights and production state here."
            />
          )}
        </Panel>
      </div>
      {selected ? (
        <Panel>
          <div className="panel-heading">
            <div>
              <span className="eyebrow">External-call provenance</span>
              <h2>Production runs for {selected.title}</h2>
            </div>
          </div>
          {selectedRuns.length ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Stage / provider</th>
                    <th>Status</th>
                    <th>External task</th>
                    <th>Request</th>
                    <th>Output</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedRuns.map(run => (
                    <tr key={run.id}>
                      <td>
                        <strong>{titleCase(run.stage)}</strong>
                        <small>
                          {run.provider} · {dateLabel(run.createdAt)}
                        </small>
                      </td>
                      <td>
                        <StatusBadge value={run.status} />
                      </td>
                      <td>
                        <strong>{run.externalRunId ?? "Not issued"}</strong>
                        <small>
                          {run.externalCallMade
                            ? "External request recorded"
                            : "No external request"}
                        </small>
                      </td>
                      <td>
                        <details>
                          <summary>Input</summary>
                          <pre>{JSON.stringify(run.input, null, 2)}</pre>
                        </details>
                      </td>
                      <td>
                        {run.error ? (
                          <span className="negative">{run.error}</span>
                        ) : (
                          <details>
                            <summary>Result</summary>
                            <pre>{JSON.stringify(run.output, null, 2)}</pre>
                          </details>
                        )}
                      </td>
                      <td>
                        <div className="inline-actions">
                          {["queued", "running"].includes(run.status) ? (
                            <ActionButton
                              variant="ghost"
                              onClick={() =>
                                workspaceId &&
                                refreshRun.mutate({
                                  workspaceId,
                                  runId: run.id,
                                })
                              }
                              loading={refreshRun.isPending}
                              disabled={!canWrite}
                            >
                              <RefreshCw className="size-4" />
                              Refresh
                            </ActionButton>
                          ) : null}
                          {run.storageKey ? (
                            <button
                              className="icon-button"
                              onClick={() => void openAsset(run.storageKey!)}
                              aria-label={`Open ${run.stage} output`}
                              title="Open short-lived output URL"
                            >
                              <Download className="size-4" />
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              title="No provider runs"
              description="Runs become available only after independent storyboard approval and cleared rights."
            />
          )}
        </Panel>
      ) : null}

      {LOCAL_MEDIA && isAuthenticated ? <LikenessLibrary /> : null}

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New post-to-video project"
        description="The source must be owned, licensed or otherwise approved for adaptation. Saving it does not call AI or a media provider."
      >
        <form
          className="form-stack"
          onSubmit={event => {
            event.preventDefault();
            if (workspaceId)
              create.mutate({ workspaceId, title, sourceContent, aspectRatio });
          }}
        >
          <Field label="Project title">
            <input
              required
              minLength={3}
              value={title}
              onChange={event => setTitle(event.target.value)}
            />
          </Field>
          <Field label="Aspect ratio">
            <select
              value={aspectRatio}
              onChange={event => setAspectRatio(event.target.value as Ratio)}
            >
              {["9:16", "16:9", "1:1", "4:5"].map(value => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </Field>
          <Field label="Source content">
            <textarea
              required
              minLength={30}
              rows={10}
              value={sourceContent}
              onChange={event => setSourceContent(event.target.value)}
              placeholder="Paste the approved post, article or script with its substantiated claims."
            />
          </Field>
          <div className="modal-actions">
            <ActionButton
              type="button"
              variant="ghost"
              onClick={() => setCreateOpen(false)}
            >
              Cancel
            </ActionButton>
            <ActionButton type="submit" loading={create.isPending}>
              Create source project
            </ActionButton>
          </div>
        </form>
      </Modal>

      <Modal
        open={runOpen}
        onClose={() => setRunOpen(false)}
        title="Make voice, picture, presenter or video"
        description={
          LOCAL_MEDIA
            ? "Voice, AI pictures, the talking presenter (avatar) and the final video are made on our own servers (no provider credits). Avatar and final render run in the background; press Refresh on the run until it completes."
            : "This may consume provider credits. Each submission is deliberate, idempotent and recorded. Queued acceptance is not media completion."
        }
      >
        <form
          className="form-stack"
          onSubmit={event => {
            event.preventDefault();
            if (!workspaceId || !selected) return;
            let parsedRenderSpec: Record<string, unknown> | undefined;
            if (stage === "final_render") {
              try {
                parsedRenderSpec = JSON.parse(renderSpec) as Record<
                  string,
                  unknown
                >;
              } catch {
                setMessage("Final render specification must be valid JSON.");
                return;
              }
            }
            startRun.mutate({
              workspaceId,
              projectId: selected.id,
              stage,
              prompt: prompt.trim() || undefined,
              renderSpec: parsedRenderSpec,
              sourceStorageKey: sourceStorageKey || undefined,
              ...(LOCAL_MEDIA && ["voice", "avatar", "final_render"].includes(stage) ? { voiceId, translate } : {}),
              ...(LOCAL_MEDIA && stage === "avatar" && faceLikenessId ? { faceLikenessId, sourceStorageKey: undefined } : {}),
              idempotencyKey: crypto.randomUUID(),
            });
          }}
        >
          <Field label="Production stage">
            <select
              value={stage}
              onChange={event => {
                const nextStage = event.target.value as Stage;
                setStage(nextStage);
                setSourceStorageKey("");
                if (nextStage === "final_render")
                  setRenderSpec(finalSpecTemplate(storyboard, aspectRatio));
              }}
            >
              {[
                "image",
                "avatar",
                "voice",
                "transcription",
                "motion_edit",
                "final_render",
              ].map(value => (
                <option key={value} value={value}>
                  {titleCase(value)}
                </option>
              ))}
            </select>
          </Field>
          {LOCAL_MEDIA && ["voice", "avatar", "final_render"].includes(stage) ? (
            <div className="voice-picker">
              <Field
                label="Voice"
                hint={
                  isClone
                    ? "A cloned voice speaks English and takes longer to make. Add or withdraw cloned voices under Voices and faces of real people."
                    : voice.language === "en"
                    ? "Nigerian voices are made on our own GPU and take a little longer than the American voice."
                    : `This voice speaks ${narrationLanguageNames[voice.language]}. On-screen words stay as written.`
                }
              >
                <select value={voiceId} onChange={event => chooseVoice(event.target.value)}>
                  {VOICE_LANGUAGES.map(language => (
                    <optgroup key={language} label={narrationLanguageNames[language]}>
                      {voiceChoices
                        .filter(item => item.language === language)
                        .map(item => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                  {clonedVoices.length ? (
                    <optgroup label="Cloned voices (with consent)">
                      {clonedVoices.map(item => (
                        <option key={item.id} value={`clone:${item.id}`}>
                          {item.name} · {item.personName}
                        </option>
                      ))}
                    </optgroup>
                  ) : null}
                </select>
              </Field>
              <ActionButton
                type="button"
                variant="secondary"
                loading={voiceSample.isPending}
                disabled={!workspaceId}
                onClick={() => {
                  if (sampleUrl?.voiceId === voiceId) {
                    void new Audio(sampleUrl.url).play().catch(() => undefined);
                    return;
                  }
                  if (workspaceId) voiceSample.mutate({ workspaceId, voiceId });
                }}
              >
                Hear this voice
              </ActionButton>
              {sampleUrl?.voiceId === voiceId ? <audio controls src={sampleUrl.url} /> : null}
              {voiceSample.error ? (
                <Notice tone="error" title="No sample">
                  {voiceSample.error.message}
                </Notice>
              ) : null}
              {!isClone && voice.language !== "en" ? (
                <label className="permission-check">
                  <input type="checkbox" checked={translate} onChange={event => setTranslate(event.target.checked)} />
                  <span>
                    Translate the narration into {narrationLanguageNames[voice.language]} for me. Untick if you have already written it in{" "}
                    {narrationLanguageNames[voice.language]}. Ask a native speaker to check the result before you publish.
                  </span>
                </label>
              ) : null}
            </div>
          ) : null}
          {stage !== "final_render" ? (
            <Field
              label={
                stage === "voice"
                  ? "Narration text"
                  : LOCAL_MEDIA && stage === "avatar"
                    ? "What the presenter says"
                    : "Provider prompt"
              }
              hint={
                LOCAL_MEDIA && stage === "avatar"
                  ? "Leave blank to use the storyboard narration. Up to about 2 minutes of speech; lip-syncing takes a few minutes, press Refresh on the run."
                  : stage === "transcription"
                  ? "The configured fal endpoint receives the workspace asset URL; no prompt is required."
                  : "Leave blank to use the approved storyboard or source content where supported."
              }
            >
              <textarea
                rows={6}
                value={prompt}
                onChange={event => setPrompt(event.target.value)}
                placeholder={
                  stage === "voice"
                    ? "Narration to synthesize"
                    : "Scene, visual or editing instructions"
                }
              />
            </Field>
          ) : (
            <Field
              label="Final composition and render specification"
              hint="Cover every approved scene exactly once. Set both accessibility checks to true only after performing them; final completion requires separate human confirmations."
            >
              <textarea
                required
                rows={18}
                value={renderSpec}
                onChange={event => setRenderSpec(event.target.value)}
              />
            </Field>
          )}
          {(LOCAL_MEDIA
            ? ["avatar", "transcription", "motion_edit"]
            : ["image", "avatar", "transcription", "motion_edit", "final_render"]
          ).includes(stage) ? (
            <Field
              label={
                LOCAL_MEDIA && stage === "avatar"
                  ? "Presenter photo (required: a clear, front-facing face)"
                  : SOURCE_REQUIRED.includes(stage)
                  ? "Workspace source asset (required)"
                  : "Optional workspace source image"
              }
              hint={
                files.data?.length
                  ? "Only a short-lived provider URL is derived at execution; the database retains the object key."
                  : "Upload source media in Creative studio first."
              }
            >
              <select
                required={SOURCE_REQUIRED.includes(stage) && !(stage === "avatar" && faceLikenessId)}
                value={sourceStorageKey}
                onChange={event => setSourceStorageKey(event.target.value)}
              >
                <option value="">No source asset</option>
                {files.data?.map(file => (
                  <option key={file.key} value={file.key}>
                    {file.fileName}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          {LOCAL_MEDIA && stage === "avatar" && realFaces.length ? (
            <Field label="Or a real person (with consent)" hint="An approved face from Voices and faces of real people. Choosing one replaces the photo above.">
              <select value={faceLikenessId ?? ""} onChange={event => setFaceLikenessId(event.target.value ? Number(event.target.value) : null)}>
                <option value="">Not a real person</option>
                {realFaces.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.name} · {item.personName}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          {LOCAL_MEDIA && stage === "avatar" && (faceLikenessId || lookJob.data?.keys.length) ? (
            <div className="presenter-maker">
              <Field label="New looks of this person (optional)" hint="Keeps their face and changes the outfit or setting. Each look takes a few minutes on our GPU; looks are kept with this person's consent and deleted if it is withdrawn.">
                <select value={LOOK_PRESETS.find(item => item.text === lookText)?.text ?? ""} onChange={event => event.target.value && setLookText(event.target.value)}>
                  {LOOK_PRESETS.map(item => (
                    <option key={item.label} value={item.text}>{item.label}</option>
                  ))}
                  <option value="">Describe my own</option>
                </select>
              </Field>
              <Field label="The look">
                <input value={lookText} minLength={3} maxLength={600} onChange={event => setLookText(event.target.value)} />
              </Field>
              <ActionButton
                type="button"
                variant="secondary"
                loading={makeLooks.isPending || lookJob.data?.status === "running"}
                disabled={!workspaceId || !faceLikenessId || lookText.trim().length < 3}
                onClick={() => workspaceId && faceLikenessId && makeLooks.mutate({ workspaceId, faceLikenessId, look: lookText, count: 1 })}
              >
                Make a new look
              </ActionButton>
              {lookJob.data?.status === "running" ? <small>Making the look on our GPU (a few minutes)… you can keep working; this page checks every few seconds.</small> : null}
              {lookJob.data?.keys.length && workspaceId ? (
                <div className="presenter-choices">
                  {lookJob.data.keys.map((key, index) => (
                    <PresenterChoice key={key} workspaceId={workspaceId} fileKey={key} index={index} selected={sourceStorageKey === key && !faceLikenessId} onPick={() => { setSourceStorageKey(key); setFaceLikenessId(null); }} />
                  ))}
                </div>
              ) : null}
              {makeLooks.error || lookJob.data?.error ? (
                <Notice tone="error" title="No new looks">{makeLooks.error?.message ?? lookJob.data?.error}</Notice>
              ) : null}
            </div>
          ) : null}
          {LOCAL_MEDIA && stage === "avatar" && selected ? (
            <div className="presenter-maker">
              <Field label="No photo? Make a presenter" hint="Makes portraits of people who do not exist, so no one's likeness is used. Pick a look, make four versions (about 20 seconds), then click the one you want.">
                <select
                  value={presenterLook}
                  onChange={event => {
                    const look = presenterLooks.find(item => item.id === event.target.value);
                    setPresenterLook(event.target.value);
                    if (look) {
                      setPresenterDescription(look.description);
                      // keep the voice and the face the same gender
                      if (voice.gender !== look.gender) {
                        const match = voiceChoices.find(item => item.language === voice.language && item.gender === look.gender);
                        if (match) chooseVoice(match.id);
                      }
                    }
                  }}
                >
                  {presenterLooks.map(look => (
                    <option key={look.id} value={look.id}>
                      {look.label}
                    </option>
                  ))}
                  <option value="own">Describe my own</option>
                </select>
              </Field>
              <Field label="Description" hint="Change any detail: age, clothes, hair, setting.">
                <input
                  value={presenterDescription}
                  minLength={5}
                  maxLength={500}
                  onChange={event => {
                    setPresenterDescription(event.target.value);
                    setPresenterLook("own");
                  }}
                />
              </Field>
              <ActionButton
                type="button"
                variant="secondary"
                loading={makePresenter.isPending}
                disabled={!workspaceId || presenterDescription.trim().length < 5}
                onClick={() =>
                  workspaceId &&
                  makePresenter.mutate({
                    workspaceId,
                    projectId: selected.id,
                    description: presenterDescription,
                    seed: Math.floor(Math.random() * 1_000_000),
                    count: 4,
                  })
                }
              >
                Make 4 presenter versions
              </ActionButton>
              {presenterKeys.length && workspaceId ? (
                <div className="presenter-choices">
                  {presenterKeys.map((key, index) => (
                    <PresenterChoice key={key} workspaceId={workspaceId} fileKey={key} index={index} selected={sourceStorageKey === key} onPick={() => setSourceStorageKey(key)} />
                  ))}
                </div>
              ) : null}
              {makePresenter.error ? (
                <Notice tone="error" title="Presenter photo failed">
                  {makePresenter.error.message}
                </Notice>
              ) : null}
            </div>
          ) : null}
          {!files.data?.length &&
          SOURCE_REQUIRED.includes(stage) ? (
            <Notice title="Source upload required">
              <Link to="/creative" className="text-link">
                Upload a workspace asset in Creative studio
              </Link>
            </Notice>
          ) : null}
          <div className="modal-actions">
            <ActionButton
              type="button"
              variant="ghost"
              onClick={() => setRunOpen(false)}
            >
              Cancel
            </ActionButton>
            <ActionButton
              type="submit"
              loading={startRun.isPending}
              disabled={
                SOURCE_REQUIRED.includes(
                  stage
                ) && !sourceStorageKey && !(stage === "avatar" && faceLikenessId)
              }
            >
              Start
            </ActionButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
