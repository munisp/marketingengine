import { useEffect, useRef, useState, type FormEvent } from "react";
import { Mic, Square, Upload } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import { ActionButton, EmptyState, Field, Notice, Panel, StatusBadge } from "@/components/product/ui";
import { dateLabel } from "@/lib/format";

type Kind = "voice" | "face";

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Record up to 30 seconds from the microphone. */
function Recorder({ onDone }: { onDone: (blob: Blob) => void }) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const recorder = useRef<MediaRecorder | null>(null);
  const timer = useRef<number | null>(null);
  const stop = () => {
    if (recorder.current?.state === "recording") recorder.current.stop();
    if (timer.current) window.clearInterval(timer.current);
    setRecording(false);
  };
  useEffect(() => () => stop(), []);
  const start = async () => {
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: Blob[] = [];
      const media = new MediaRecorder(stream);
      media.ondataavailable = event => event.data.size && chunks.push(event.data);
      media.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        onDone(new Blob(chunks, { type: media.mimeType || "audio/webm" }));
      };
      recorder.current = media;
      media.start();
      setSeconds(0);
      setRecording(true);
      timer.current = window.setInterval(() => setSeconds(value => {
        if (value + 1 >= 30) stop();
        return value + 1;
      }), 1000);
    } catch {
      setError("The microphone could not be opened. Allow microphone access, or upload a recording instead.");
    }
  };
  return (
    <div className="recorder">
      {recording ? (
        <ActionButton type="button" variant="danger" onClick={stop}><Square className="size-4" />Stop ({seconds} s)</ActionButton>
      ) : (
        <ActionButton type="button" variant="secondary" onClick={start}><Mic className="size-4" />Record with the microphone</ActionButton>
      )}
      {error ? <small className="field-error">{error}</small> : null}
    </div>
  );
}

const READ_ALOUD =
  "Please read this aloud in your normal voice: “Good morning. Our shop is open every day, and you can order from us on WhatsApp. We deliver across the city, and payment is simple and safe. Thank you for choosing us.”";

