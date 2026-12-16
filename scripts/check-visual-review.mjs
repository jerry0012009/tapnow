import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
const origin = "https://app.tapnow.ai";
const source = "https://files.tapnow.media/current";
const bytes = image => typeof image === "string" ? fs.readFile(image) : Buffer.from(image);
function mime(buffer) {
  if (buffer[0] === 255 && buffer[1] === 216) return "image/jpeg";
  if (buffer.subarray(1, 4).toString() === "PNG") return "image/png";
  if (buffer.subarray(8, 12).toString() === "WEBP") return "image/webp";
  throw new Error("Expected PNG, JPEG or WebP fixture bytes");
}

// No live endpoint or credentials. An isolated evaluator can supply its own transport.
export async function runReview({ extensionDir = path.join(root, ".output/companion/chrome-mv3"),
  canvasId: canvas = "00000000-0000-4000-8000-000000000139", nodeId = "image-target",
  nodeType = "image", nodeText = "", upstreamText, video = false, referenceVideoCount = 0,
  image, additionalOutputs = [], referenceImage, referenceImages = referenceImage ? [referenceImage] : [], prompt, feedback, account = "fixture", request, settings = {},
  beforeReview, duringReview, beforeFeedback, afterReview, timeout = 690_000 }) {
  assert.match(canvas, /^[0-9a-f-]{36}$/i);
  assert.match(nodeId, /^[\w-]+$/);
  const extension = path.resolve(extensionDir);
  const manifest = JSON.parse(await fs.readFile(path.join(extension, "manifest.json"), "utf8"));
  const context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true,
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND",
      `--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    await worker.evaluate(async values => {
      await chrome.storage.local.set({ apiKey: "fixture-only-no-access", companionTrialDefaultsVersion: 1 });
      await chrome.storage.sync.set(values);
    }, settings);
    const requests = [];
    let transportError;
    const current = { image: image && await bytes(image), nodeText, version: "v1", failImage: false };
    const refs = await Promise.all(referenceImages.map(async (value, i) => ({ id: `image-ref-${i + 1}`,
      src: `https://files.tapnow.media/reference-${i + 1}`, data: await bytes(value) })));
    const videoRefs = Array.from({ length: referenceVideoCount }, (_, i) => ({ id: `video-ref-${i + 1}`,
      src: `https://files.tapnow.media/reference-${i + 1}.mp4` }));
    const outputs = await Promise.all(additionalOutputs.map(async (value, i) => ({
      src: `https://files.tapnow.media/extra-${i}`, data: await bytes(value) })));
    for (const data of [current.image, ...refs.map(ref => ref.data)].filter(Boolean)) mime(data);
    await context.route("**/*", async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === "https://api.acucompute.com" && ["GET", "POST"].includes(req.method())) {
        const headers = { ...req.headers() };
        delete headers.authorization;
        const body = req.method() === "GET" ? null : req.postDataJSON();
        requests.push({ method: req.method(), path: url.pathname, body, headers });
        try {
          const result = await request(req.method(), url.pathname, body, headers, account);
          return await route.fulfill({ status: result.status, headers: { "content-type": "application/json", ...result.headers },
            body: typeof result.body === "string" || Buffer.isBuffer(result.body) ? result.body : JSON.stringify(result.body) });
        } catch (error) {
          transportError = error;
          return route.abort();
        }
      }
      const data = req.url() === source || req.url() === `${source}?variant_name=preview` ? current.image : [...refs, ...outputs].find(ref => ref.src === req.url())?.data;
      if (data) return route.fulfill({
        status: current.failImage || url.pathname === current.failedPath ? 404 : 200, contentType: mime(data), headers: { "access-control-allow-origin": origin,
          "access-control-allow-credentials": "true", "cache-control": "no-store" }, body: data });
      if (url.origin !== origin) return route.abort("blockedbyclient");
      if (url.pathname.startsWith("/api/canvas/")) return route.fulfill({ json: { data: {
        nodes: [{ id: nodeId, type: nodeType, updated_at: current.version, data: { prompt: "saved goal", text: current.nodeText,
          src: video ? `${source}.mp4` : image ? source : undefined,
          options: outputs.map(output => output.src) } },
          ...(upstreamText ? [{ id: "text-upstream", type: "text", data: { prompt: "UPSTREAM-INPUT", text: upstreamText } }] : []),
          ...videoRefs.map(({ id, src }) => ({ id, type: "video", data: { src } })),
          ...refs.map(({ id, src }) => ({ id, type: "image", data: { src } }))],
        connections: [...[...refs, ...videoRefs].map(({ id }) => ({ id: `link-${id}`, source: id, target: nodeId })),
          ...(upstreamText ? [{ id: "link-text", source: "text-upstream", target: nodeId }] : [])],
        relations: { [nodeId]: { incoming: refs.map(ref => ref.id) } }
      } } });
      if (url.pathname !== `/canvas/${canvas}`) return route.abort();
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><style>
        body{padding:42px;background:#eee}img{display:block;width:300px}textarea{width:300px;height:90px}</style>
        <main data-canvas-instance="${canvas}"><div class="react-flow__node selected" data-id="${nodeId}">
        ${image ? `<img src="${source}?variant_name=preview">` : ""}<div data-testid="canvas-node-generation-input-bar">
        <textarea></textarea></div></div></main>` });
    });
    const page = await context.newPage();
    const controls = { page, current, requests, worker };
    await page.goto(`${origin}/canvas/${canvas}`);
    await page.locator("main textarea").fill(prompt);
    await page.locator(".launcher").click();
    if (beforeReview) await beforeReview(controls);
    await page.locator(".detect").click();
    if (duringReview) await duringReview(controls);
    const activeTask = page.locator(".review-task:not([hidden])");
    await activeTask.locator(".llm").waitFor({ timeout });
    if (transportError) throw transportError;
    const summary = await activeTask.locator(".llm").innerText();
    const suggestions = await activeTask.locator(".suggestion").allInnerTexts();
    if (beforeFeedback) await beforeFeedback(controls);
    let feedbackResult = "";
    if (feedback !== undefined) {
      if (!await page.locator(".feedback textarea").count()) throw new Error("Review did not enable team feedback");
      await page.locator(".feedback textarea").fill(feedback);
      await page.locator(".feedback button[type=submit]").click();
      await page.locator(".feedback [role=status][data-done]").waitFor({ timeout });
      feedbackResult = await page.locator(".feedback [role=status]").innerText();
    }
    if (afterReview) await afterReview(controls);
    if (transportError) throw transportError;
    return { version: manifest.version, requests, summary, suggestions, feedbackResult };
  } finally { await context.close(); }
}

async function checkVisualReview() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 180, height: 128 } });
  async function swatch(color) {
    return Buffer.from(await page.evaluate(fill => {
      const canvas = document.createElement("canvas");
      canvas.width = 180;
      canvas.height = 128;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL().split(",")[1];
    }, color), "base64");
  }
  const red = await swatch("#d03020");
  const blue = await swatch("#2050d0");
  await browser.close();
  const url = buffer => `data:image/png;base64,${buffer.toString("base64")}`;
  const prompt = "以 {{Image 1}} 为参考，保持主体的实际颜色";
  const feedback = "太亮了";
  const quote = "只调背景，保留主体原色";
  const assistant = JSON.stringify({ decision: "warn", summary: "主体偏红", issues: [], suggestions: ["压暗背景，保留主体原色"] }, null, 2);
  const accepted = { "X-ACU-TapNow-Feedback": "submitted_v1" };
  const reviewed = { "X-ACU-TapNow-Feedback": "gyz_v1", "X-ACU-TapNow-Review": "router-id-139" };
  const capability = { version: 1, team: "GYZ", canWrite: true, model: "gpt-6.3-astra", effort: "high" };
  let feedbackCalls = 0;
  async function request(method, path, body) {
    if (method === "GET") {
      assert.equal(path, "/v1/private-acu/tapnow-capabilities");
      return { status: 200, body: capability };
    }
    assert.equal(method, "POST");
    if (path === "/v1/private-acu/creative-assist") return { status: 200, body: { status: "ready", supplement: quote,
      references: [{ id: "test", name: "保色", quote, scope: "team" }] } };
    assert.equal(path, "/v1/responses");
    if (body.metadata?.acu_tapnow === "feedback_v1") {
      feedbackCalls++;
      if (feedbackCalls === 1) return { status: 503, body: {} };
      return { status: 200, headers: accepted, body: { output_text: "收到" } };
    }
    assert.equal(body.text.format.name, "tapnow_review");
    return { status: 200, headers: reviewed, body: { output_text: assistant } };
  }
  const options = { image: red, referenceImage: blue, prompt, request, timeout: 40_000 };
  // Only shorten the recall deadline in this isolated worker. Observe the actual
  // production values and progress timer lifecycle without minutes of wall time.
  for (const team of [true, false]) {
    const recallTimeout = await runReview({ ...options,
      beforeReview: ({ worker }) => worker.evaluate(() => {
        const timeout = AbortSignal.timeout.bind(AbortSignal);
        const interval = self.setInterval.bind(self);
        const clear = self.clearInterval.bind(self);
        const active = new Set();
        self.recallProbe = { deadlines: [], started: 0, cleared: 0 };
        AbortSignal.timeout = ms => {
          if (ms !== 190_000 && ms !== 48_000) return timeout(ms);
          self.recallProbe.deadlines.push(ms);
          return timeout(100);
        };
        self.setInterval = (fn, ms, ...args) => {
          const id = interval(fn, ms, ...args);
          if (ms === 20_000) { active.add(id); self.recallProbe.started++; }
          return id;
        };
        self.clearInterval = id => {
          if (active.delete(id)) self.recallProbe.cleared++;
          clear(id);
        };
      }),
      request: async (method, path, body) => {
        if (!team && method === "GET") return { status: 200, body: { version: 1, team: null, canWrite: false } };
        if (path.endsWith("/creative-assist")) await new Promise(resolve => setTimeout(resolve, 350));
        return request(method, path, body);
      },
      afterReview: async ({ page, worker }) => {
        assert.deepEqual(await worker.evaluate(() => self.recallProbe), {
          deadlines: team ? [190_000] : [], started: 1, cleared: 1
        });
        if (team) assert.match(await page.locator(".body").innerText(), /本次未使用 GYZ 团队经验/);
        assert.equal(await page.locator(".memory-evidence").count(), 0);
      }
    });
    assert.equal(recallTimeout.requests.length, team ? 3 : 2);
    assert.equal(recallTimeout.requests.at(-1).body.model, capability.model);
    assert.ok(!JSON.stringify(recallTimeout.requests.at(-1).body).includes(quote));
    assert.match(recallTimeout.summary, /主体偏红/);
  }
  const empty = await runReview({ prompt: "?", request, timeout: 40_000 });
  assert.equal(empty.requests.length, 0);
  assert.match(empty.summary, /没有足够的可审内容/);
  const short = await runReview({ ...options, image: null, prompt: "?" });
  assert.equal(short.requests.length, 3);
  assert.ok(short.requests.at(-1).body.input[0].content[1].image_url === url(blue));
  const first = await runReview({ ...options, feedback, afterReview: async ({ page, requests, worker }) => {
    const form = page.locator(".feedback");
    const debug = JSON.parse(await page.locator(".debug pre").textContent());
    assert.deepEqual(debug.images.map(item => item.sentDimensions), [[180, 128], [180, 128]]);
    assert.deepEqual(debug.images.map(item => item.sentBytes), [blue.length, red.length]);
    assert.equal(debug.images[0].compression.scale, 1);
    assert.equal(debug.images[1].compression.originalBytes, red.length);
    assert.ok(debug.request.requestBytes > 0 && debug.request.requestBytes < debug.request.budget.requestBytes);
    assert.equal(debug.request.budget.contextTextChars, 200_000);
    assert.match(await form.innerText(), /503/);
    assert.equal(requests.length, 5);
    await form.getByText("重试提交").click();
    await form.getByText(/已提交评估/).waitFor();
    assert.equal(await form.locator("[type=submit]").isDisabled(), true);
    await form.locator("textarea").fill("不好");
    await form.getByText("更新反馈").click();
    await form.getByText(/已提交评估/).waitFor();
    assert.equal(requests.length, 9);
    await page.locator(".memory-evidence summary").click();
    assert.match(await page.locator(".memory-evidence").innerText(), new RegExp(quote));
    const storage = await worker.evaluate(async () => [await chrome.storage.local.get(null), await chrome.storage.sync.get(null)]);
    assert.ok(!JSON.stringify(storage).includes("data:image/"));
    await page.setViewportSize({ width: 390, height: 850 });
    await form.scrollIntoViewIfNeeded();
    assert.ok(await page.locator(".body").evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.screenshot({ path: "artifacts/private/visual-feedback.png" });
    await page.locator(".close-action").click();
    assert.equal(await form.count(), 0);
  } });
  assert.ok(first.suggestions.some(value => value.includes("压暗背景，保留主体原色")));
  assert.equal(first.requests.filter(call => call.method === "GET").length, 4);
  const [recall, review, failed, retry, update] = first.requests.filter(call => call.method === "POST");
  assert.equal(first.requests.filter(call => call.body?.text).length, 1);
  for (const call of [review, failed, retry, update]) {
    assert.equal(call.body.model, "gpt-6.3-astra");
    assert.equal(call.body.reasoning.effort, "high");
    assert.equal(call.body.stream, false);
    assert.ok(call.body.instructions.startsWith("[ACU TapNow v1]\n"));
    assert.equal(call.headers["session-id"], review.body.metadata.acu_review_id);
    assert.equal(call.body.metadata.acu_review_id, review.body.metadata.acu_review_id);
    assert.deepEqual(call.body.input[0], review.body.input[0]);
  }
  assert.equal(review.body.metadata.acu_tapnow, "review_v1");
  assert.equal(review.body.metadata.acu_tapnow_learn, "prompt_v1");
  for (const call of [failed, retry, update]) assert.ok(!("acu_tapnow_learn" in call.body.metadata));
  assert.equal(recall.body.prompt, prompt);
  assert.ok(recall.body.context.startsWith("[ACU TapNow v1]\n"));
  assert.doesNotMatch(recall.body.context, /结果图为红色|visual_observations/);
  assert.ok(!recall.body.context.includes("base64"));
  assert.ok(review.body.instructions.includes(quote));
  assert.match(review.body.instructions, /只用原参考图重生成.*基于当前结果局改.*先修素材.*哪张参考图哪个局部/);
  const [task, ref, output] = review.body.input[0].content;
  const draft = JSON.parse(task.text);
  assert.equal(draft.prompt, prompt);
  assert.ok(!task.text.includes(quote) && !task.text.includes("结果图为红色"));
  assert.deepEqual(draft.image_materials.map(i => [i.order, i.role]), [[1, "upstream-reference"], [2, "focused-node-output"]]);
  assert.equal(draft.reference_bindings[0].materialId, "image-1");
  assert.ok(ref.image_url === url(blue) && output.image_url === url(red));
  assert.deepEqual(retry.body, failed.body);
  assert.equal(retry.body.metadata.acu_review_request_id, "router-id-139");
  assert.notEqual(update.body.metadata.acu_feedback_id, retry.body.metadata.acu_feedback_id);
  assert.deepEqual(retry.body.input.map(m => m.role), ["user", "assistant", "user"]);
  assert.deepEqual(retry.body.input[1].content, [{ type: "output_text", text: assistant }]);
  assert.deepEqual(retry.body.input[2].content, [{ type: "input_text", text: feedback }]);
  assert.deepEqual(update.body.input[2].content, [{ type: "input_text", text: "不好" }]);

  const next = await runReview({ ...options, image: blue, feedback,
    beforeFeedback: ({ current }) => { current.image = red; } });
  assert.match(next.feedbackResult, /已变化/);
  assert.equal(next.requests.length, 3);
  assert.equal(next.requests[2].body.input[0].content.at(-1).image_url, url(blue));
  const nextTask = JSON.parse(next.requests[2].body.input[0].content[0].text);
  assert.notEqual(nextTask.image_materials[1].version, draft.image_materials[1].version);
  assert.notEqual(next.requests[2].body.metadata.acu_review_id, review.body.metadata.acu_review_id);

  const disabled = await runReview({ ...options, settings: { llmIncludeImages: false } });
  assert.equal(disabled.requests.length, 3);
  assert.equal(disabled.requests.filter(call => call.method === "POST").length, 2);
  assert.equal(disabled.requests[2].body.metadata.acu_tapnow_learn, "prompt_v1");
  assert.deepEqual(JSON.parse(disabled.requests[2].body.input[0].content[0].text).image_materials, []);
  assert.match(disabled.requests[2].body.instructions, /不得声称看见画面/);
  assert.doesNotMatch(JSON.stringify(disabled.requests), /data:image|files\.tapnow|input_image/);
  const legacy = await runReview({ ...options, request: async (...args) => ({ ...await request(...args), headers: {} }),
    afterReview: async ({ page }) => assert.equal(await page.locator(".feedback").count(), 0) });
  assert.equal(legacy.requests.length, 3);
  const broken = await runReview({ ...options, beforeReview: ({ current }) => { current.failImage = true; } });
  assert.equal(broken.requests.filter(call => call.method === "POST").length, 0);
  assert.match(broken.summary, /原图读取失败/);
  const ordinaryRequest = async (method, ...args) => method === "GET"
    ? { status: 200, body: { version: 1, team: null, canWrite: false } } : request(method, ...args);
  const mixed = { ...options, image: null, referenceImages: [blue, red],
    beforeReview: ({ current }) => { current.failedPath = "/reference-2"; } };
  const sol = { llmModel: "gpt-6.1-sol" };
  const partial = await runReview({ ...mixed, settings: sol, request: ordinaryRequest,
    afterReview: async ({ page }) => assert.match(await page.locator(".notice").allInnerTexts().then(items => items.join("")), /image-2.*未发送/) });
  const partialCalls = partial.requests.filter(call => call.path === "/v1/responses");
  assert.equal(partialCalls.length, 1);
  assert.equal(partialCalls[0].body.model, "gpt-6.1-sol");
  assert.deepEqual(partialCalls[0].body.input[0].content.filter(part => part.type === "input_image").map(part => part.image_url), [url(blue)]);
  assert.match(partial.summary, /主体偏红/);
  const teamPartial = await runReview(mixed);
  assert.match(teamPartial.summary, /image-2 原图读取失败/);
  assert.equal(teamPartial.requests.filter(call => call.method === "POST").length, 0);
  const ordinary = await runReview({ ...options, settings: sol, request: async (method, ...args) => method === "GET"
    ? { status: 200, body: { ...capability, team: "other" } } : request(method, ...args),
    afterReview: async ({ page }) => assert.match(await page.locator(".body").innerText(), /已有结果未发送/) });
  assert.equal(ordinary.requests.length, 2);
  assert.equal(ordinary.requests[1].body.model, "gpt-6.1-sol");
  assert.ok(!ordinary.requests[1].body.reasoning);
  assert.ok(!JSON.stringify(ordinary.requests).includes(url(red)));
  const unavailable = await runReview({ ...options, request: async (method, ...args) => method === "GET"
    ? { status: 503, body: {} } : request(method, ...args),
    afterReview: async ({ page }) => assert.match(await page.locator(".body").innerText(), /团队权限核验失败.*普通设置/) });
  assert.equal(unavailable.requests.length, 2);
  assert.equal(unavailable.requests[1].body.model, capability.model);
  assert.equal(unavailable.requests[1].body.metadata, undefined);
  assert.equal(unavailable.requests[1].body.input[0].content.at(-1).image_url, url(red));
  const large = Buffer.concat([red, Buffer.alloc(7_700_000)]);
  const oversizedReferences = { ...options, image: null, referenceImages: [large, large, blue] };
  const budgeted = await runReview({ ...oversizedReferences, settings: sol, request: ordinaryRequest,
    afterReview: async ({ page }) => assert.match(await page.locator(".body").innerText(), /image-2.*预算.*未发送/) });
  const budgetCalls = budgeted.requests.filter(call => call.path === "/v1/responses");
  assert.equal(budgetCalls.length, 1);
  const sent = budgetCalls[0].body.input[0].content.filter(part => part.type === "input_image");
  assert.equal(sent.length, 2);
  assert.ok(sent[0].image_url === url(large) && sent[1].image_url === url(blue));
  assert.match(budgetCalls[0].body.input[0].content.at(-2).text, /image-3/);
  const teamOverBudget = await runReview(oversizedReferences);
  assert.match(teamOverBudget.summary, /超过审阅上限/);
  assert.equal(teamOverBudget.requests.filter(call => call.method === "POST").length, 0);
  const overflow = { ...options, image: large, additionalOutputs: [large] };
  const ordinaryLarge = await runReview({ ...overflow, settings: sol, request: async (method, ...args) => method === "GET"
    ? { status: 200, body: { version: 1, team: null, canWrite: false } } : request(method, ...args) });
  assert.equal(ordinaryLarge.requests.length, 2);
  assert.deepEqual(ordinaryLarge.requests[1].body.input[0].content.filter(part => part.type === "input_image").map(part => part.image_url), [url(blue)]);
  const teamLarge = await runReview(overflow);
  assert.match(teamLarge.summary, /超过审阅上限/);
  assert.equal(teamLarge.requests.filter(call => call.method === "POST").length, 0);
  const readOnly = await runReview({ ...options, image: null, referenceImages: [red, blue], request: async (method, ...args) => method === "GET"
    ? { status: 200, body: { ...capability, canWrite: false } } : request(method, ...args),
    afterReview: async ({ page }) => assert.equal(await page.locator(".feedback").count(), 0) });
  assert.equal(readOnly.requests[2].body.model, capability.model);
  assert.ok(!readOnly.requests[2].body.metadata.acu_tapnow_learn);
  assert.deepEqual(readOnly.requests[2].body.input[0].content.slice(1).map(item => item.image_url), [url(red), url(blue)]);
  let canWrite = true;
  const revoked = await runReview({ ...options, feedback, beforeFeedback: () => { canWrite = false; },
    request: async (method, ...args) => method === "GET" ? { status: 200, body: { ...capability, canWrite } } : request(method, ...args) });
  assert.match(revoked.feedbackResult, /未发送/);
  assert.equal(revoked.requests.at(-1).method, "GET");
  const switched = await runReview({ ...options, feedback,
    beforeFeedback: ({ worker }) => worker.evaluate(() => chrome.storage.local.set({ apiKey: "fixture-another-account" })) });
  assert.match(switched.feedbackResult, /账号已变化/);
  assert.equal(switched.requests.length, 3);
  const noReceipt = await runReview({ ...options, feedback, request: async (method, path, body) =>
    body?.metadata?.acu_tapnow === "feedback_v1" ? { status: 200, body: { output_text: "已学会" } } : request(method, path, body) });
  assert.match(noReceipt.feedbackResult, /未收到团队反馈提交回执/);
  assert.doesNotMatch(noReceipt.feedbackResult, /已学会/);
  console.log("PASS Chromium MV3: original bytes, order, version, visual recall, visible suggestion, exact feedback replay, retry/update, stale draft, opt-out, legacy and failed capture");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await fs.mkdir("artifacts/private", { recursive: true });
  await checkVisualReview();
}
