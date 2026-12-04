// MEDIA_BACKEND=local: produce media on our own machines instead of paid providers.
//   voice        -> Piper text-to-speech (PIPER_URL), synchronous
//   image        -> a designed title card rendered by ffmpeg, synchronous
//   final_render -> a narrated scene-card video: one card per storyboard scene with its on-screen
//                   text, the visual note and burned-in captions, Piper narration per scene, then an
//                   end card with the call to action. Runs in the background (Cloudflare cuts
//                   requests at 100 s); the run is polled with "Refresh" like any other provider.
//   avatar       -> a talking presenter: Piper narration + a presenter photo sent to the lip-sync service on
//                   ghana (AVATAR_URL, LatentSync). Background job like final_render.
// transcription and motion_edit have no local equivalent and stay "blocked".
import { execFile } from "node:child_process";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { storageRoot } from "../lib/local-storage";
import { ProviderConfigurationError, ProviderRequestError } from "./http";

const run = promisify(execFile);

export const LOCAL_PROVIDER = "local";

export function localMediaEnabled(): boolean {
  return process.env.MEDIA_BACKEND === "local";
}

type Scene = { number: number; durationSeconds: number; visual: string; narration: string; onScreenText: string };
type Storyboard = { hook: string; scenes: Scene[]; callToAction: string };
type Spec = { metadata: { width: number; height: number; frameRate: number } };

const FONT = process.env.MEDIA_FONT ?? "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";
const FONT_BOLD = process.env.MEDIA_FONT_BOLD ?? "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
const COLORS = { background: "0x131415", ink: "0xF2F2EE", muted: "0xA3A8AD", accent: "0x25E4D1" };
const STALE_JOB_MS = 24 * 60 * 60 * 1000;

const renderRoot = () => path.join(storageRoot(), "_render");
// A running job touches <job>/heartbeat every HEARTBEAT_MS. A "running" job whose heartbeat is older than
// DEAD_AFTER_MS belongs to a process that is gone (restart, crash, other replica died). This works across restarts
// and across replicas that share the storage volume, unlike an in-memory list of jobs.
const HEARTBEAT_MS = 15_000;
const DEAD_AFTER_MS = 90_000;
const beats = new Map<string, ReturnType<typeof setInterval>>();

function startBeat(id: string, dir: string) {
  const touch = () => writeFile(path.join(dir, "heartbeat"), new Date().toISOString()).catch(() => undefined);
  void touch();
  const timer = setInterval(touch, HEARTBEAT_MS);
  timer.unref();
  beats.set(id, timer);
}

function stopBeat(id: string) {
  clearInterval(beats.get(id));
  beats.delete(id);
}

export async function jobAlive(dir: string, now = Date.now()): Promise<boolean> {
  try {
    return now - (await stat(path.join(dir, "heartbeat"))).mtimeMs < DEAD_AFTER_MS;
  } catch {
    return false;
  }
}

const jobLabel = (id: string) => (id.startsWith("avatar-") ? "presenter clip" : "final render");

const DIMENSIONS: Record<string, [number, number]> = {
  "9:16": [1080, 1920],
  "16:9": [1920, 1080],
  "1:1": [1080, 1080],
  "4:5": [1080, 1350],
};

export function dimensionsFor(aspectRatio: string): [number, number] {
  return DIMENSIONS[aspectRatio] ?? [1080, 1920];
}

// ---------- text layout ----------

function wrap(text: string, maxChars: number, maxLines: number): string {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (!line) line = word;
    else if ((line + " " + word).length <= maxChars) line += " " + word;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1].replace(/\s*\S*$/, "") + " …";
    return kept.join("\n");
  }
  return lines.join("\n");
}

/** Characters that fit on one line at this font size (DejaVu Sans averages ~0.55 em). */
const charsPerLine = (width: number, fontSize: number) => Math.max(8, Math.floor((width * 0.84) / (fontSize * 0.56)));

type TextBlock = { file: string; font: string; size: number; color: string; x: string; y: string; box?: boolean };

function drawtext(block: TextBlock, scale: number): string {
  const options = [
    `fontfile=${block.font}`,
    `textfile=${block.file}`,
    "expansion=none",
    `fontsize=${block.size}`,
    `fontcolor=${block.color}`,
    `line_spacing=${Math.round(block.size * 0.28)}`,
    `x=${block.x}`,
    `y=${block.y}`,
  ];
  if (block.box) options.push("box=1", "boxcolor=black@0.62", `boxborderw=${Math.round(22 * scale)}`);
  return `drawtext=${options.join(":")}`;
}

