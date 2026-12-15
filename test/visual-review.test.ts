import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SETTINGS } from "../utils/reviewer";
import { checkReviewImages, imageReviewTurn } from "../utils/llm";
import { draftIdentity, feedbackLimit, videoTeam } from "../utils/visual-review";

const image = { url: "https://files.tapnow.media/image?signature=hidden", dataUrl: "data:image/png;base64,AAAA", materialId: "image-1" };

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
