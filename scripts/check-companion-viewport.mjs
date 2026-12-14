import assert from "node:assert/strict";
import { chromium } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";
import { capturePage } from "../entrypoints/sidepanel/lib/page-context.js";

const base = "https://workrally.qq.com/toolbox/canvas/viewport-fixture";
const output = path.resolve("artifacts/private/viewport-replay");
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({
  headless: process.env.HEADLESS !== "0",
  executablePath: process.env.TAPNOW_BROWSER_WRAPPER || undefined,
  args: ["--no-first-run", "--no-default-browser-check"]
});
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await page.route("**/*", route => route.request().url().startsWith("https://workrally.qq.com/")
    ? route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Viewport fixture</title><style>.react-flow{position:relative;width:800px;height:600px}.react-flow__node{position:absolute;width:150px;height:60px}.react-flow__edge{width:20px;height:4px}.react-flow__minimap-node{position:absolute;width:8px;height:8px;display:block}</style><body><main id=app></main></body>" })
    : route.abort("blockedbyclient"));
  await page.goto(base);
  const ids = ["selected", "local-2", "hidden-3", "hidden-4", "hidden-5"];
  const render = await page.evaluateHandle(ids => {
    window.viewportIndex = 0;
    const app = document.querySelector("#app");
    app.innerHTML = `<input aria-label="画布名称" value="脱敏视口画布"><div class="react-flow"><div class="react-flow__viewport"></div><button role="button" aria-label="适配视口">Fit</button><button role="button" aria-label="缩略图" aria-pressed="true">Map</button><div class="map"></div></div>`;
    const flow = document.querySelector(".react-flow");
    const map = document.querySelector(".map");
    function draw(index) {
      window.viewportIndex = index;
      const root = document.createElement("div");
      root.className = "react-flow__viewport";
      for (let nodeIndex = Math.max(0, index - 1); nodeIndex <= Math.min(4, index); nodeIndex++) {
        const id = ["selected", "local-2", "hidden-3", "hidden-4", "hidden-5"][nodeIndex];
        const node = document.createElement("div");
        node.className = `react-flow__node react-flow__node-text${nodeIndex === 0 ? " selected" : ""}`;
        node.dataset.id = id;
        node.dataset.type = "text";
        node.style.transform = `translate(${nodeIndex * 300}px, ${nodeIndex * 200}px)`;
        const prompt = document.createElement("div");
        prompt.dataset.testid = "canvas-node-text-content";
        prompt.innerText = `提示词-${nodeIndex + 1}`;
        node.append(prompt);
        const field = document.createElement("div");
        field.dataset.testid = "canvas-node-prompt-textarea";
        field.innerText = `提示词-${nodeIndex + 1}`;
        node.append(field);
        root.append(node);
      }
      for (let edgeIndex = Math.max(0, index - 1); edgeIndex < Math.min(4, index + 1); edgeIndex++) {
        const edge = document.createElement("div");
        edge.className = "react-flow__edge";
        edge.dataset.id = `edge-${edgeIndex + 1}`;
        edge.setAttribute("aria-label", `Edge from ${ids[edgeIndex]} to ${ids[edgeIndex + 1]}`);
        root.append(edge);
      }
      flow.querySelector(".react-flow__viewport")?.replaceWith(root);
      root.classList.add("react-flow__viewport");
      flow.querySelectorAll(".react-flow__minimap-node").forEach(node => node.remove());
      for (let markerIndex = 0; markerIndex < 5; markerIndex++) {
        const marker = document.createElement("div");
        marker.className = "react-flow__minimap-node";
        marker.setAttribute("x", String(markerIndex * 300));
        marker.setAttribute("y", String(markerIndex * 200));
        marker.style.transform = `translate(${markerIndex * 12}px, ${markerIndex * 12}px)`;
        marker.style.left = `${markerIndex * 14}px`;
        marker.style.top = "0";
        marker.addEventListener("click", () => draw(markerIndex));
        flow.append(marker);
      }
    }
    draw(1);
    document.querySelector('[aria-label="适配视口"]').addEventListener("click", () => draw(1));
    document.querySelector('[aria-label="缩略图"]').addEventListener("click", event => {
      const button = event.currentTarget;
      button.setAttribute("aria-pressed", button.getAttribute("aria-pressed") === "true" ? "false" : "true");
    });
    return true;
  }, ids);
  await render.dispose();
  const result = await page.evaluate(({ url, source }) => {
    const capture = (0, eval)(`(${source})`);
    return capture(url, null, true);
  }, { url: base, source: capturePage.toString() });
  console.log('viewport replay end', await page.evaluate(() => window.viewportIndex));
  if (result.error || !result.canvas) throw new Error(JSON.stringify({ error: result.error, url: base, keys: Object.keys(result), scan: result.scan }));
  await fs.writeFile(path.join(output, "snapshot.html"), result.html);
  await fs.writeFile(path.join(output, "capture.json"), JSON.stringify({ scan: result.scan, title: result.title,
    nodes: result.canvas.nodes.map(node => ({ id: node.id, prompt: node.prompt, selected: node.selected })), edges: result.canvas.edges }, null, 2));
  assert.equal(result.scan.total, 5);
  assert.equal(result.scan.seen, 5);
  assert.deepEqual(result.canvas.nodes.map(node => node.id), ids);
  assert.deepEqual(result.canvas.edges.map(edge => [edge.source, edge.target]), ids.slice(0, -1).map((id, index) => [id, ids[index + 1]]));
  assert.equal(result.canvas.nodes[0].selected, true);
  assert.equal(result.canvas.nodes[0].prompt, "提示词-1");
  for (let index = 0; index < 5; index++) {
    assert.match(result.html, new RegExp(`提示词-${index + 1}`));
  }
  for (const id of ids) assert.match(result.html, new RegExp(id));
  assert.equal((result.canvas.edges || []).length, 4);
  assert.match(result.html, /脱敏视口画布/);
  console.log("PASS: local → full → local scan retains unique nodes, prompts and connections in offline HTML and search text");
  console.log(JSON.stringify({ scan: result.scan, nodes: result.canvas.nodes.length, edges: result.canvas.edges.length, htmlBytes: Buffer.byteLength(result.html), evidence: output }));
} finally {
  await browser.close();
}
