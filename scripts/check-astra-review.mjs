import assert from "node:assert/strict";
import { chromium } from "playwright";
import { runReview } from "./check-visual-review.mjs";

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const [red, blue] = (await page.evaluate(() => {
  const c = document.createElement("canvas");
  c.width = 1200;
  c.height = 800;
  const ctx = c.getContext("2d");
  return ["red", "blue"].map(color => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, c.width, c.height);
    return c.toDataURL().split(",")[1];
  });
})).map(base64 => Buffer.from(base64, "base64"));
await browser.close();
const model = "gpt-6.3-astra";
const team = { version: 1, team: "GYZ", canWrite: true, model, effort: "high" };
const ordinary = { version: 1, team: null, canWrite: false };
const prompt = "保留画面中的灯光层次和桌面布局。";
const suggestions = Array.from({ length: 10 }, (_, i) =>
  `「问题定位」旧画面区域 ${i + 1}\n「下一步」只用原参考图重生成\n「可粘贴提示」保持灯具 ${i + 1} 与桌边的相对位置。`);
const review = JSON.stringify({ decision: "warn", summary: "逐项核对光源与布局", suggestions,
  issues: suggestions.map((_, i) => ({ severity: "warn", code: `issue-${i}`, title: `局部 ${i + 1}`, detail: "光源不一致" })) });
const options = { image: red, referenceImage: blue, prompt, timeout: 90_000 };
const answer = { status: 200, body: { output_text: review }, headers: { "X-ACU-TapNow-Review": "fixture", "X-ACU-TapNow-Feedback": "gyz_v1" } };
for (const goal of ["", prompt]) {
  const result = await runReview({ ...options, prompt: goal,
    request: async method => method === "GET" ? { status: goal ? 503 : 200, body: ordinary } : answer,
    afterReview: async ({ page }) => {
      assert.equal(await page.locator(".feedback").count(), 0);
      assert.equal(await page.locator(".issue").count(), 10);
      assert.equal(await page.locator(".replacement").count(), 10);
      assert.match(await page.locator(".replacement").last().innerText(), /灯具 10/);
      assert.doesNotMatch((await page.locator(".replacement").allInnerTexts()).join(""), /旧画面/);
      assert.match(await page.locator(".review-timing").innerText(), /连接与权限.*共/);
    }
  });
  assert.deepEqual(result.requests.map(r => r.path), ["/v1/private-acu/tapnow-capabilities", "/v1/responses"]);
  const { body } = result.requests[1];
  assert.equal(body.metadata, undefined);
  assert.equal(body.model, model);
  assert.equal(body.reasoning.effort, "high");
  assert.match(body.instructions, /独立问题各写一条/);
  assert.match(body.instructions, /不得引用旧成品编号、旧格位、旧时间点/);
  assert.doesNotMatch(result.summary, /gpt-6\.3-astra|Astra|high/);
  assert.deepEqual(body.input[0].content.slice(1).map(item => item.image_url), [blue, red].map(b => `data:image/png;base64,${b.toString("base64")}`));
}
console.log("PASS ordinary Astra with empty goal and failed team check, ten separate suggestions");

const large = await runReview({ ...options, image: Buffer.concat([red], 6_250_000), referenceImage: Buffer.concat([blue], 6_250_000),
  feedback: "保留原本的背景光", request: async (method, path, body) => {
    if (method === "GET") return { status: 200, body: team };
    if (path.endsWith("creative-assist")) return { status: 200, body: { status: "no_match" } };
    if (body.metadata.acu_tapnow === "feedback_v1") return { status: 200, headers: { "X-ACU-TapNow-Feedback": "submitted_v1" }, body: {} };
    return answer;
  },
  afterReview: async ({ page }) => {
    const task = page.locator(".review-task:not([hidden])");
    const debug = JSON.parse(await task.locator(".debug pre").textContent());
    assert.doesNotMatch(await task.locator(".llm .label").innerText(), /gpt-|Astra|high/);
    assert.deepEqual(debug.images.map(i => i.sentDimensions), [[1200, 800], [1200, 800]]);
    assert.deepEqual(debug.images.map(i => i.compression.originalBytes), [6250000, 6250000]);
  }
});
const turns = large.requests.filter(r => r.path.endsWith("responses"));
assert.equal(turns.length, 2);
assert.equal(turns[0].body.metadata.acu_tapnow_learn, "prompt_v1");
assert.deepEqual(turns[1].body.input[0], turns[0].body.input[0]);
assert.equal(turns[1].body.input[1].content[0].text, review);
assert.ok(turns[0].body.input[0].content.slice(1).every(i => i.image_url.startsWith("data:image/webp;")));
assert.match(large.feedbackResult, /已提交评估/);
console.log("PASS 12.5 MB full-resolution review and exact correction replay");

