import assert from "node:assert/strict";
import { chromium } from "playwright";
import { runReview } from "./check-visual-review.mjs";

const extensionDir = process.env.TAPNOW_TEST_EXTENSION;
const baseline = process.argv.includes("--baseline");
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const [image, reference, frame] = await page.evaluate(() => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 120;
  const ctx = canvas.getContext("2d");
  return ["red", "blue", "green"].map((color, i) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL(i === 2 ? "image/jpeg" : "image/png");
  });
});
await browser.close();
const bytes = url => Buffer.from(url.split(",")[1], "base64");
const upstream = "UPSTREAM-OUTPUT: render an unrelated scene";
const goal = "人物面向窗户，保留窗外蓝色天空。";
const capability = { version: 1, team: "GYZ", canWrite: true, model: "gpt-6.3-astra", effort: "high" };

async function exercise({ video, prompt, upstreamText, enabled = true, team = true, failVideo = false, referenceVideoCount = 0 }) {
  const summary = "仅依据输出核对主体与背景的关系";
  let samples;
  const result = await runReview({ extensionDir, video, referenceVideoCount, nodeType: video ? "video" : "image",
    nodeId: video ? "video-result" : "image-result", image: video ? undefined : bytes(image),
    referenceImage: bytes(reference), prompt, upstreamText, settings: { llmIncludeImages: enabled, llmModel: "gpt-6.1-sol" }, timeout: 45_000,
    beforeReview: ({ worker }) => worker.evaluate(({ frame, failVideo }) => {
      self.samples = 0;
      chrome.runtime.sendNativeMessage = async (host, message) => {
        const path = self.samples ? `/reference-${self.samples}.mp4` : "/current.mp4";
        if (host !== "com.acucompute.video" || message.action !== "video-frames" || !message.url.endsWith(path)) throw Error("unexpected media");
        self.samples++;
        return failVideo ? { ok: false, error: "fixture failure" } : { ok: true, audio: { status: "no_audio", analyzed: false },
          content: [{ type: "text", text: "### Frame at 00:00:02" }, { type: "image", mimeType: "image/jpeg", data: frame.split(",")[1] }] };
      };
    }, { frame, failVideo }),
    request: async (method, endpoint, body) => {
      if (method === "GET") return { status: 200, body: team ? capability : { version: 1, team: null, canWrite: false } };
      if (endpoint.endsWith("creative-assist")) return { status: body.prompt?.trim() ? 200 : 503, body: { status: "no_match" } };
      assert.equal(endpoint, "/v1/responses");
      return { status: 200, body: { output_text: body.text ? JSON.stringify({ decision: "warn", summary, issues: [], suggestions: ["对照局部复核"] }) : "MODEL-FACTS" } };
    },
    afterReview: async ({ page, worker }) => {
      samples = await worker.evaluate(() => self.samples);
      if (!baseline && team && enabled && !failVideo) {
        assert.match(await page.locator(".llm").innerText(), new RegExp(summary));
        assert.match(await page.locator(".body").innerText(), prompt ? /对照提示词/ : /直接审阅/);
      }
    }
  });
  const responses = result.requests.filter(call => call.path.endsWith("responses"));
  const recalls = result.requests.filter(call => call.path.endsWith("creative-assist"));
  const finals = responses.filter(call => call.body.text);
  const final = finals[0]?.body;
  const task = final && JSON.parse(final.input[0].content[0].text);
  console.log({ version: result.version, video, hasGoal: Boolean(prompt), upstream: Boolean(upstreamText), enabled, team, failVideo,
    samples, responses: responses.length, recalls: recalls.length, source: task?.prompt_source, learned: Boolean(final?.metadata?.acu_tapnow_learn) });
  assert.equal(samples, video && enabled ? Math.min(3, 1 + referenceVideoCount) : 0);
  if (baseline) {
    assert.equal(task.prompt, upstreamText || "");
    assert.equal(recalls[0].body.prompt, upstreamText || "");
    assert.match(final.instructions, /运行前/);
    return;
  }
  if ((!prompt && (!enabled || (!team && !video))) || failVideo) {
    assert.equal(result.requests.filter(call => call.method === "POST").length, 0);
    assert.match(result.summary, /发送已关闭|当前结果未发送/);
    return;
  }
  assert.equal(finals.length, 1);
  assert.equal(task.prompt, prompt);
  assert.equal(task.prompt_source, prompt ? "focused-node-input" : null);
  assert.equal(final.model, team ? capability.model : "gpt-6.1-sol");
  assert.equal(final.metadata?.acu_tapnow, team ? "review_v1" : undefined);
  assert.equal(final.reasoning?.effort, team ? "high" : undefined);
  assert.doesNotMatch(final.input[0].content[0].text, /saved goal|UPSTREAM-INPUT|MODEL-FACTS/);
  assert.equal(final.metadata?.acu_tapnow_learn, team && prompt ? "prompt_v1" : undefined);
  assert.equal(recalls.length, Number(Boolean(team && prompt)));
  assert.equal(responses.length, 1);
  if (team && prompt) assert.equal(recalls[0].body.prompt, prompt);
  if (upstreamText) assert.ok(task.upstream_context.includes(upstreamText));
  const images = final.input[0].content.filter(part => part.type === "input_image").map(part => part.image_url);
  if (!enabled) {
    assert.deepEqual(images, []);
    assert.doesNotMatch(JSON.stringify(result.requests), /data:image|files\.tapnow|input_image/);
  } else if (video) {
    assert.deepEqual(images, [reference, ...Array(samples).fill(frame)]);
    assert.equal(task.video_materials[0].role, "focused-video-output-unbound");
    assert.deepEqual(task.video_materials[0].sampled_timestamps, ["00:00:02"]);
    if (referenceVideoCount) {
      assert.equal(task.video_materials[1].role, "upstream-video-reference");
      assert.match(task.video_materials.at(-1).error, /最多读取三个视频/);
      assert.doesNotMatch(final.instructions, /video-2 @/);
    }
  } else {
    assert.deepEqual(images, team ? [reference, image] : [reference]);
    assert.equal(task.image_materials[0].role, "upstream-reference");
    if (team) assert.equal(task.image_materials[1].role, "focused-node-output");
  }
  if ((team || video) && enabled) {
    assert.match(final.instructions, /已生成/);
    assert.match(final.instructions, prompt ? /逐项核对/ : /没有提供当前节点提示词/);
    assert.doesNotMatch(final.instructions, /在运行前发现/);
  }
}

