import { describe, expect, it } from "vitest";
import { defaultVoiceId, findVoice, presenterLooks, voiceChoices, voiceSampleText } from "@contracts/voices";
import { joinWavs, speechChunks } from "./providers/local-media";

function wav(samples: number[], rate = 24000): Uint8Array {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((value, index) => data.writeInt16LE(value, index * 2));
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii"); header.writeUInt32LE(36 + data.length, 4); header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii"); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii"); header.writeUInt32LE(data.length, 40);
  return new Uint8Array(Buffer.concat([header, data]));
}

describe("voice choices", () => {
  it("has unique ids, a default, a sample line per language and presenter looks for both genders", () => {
    expect(new Set(voiceChoices.map(voice => voice.id)).size).toBe(voiceChoices.length);
    expect(findVoice(undefined).id).toBe(defaultVoiceId);
    expect(findVoice("no-such-voice").id).toBe(defaultVoiceId);
    for (const voice of voiceChoices) expect(voiceSampleText[voice.language]).toBeTruthy();
    for (const language of ["en", "pcm", "yo", "ig", "ha"] as const) {
      expect(voiceChoices.some(voice => voice.language === language && voice.gender === "woman")).toBe(true);
      expect(voiceChoices.some(voice => voice.language === language && voice.gender === "man")).toBe(true);
    }
    expect(presenterLooks.some(look => look.gender === "woman") && presenterLooks.some(look => look.gender === "man")).toBe(true);
  });
});

describe("speechChunks", () => {
  it("keeps sentences whole and under the limit", () => {
    const text = "One short sentence. Another one here! A third? " + "Long words without an end ".repeat(40);
    const chunks = speechChunks(text, 120);
    expect(chunks.every(chunk => chunk.length <= 120)).toBe(true);
    expect(chunks.join(" ").replace(/\s+/g, " ")).toBe(text.replace(/\s+/g, " ").trim());
    expect(chunks[0]).toBe("One short sentence. Another one here! A third?");
  });
  it("returns nothing for empty text", () => {
    expect(speechChunks("   ")).toEqual([]);
  });
});

describe("joinWavs", () => {
  it("joins the audio of WAVs with one format", () => {
    const joined = Buffer.from(joinWavs([wav([1, 2, 3]), wav([4, 5])]));
    expect(joined.toString("ascii", 0, 4)).toBe("RIFF");
    expect(joined.readUInt32LE(40)).toBe(10);
    expect([0, 1, 2, 3, 4].map(index => joined.readInt16LE(44 + index * 2))).toEqual([1, 2, 3, 4, 5]);
    expect(joined.readUInt32LE(4)).toBe(joined.length - 8);
  });
  it("refuses pieces with different formats", () => {
    expect(() => joinWavs([wav([1], 24000), wav([2], 16000)])).toThrow(/different formats/);
  });
});