/** Cloned voices and real people's faces, each with its consent record. */
export function LikenessLibrary() {
  const { workspaceId, canWrite, isAdmin, user } = useWorkspace();
  const utils = trpc.useUtils();
  const list = trpc.likeness.list.useQuery({ workspaceId: workspaceId ?? 0 }, { enabled: workspaceId !== null, retry: false });
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>("voice");
  const [name, setName] = useState("");
  const [personName, setPersonName] = useState("");
  const [relationship, setRelationship] = useState<"self" | "permission">("self");
  const [consentNote, setConsentNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [file, setFile] = useState<Blob | null>(null);
  const [fileLabel, setFileLabel] = useState("");
  const [withdrawId, setWithdrawId] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const refresh = () => utils.likeness.list.invalidate();
  const add = trpc.likeness.add.useMutation({
    onSuccess: async () => {
      await refresh();
      setOpen(false);
      setName(""); setPersonName(""); setConsentNote(""); setConfirmed(false); setFile(null); setFileLabel("");
      setNotice("Added. A second administrator must check the consent and approve it before it can be used.");
    },
  });
  const approve = trpc.likeness.approve.useMutation({ onSuccess: async () => { await refresh(); setNotice("Approved. It can now be chosen on the Make media screen."); } });
  const withdraw = trpc.likeness.withdraw.useMutation({
    onSuccess: async result => { await refresh(); setWithdrawId(null); setNotice(`Withdrawn. ${result.filesDeleted} file${result.filesDeleted === 1 ? "" : "s"} deleted; the consent record is kept.`); },
  });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId || !file || !confirmed) return;
    add.mutate({
      workspaceId, kind, name, personName, relationship, consentNote, consentConfirmed: true,
      contentBase64: await toBase64(file), contentType: file.type || (kind === "voice" ? "audio/webm" : "image/jpeg"),
    });
  };
  const items = list.data ?? [];
  return (
    <Panel>
      <div className="panel-heading">
        <div><span className="eyebrow">Optional · with consent</span><h2>Voices and faces of real people</h2></div>
        <ActionButton variant="secondary" onClick={() => { setOpen(!open); setNotice(""); }} disabled={!canWrite}>{open ? "Close" : "Add a voice or face"}</ActionButton>
      </div>
      <p className="muted">
        Clone someone's voice from a short recording, or use their photo as the talking presenter and make new looks of them.
        Only with their permission: a second administrator checks the consent before first use, and withdrawing deletes the
        recording or photo and every look made from it.
      </p>
      {notice ? <Notice tone="success" title="Done">{notice}</Notice> : null}
      {open ? (
        <form className="form-stack likeness-form" onSubmit={submit}>
          <div className="form-two">
            <Field label="What to add">
              <select value={kind} onChange={event => { setKind(event.target.value as Kind); setFile(null); setFileLabel(""); }}>
                <option value="voice">A voice to clone</option>
                <option value="face">A face for the presenter</option>
              </select>
            </Field>
            <Field label="Name it" hint="How it appears in the lists, e.g. “Ada's voice”.">
              <input required minLength={2} maxLength={120} value={name} onChange={event => setName(event.target.value)} />
            </Field>
          </div>
          <Field label="Whose voice or face is it?" hint="The person's full name.">
            <input required minLength={2} maxLength={160} value={personName} onChange={event => setPersonName(event.target.value)} />
          </Field>
          <fieldset className="radio-row">
            <legend>Permission</legend>
            <label><input type="radio" checked={relationship === "self"} onChange={() => setRelationship("self")} /> It is me</label>
            <label><input type="radio" checked={relationship === "permission"} onChange={() => setRelationship("permission")} /> I have this person's written permission</label>
          </fieldset>
          <Field label="Where the permission is kept" hint="For example: “Signed release, 8 Dec 2026, in the client folder on Google Drive”, or “I am recording my own voice”.">
            <textarea required minLength={10} maxLength={2000} rows={2} value={consentNote} onChange={event => setConsentNote(event.target.value)} />
          </Field>
          {kind === "voice" ? (
            <Field label="Recording" hint="10 to 30 seconds of clear speech in a quiet room, one person only. Cloned voices speak English.">
              <p className="muted">{READ_ALOUD}</p>
              <Recorder onDone={blob => { setFile(blob); setFileLabel(`Microphone recording (${Math.round(blob.size / 1024)} KB)`); }} />
              <input type="file" accept="audio/*" onChange={event => { const picked = event.target.files?.[0]; if (picked) { setFile(picked); setFileLabel(picked.name); } }} />
            </Field>
          ) : (
            <Field label="Photo" hint="A clear, front-facing photo of one person, face well lit, no sunglasses.">
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={event => { const picked = event.target.files?.[0]; if (picked) { setFile(picked); setFileLabel(picked.name); } }} />
            </Field>
          )}
          {file ? (
            <div className="likeness-preview">
              <small>Ready: {fileLabel}</small>
              {kind === "voice" ? <audio controls src={URL.createObjectURL(file)} /> : <img src={URL.createObjectURL(file)} alt="Photo to add" />}
            </div>
          ) : null}
          <label className="permission-check">
            <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
            <span>I confirm this is my own {kind} or that {personName || "this person"} gave written permission for it to be used in marketing made with this workspace. I will withdraw it if they ask.</span>
          </label>
          {add.error ? <Notice tone="error" title="Not added">{add.error.message}</Notice> : null}
          <div className="modal-actions">
            <ActionButton type="submit" loading={add.isPending} disabled={!file || !confirmed}><Upload className="size-4" />Add for approval</ActionButton>
          </div>
        </form>
      ) : null}
      {items.length ? (
        <div className="likeness-list">
          {items.map(item => (
            <article key={item.id} className={item.status === "withdrawn" ? "likeness-item likeness-withdrawn" : "likeness-item"}>
              <div className="likeness-media">
                {item.previewUrl && item.kind === "face" ? <img src={item.previewUrl} alt={item.name} /> : null}
                {item.previewUrl && item.kind === "voice" ? <audio controls src={item.previewUrl} /> : null}
              </div>
              <div className="likeness-body">
                <strong>{item.name}</strong>
                <small>{item.kind === "voice" ? "Cloned voice" : "Face"} of {item.personName} · {item.relationship === "self" ? "their own" : "written permission"} · added {dateLabel(item.createdAt)}</small>
                <small>Permission: {item.consentNote}</small>
                <StatusBadge value={item.status === "pending" ? "waiting for approval" : item.status} />
              </div>
              <div className="likeness-actions">
                {item.status === "pending" && isAdmin && (item.createdBy !== user?.id || user?.role === "admin") ? (
                  <ActionButton variant="secondary" loading={approve.isPending && approve.variables?.likenessId === item.id} onClick={() => workspaceId && approve.mutate({ workspaceId, likenessId: item.id })}>I checked the permission: approve</ActionButton>
                ) : null}
                {item.status === "pending" && item.createdBy === user?.id && user?.role !== "admin" ? <small>Another administrator approves this.</small> : null}
                {item.status !== "withdrawn" && canWrite ? (
                  withdrawId === item.id ? (
                    <span className="confirm-row">
                      <small>Delete the recording or photo and every look made from it?</small>
                      <ActionButton variant="danger" loading={withdraw.isPending} onClick={() => workspaceId && withdraw.mutate({ workspaceId, likenessId: item.id })}>Withdraw</ActionButton>
                      <ActionButton variant="ghost" onClick={() => setWithdrawId(null)}>Keep</ActionButton>
                    </span>
                  ) : (
                    <ActionButton variant="ghost" onClick={() => setWithdrawId(item.id)}>Withdraw</ActionButton>
                  )
                ) : null}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <EmptyState title="None yet" description="Built-in voices and made-up presenters need no permission. Add a real person's voice or face only with their consent." />
      )}
      {approve.error ? <Notice tone="error" title="Not approved">{approve.error.message}</Notice> : null}
      {withdraw.error ? <Notice tone="error" title="Not withdrawn">{withdraw.error.message}</Notice> : null}
    </Panel>
  );
}
