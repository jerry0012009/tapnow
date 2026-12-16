import assert from "node:assert/strict";
import { runReview } from "./check-visual-review.mjs";

const prompt = "检查当前节点的构图。";
const text = "节点中的物体位置。";
const answer = { decision: "warn", summary: "只针对当前节点", issues: [], suggestions: ["重新检查当前节点。"] };
let finishFirst;
let finalCalls = 0;
const calls = [];
const review = await runReview({ nodeType: "text", nodeId: "review-a", nodeText: text, prompt, timeout: 30_000,
  request: async (method, endpoint, body) => {
    if (method === "GET") return { status: 503, body: {} };
    calls.push(body);
    if (endpoint.endsWith("creative-assist")) return { status: 200, body: { status: "no_match" } };
    if (endpoint.endsWith("/responses") && ++finalCalls === 1) {
      return new Promise(resolve => { finishFirst = () => resolve({ status: 200, body: { output_text: JSON.stringify({ ...answer, summary: "节点 A 完成" }) } }); });
    }
    return { status: 200, body: { output_text: JSON.stringify({ ...answer, summary: "节点 B 完成" }) } };
  },
  duringReview: async ({ page }) => {
    const deadline = Date.now() + 5000;
    while (!finishFirst && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(typeof finishFirst, "function", "node A request is still in flight");
    await page.evaluate(() => {
      const old = document.querySelector(".react-flow__node.selected");
      const next = old.cloneNode(true);
      next.dataset.id = "review-b";
      next.querySelector("textarea").value = "节点 B 的新目标";
      old.classList.remove("selected");
      old.after(next);
    });
    await page.locator(".panel").waitFor({ state: "hidden" });
    await page.locator(".launcher").click();
    const preview = page.locator(".body:not([hidden])");
    await preview.locator(".prompt").getByText("节点 B 的新目标").waitFor();
    assert.equal(await page.locator(".detect").isDisabled(), false, "B preview remains actionable while A completes");
    await page.locator(".detect").click();
    await page.locator(".review-tabs .review-tab").nth(1).waitFor();
    await page.locator(".review-task:not([hidden]) .llm").getByText("节点 B 完成").waitFor();
  },
  afterReview: async ({ page }) => {
    assert.equal(await page.locator(".review-tabs .review-tab").count(), 2);
    finishFirst();
    await page.locator(".review-tabs .review-tab").first().getByText("已完成").waitFor();
    await page.locator(".review-tabs .review-tab").first().click();
    await page.locator(".review-task:not([hidden]) .llm").getByText("节点 A 完成").waitFor();
    await page.locator(".review-tabs .review-tab").nth(1).click();
    await page.locator(".review-task:not([hidden]) .llm").getByText("节点 B 完成").waitFor();
    const labels = await page.locator(".review-tabs .review-tab").allTextContents();
    assert.equal(labels.length, 2);
    assert.notEqual(labels[0], labels[1]);
    assert.ok(labels.every(label => label.includes("已完成")));
  }
});
const finalBodies = calls.filter(body => body && Array.isArray(body.input));
assert.equal(finalBodies.length, 2);
const tasks = finalBodies.map(body => JSON.parse(body.input[0].content[0].text));
assert.deepEqual(new Set(tasks.map(task => task.node_id)), new Set(["review-a", "review-b"]));
assert.deepEqual(tasks.map(task => task.prompt).sort(), [prompt, "节点 B 的新目标"].sort());
console.log("PASS: simultaneous node reviews complete independently and remain available in separate tabs");