/** Writes the text files for one card and returns the ffmpeg video filter that draws it. */
async function cardFilter(dir: string, name: string, card: {
  width: number;
  height: number;
  label: string;
  headline: string;
  note?: string;
  caption?: string;
}): Promise<string> {
  const { width, height } = card;
  const scale = Math.min(width, height) / 1080;
  const sizes = { label: Math.round(30 * scale), headline: Math.round(76 * scale), note: Math.round(34 * scale), caption: Math.round(40 * scale) };
  const left = Math.round(width * 0.08);
  const write = async (suffix: string, text: string) => {
    const file = path.join(dir, `${name}-${suffix}.txt`);
    await writeFile(file, text);
    return file;
  };
  const filters = [
    `drawbox=x=${left}:y=${Math.round(height * 0.08)}:w=${Math.max(4, Math.round(8 * scale))}:h=${Math.round(sizes.label * 1.3)}:color=${COLORS.accent}:t=fill`,
    drawtext({ file: await write("label", card.label.toUpperCase()), font: FONT_BOLD, size: sizes.label, color: COLORS.accent, x: String(left + Math.round(26 * scale)), y: String(Math.round(height * 0.08 + sizes.label * 0.12)) }, scale),
  ];
  const headline = wrap(card.headline, charsPerLine(width, sizes.headline), 6);
  filters.push(drawtext({ file: await write("headline", headline), font: FONT_BOLD, size: sizes.headline, color: COLORS.ink, x: String(left), y: `h*0.30-text_h/2` }, scale));
  if (card.note) {
    const note = wrap(card.note, charsPerLine(width, sizes.note), 5);
    filters.push(drawtext({ file: await write("note", note), font: FONT, size: sizes.note, color: COLORS.muted, x: String(left), y: `h*0.47` }, scale));
  }
  if (card.caption) {
    let size = sizes.caption;
    let caption = wrap(card.caption, charsPerLine(width, size), 5);
    if (caption.endsWith("…")) {
      size = Math.round(size * 0.82);
      caption = wrap(card.caption, charsPerLine(width, size), 7);
    }
    filters.push(drawtext({ file: await write("caption", caption), font: FONT, size, color: COLORS.ink, x: "(w-text_w)/2", y: `h-text_h-h*0.09`, box: true }, scale));
  }
  return filters.join(",");
}

// ---------- Piper ----------

async function piperSpeech(text: string): Promise<Uint8Array> {
  const base = process.env.PIPER_URL?.trim();
  if (!base) throw new ProviderConfigurationError("Local voice (Piper)", ["PIPER_URL"]);
  let response: Response;
  try {
    response = await fetch(`${base.replace(/\/+$/, "")}/speak`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, voice: process.env.PIPER_VOICE || "en_US-lessac-medium" }),
      signal: AbortSignal.timeout(90_000),
    });
  } catch {
    throw new ProviderRequestError("Piper", null, "The local voice service could not be reached or timed out.");
  }
  if (!response.ok) throw new ProviderRequestError("Piper", response.status, `The local voice service returned HTTP ${response.status}.`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length) throw new ProviderRequestError("Piper", response.status, "The local voice service returned no audio.");
  return bytes;
}

export async function generateLocalSpeech(text: string) {
  const bytes = await piperSpeech(text);
  return { bytes, contentType: "audio/wav", extension: "wav" };
}

async function ffmpeg(args: string[], timeoutMs = 300_000) {
  try {
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 });
  } catch (error) {
    const detail = (error as { stderr?: string }).stderr?.trim().split("\n").slice(-3).join(" ") ?? String(error);
    throw new Error(`ffmpeg failed: ${detail}`);
  }
}

async function audioSeconds(file: string): Promise<number> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file]);
  const value = Number(stdout.trim());
  return Number.isFinite(value) ? value : 0;
}

// ---------- image card ----------

