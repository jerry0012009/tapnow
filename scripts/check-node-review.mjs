import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { runReview } from "./check-visual-review.mjs";

const output = path.resolve("artifacts/private/node-review");
const extensionDir = path.resolve(process.env.TAPNOW_TEST_EXTENSION || ".output/companion/chrome-mv3");
await fs.mkdir(output, { recursive: true });
const context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true,
  args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND",
    `--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`] });
let image;
try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const sites = ["https://app.tapnow.ai/canvas/00000000-0000-4000-8000-000000000139", "https://workrally.qq.com/toolbox/canvas/fixture"];
  const unexpected = [];
  await context.route("https://**/*", route => {
    const url = route.request().url();
    if (!sites.includes(url)) {
      if (!url.endsWith("favicon.ico")) unexpected.push(new URL(url).pathname);
      return route.abort();
    }
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><title>${new URL(url).hostname}</title>
      <main class="react-flow"><div class="react-flow__viewport"><div class="react-flow__node selected" data-id="text-first">测试节点</div></div></main>` });
  });
  const source = await context.newPage();
  const panel = await context.newPage();
  const errors = [];
  panel.on("pageerror", e => errors.push(e.message));
  await panel.setViewportSize({ width: 390, height: 844 });
  await panel.goto(new URL("/sidepanel.html", worker.url()).href);
  await panel.locator("#backupPage").waitFor();
  assert.equal(await panel.locator("#readPage, #panel-copilot, #askQuestion, [data-assist]").count(), 0);
  await panel.locator('[data-tab="settings"]').click();
  await panel.frameLocator("iframe").locator("#enabled").waitFor();
  await panel.locator('[data-tab="backup"]').click();
  assert.equal(await panel.locator(".backup-item").count(), 0);
  for (const [index, site] of sites.entries()) {
    await source.goto(site);
    await source.bringToFront();
    const dock = source.locator("#tapnow-companion-host .dock");
    await dock.getByRole("button", { name: "网页备份" }).waitFor();
    assert.equal(await dock.locator(".launcher").isVisible(), index === 0);
    assert.equal(await dock.getByText("副驾驶").count(), 0);
    assert.equal(await panel.locator(".backup-item").count(), index);
    await panel.locator("#backupPage").evaluate(el => el.click());
    await panel.locator(".backup-item").nth(index).waitFor();
    assert.match(await panel.locator(".backup-item").first().innerText(), new RegExp(new URL(site).hostname));
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
  await panel.screenshot({ path: path.join(output, "backup.png") });
  image = Buffer.from(await source.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 96;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#d04020";
    ctx.fillRect(0, 0, 96, 96);
    return canvas.toDataURL().split(",")[1];
  }), "base64");
} finally { await context.close(); }

const prompt = "固定镜头跟拍人物从门口走到窗前，保持人物全身入画。";
const suggestion = "改提示词：机位固定在门边，人物走到窗前，全程保留全身和两处空间标志。";
const answer = { decision: "warn", summary: "固定机位与跟拍要求冲突。", issues: [], suggestions: [suggestion] };
const capability = { version: 1, team: "GYZ", canWrite: true, model: "gpt-6.3-astra", effort: "high" };
const request = async (method, endpoint, body) => {
  if (method === "GET") return { status: 200, body: capability };
  if (endpoint.endsWith("creative-assist")) return { status: 200, body: { status: "no_match" } };
  assert.equal(endpoint, "/v1/responses");
  if (body.metadata?.acu_tapnow === "feedback_v1") {
    return { status: 200, headers: { "X-ACU-TapNow-Feedback": "submitted_v1" }, body: { output_text: "收到" } };
  }
  return { status: 200, headers: { "X-ACU-TapNow-Feedback": "gyz_v1", "X-ACU-TapNow-Review": "fixture-139" },
    body: { output_text: body.text ? JSON.stringify(answer) : "一片红色" } };
};
const options = { extensionDir, prompt, request, timeout: 45_000 };
const nodeText = "成片中人物一直站在门口。";
const textNode = { ...options, nodeType: "text", nodeId: "text-original", nodeText };
async function switchNode(page) {
  await page.evaluate(() => {
    const old = document.querySelector(".react-flow__node.selected");
    const next = old.cloneNode(true);
    next.dataset.id = "text-new";
    next.querySelector("textarea").value = "新节点的目标";
    old.classList.remove("selected");
    old.after(next);
  });
  await page.locator(".panel").waitFor({ state: "hidden" });
}

let finalCalls = 0;
const text = await runReview({ ...textNode,
  request: async (method, endpoint, body) => {
    if (body?.text && ++finalCalls > 1) return { status: 503, body: { error: "json_schema unavailable" } };
    return request(method, endpoint, body);
  },
  beforeReview: async ({ page }) => {
    assert.match(await page.locator(".learn-notice").innerText(), /自动评估.*团队复用/);
  },
  afterReview: async ({ page, requests }) => {
    assert.equal(requests.length, 3);
    const final = requests.at(-1).body;
    assert.equal(final.metadata.acu_tapnow_learn, "prompt_v1");
    assert.equal(final.input[0].content.length, 1);
    const task = JSON.parse(final.input[0].content[0].text);
    assert.equal(task.node_type, "text");
    assert.equal(task.prompt, prompt);
    assert.equal(task.focus_node.text, nodeText);
    assert.ok(!JSON.stringify(requests[1].body).includes(nodeText));
    assert.deepEqual(task.image_materials, []);
    assert.equal(final.text.format.name, "tapnow_review");
    assert.equal(final.text.format.strict, true);
    const activeTask = page.locator(".review-task:not([hidden])");
    assert.equal(await activeTask.locator(".llm").getAttribute("class"), "llm");
    assert.equal(await activeTask.locator(".suggestion").first().innerText(), suggestion);
    await page.screenshot({ path: path.join(output, "text.png") });
    await page.locator(".detect").click();
    await page.locator(".review-task:not([hidden]) .llm").getByText("调用失败").waitFor();
    assert.equal(finalCalls, 2);
    const activeBody = page.locator(".review-task:visible");
    assert.match(await activeBody.innerText(), /上次成功审阅/);
    assert.doesNotMatch(await activeBody.innerText(), /未发现问题/);
    assert.equal(await activeBody.locator(".suggestion").first().innerText(), suggestion);
    await switchNode(page);
    await page.locator(".launcher").click();
    await page.locator(".prompt").getByText("新节点的目标").waitFor();
    assert.doesNotMatch(await page.locator(".body:not([hidden])").innerText(), /固定机位与跟拍/);
  },
  afterReview: async ({ page }) => {
    await page.locator(".review-tabs button").nth(1).waitFor();
    await page.locator(".review-tabs button").first().getByText("已完成").waitFor();
    await page.locator(".review-tabs button").nth(1).getByText("已完成").waitFor();
    assert.match(await page.locator(".review-tabs").innerText(), /text-original[\s\S]*text-new/);
  } });
assert.equal(text.requests.filter(call => call.body?.metadata?.acu_tapnow === "feedback_v1").length, 0);

const closed = await runReview({ ...textNode, referenceImage: image, settings: { llmIncludeImages: false } });
const textOnly = closed.requests.filter(call => call.path.endsWith("responses"));
assert.equal(textOnly.length, 1);
assert.equal(textOnly[0].body.metadata.acu_tapnow_learn, "prompt_v1");
assert.equal(JSON.parse(textOnly[0].body.input[0].content[0].text).focus_node.text, nodeText);
assert.doesNotMatch(JSON.stringify(closed.requests), /data:image|files\.tapnow|input_image/);

const correction = "保留人物走到窗前的动作。";
const replay = await runReview({ ...textNode, referenceImage: image, feedback: correction });
const turns = replay.requests.filter(call => call.path.endsWith("responses"));
assert.equal(turns.length, 2);
const [review, manual] = turns;
assert.equal(review.body.metadata.acu_tapnow_learn, "prompt_v1");
assert.equal(manual.body.metadata.acu_tapnow_learn, undefined);
assert.deepEqual(manual.body.input[0], review.body.input[0]);
assert.equal(JSON.parse(review.body.input[0].content[0].text).focus_node.text, nodeText);
assert.equal(manual.body.input[1].content[0].text, JSON.stringify(answer));
assert.deepEqual(manual.body.input[2].content, [{ type: "input_text", text: correction }]);
assert.match(replay.feedbackResult, /已提交评估/);

const staleFeedback = await runReview({ ...textNode, referenceImage: image, feedback: correction,
  beforeFeedback: ({ current }) => { current.nodeText = "人物现在站在窗边。"; } });
assert.match(staleFeedback.feedbackResult, /已变化/);
assert.equal(staleFeedback.requests.some(call => call.body?.metadata?.acu_tapnow === "feedback_v1"), false);

let activeDraft;
const staleReview = await runReview({ ...textNode,
  beforeReview: ({ current }) => { activeDraft = current; },
  request: async (...args) => {
    if (args[1].endsWith("creative-assist")) activeDraft.nodeText = "人物现在站在窗边。";
    return request(...args);
  } });
assert.match(staleReview.summary, /已变化/);
assert.equal(staleReview.requests.some(call => call.path.endsWith("responses")), false);

let switchFeedback;
const feedback = await runReview({ ...options, image,
  request: async (...args) => {
    if (args[0] === "GET" && switchFeedback) await switchFeedback();
    return request(...args);
  }, afterReview: async ({ page, requests }) => {
    switchFeedback = () => switchNode(page);
    await page.locator(".feedback textarea").fill("保持主体的位置");
    await page.locator(".feedback [type=submit]").click();
    await page.locator(".panel").waitFor({ state: "hidden" });
    await page.locator(".launcher").click();
    await page.locator(".prompt").getByText("新节点的目标").waitFor();
    assert(requests.some(request => request.method === "POST" && request.body?.metadata?.acu_tapnow === "feedback_v1"),
      `feedback already submitted from its review remains bound after navigation: ${JSON.stringify(requests.map(r => [r.method,r.path,r.body?.metadata?.acu_tapnow]))}`);
  } });
assert.equal(feedback.requests.filter(call => call.body?.metadata?.acu_tapnow === "feedback_v1").length, 1);

let activePage;
const edited = await runReview({ ...options, nodeType: "text", nodeId: "text-original",
  beforeReview: ({ page }) => { activePage = page; },
  request: async (...args) => {
    if (args[1].endsWith("creative-assist")) await activePage.locator("main textarea").fill("重新创作的目标");
    return request(...args);
  } });
assert.match(edited.summary, /输入或素材已变化/);
assert.equal(edited.requests.filter(call => call.path.endsWith("responses")).length, 0);

let switched = false;
const changing = await runReview({ ...options, nodeType: "text", nodeId: "text-original",
  beforeReview: ({ page }) => { activePage = page; },
  request: async (...args) => {
    if (args[1].endsWith("creative-assist") && !switched) {
      switched = true;
      await switchNode(activePage);
      await activePage.locator(".launcher").click();
      await activePage.locator(".prompt").getByText("新节点的目标").waitFor();
      await activePage.locator(".detect").click();
    }
    return request(...args);
  },
  afterReview: async ({ page }) => {
    await page.locator(".review-tabs button").nth(1).waitFor();
    await page.locator(".review-tabs button").first().getByText("已完成").waitFor();
    await page.locator(".review-tabs button").nth(1).getByText("已完成").waitFor();
    assert.match(await page.locator(".review-tabs").innerText(), /text-original[\s\S]*text-new/);
  } });
const finals = changing.requests.filter(call => call.path.endsWith("responses"));
assert.equal(finals.length, 2);
const reviewedNodes = finals.map(final => JSON.parse(final.body.input[0].content[0].text));
assert.deepEqual(new Set(reviewedNodes.map(review => review.node_id)), new Set(["text-original", "text-new"]));
assert.deepEqual(reviewedNodes.map(review => review.prompt).sort(), ["另一个阶段的检测目标", prompt].sort());
assert(finals.every(final => final.body.metadata.acu_tapnow_learn === "prompt_v1"));

let releaseFirst;
let finalReviewCount = 0;
const parallel = await runReview({ ...textNode,
  request: async (method, endpoint, body) => {
    if (endpoint.endsWith("/creative-assist")) return request(method, endpoint, body);
    if (endpoint.endsWith("/responses") && body.metadata?.acu_tapnow_learn === "prompt_v1") {
      if (++finalReviewCount === 1) return new Promise(resolve => { releaseFirst = () => resolve({ status: 200,
        headers: { "X-ACU-TapNow-Feedback": "gyz_v1" }, body: { output_text: JSON.stringify({ ...answer, summary: "旧节点独立审阅完成" }) } }); });
      return { status: 200, headers: { "X-ACU-TapNow-Feedback": "gyz_v1" }, body: { output_text: JSON.stringify({ ...answer, summary: "新节点独立审阅完成" }) } };
    }
    return request(method, endpoint, body);
  },
  duringReview: async ({ page }) => {
    await page.waitForFunction(() => document.querySelectorAll(".react-flow__node").length === 1);
    const started = Date.now();
    while (!releaseFirst && Date.now() - started < 10_000) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(typeof releaseFirst, "function", "first review reached its pending response");
    await page.evaluate(() => {
      const old = document.querySelector(".react-flow__node.selected");
      const next = old.cloneNode(true);
      next.dataset.id = "text-parallel";
      next.querySelector("textarea").value = "新并行任务目标";
      old.classList.remove("selected"); old.after(next);
    });
    await page.locator(".panel").waitFor({ state: "hidden" });
    await page.locator(".launcher").click();
    await page.locator(".prompt").getByText("新并行任务目标").waitFor();
    await page.locator(".detect").click();
    await page.locator(".review-tabs button").nth(1).waitFor();
    await page.locator(".review-task:not([hidden]) .llm .context").getByText("新节点独立审阅完成").waitFor();
    assert.match(await page.locator(".review-tabs").innerText(), /检查中/);
  },
  afterReview: async ({ page }) => {
    assert.equal(await page.locator(".review-tabs button").count(), 2);
    releaseFirst();
    await page.locator(".review-tabs button").first().getByText("已完成").waitFor();
    await page.locator(".review-tabs button").first().click();
    await page.locator(".review-task:not([hidden]) .llm .context").getByText("旧节点独立审阅完成").waitFor();
    await page.locator(".review-tabs button").nth(1).click();
    await page.locator(".review-task:not([hidden]) .llm .context").getByText("新节点独立审阅完成").waitFor();
    await page.screenshot({ path: path.join(output, "parallel-review-tabs.png") });
  }
});
assert.equal(parallel.requests.filter(call => call.path.endsWith("/responses")).length, 2);
console.log("PASS MV3: backup/settings, selection and feedback isolation, independent parallel node review tasks");