for (const scenario of ["upgrade", "switched", "recall", "disconnect", "change-key"]) {
  const result = await runReview({ ...options,
    request: async () => assert.fail("unexpected direct fallback"),
    beforeReview: ({ worker }) => worker.evaluate(async ({ scenario, team, review }) => {
      const grant = "a".repeat(64);
      const settings = { llmBaseUrl: "https://api.acucompute.com/v1", llmProtocol: "responses", llmModel: "gpt-6.1-sol" };
      const connection = { managed: true, version: scenario === "upgrade" ? "0.1.38" : chrome.runtime.getManifest().version, grant, settings };
      await chrome.storage.local.set({ apiKey: "", runtimeConnection: connection });
      self.calls = [];
      chrome.runtime.sendNativeMessage = async (host, m) => {
        if (host !== "com.acucompute.tapnow" || m.grant !== grant || m.apiKey) throw Error("unexpected connection");
        self.calls.push(m.call?.path || m.action);
        if (m.action === "restore") return scenario === "switched" ? { ok: false, error: "账号已改变，请连接当前账号" }
          : { ok: true, confirmed: true, grant, settings };
        const path = m.call.path;
        if (path.endsWith("creative-assist") && scenario === "recall") return { ok: false, error: "响应超过本机消息上限" };
        if (path.endsWith("creative-assist") && scenario === "change-key") {
          await chrome.storage.local.set({ runtimeConnection: { ...connection, grant: "b".repeat(64) } });
        }
        if (path === "/responses") {
          if (scenario === "disconnect") return { ok: false, error: "Runtime 暂不可用" };
          self.summary = [m.call.body.model, m.call.body.reasoning.effort, m.call.body.metadata.acu_tapnow_learn, m.call.body.input[0].content.length];
        }
        const body = path.endsWith("capabilities") ? team : path.endsWith("creative-assist") ? { status: "no_match" } : { output_text: review };
        return { ok: true, result: { status: 200, body: JSON.stringify(body) } };
      };
    }, { scenario, team, review }),
    afterReview: async ({ worker, page }) => {
      const observed = await worker.evaluate(async () => ({ calls: self.calls, summary: self.summary,
        version: chrome.runtime.getManifest().version, saved: await chrome.storage.local.get(null) }));
      assert.equal(observed.calls[0], "restore");
      assert.equal(observed.saved.apiKey, "");
      assert.equal(observed.saved.runtimeConnection.version, observed.version);
      assert.equal(observed.calls.includes("pair"), false);
      assert.equal(observed.calls.filter(call => call === "/responses").length, ["switched", "change-key"].includes(scenario) ? 0 : 1);
      if (["upgrade", "recall"].includes(scenario)) assert.deepEqual(observed.summary, [model, "high", "prompt_v1", 3]);
      if (scenario === "recall") assert.match(await page.locator(".review-task:not([hidden])").innerText(), /未使用 GYZ 团队经验/);
    }
  });
  if (["switched", "change-key"].includes(scenario)) assert.match(result.summary, /账号/);
  if (scenario === "disconnect") assert.doesNotMatch(result.summary, /网络请求失败/);
  console.log("PASS managed", scenario);
}
