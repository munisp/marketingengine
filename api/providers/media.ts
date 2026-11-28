import { ProviderConfigurationError, ProviderRequestError, externalId, providerEnv, requestProviderJson } from "./http";

type JsonRecord = Record<string, unknown>;
export type MediaJobStatus = "pending" | "completed" | "failed";

function nestedRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" ? value as JsonRecord : {};
}

function jobId(value: unknown): string | null {
  const direct = externalId(value);
  if (direct) return direct;
  const record = nestedRecord(value);
  return externalId(record.data) ?? externalId(record.task) ?? externalId(record.response);
}

function templateUrl(template: string, id: string): string {
  if (!template.includes("{taskId}") && !template.includes("{requestId}")) {
    throw new ProviderConfigurationError("Media provider", ["A status/result URL containing {taskId} or {requestId}"]);
  }
  return template.replaceAll("{taskId}", encodeURIComponent(id)).replaceAll("{requestId}", encodeURIComponent(id));
}

function assertHttpUrl(value: string, provider: string): string {
  const parsed = new URL(value);
  if (!["https:", "http:"].includes(parsed.protocol)) throw new ProviderRequestError(provider, null, "The provider returned a non-HTTP media URL");
  return parsed.toString();
}

async function requestBytes(input: {
  provider: string;
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  maxBytes?: number;
}): Promise<{ bytes: Uint8Array; contentType: string }> {
  let response: Response;
  try {
    response = await fetch(assertHttpUrl(input.url, input.provider), {
      method: input.method ?? "GET",
      headers: { ...(input.body !== undefined ? { "content-type": "application/json" } : {}), ...input.headers },
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
      signal: AbortSignal.timeout(120_000),
      redirect: "error",
    });
  } catch {
    throw new ProviderRequestError(input.provider, null, `${input.provider} media could not be reached or timed out. The request was not automatically repeated.`);
  }
  if (!response.ok) throw new ProviderRequestError(input.provider, response.status, `${input.provider} returned HTTP ${response.status} for media. No successful generation was recorded.`);
  const length = Number(response.headers.get("content-length") ?? 0);
  const maxBytes = input.maxBytes ?? 100 * 1024 * 1024;
  if (length > maxBytes) throw new ProviderRequestError(input.provider, response.status, `${input.provider} media exceeds the 100 MB storage boundary`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length || bytes.length > maxBytes) throw new ProviderRequestError(input.provider, response.status, `${input.provider} returned empty or oversized media`);
  return { bytes, contentType: response.headers.get("content-type")?.split(";")[0] || "application/octet-stream" };
}

export async function generateElevenLabsSpeech(text: string) {
  const env = providerEnv("ElevenLabs", ["ELEVENLABS_API_KEY", "ELEVENLABS_VOICE_ID", "ELEVENLABS_MODEL_ID"]);
  const result = await requestBytes({
    provider: "ElevenLabs",
    url: `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(env.ELEVENLABS_VOICE_ID)}?output_format=mp3_44100_128`,
    method: "POST",
    headers: { "xi-api-key": env.ELEVENLABS_API_KEY, accept: "audio/mpeg" },
    body: { text, model_id: env.ELEVENLABS_MODEL_ID },
  });
  if (!result.contentType.startsWith("audio/")) throw new ProviderRequestError("ElevenLabs", 200, "ElevenLabs did not return audio bytes");
  return { ...result, extension: result.contentType.includes("wav") ? "wav" : "mp3" };
}

export async function startKieMediaJob(stage: "image" | "avatar", prompt: string, sourceUrl?: string) {
  const env = providerEnv("Kie", ["KIE_API_KEY", stage === "image" ? "KIE_IMAGE_API_URL" : "KIE_AVATAR_API_URL"]);
  const endpoint = stage === "image" ? env.KIE_IMAGE_API_URL : env.KIE_AVATAR_API_URL;
  const result = await requestProviderJson<JsonRecord>({
    provider: `Kie ${stage}`,
    url: assertHttpUrl(endpoint, "Kie"),
    method: "POST",
    headers: { authorization: `Bearer ${env.KIE_API_KEY}` },
    body: { prompt, ...(sourceUrl ? { image_url: sourceUrl, imageUrl: sourceUrl } : {}) },
  });
  const code = result.code;
  if (typeof code === "number" && code !== 200) throw new ProviderRequestError("Kie", 200, "Kie rejected the generation task");
  const externalRunId = jobId(result);
  if (!externalRunId) throw new ProviderRequestError("Kie", 200, "Kie returned no task ID; the job cannot be tracked");
  return { externalRunId };
}

export async function startFalTranscription(audioUrl: string) {
  const env = providerEnv("fal", ["FAL_KEY", "FAL_TRANSCRIPTION_API_URL"]);
  const result = await requestProviderJson<JsonRecord>({
    provider: "fal transcription",
    url: assertHttpUrl(env.FAL_TRANSCRIPTION_API_URL, "fal"),
    method: "POST",
    headers: { authorization: `Key ${env.FAL_KEY}` },
    body: { audio_url: audioUrl },
  });
  const externalRunId = jobId(result);
  if (!externalRunId) throw new ProviderRequestError("fal", 200, "fal returned no transcription request ID");
  return { externalRunId };
}