async function checkVideoSelection({ video, prompt, team, failed, candidates, references, expected, stills = 0 }) {
  const sampled = [];
  const result = await runReview({ extensionDir, video, prompt, upstreamText: upstream, settings: { llmModel: "gpt-6.1-sol" },
    nodeType: video ? "video" : "image", nodeId: video ? "video-target" : "image-target",
    image: video ? undefined : bytes(image), referenceVideoCount: references, referenceImages: Array(stills).fill(bytes(reference)),
    additionalOutputs: candidates ? [bytes(image)] : [], timeout: 45_000,
    beforeReview: ({ worker }) => worker.evaluate(({ frame, failed }) => {
      self.sampled = [];
      chrome.runtime.sendNativeMessage = async (host, message) => {
        const path = new URL(message.url).pathname;
        self.sampled.push([host, path, Boolean(message.audio)]);
        if (failed && path === "/current.mp4") return { ok: false, error: "no frames" };
        return { ok: true, audio: { status: "no_audio", analyzed: false }, content: [
          { type: "text", text: "### Frame at 00:00:02" }, { type: "image", mimeType: "image/jpeg", data: frame.split(",")[1] }
        ] };
      };
    }, { frame, failed }),
    request: async (method, path) => {
      if (method === "GET") return { status: 200, body: team ? capability : { version: 1, team: null, canWrite: false } };
      if (path.endsWith("creative-assist")) return { status: 200, body: { status: "no_match" } };
      assert.equal(path, "/v1/responses");
      return { status: 200, body: { output_text: JSON.stringify({ decision: "allow", summary: "完成", issues: [], suggestions: [] }) } };
    },
    afterReview: async ({ worker }) => sampled.push(...await worker.evaluate(() => self.sampled))
  });
  assert.deepEqual(sampled, expected.map(path => ["com.acucompute.video", path, true]));
  const posts = result.requests.filter(call => call.method === "POST");
  console.log({ video, prompt: Boolean(prompt), team, failed, candidates, references, stills, sampled, posts: posts.length });
  if (stills === 32 && !prompt) {
    assert.equal(result.requests.length, 0);
    assert.match(result.summary, /未发起审阅[\s\S]*预算[\s\S]*视频帧无法发送/);
    return;
  }
  if (failed || (!team && !video)) assert.doesNotMatch(result.summary, /直接审阅当前结果|对照提示词审阅当前结果/);
  if (!prompt && (failed || (!team && !video))) {
    assert.equal(posts.length, 0);
    assert.match(result.summary, /未发起审阅[\s\S]*当前结果未发送/);
    return;
  }
  assert.equal(posts.length, team && prompt ? 2 : 1);
  const final = posts.at(-1).body;
  const task = JSON.parse(final.input[0].content[0].text);
  assert.equal(task.prompt, prompt);
  assert.equal(final.model, team ? capability.model : "gpt-6.1-sol");
  assert.equal(final.metadata?.acu_tapnow_learn, prompt && team ? "prompt_v1" : undefined);
  const current = task.video_materials.filter(item => item.role === "focused-video-output-unbound");
  assert.equal(current.length, Number(video));
  if (failed) {
    assert.deepEqual(current[0].sent_frames, []);
    assert.doesNotMatch(final.instructions, /本次优先审阅已生成的当前结果/);
    assert.ok(result.suggestions.some(value => value.includes("no frames")));
  } else if (video) {
    assert.deepEqual(current[0].sent_frames, ["video-1 @ 00:00:02"]);
    if (stills === 31) assert.equal(final.input[0].content.filter(part => part.type === "input_image").length, 32);
    assert.match(result.summary, /直接审阅当前结果/);
  } else {
    assert.deepEqual(task.image_materials.map(item => item.role), team ? ["focused-node-output"] : []);
  }
}