export async function generateLocalImage(prompt: string, aspectRatio: string, title: string) {
  const [width, height] = dimensionsFor(aspectRatio);
  const dir = path.join(renderRoot(), `image-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  try {
    const filter = await cardFilter(dir, "card", { width, height, label: title, headline: prompt });
    const out = path.join(dir, "card.png");
    await ffmpeg(["-f", "lavfi", "-i", `color=c=${COLORS.background}:s=${width}x${height}`, "-vf", filter, "-frames:v", "1", out], 60_000);
    return { bytes: new Uint8Array(await readFile(out)), contentType: "image/png" };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---------- final render (background job) ----------

type JobStatus = { status: "running" | "completed" | "failed"; message?: string; progress?: string; updatedAt: string };

async function writeStatus(dir: string, status: Omit<JobStatus, "updatedAt">) {
  await writeFile(path.join(dir, "status.json"), JSON.stringify({ ...status, updatedAt: new Date().toISOString() }));
}

async function removeStaleJobs() {
  let entries: string[] = [];
  try {
    entries = await readdir(renderRoot());
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(renderRoot(), entry);
    if (await jobAlive(full)) continue;
    try {
      if (Date.now() - (await stat(full)).mtimeMs > STALE_JOB_MS) await rm(full, { recursive: true, force: true });
    } catch {
      /* already gone */
    }
  }
}

async function renderScene(dir: string, index: number, total: number, scene: Scene, spec: Spec) {
  const { width, height, frameRate } = spec.metadata;
  const name = `scene-${String(index + 1).padStart(2, "0")}`;
  const audio = path.join(dir, `${name}.wav`);
  const narration = scene.narration.trim();
  let seconds = Math.max(1.5, scene.durationSeconds);
  if (narration) {
    await writeFile(audio, await piperSpeech(narration));
    seconds = Math.max(seconds, (await audioSeconds(audio)) + 0.6);
  }
  const filter = await cardFilter(dir, name, {
    width,
    height,
    label: `Scene ${index + 1} of ${total}`,
    headline: scene.onScreenText || scene.visual,
    note: scene.onScreenText ? scene.visual : undefined,
    caption: narration || undefined,
  });
  const fade = Math.min(0.4, seconds / 4);
  const out = path.join(dir, `${name}.mp4`);
  await ffmpeg([
    "-f", "lavfi", "-i", `color=c=${COLORS.background}:s=${width}x${height}:r=${frameRate}`,
    ...(narration ? ["-i", audio] : ["-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo"]),
    "-filter_complex",
    `[0:v]${filter},fade=t=in:st=0:d=${fade},fade=t=out:st=${(seconds - fade).toFixed(2)}:d=${fade},format=yuv420p[v];[1:a]aresample=44100,aformat=channel_layouts=stereo,apad[a]`,
    "-map", "[v]", "-map", "[a]", "-t", seconds.toFixed(2),
    "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-crf", "23", "-threads", "2",
    "-c:a", "aac", "-b:a", "128k", out,
  ]);
  return out;
}

async function renderEndCard(dir: string, storyboard: Storyboard, spec: Spec) {
  const { width, height, frameRate } = spec.metadata;
  const filter = await cardFilter(dir, "end", { width, height, label: "Next step", headline: storyboard.callToAction });
  const out = path.join(dir, "end.mp4");
  await ffmpeg([
    "-f", "lavfi", "-i", `color=c=${COLORS.background}:s=${width}x${height}:r=${frameRate}`,
    "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
    "-filter_complex", `[0:v]${filter},fade=t=in:st=0:d=0.4,format=yuv420p[v]`,
    "-map", "[v]", "-map", "1:a", "-t", "3",
    "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-crf", "23", "-threads", "2",
    "-c:a", "aac", "-b:a", "128k", out,
  ]);
  return out;
}

async function renderJob(id: string, dir: string, storyboard: Storyboard, spec: Spec) {
  try {
    const scenes = [...storyboard.scenes].sort((a, b) => a.number - b.number);
    const parts: string[] = [];
    for (const [index, scene] of scenes.entries()) {
      await writeStatus(dir, { status: "running", progress: `Rendering scene ${index + 1} of ${scenes.length}` });
      parts.push(await renderScene(dir, index, scenes.length, scene, spec));
    }
    if (storyboard.callToAction?.trim()) parts.push(await renderEndCard(dir, storyboard, spec));
    await writeStatus(dir, { status: "running", progress: "Joining scenes" });
    const list = path.join(dir, "parts.txt");
    await writeFile(list, parts.map(part => `file '${part}'`).join("\n"));
    await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", path.join(dir, "output.mp4")]);
    await writeStatus(dir, { status: "completed" });
  } catch (error) {
    await writeStatus(dir, { status: "failed", message: error instanceof Error ? error.message : String(error) }).catch(() => undefined);
  } finally {
    stopBeat(id);
  }
}

/** Starts a render in this process and returns at once; poll with refreshLocalRun. */
export async function startLocalFinalRender(storyboard: Storyboard, spec: Spec) {
  if (!process.env.PIPER_URL?.trim()) throw new ProviderConfigurationError("Local voice (Piper)", ["PIPER_URL"]);
  await removeStaleJobs();
  const id = `render-${randomUUID()}`;
  const dir = path.join(renderRoot(), id);
  await mkdir(dir, { recursive: true });
  await writeStatus(dir, { status: "running", progress: "Queued" });
  startBeat(id, dir);
  void renderJob(id, dir, storyboard, spec);
  return { externalRunId: id };
}

// ---------- avatar (background job) ----------

const AVATAR_SIZE: Record<string, [number, number]> = {
  "9:16": [720, 1280],
  "16:9": [1280, 720],
  "1:1": [720, 720],
  "4:5": [720, 900],
};

/** POSTs JSON and returns the body. node:http, because fetch gives up waiting for headers after 300 s. */
function postForBytes(url: URL, token: string, body: string, timeoutMs: number): Promise<{ status: number; bytes: Buffer }> {
  return new Promise((resolve, reject) => {
    const request = http.request(url, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), authorization: `Bearer ${token}` },
    }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(chunk as Buffer));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, bytes: Buffer.concat(chunks) }));
      response.on("error", reject);
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error("The avatar service timed out")));
    request.on("error", reject);
    request.end(body);
  });
}

async function avatarJob(id: string, dir: string, input: { text: string; image: Uint8Array; aspectRatio: string }) {
  try {
    await writeStatus(dir, { status: "running", progress: "Recording the narration" });
    const audio = await piperSpeech(input.text);
    await writeStatus(dir, { status: "running", progress: "Lip-syncing the presenter on the GPU (a few minutes)" });
    const [width, height] = AVATAR_SIZE[input.aspectRatio] ?? AVATAR_SIZE["9:16"];
    const result = await postForBytes(
      new URL("/v1/avatar", process.env.AVATAR_URL),
      process.env.AVATAR_TOKEN ?? "",
      JSON.stringify({ audio: Buffer.from(audio).toString("base64"), image: Buffer.from(input.image).toString("base64"), width, height }),
      45 * 60_000,
    );
    if (result.status !== 200) {
      let detail = result.bytes.toString("utf8").slice(0, 400);
      try {
        detail = String((JSON.parse(detail) as { detail?: unknown }).detail ?? detail);
      } catch {
        /* plain text */
      }
      throw new Error(`The avatar service returned HTTP ${result.status}: ${detail}`);
    }
    await writeFile(path.join(dir, "output.mp4"), result.bytes);
    await writeStatus(dir, { status: "completed" });
  } catch (error) {
    await writeStatus(dir, { status: "failed", message: error instanceof Error ? error.message : String(error) }).catch(() => undefined);
  } finally {
    stopBeat(id);
  }
}

/** Starts a talking-presenter clip in this process and returns at once; poll with refreshLocalRun. */
export async function startLocalAvatar(input: { text: string; image: Uint8Array; aspectRatio: string }) {
  const missing = ["PIPER_URL", "AVATAR_URL", "AVATAR_TOKEN"].filter(name => !process.env[name]?.trim());
  if (missing.length) throw new ProviderConfigurationError("Local avatar", missing);
  await removeStaleJobs();
  const id = `avatar-${randomUUID()}`;
  const dir = path.join(renderRoot(), id);
  await mkdir(dir, { recursive: true });
  await writeStatus(dir, { status: "running", progress: "Queued" });
  startBeat(id, dir);
  void avatarJob(id, dir, input);
  return { externalRunId: id };
}

function jobDir(id: string): string {
  if (!/^(render|avatar)-[0-9a-f-]{36}$/.test(id)) throw new ProviderRequestError("Local render", null, "Unknown local render id");
  return path.join(renderRoot(), id);
}

export async function refreshLocalRun(externalRunId: string) {
  const dir = jobDir(externalRunId);
  let status: JobStatus;
  try {
    status = JSON.parse(await readFile(path.join(dir, "status.json"), "utf8")) as JobStatus;
  } catch {
    return { status: "failed" as const, message: `The ${jobLabel(externalRunId)} files are gone (removed or never written). Start a new ${jobLabel(externalRunId)}.`, output: undefined, asset: undefined };
  }
  if (status.status === "running" && !(await jobAlive(dir)))
    return { status: "failed" as const, message: `The ${jobLabel(externalRunId)} stopped because the app restarted. Start a new ${jobLabel(externalRunId)}.`, output: undefined, asset: undefined };
  if (status.status === "running") return { status: "pending" as const, message: status.progress, output: undefined, asset: undefined };
  if (status.status === "failed") return { status: "failed" as const, message: status.message ?? "Local render failed", output: undefined, asset: undefined };
  return { status: "completed" as const, output: undefined, asset: externalRunId };
}

/** Reads the finished video, then removes the job folder (the video is persisted to storage by the caller). */
export async function takeLocalRenderOutput(externalRunId: string) {
  const dir = jobDir(externalRunId);
  const bytes = new Uint8Array(await readFile(path.join(dir, "output.mp4")));
  return {
    bytes,
    contentType: "video/mp4",
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}