export async function startTesseractMotionEdit(prompt: string, videoUrl: string) {
  const env = providerEnv("Tesseract motion", ["TESSERACT_MOTION_API_URL", "TESSERACT_MOTION_API_KEY"]);
  const result = await requestProviderJson<JsonRecord>({
    provider: "Tesseract motion",
    url: assertHttpUrl(env.TESSERACT_MOTION_API_URL, "Tesseract motion"),
    method: "POST",
    headers: { authorization: `Bearer ${env.TESSERACT_MOTION_API_KEY}` },
    body: { prompt, video_url: videoUrl },
  });
  const externalRunId = jobId(result);
  if (!externalRunId) throw new ProviderRequestError("Tesseract motion", 200, "Tesseract returned no motion-edit task ID");
  return { externalRunId };
}

function jobStatus(payload: JsonRecord): { status: MediaJobStatus; message?: string } {
  const data = nestedRecord(payload.data);
  const flag = data.successFlag ?? data.success_flag ?? payload.successFlag ?? payload.success_flag;
  if (flag === 1 || flag === 4) return { status: "completed" };
  if (flag === 2 || flag === 3) return { status: "failed", message: String(data.errorMessage ?? data.failReason ?? "Provider generation failed") };
  const raw = String(payload.status ?? data.status ?? payload.state ?? data.state ?? "pending").toLowerCase();
  if (["completed", "complete", "succeeded", "success", "success_flag_1"].includes(raw)) return { status: "completed" };
  if (["failed", "failure", "error", "cancelled", "canceled"].includes(raw)) return { status: "failed", message: String(payload.error ?? data.error ?? "Provider generation failed") };
  return { status: "pending" };
}

function mediaUrl(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) { const found = mediaUrl(item); if (found) return found; }
    return null;
  }
  const record = value as JsonRecord;
  for (const key of ["resultUrl", "videoUrl", "audioUrl", "imageUrl", "url"]) {
    if (typeof record[key] === "string" && /^https?:\/\//.test(record[key])) return record[key];
  }
  for (const key of ["resultUrls", "result_urls", "output", "outputs", "result", "response", "data", "audio", "video", "image"]) {
    const found = mediaUrl(record[key]); if (found) return found;
  }
  return null;
}

export async function refreshMediaRun(input: { provider: string; externalRunId: string }) {
  if (input.provider === "elevenlabs") throw new ProviderRequestError("ElevenLabs", null, "Synchronous ElevenLabs runs do not have a polling endpoint");
  if (input.provider === "fal") {
    const env = providerEnv("fal", ["FAL_KEY", "FAL_TRANSCRIPTION_STATUS_API_URL", "FAL_TRANSCRIPTION_RESULT_API_URL"]);
    const headers = { authorization: `Key ${env.FAL_KEY}` };
    const statusPayload = await requestProviderJson<JsonRecord>({ provider: "fal status", url: templateUrl(env.FAL_TRANSCRIPTION_STATUS_API_URL, input.externalRunId), headers });
    const state = jobStatus(statusPayload);
    if (state.status !== "completed") return { ...state, output: undefined, asset: undefined };
    const output = await requestProviderJson<JsonRecord>({ provider: "fal result", url: templateUrl(env.FAL_TRANSCRIPTION_RESULT_API_URL, input.externalRunId), headers });
    return { status: "completed" as const, output, asset: undefined };
  }
  if (input.provider === "kie") {
    const env = providerEnv("Kie", ["KIE_API_KEY", "KIE_STATUS_API_URL"]);
    const payload = await requestProviderJson<JsonRecord>({ provider: "Kie status", url: templateUrl(env.KIE_STATUS_API_URL, input.externalRunId), headers: { authorization: `Bearer ${env.KIE_API_KEY}` } });
    const state = jobStatus(payload);
    return { ...state, output: undefined, asset: state.status === "completed" ? mediaUrl(payload) : undefined };
  }
  if (input.provider === "tesseract") {
    const env = providerEnv("Tesseract motion", ["TESSERACT_MOTION_API_KEY", "TESSERACT_MOTION_STATUS_API_URL"]);
    const payload = await requestProviderJson<JsonRecord>({ provider: "Tesseract status", url: templateUrl(env.TESSERACT_MOTION_STATUS_API_URL, input.externalRunId), headers: { authorization: `Bearer ${env.TESSERACT_MOTION_API_KEY}` } });
    const state = jobStatus(payload);
    return { ...state, output: undefined, asset: state.status === "completed" ? mediaUrl(payload) : undefined };
  }
  throw new ProviderRequestError(input.provider, null, "No status adapter exists for this media provider");
}

export async function downloadGeneratedMedia(provider: string, url: string) {
  return requestBytes({ provider, url });
}
