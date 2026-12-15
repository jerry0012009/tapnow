import test from "node:test";
import assert from "node:assert/strict";
import { isVideoMaterial, prepareVideoMaterials, videoDraftIdentity, videoFrameFits } from "../utils/video";
import { llmInternals, sentOutputIds } from "../utils/llm";
import { MAX_IMAGE_DATA_URL_CHARS } from "../utils/limits";
import type { ReviewDraft } from "../utils/reviewer";

const draft = (): ReviewDraft => ({ prompt: "评价参考视频的光线和动作", videoMaterials: [
  { materialId: "video-1", url: "https://files.tapnow.media/fixture.mov", sourceNodeId: "video-node", role: "upstream-video-reference" }
] });
test("MOV recognition ignores signed query and accepts video node without suffix", () => {
  assert(isVideoMaterial("https://files.tapnow.media/a.MOV?sig=fixture"));
  assert(isVideoMaterial("https://files.tapnow.media/asset", "video"));
  assert(!isVideoMaterial("https://files.tapnow.media/a.png"));
});
test("native frames preserve source identity and timestamps in both protocols", async () => {
  const input = draft();
  const prepared = await prepareVideoMaterials(input, { getManifest: () => ({ version: "0.1.23" }), sendNativeMessage: async (host, message: any) => {
    assert.equal(host, "com.acucompute.video");
    assert.equal(message.action, "video-frames");
    assert.equal(message.url, input.videoMaterials![0]!.url);
    assert(!("apiKey" in message));
    return { ok: true, omitted: 2, content: [{ type: "text", text: "### Frame at 00:00:03" }, { type: "image", data: "aGVsbG8=", mimeType: "image/jpeg" }] };
  } });
  assert.equal(videoDraftIdentity(input), videoDraftIdentity(prepared));
  assert.equal(input.videoMaterials![0]!.frames, undefined);
  const compact = JSON.parse(llmInternals.compactDraft(prepared));
  assert.equal(compact.video_materials[0].audio_analyzed, false);
  assert.deepEqual(compact.video_materials[0].sampled_timestamps, ["00:00:03"]);
  assert.equal(compact.video_materials[0].omitted_frames, 2);
  assert.equal(llmInternals.responseInput(prepared, true)[0]!.content.filter(p => p.type === "input_image").length, 1);
  assert.equal(llmInternals.userContent(prepared, true).filter(p => p.type === "image_url").length, 1);
  assert.equal(llmInternals.responseInput(prepared, false)[0]!.content.filter(p => p.type === "input_image").length, 0);
  const disabled = llmInternals.responseInput(prepared, false)[0]!.content[0]!;
  assert.deepEqual(JSON.parse(disabled.text!).video_materials[0].sent_frames, []);
});
test("native errors are explicit; hostile sources never reach the native host", async () => {
  let calls = 0;
  const runtime = { getManifest: () => ({ version: "0.1.23" }), sendNativeMessage: async () => { calls++; throw Error("Runtime unavailable"); } };
  const failed = await prepareVideoMaterials(draft(), runtime);
  assert.match(failed.videoMaterials![0]!.error!, /unavailable/);
  const input = draft(); input.videoMaterials![0]!.url = "https://files.tapnow.media.evil.test/fixture.mov";
  const refused = await prepareVideoMaterials(input, runtime);
  assert.equal(calls, 1);
  assert.match(refused.videoMaterials![0]!.error!, /域名/);
});
test("result video identity changes invalidate stale advice", () => {
  const input = draft(), changed = draft();
  changed.videoMaterials![0]!.url = "https://files.tapnow.media/new.mov";
  assert.notEqual(videoDraftIdentity(input), videoDraftIdentity(changed));
});

test("video frame slots follow outgoing order even for missing references", () => {
  const still = { url: "fixture", dataUrl: "data:image/png;base64,AAAA" };
  const images = Array(31).fill(still);
  assert.ok(videoFrameFits({ imageMaterials: images }));
  assert.equal(videoFrameFits({ imageMaterials: [...images, { url: "missing" }] }), false);
});

test("an unsendable current frame stops reference sampling unless a goal or another frame is usable", async () => {
  const header = "data:image/jpeg;base64,";
  const small = "/9j/AAAA";
  const frameChars = header.length + small.length;
  const stills = (remaining: number) => {
    const total = MAX_IMAGE_DATA_URL_CHARS - remaining - 3 * header.length;
    return [6_000_000, 6_000_000, total - 12_000_000].map(size => ({ url: "fixture", dataUrl: header + "A".repeat(size) }));
  };
  assert.equal(videoFrameFits({ imageMaterials: stills(header.length) }), false);
  for (const [remaining, prompt, expectedCalls] of [[frameChars, "", 2], [frameChars - 4, "", 1], [frameChars - 4, "有词", 2]] as const) {
    const input = draft();
    input.prompt = prompt;
    input.imageMaterials = stills(remaining);
    input.videoMaterials!.unshift({ materialId: "current", url: "https://files.tapnow.media/current.mp4", role: "focused-video-output-unbound" });
    assert.ok(videoFrameFits(input));
    let calls = 0;
    const prepared = await prepareVideoMaterials(input, {
      getManifest: () => ({ version: "0.1.38" }),
      sendNativeMessage: async () => {
        calls++;
        return { ok: true, content: [small + "AAAA", small].map(data => ({ type: "image", mimeType: "image/jpeg", data })) };
      }
    });
    assert.equal(calls, expectedCalls);
    assert.equal(sentOutputIds(prepared, true).length, Number(remaining === frameChars));
  }
});

test("audio evidence uses the existing local native channel, never the main reviewer key payload", async () => {
  const audio = { baseUrl: "https://console.acucompute.com/v1", apiKey: "fixture-private-key", model: "gemini-3.8-flash" };
  const prepared = await prepareVideoMaterials(draft(), {
    getManifest: () => ({ version: "0.1.28" }),
    sendNativeMessage: async (_, message: any) => {
      assert.deepEqual(message.audio, audio);
      return { ok: true, content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/jpeg" }],
        audio: { status: "complete", analyzed: true, model: audio.model,
          transcription: [], audio_tags: [{ start: "00:00:01", end: "00:00:03", tag: "engine accelerating" }] } };
    }
  }, audio);
  const compact = llmInternals.compactDraft(prepared);
  assert(!compact.includes(audio.apiKey));
  const evidence = JSON.parse(compact).video_materials[0];
  assert.equal(evidence.audio_analyzed, true);
  assert.equal(evidence.audio.audio_tags[0].start, "00:00:01");
});

test("audio failure does not discard successful visual samples", async () => {
  const prepared = await prepareVideoMaterials(draft(), { getManifest: () => ({ version: "0.1.28" }),
    sendNativeMessage: async () => ({ ok: true, content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/jpeg" }],
      audio: { status: "failed", analyzed: false, error: "Audio unavailable" } })
  });
  assert.equal(prepared.videoMaterials![0].frames!.length, 1);
  assert.equal(prepared.videoMaterials![0].audio!.status, "failed");
  assert.equal(prepared.videoMaterials![0].error, undefined);
});
