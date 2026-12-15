import assert from "node:assert/strict";
import test from "node:test";
import { imageReviewTurn, reviewWithLlm } from "../utils/llm";
import { MAX_REVIEW_TEXT_MATERIAL_ITEM_CHARS } from "../utils/limits";
import { draftIdentity, feedbackLimit, learnablePrompt } from "../utils/visual-review";
import type { ReviewNodeInfo } from "../utils/reviewer";

const prompt = "Write one sentence about a blue door.";
const text = "The window was green.";
const draft = {
  canvasId: "fixture-canvas",
  nodeId: "fixture-text",
  nodeType: "text",
  prompt,
  promptSource: "focused-node-input",
  nodeInfo: { id: "fixture-text", nodeType: "text", prompt, text, media: [], data: {} } as ReviewNodeInfo,
};

for (const trusted of [false, true]) {
  test(`text output survives the ${trusted ? "GYZ" : "ordinary"} review request`, async () => {
    const calls: string[] = [];
    await reviewWithLlm(draft, {
      apiKey: "fixture", baseUrl: "https://api.acucompute.com/v1", protocol: "responses",
      model: trusted ? "gpt-6.3-astra" : "gpt-6.1-sol", includeImages: false,
    }, {
      reviewId: trusted ? crypto.randomUUID() : undefined,
      learnPrompt: trusted,
      fetchImpl: async (_, init) => {
        calls.push(String(init?.body));
        return Response.json({ output_text: JSON.stringify({
          decision: "warn", summary: "Fixture review", issues: [], suggestions: [],
        }) });
      },
    });
    assert.equal(calls.length, 1);
    const body = JSON.parse(calls[0]);
    assert.equal(JSON.parse(body.input[0].content[0].text).prompt, prompt);
    assert.equal(JSON.parse(body.input[0].content[0].text).focus_node.text, text);
    if (trusted) assert.equal(body.metadata.acu_tapnow_learn, "prompt_v1");
    assert.ok(calls[0].includes(text), "Selected node output is missing from the outgoing request");
  });
}

const images = ["AAAA", "AQID"].map((data, index) => ({
  url: "https://files.tapnow.media/fixture", dataUrl: `data:image/png;base64,${data}`,
  role: "upstream-reference", materialId: `image-${index + 1}`, reference: `Image ${index + 1}`
}));

test("generated text stays separate from the prompt, upstream context and ordered references", () => {
  for (const includeImages of [false, true]) {
    for (const output of [text, ""]) {
      const current = { ...draft, nodeInfo: { ...draft.nodeInfo, text: output }, imageMaterials: images,
        upstreamSummary: "Upstream context", referenceBindings: [] };
      const [task, ...parts] = imageReviewTurn(current, includeImages).content;
      const parsed = JSON.parse(task.text);
      assert.equal(parsed.prompt, prompt);
      assert.equal(parsed.prompt_source, draft.promptSource);
      assert.equal(parsed.focus_node?.text ?? "", output);
      assert.equal(parsed.upstream_context, current.upstreamSummary);
      assert.deepEqual(parsed.image_materials.map((image: any) => [image.order, image.material_id, image.reference]),
        includeImages ? [[1, "image-1", "Image 1"], [2, "image-2", "Image 2"]] : []);
      assert.deepEqual(parts.map(part => part.image_url), includeImages ? images.map(image => image.dataUrl) : []);
      assert.equal(learnablePrompt(current, includeImages), true);
      assert.equal(learnablePrompt({ ...current, prompt: text, promptSource: "tapnow-api.node.data.text" }, includeImages), false);
    }
  }
});

test("the review caps generated text, checks full output identity and counts the feedback envelope", () => {
  const prefix = "x".repeat(MAX_REVIEW_TEXT_MATERIAL_ITEM_CHARS);
  const current = { ...draft, imageMaterials: images, nodeInfo: { ...draft.nodeInfo, text: prefix + "A" } };
  const changed = { ...current, nodeInfo: { ...current.nodeInfo, text: prefix + "B" } };
  assert.notEqual(draftIdentity(current), draftIdentity(changed));
  assert.deepEqual(JSON.parse(imageReviewTurn(current).content[0].text).focus_node, { text: prefix, text_truncated: true });
  assert.match(feedbackLimit({ ...current, prompt: "p".repeat(45_000) }, "summary"), /过长/);
  assert.equal(learnablePrompt({ ...current, prompt: "p".repeat(45_000) }, true), false);
});
