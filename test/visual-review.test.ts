import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SETTINGS } from "../utils/reviewer";
import { checkReviewImages, imageReviewTurn, reviewWithLlm } from "../utils/llm";
import { draftIdentity, feedbackLimit, learnablePrompt, videoTeam } from "../utils/visual-review";

const image = { url: "https://files.tapnow.media/image?signature=hidden", dataUrl: "data:image/png;base64,AAAA", materialId: "image-1" };

const config = { apiKey: "fixture", baseUrl: "https://api.acucompute.com/v1", protocol: "responses" as const,
  model: "gpt-6.1-sol", includeImages: true };
const original = { canvasId: "canvas", nodeId: "text-1", nodeType: "text", prompt: "从远景跟拍", promptSource: "focused-node-input" };

test("ordinary instructions are unchanged and GYZ local replacements are limited to built-in instructions", async () => {
  const custom = "仅判断空间关系。不要改写原提示词。\n禁止建议替换句。";
  for (const prompt of [custom, DEFAULT_SETTINGS.llmPrompt]) {
    for (const trusted of [false, true]) {
      let seen: any;
      await reviewWithLlm(original, { ...config, prompt }, {
        reviewId: trusted ? crypto.randomUUID() : undefined,
        fetchImpl: async (_, init) => {
          seen = JSON.parse(String(init?.body));
          return Response.json({ output_text: JSON.stringify({ decision: "allow", summary: "完成", issues: [], suggestions: [] }) });
        }
      });
      if (!trusted) {
        assert.equal(seen.instructions, prompt);
        assert.equal(seen.model, config.model);
        assert.equal(seen.metadata, undefined);
        assert.equal(seen.reasoning, undefined);
      } else if (prompt === custom) {
        assert.ok(seen.instructions.startsWith(`[ACU TapNow v1]\n${custom}\n`));
        assert.doesNotMatch(seen.instructions, /可直接粘贴的替换句/);
      } else {
        assert.match(seen.instructions, /可直接粘贴的替换句/);
        assert.doesNotMatch(seen.instructions, /不要改写原提示词/);
      }
    }
  }
});

test("trusted reviews do not retry an uncertain network failure or remove the schema", async () => {
  for (const error of [true, false]) {
    let attempts = 0;
    await assert.rejects(reviewWithLlm(original, config, { reviewId: crypto.randomUUID(), retryDelayMs: 0,
      fetchImpl: async () => {
        attempts++;
        if (error) throw new Error("connection closed");
        return Response.json({ error: "json_schema unavailable" }, { status: 503 });
      } }));
    assert.equal(attempts, 1);
  }
});

test("only source prompts are eligible for evaluation, with no synthetic user feedback", () => {
  for (const promptSource of ["focused-node-input", "tapnow-api.node.data.prompt", "running-node-prompt"]) {
    assert.ok(learnablePrompt({ ...original, promptSource }, false));
  }
  for (const promptSource of ["direct-upstream-text-output", "tapnow-api.node.data.text", "focused-node-dom", null]) {
    assert.equal(learnablePrompt({ ...original, promptSource }, true), false);
  }
  assert.equal(learnablePrompt({ ...original, prompt: "" }, false), false);
  assert.equal(learnablePrompt({ ...original, imageMaterials: Array(9).fill(image) }, true), false);
  assert.equal(learnablePrompt({ ...original, nodeId: null }, true), false);
});

test("video review retains sample markers and isolates prompt-only learning from the frame evidence", async () => {
  let seen: any;
  const draft = { ...original, nodeType: "video", videoMaterials: [{ materialId: "video-1", role: "focused-video-output-unbound" as const,
    url: "https://files.tapnow.media/movie.mp4", frames: [{ timestamp: "00:00:02", dataUrl: "data:image/jpeg;base64,AAAA" }] }] };
  await reviewWithLlm(draft, config, { reviewId: crypto.randomUUID(), learnPrompt: learnablePrompt(draft, true),
    fetchImpl: async (_, init) => {
      seen = JSON.parse(String(init?.body));
      return Response.json({ output_text: JSON.stringify({ decision: "warn", summary: "完成", issues: [], suggestions: [] }) });
    } });
  assert.equal(seen.metadata.acu_tapnow_learn, "prompt_v1");
  assert.equal(seen.input[0].type, "message");
  const task = JSON.parse(seen.input[0].content[0].text);
  assert.equal(task.video_materials.length, 1);
  assert.equal(task.prompt, original.prompt);
  assert.equal(task.image_materials.length, 0);
  assert.match(seen.input[0].content[1].text, /00:00:02/);
  assert.equal(seen.input[0].content[2].type, "input_image");
});

