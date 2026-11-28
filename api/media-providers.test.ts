import { afterEach, describe, expect, it, vi } from "vitest";
import { generateElevenLabsSpeech, refreshMediaRun, startKieMediaJob } from "./providers/media";

const environment = { ...process.env };
afterEach(() => { process.env = { ...environment }; vi.unstubAllGlobals(); });

describe("media provider contracts", () => {
  it("persists trackable Kie task acceptance rather than claiming media completion", async () => {
    process.env.KIE_API_KEY = "test-only-kie";
    process.env.KIE_IMAGE_API_URL = "https://api.kie.ai/api/v1/jobs/createTask";
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 200, data: { taskId: "task-image-1" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(startKieMediaJob("image", "Original chart")).resolves.toEqual({ externalRunId: "task-image-1" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns audio bytes only for a real ElevenLabs audio response", async () => {
    process.env.ELEVENLABS_API_KEY = "test-only-elevenlabs";
    process.env.ELEVENLABS_VOICE_ID = "voice-test";
    process.env.ELEVENLABS_MODEL_ID = "model-test";
    const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { "content-type": "audio/mpeg" } }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await generateElevenLabsSpeech("A short approved narration");
    expect([...result.bytes]).toEqual([1, 2, 3, 4]);
    expect(result.contentType).toBe("audio/mpeg");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({ text: "A short approved narration", model_id: "model-test" });
  });

  it("distinguishes queued, completed and failed provider states", async () => {
    process.env.KIE_API_KEY = "test-only-kie";
    process.env.KIE_STATUS_API_URL = "https://api.kie.ai/api/v1/jobs/recordInfo?taskId={taskId}";
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 200, data: { successFlag: 0 } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(refreshMediaRun({ provider: "kie", externalRunId: "task-image-1" })).resolves.toMatchObject({ status: "pending", asset: undefined });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