for (const video of [false, true]) {
  await exercise({ video, prompt: "", upstreamText: upstream });
  await exercise({ video, prompt: "" });
  if (baseline) continue;
  await exercise({ video, prompt: goal, upstreamText: upstream });
  await exercise({ video, prompt: "", enabled: false });
  await exercise({ video, prompt: goal, enabled: false });
  await exercise({ video, prompt: goal, team: false });
  await exercise({ video, prompt: "", upstreamText: upstream, team: false });
}
if (!baseline) {
  await exercise({ video: true, prompt: "", failVideo: true });
  await exercise({ video: true, prompt: "", referenceVideoCount: 3 });
  const selected = { video: true, prompt: "", team: true, failed: true, candidates: true, references: 0, expected: ["/current.mp4"] };
  await checkVideoSelection(selected);
  await checkVideoSelection({ ...selected, candidates: false, references: 1 });
  await checkVideoSelection({ ...selected, prompt: goal, references: 1, expected: ["/current.mp4", "/reference-1.mp4"] });
  await checkVideoSelection({ ...selected, failed: false, references: 3, expected: ["/current.mp4", "/reference-1.mp4", "/reference-2.mp4"] });
  const budget = { video: true, prompt: "", team: true, references: 2 };
  await checkVideoSelection({ ...budget, stills: 32, expected: [] });
  await checkVideoSelection({ ...budget, stills: 31, expected: ["/current.mp4", "/reference-1.mp4", "/reference-2.mp4"] });
  const mixed = { video: false, prompt: "", team: false, references: 1, expected: [] };
  await checkVideoSelection(mixed);
  await checkVideoSelection({ ...mixed, prompt: goal, expected: ["/reference-1.mp4"] });
  await checkVideoSelection({ ...mixed, team: true, expected: ["/reference-1.mp4"] });

  // Managed profiles must also keep the current editor authoritative. Intercept
  // the actual native boundary without launching a host or using a saved grant.
  for (const prompt of ["", goal]) {
    const result = await runReview({ extensionDir, prompt, upstreamText: upstream, image: bytes(image), timeout: 45_000,
      request: async () => assert.fail("Managed profiles must not fall back to direct HTTP"),
      beforeReview: ({ worker }) => worker.evaluate(async capability => {
        const grant = "a".repeat(64);
        const settings = { llmBaseUrl: "https://api.acucompute.com/v1", llmProtocol: "responses", llmModel: "gpt-6.1-sol" };
        await chrome.storage.local.set({ apiKey: "", runtimeConnection: {
          grant, settings, managed: true, version: chrome.runtime.getManifest().version
        } });
        self.calls = [];
        self.restores = 0;
        chrome.runtime.sendNativeMessage = async (host, { action, grant: sent, call }) => {
          if (action === "restore" && sent === grant) {
            self.restores++;
            return { ok: true, confirmed: true, grant, settings };
          }
          if (host !== "com.acucompute.tapnow" || action !== "request" || sent !== grant) throw Error("unexpected host request");
          self.calls.push(call);
          const body = call.path.endsWith("capabilities") ? capability : call.path.endsWith("creative-assist") ? { status: "no_match" }
            : { output_text: call.body.text ? JSON.stringify({ decision: "allow", summary: "托管审阅完成", issues: [], suggestions: [] }) : "MODEL-FACTS" };
          return { ok: true, result: { status: 200, body: JSON.stringify(body) } };
        };
      }, capability),
      afterReview: async ({ worker }) => {
        const calls = await worker.evaluate(() => self.calls);
        assert.equal(await worker.evaluate(() => self.restores), 1);
        assert.deepEqual(calls.map(call => call.path), ["/private-acu/tapnow-capabilities",
          ...(prompt ? ["/private-acu/creative-assist"] : []), "/responses"]);
        const { body, session } = calls.at(-1);
        assert.equal(body.model, capability.model);
        assert.equal(body.reasoning.effort, "high");
        assert.equal(body.metadata.acu_review_id, session);
        assert.equal(body.metadata.acu_tapnow_learn, prompt ? "prompt_v1" : undefined);
        assert.equal(JSON.parse(body.input[0].content[0].text).prompt, prompt);
        assert.equal(body.input[0].content[1].image_url, image);
        assert.doesNotMatch(JSON.stringify(calls), /fixture-only-no-access|a{64}|Authorization/);
      }
    });
    assert.match(result.summary, /托管审阅完成/);
  }
  console.log("PASS Chromium MV3 selected outputs, direct and managed reviews");
}