test("ordinary Responses sends one usable reference while GYZ rejects the same incomplete set", async () => {
  const draft = { prompt: "检查两张参考图的构图和配色", imageMaterials: [
    { ...image, role: "upstream-reference" },
    { url: "https://files.tapnow.media/missing", materialId: "image-2", role: "upstream-reference", captureError: "HTTP 404" }
  ] };
  const settings = { apiKey: "fixture", baseUrl: "https://api.acucompute.com/v1", protocol: "responses" as const,
    model: "gpt-6.1-sol", includeImages: true };
  const calls: any[] = [];
  const fetchImpl: typeof fetch = async (_url, init) => {
    calls.push(JSON.parse(String(init?.body)));
    return Response.json({ output_text: JSON.stringify({ decision: "allow", summary: "仅审阅第一张", issues: [], suggestions: [] }) });
  };
  const result = await reviewWithLlm(draft, settings, { fetchImpl });
  assert.equal(result.summary, "仅审阅第一张");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, settings.model);
  assert.deepEqual(calls[0].input[0].content.filter((part: any) => part.type === "input_image"),
    [{ type: "input_image", image_url: image.dataUrl }]);
  await assert.rejects(reviewWithLlm(draft, { ...settings, model: "gpt-6.3-astra" },
    { fetchImpl, reviewId: crypto.randomUUID() }), /image-2 原图读取失败/);
  assert.equal(calls.length, 1);
});

test("preparation fails closed on missing images and aggregate, count or feedback overflow", () => {
  assert.throws(() => checkReviewImages({ imageMaterials: [image, { url: "u", materialId: "image-2" }] }, true), /image-2/);
  assert.throws(() => checkReviewImages({ imageOverflow: true }, true), /上限/);
  const large = { ...image, dataUrl: image.dataUrl + "A".repeat(7_000_000) };
  assert.throws(() => checkReviewImages({ imageMaterials: [large, large, large] }, true), /预算/);
  assert.match(feedbackLimit({ imageMaterials: [large] }, "ok"), /单张/);
  assert.match(feedbackLimit({ imageMaterials: Array(9).fill(image) }, "ok"), /8/);
  assert.match(feedbackLimit({ imageMaterials: [image] }, "x".repeat(16_001)), /过长/);
  assert.match(feedbackLimit({ imageMaterials: [image], prompt: "x".repeat(64_000) }, "ok"), /过长/);
});

test("same URL with changed version, role, canvas, goal or order is a different draft", () => {
  const result = { ...image, role: "focused-node-output", version: "v1" };
  const draft = { canvasId: "canvas", nodeId: "node", prompt: "current", imageMaterials: [image, result] };
  for (const change of [{ canvasId: "other" }, { nodeId: "next" }, { prompt: "changed" }, { imageMaterials: [result, image] },
    { imageMaterials: [image, { ...result, role: "upstream-reference" }] }, { imageMaterials: [image, { ...result, version: "v2" }] }]) {
    assert.notEqual(draftIdentity(draft), draftIdentity({ ...draft, ...change }));
  }
  assert.doesNotMatch(JSON.stringify(imageReviewTurn(draft)), /signature/);
});

test("only an authenticated, uncached, exact GYZ capability can change the review path", async t => {
  const capability = { version: 1, team: "GYZ", canWrite: false, model: "gpt-6.3-astra", effort: "high" };
  let value = capability;
  const mock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.acucompute.com/v1/private-acu/tapnow-capabilities");
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer fixture");
    return Response.json(value);
  });
  assert.equal(await videoTeam({ ...DEFAULT_SETTINGS, llmIncludeImages: false }, "fixture"), null);
  assert.equal(await videoTeam({ ...DEFAULT_SETTINGS, llmBaseUrl: "https://api.openai.com/v1" }, "fixture"), null);
  assert.equal(mock.mock.callCount(), 0);
  assert.deepEqual(await videoTeam(DEFAULT_SETTINGS, "fixture"), { canWrite: false });
  for (const change of [{ version: 2 }, { team: "other" }, { model: "custom" }, { effort: "low" }, { canWrite: undefined }]) {
    value = { ...capability, ...change };
    assert.equal(await videoTeam(DEFAULT_SETTINGS, "fixture"), null);
  }
});
