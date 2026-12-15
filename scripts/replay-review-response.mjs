import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { runReview } from "./check-visual-review.mjs";

// Replay an already sanitized Responses envelope. Do not print the response or
// model text, and never retry or forward the intercepted request to a provider.
const [file, extensionDir, expected = "valid"] = process.argv.slice(2);
if (!file || !["legacy-error", "valid", "invalid", "skip"].includes(expected)) {
  throw new Error("Usage: node scripts/replay-review-response.mjs SANITIZED_JSON EXTENSION_DIR [legacy-error|valid|invalid|skip]");
}
const raw = await fs.readFile(file);
const envelope = JSON.parse(raw);
const result = await runReview({ extensionDir, settings: { llmModel: "gpt-6.3-astra" },
  prompt: expected === "skip" || expected === "legacy-error" ? "?" : "检查当前构图与目标是否一致",
  request: async (method, path) => {
    if (method === "GET" && path === "/v1/private-acu/tapnow-capabilities") {
      return { status: 200, body: { version: 1, team: null, canWrite: false } };
    }
    assert.equal(method, "POST");
    if (path === "/v1/private-acu/creative-assist") return { status: 200, body: { status: "no_match" } };
    assert.equal(path, "/v1/responses");
    return { status: 200, body: raw };
  }, timeout: 45_000 });
const calls = result.requests.filter(call => call.path === "/v1/responses").length;
const outcome = result.summary.includes("没有足够的可审内容") ? "skip"
  : result.summary.includes("审阅结果不是有效 JSON") ? "legacy-error"
  : result.summary.includes("调用失败") ? "invalid" : "valid";
console.log({ version: result.version, calls, outcome, status: envelope.status, outputItems: envelope.output?.length });
assert.equal(outcome, expected);
assert.equal(calls, expected === "skip" ? 0 : 1);
if (expected === "valid") {
  const answer = envelope.output.find(item => item.phase === "final_answer");
  const review = JSON.parse(answer.content.map(item => item.text).join(""));
  assert.ok(result.summary.includes(review.summary.trim()), "final review summary should be visible");
  assert.ok(review.suggestions.every(s => result.suggestions.some(value => value.includes(s.trim()))), "final suggestions should be visible");
}
