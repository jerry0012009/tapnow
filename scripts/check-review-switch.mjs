import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const navigationOnly = process.argv.includes("--navigation");
const extension = path.resolve(process.argv.slice(2).find(arg => arg !== "--navigation") || ".output/companion/chrome-mv3");
const manifest = JSON.parse(await fs.readFile(path.join(extension, "manifest.json"), "utf8"));
const baseline = manifest.version === "0.1.40";
const origin = "https://app.tapnow.ai";
const media = "https://files.tapnow.media";
const a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const project = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const pageUrl = id => origin + "/p/" + project + "?c=" + id;
const imageUrl = label => media + "/" + label + ".png";
const capability = { version: 1, team: "GYZ", canWrite: false, model: "gpt-6.3-astra", effort: "high" };
const context = await chromium.launchPersistentContext("", {
  channel: "chromium", headless: true,
  viewport: { width: 1360, height: 900 },
  args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND",
    "--disable-extensions-except=" + extension, "--load-extension=" + extension]
});
context.setDefaultTimeout(10_000);

try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(async navigationOnly => {
    await chrome.storage.local.set({ apiKey: "fixture-only-no-access", companionTrialDefaultsVersion: 1 });
    await chrome.storage.sync.set({ llmIncludeImages: true, ...(navigationOnly ? { llmModel: "fixture-navigation" } : {}) });
    const realSetTimeout = self.setTimeout.bind(self);
    self.modelDeadlines = [];
    self.setTimeout = (callback, ms, ...args) => {
      if (ms >= 250_000) self.modelDeadlines.push(ms);
      return realSetTimeout(callback, ms, ...args);
    };
  }, navigationOnly);
  const page = await context.newPage();
  const [red, blue] = await page.evaluate(() => ["red", "blue"].map(color => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 96;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 96, 96);
    return canvas.toDataURL("image/png").split(",")[1];
  }));
  const bodies = [];
  const gates = new Map();
  let changedSource = false;
  let changedBytes = false;
  let modelStatus = 200;
  let streamModel = false;
  let teamReview = !navigationOnly;
  function hold(stage) {
    const entered = Promise.withResolvers();
    const leave = Promise.withResolvers();
    gates.set(stage, async () => {
      gates.delete(stage);
      entered.resolve();
      await leave.promise;
    });
    return { stage, entered: entered.promise, release: leave.resolve };
  }
  async function reached(gate) {
    let timer;
    try {
      await Promise.race([gate.entered, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Expected fixture gate was not reached: " + gate.stage)), 10_000);
      })]);
    } finally { clearTimeout(timer); }
  }
  const fixture = navigationOnly ? `<!doctype html><meta charset="utf-8"><style>
      body{margin:0;background:#181a1b;color:#eee;font:16px system-ui}
      .react-flow{position:absolute;inset:46px 0 105px;overflow:hidden;background:#202122}
      .react-flow__viewport{position:absolute;transform:translate(0px,0px)}
      .react-flow__node{position:absolute;width:190px;height:135px;border:2px solid #565b60;
        border-radius:12px;display:grid;place-items:center;background:#2b3034}
      .react-flow__node img{width:76px;height:76px;border-radius:8px}
      #editor{position:absolute;bottom:12px;left:24px} #viewer{position:absolute;inset:46px 0 105px;background:#212127;z-index:9;padding:28px}
      textarea{width:260px;height:64px} button{margin:6px} h1{display:inline;font-size:16px}
    </style><button id="to-b">画布 B</button><button id="focused-view">打开专注视图</button><h1></h1>
    <main></main><aside data-canvas-instance="${a}" data-canvas-active="false" hidden><div class="react-flow__node" data-id="image-target">Inactive A</div></aside>
    <script>
      const root = document.querySelector("main");
      const label = () => new URL(location.href).searchParams.get("c") === "${b}" ? "B" : "A";
      const image = name => "${media}/" + name + ".png";
      function display() {
        const current = label();
        root.dataset.canvasInstance = current === "A" ? "${a}" : "${b}";
        root.dataset.canvasActive = "true";
        document.querySelector("h1").textContent = "TapNow · 画布 " + current;
        root.innerHTML = '<div class="react-flow"><div class="react-flow__viewport">' +
          '<div class="react-flow__node selected" style="left:1700px;top:120px" data-id="image-target">原节点 ' + current + '<img src="' + image(current) + '"></div>' +
          '<div class="react-flow__node" style="left:2400px;top:160px" data-id="image-ref">参考节点 ' + current + '<img src="' + image(current === "A" ? "B" : "A") + '"></div>' +
          '<div class="react-flow__node" style="left:3200px;top:110px" data-id="image-expired">失效素材节点 ' + current + '</div>' +
          '<div class="react-flow__node" style="left:4100px;top:90px" data-id="text-' + current + '">无图文字节点 ' + current + '</div>' +
          '</div></div><div id="editor" data-node-generation-workbench><div data-generation-input-shell><textarea>Live ' + current + '</textarea></div></div>';
        focusRoute();
      }
      function focusRoute() {
        const url = new URL(location.href);
        const id = url.searchParams.get("focus_node");
        const node = [...root.querySelectorAll(".react-flow__node")].find(el => el.dataset.id === id);
        if (!node) return;
        const viewport = root.querySelector(".react-flow__viewport");
        const x = Math.round(innerWidth / 2 - node.offsetLeft - node.offsetWidth / 2);
        viewport.style.transform = "translate(" + x + "px, 0px)";
        url.searchParams.delete("focus_node");
        history.replaceState(history.state, "", url);
      }
      addEventListener("popstate", focusRoute);
      document.querySelector("#to-b").onclick = () => { history.pushState(null, "", "${pageUrl(b)}"); display(); };
      document.querySelector("#focused-view").onclick = () => {
        const viewer = root.appendChild(document.createElement("div"));
        viewer.id = "viewer";
        viewer.innerHTML = '<button data-media-editor-leading-action="back">返回画布</button><p>专注视图</p>';
        viewer.querySelector("button").onclick = () => viewer.remove();
      };
      display();
    </script>` : `<!doctype html><style>main{padding:40px}textarea{width:260px;height:75px}</style>
    <button id="to-b">画布 B</button><main></main><script>
    const main = document.querySelector("main");
    function display(id, label) {
      main.dataset.canvasInstance = id;
      main.dataset.canvasActive = "true";
      main.innerHTML = '<div class="react-flow__node selected" data-id="image-target"></div>' +
        '<div data-node-generation-workbench><div data-generation-input-shell><textarea>Live ' + label + '</textarea></div></div>' +
        (label === "B" ? '<div aria-label="Edge from text-dom-B to image-target"></div><div class="react-flow__node" data-id="text-dom-B" data-node-type="text">B DOM only</div>' : "");
    }
    display("${a}", "A");
    document.querySelector("#to-b").onclick = () => { history.pushState(null, "", "${pageUrl(b)}"); display("${b}", "B"); };
    </script>`;
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === media) {
      if (url.pathname === "/expired.png") return route.fulfill({ status: 404, body: "expired" });
      await gates.get(url.pathname)?.();
      const base64 = url.pathname === "/A.png" && !changedBytes ? red : blue;
      return route.fulfill({ contentType: "image/png", body: Buffer.from(base64, "base64"),
        headers: { "access-control-allow-origin": origin, "access-control-allow-credentials": "true", "cache-control": "no-store" } });
    }
    if (url.origin === "https://api.acucompute.com") {
      if (request.method() === "GET") return route.fulfill({ json: teamReview ? capability : { version: 1, team: null, canWrite: false } });
      const body = request.postDataJSON();
      if (url.pathname.endsWith("/creative-assist")) {
        await gates.get("recall")?.();
        return route.fulfill({ json: { status: "no_match" } });
      }
      assert.ok(url.pathname.endsWith("/responses"));
      const draft = JSON.parse(body.input[0].content[0].text);
      const label = draft.canvas_id === a ? "A" : "B";
      bodies.push({ label, draft, images: body.input[0].content.slice(1).map(part => part.image_url) });
      await gates.get("model-" + label)?.();
      if (modelStatus !== 200) return route.fulfill({ status: modelStatus, json: { error: "upstream unavailable" } });
      const response = { output_text: JSON.stringify({ decision: "allow", summary: "结果 " + label, issues: [], suggestions: [] }) };
      if (streamModel) return route.fulfill({ contentType: "text/event-stream",
        body: "data: " + JSON.stringify({ type: "response.completed", response }) + "\n\n" });
      return route.fulfill({ json: response });
    }
    if (url.origin !== origin) return route.abort("blockedbyclient");
    if (url.pathname.startsWith("/api/canvas/")) {
      const id = url.pathname.split("/")[5];
      const label = id === a ? "A" : "B";
      if (url.pathname.endsWith("/nodes")) return route.fulfill({ json: { data: { relations: {} } } });
      await gates.get("snapshot-" + label)?.();
      const src = imageUrl(id === a && changedSource ? "changed" : label);
      return route.fulfill({ json: { data: { nodes: [
        { id: "image-target", type: "image", data: { prompt: "Saved " + label, src } },
        { id: "text-" + label, type: "text", data: { text: "Upstream " + label, title: "无图文字 " + label } },
        ...(navigationOnly ? [
          { id: "image-ref", type: "image", data: { title: "有效参考 " + label, src: imageUrl(label === "A" ? "B" : "A") } },
          { id: "image-expired", type: "image", data: { title: "失效参考 " + label, src: imageUrl("expired") } },
          { id: "image-ref", type: "image", canvas_id: id === a ? b : a, data: { title: "另一租户", src: imageUrl(label) } }
        ] : [])
      ], connections: [
        { id: "edge-" + label, source: "text-" + label, target: "image-target" },
        ...(navigationOnly ? ["image-ref", "image-expired"].map(source => ({ id: source, source, target: "image-target" })) : [])
      ] } } });
    }
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: fixture });
  });
  const panel = page.locator(".panel");
  const tabs = panel.getByRole("tab");
  const visibleTask = panel.locator(".review-task:not([hidden])");
  async function open(label) {
    await page.locator(".launcher").click();
    await panel.locator(".body:not([hidden]) .prompt").getByText("Live " + label, { exact: true }).waitFor();
  }
  async function load() {
    await page.goto(pageUrl(a));
    await open("A");
    await panel.getByText(navigationOnly ? /可发送图片 2 项/ : /可发送图片 1 项/).waitFor();
  }
  async function detect() { await panel.getByRole("button", { name: "检测", exact: true }).click(); }
  async function goB() {
    await page.getByRole("button", { name: "画布 B" }).click();
    await panel.waitFor({ state: "hidden" });
    await open("B");
  }
  async function show(index, expected) {
    await tabs.nth(index).click();
    await visibleTask.getByText(expected, { exact: true }).waitFor();
  }

  if (navigationOnly) {
    const output = path.resolve("artifacts/private/review-navigation");
    await fs.mkdir(output, { recursive: true });
    const activeNode = (tab, id) => tab.locator(`main[data-canvas-active=true] .react-flow__node[data-id="${id}"]`);
    const onScreen = async node => node.evaluate(element => {
      const r = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
    await load();
    assert.equal(await onScreen(activeNode(page, "image-target")), false);
    const model = hold("model-A");
    await detect();
    await reached(model);
    await page.getByRole("button", { name: "打开专注视图" }).click();
    await panel.getByRole("button", { name: /定位审阅任务 .*的原节点/ }).click();
    await page.getByText("已定位原节点。", { exact: true }).waitFor();
    assert.equal(await page.locator("#viewer").count(), 0);
    assert.equal(await onScreen(activeNode(page, "image-target")), true);
    assert.equal(new URL(page.url()).searchParams.has("focus_node"), false);
    model.release();
    await show(0, "结果 A");
    await visibleTask.locator(".materials").scrollIntoViewIfNeeded();
    const thumbs = visibleTask.locator(".review-image img");
    await thumbs.first().waitFor();
    assert.equal(await thumbs.count(), 2);
    assert.equal(await thumbs.first().getAttribute("src"), "data:image/png;base64," + blue);
    assert.equal(await thumbs.last().getAttribute("src"), "data:image/png;base64," + red);
    assert.equal(await visibleTask.getByText(/另一租户/).count(), 0);
    await visibleTask.getByText(/图片不可用/).waitFor();
    await page.screenshot({ path: path.join(output, "node-context-and-materials.png") });
    await visibleTask.getByRole("button", { name: "定位 无图文字 A" }).click();
    await page.waitForFunction(() => {
      const r = document.querySelector('[data-id="text-A"]').getBoundingClientRect();
      return r.x > 0 && r.right < innerWidth;
    });
    assert.equal(await onScreen(activeNode(page, "text-A")), true);
    const expiredCard = visibleTask.locator(".review-material").filter({ hasText: "图片不可用" });
    await expiredCard.getByRole("button", { name: /原节点/ }).click();
    assert.equal(await onScreen(activeNode(page, "image-expired")), true);

    await goB();
    await detect();
    await show(1, "结果 B");
    const original = context.waitForEvent("page");
    await panel.getByRole("button", { name: /定位审阅任务 1.*原节点/ }).click();
    const destination = await original;
    await destination.waitForURL(pageUrl(a));
    assert.equal(await onScreen(activeNode(destination, "image-target")), true);
    assert.equal(await onScreen(activeNode(page, "image-target")), false);
    assert.match(await activeNode(destination, "image-target").textContent(), /原节点 A/);
    assert.match(await activeNode(page, "image-target").textContent(), /原节点 B/);
    await destination.screenshot({ path: path.join(output, "original-canvas.png") });
    await destination.close();

    const inFlight = hold("model-B");
    await detect();
    await reached(inFlight);
    await page.setViewportSize({ width: 390, height: 820 });
    const strip = panel.locator(".review-tabs");
    assert.equal(await strip.evaluate(el => el.scrollWidth > el.clientWidth), true);
    await panel.getByText(/关闭在途标签会停止等待/).waitFor();
    await tabs.nth(2).focus();
    await page.screenshot({ path: path.join(output, "narrow-running-tabs.png") });
    await page.keyboard.press("Home");
    await visibleTask.getByText("结果 A", { exact: true }).waitFor();
    await page.keyboard.press("ArrowRight");
    await visibleTask.getByText("结果 B", { exact: true }).waitFor();
    await panel.getByRole("button", { name: /关闭审阅任务 3/ }).click();
    inFlight.release();
    assert.equal(await tabs.count(), 2);
    await visibleTask.getByText("结果 B", { exact: true }).waitFor();
    await tabs.nth(1).focus();
    await page.keyboard.press("Delete");
    await visibleTask.getByText("结果 A", { exact: true }).waitFor();
    assert.equal(await tabs.count(), 1);
    await page.keyboard.press("Delete");
    assert.equal(await tabs.count(), 0);
    await panel.getByText("Live B", { exact: true }).waitFor();
    const preparing = hold("snapshot-B");
    const priorPosts = bodies.length;
    await detect();
    await reached(preparing);
    await panel.getByRole("button", { name: /关闭审阅任务 4/ }).click();
    preparing.release();
    await panel.getByText("Live B", { exact: true }).waitFor();
    await detect();
    await tabs.nth(0).getByText("已完成").waitFor();
    await show(0, "结果 B");
    assert.equal(bodies.length, priorPosts + 1);
    console.log(`PASS ${manifest.version}: actual MV3, original canvas and node visibility, focused view exit, duplicate scoped IDs, exact reference/output thumbnails, missing images and keyboard dismissal`);
  } else {
  await load();
  let snapshot = hold("snapshot-A");
  await detect();
  await reached(snapshot);
  await goB();
  if (baseline) {
    snapshot.release();
    await show(0, "当前画布或节点已离开，此任务未发送。请留在原画布重试。");
    assert.equal(bodies.length, 0);
    console.log("0.1.40 reproduced: canvas switch during snapshot collection prevents the A POST");
  } else {
    await detect();
    await visibleTask.getByText("结果 B", { exact: true }).waitFor();
    snapshot.release();
    await tabs.nth(0).getByText(/已完成/).waitFor();
    assert.equal(await tabs.nth(1).getAttribute("aria-selected"), "true");
    assert.deepEqual(bodies.map(({ label }) => label), ["B", "A"]);
    for (const { label, draft, images } of bodies) {
      assert.equal(draft.node_id, "image-target");
      assert.equal(draft.prompt, "Live " + label);
      assert.match(draft.upstream_context, new RegExp("Upstream " + label));
      assert.deepEqual(images, ["data:image/png;base64," + (label === "A" ? red : blue)]);
    }
    await panel.getByRole("button", { name: "关闭", exact: true }).last().click();
    await open("B");
    await show(0, "结果 A");
    await visibleTask.locator(".review-image").click();
    const preview = page.getByRole("dialog", { name: "审阅图片" });
    assert.equal(await preview.locator("img").getAttribute("src"), "data:image/png;base64," + red);
    await preview.getByRole("button", { name: "关闭图片" }).click();
    await show(1, "结果 B");
    console.log("PASS: concurrent capture preserves A/B canvas, shared node ID, distinct prompts and bytes, and tabs across close/reopen");
  }

  await load();
  let model = hold("model-A");
  await detect();
  await reached(model);
  snapshot = hold("snapshot-A");
  model.release();
  await reached(snapshot);
  await goB();
  snapshot.release();
  if (baseline) {
    await show(0, "输入或素材已变化（检测期间有更新），请重新审阅该节点。");
    assert.equal(await visibleTask.locator(".llm strong").textContent(), "未发起审阅");
    console.log("0.1.40 reproduced: the result check reports 未发起审阅 after the A POST completed");
  } else {
    await show(0, "结果 A");
    console.log("PASS: switching during verification keeps the sent result");

    await load();
    const imageCapture = hold("/A.png");
    await detect();
    await reached(imageCapture);
    await goB();
    await panel.getByRole("button", { name: "关闭", exact: true }).last().click();
    imageCapture.release();
    await panel.locator(".review-tab").nth(0).filter({ hasText: /已完成/ }).waitFor({ state: "attached" });
    await open("B");
    await show(0, "结果 A");
    console.log("PASS: original image capture and result survive a switch and a closed panel");

    await load();
    const recall = hold("recall");
    const countBeforeStale = bodies.length;
    await detect();
    await reached(recall);
    await goB();
    changedSource = true;
    recall.release();
    await show(0, "输入或素材已变化，请重新审阅。");
    assert.equal(bodies.length, countBeforeStale);
    changedSource = false;

    await load();
    model = hold("model-A");
    await detect();
    await reached(model);
    await page.locator("main textarea").fill("A changed before navigation");
    await goB();
    model.release();
    await show(0, "输入或素材已变化（检测期间有更新），请重新审阅该节点。");
    assert.equal(await visibleTask.getByText("结果 A", { exact: true }).count(), 0);

    await load();
    model = hold("model-A");
    await detect();
    await reached(model);
    await goB();
    changedBytes = true;
    model.release();
    await show(0, "输入或素材已变化（检测期间有更新），请重新审阅该节点。");
    changedBytes = false;
    console.log("PASS: off-canvas source edits block the POST, and local prompt edits or changed bytes invalidate a sent result");

    await load();
    modelStatus = 502;
    const countBefore502 = bodies.length;
    await detect();
    await visibleTask.locator(".llm").getByText(/HTTP 502.*上游服务/).waitFor();
    assert.doesNotMatch(await visibleTask.locator(".llm").textContent(), /设置/);
    assert.equal(bodies.length, countBefore502 + 1);
    const deadlines = await worker.evaluate(() => self.modelDeadlines);
    assert.ok(deadlines.some(ms => ms >= 349_000) && deadlines.every(ms => ms <= 350_000));
    console.log("PASS: Chromium observed the 350-second model budget and one POST on HTTP 502 with upstream-service copy");

    modelStatus = 200;
    await worker.evaluate(() => {
      const wallClock = Date.now.bind(Date);
      self.reviewClockOffset = 0;
      Date.now = () => wallClock() + self.reviewClockOffset;
    });
    const advanceReviewClock = ms => worker.evaluate(ms => { self.reviewClockOffset = ms; }, ms);
    streamModel = true;
    for (const elapsed of [181_000, 299_000, 335_000]) {
      await load();
      model = hold("model-A");
      await detect();
      await reached(model);
      await advanceReviewClock(elapsed);
      model.release();
      await show(0, "结果 A");
      const debug = JSON.parse(await visibleTask.locator(".debug pre").textContent());
      assert.ok(debug.request.durationMs >= elapsed);
      assert.equal(debug.request.responseMode, "sse");
      assert.equal(debug.request.terminalEvent, "response.completed");
      await advanceReviewClock(0);
    }
    streamModel = false;

    await load();
    const preparation = hold("recall");
    const timersBeforePreparation = (await worker.evaluate(() => self.modelDeadlines)).length;
    await detect();
    await reached(preparation);
    // Simulate the combined permission, video and recall time at model dispatch.
    await advanceReviewClock(20_000 + 180_000 + 190_000);
    preparation.release();
    await show(0, "结果 A");
    const shortDeadlines = (await worker.evaluate(() => self.modelDeadlines)).slice(timersBeforePreparation);
    assert.ok(shortDeadlines.some(ms => ms >= 274_000 && ms <= 275_000));
    await advanceReviewClock(0);

    await load();
    const exhausted = hold("recall");
    const countBeforeDeadline = bodies.length;
    await detect();
    await reached(exhausted);
    await advanceReviewClock(665_000);
    exhausted.release();
    await visibleTask.getByText("团队审阅已超时，请重新检测。", { exact: true }).waitFor();
    assert.equal(bodies.length, countBeforeDeadline);
    await advanceReviewClock(0);

    await load();
    model = hold("model-A");
    await worker.evaluate(() => {
      const realSetTimeout = self.setTimeout.bind(self);
      self.setTimeout = (callback, ms, ...args) => {
        if (ms >= 349_000) self.expireReviewModel = () => callback(...args);
        return realSetTimeout(callback, ms, ...args);
      };
    });
    await detect();
    await reached(model);
    await worker.evaluate(() => self.expireReviewModel());
    await visibleTask.locator(".llm").getByText(/LLM 请求超时/).waitFor();
    model.release();
    assert.equal(bodies.length, countBeforeDeadline + 1);
    assert.equal(await visibleTask.getByText("结果 A", { exact: true }).count(), 0);
    console.log("PASS: simulated SSE at 181, 299 and 335 seconds, shortened team budget, exhausted budget and no timeout retry");

    teamReview = false;
    await load();
    const timersBeforeOrdinary = (await worker.evaluate(() => self.modelDeadlines)).length;
    await detect();
    await show(0, "结果 A");
    const ordinaryDeadlines = (await worker.evaluate(() => self.modelDeadlines)).slice(timersBeforeOrdinary);
    assert.ok(ordinaryDeadlines.some(ms => ms >= 299_000) && ordinaryDeadlines.every(ms => ms <= 300_000));
    console.log("PASS: ordinary review retains the 300-second model budget");
  }
  }
} finally { await context.close(); }
