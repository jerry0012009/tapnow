import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

assert(process.env.DISPLAY && process.env.XAUTHORITY?.includes("xvfb-run"), "Run only in a dedicated xvfb-run session");
const executable = path.resolve(process.env.ACU_DESKTOP_TEST);
const output = path.resolve("artifacts/private/pairing",process.env.CFT ? "testing" : "chrome");
fs.mkdirSync(output, { recursive: true });
const home = fs.mkdtempSync(path.join(output, "tapnow-pair-"));
const env = { ...process.env, ACU_PAIR_DESKTOP: "1", ACU_NATIVE_LOGIN_SMOKE: "1", HOME: home,
  XDG_CONFIG_HOME: `${home}/.config`, XDG_CACHE_HOME: `${home}/.cache`, WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS: "1",
  WEBKIT_DISABLE_DMABUF_RENDERER: "1", WEBKIT_DISABLE_COMPOSITING_MODE:"1", LIBGL_ALWAYS_SOFTWARE: "1", NO_AT_BRIDGE: "1" };
const wm = spawn("openbox", [], { env, stdio: "ignore" });
const shot = name => execFileSync("scrot", ["-o", path.join(output, `${name}.png`)], { env });
const x = (...args) => execFileSync("xdotool", args, { env });
let desktop, browser, page;
const id = "illffggofpdcjmdcenajnbmnokoclabh";
const origin = `chrome-extension://${id}`;
async function stop() {
  if (!desktop || desktop.exitCode !== null) return;
  fs.writeFileSync(`${home}/done`, "");
  const timer = setTimeout(()=>desktop.kill(),8000);
  await new Promise(resolve => desktop.once("exit", resolve));
  clearTimeout(timer);
  assert.equal(desktop.exitCode, 0,"Wails fixture must exit cleanly");
}
async function start(user) {
  await stop();
  fs.rmSync(`${home}/done`, { force: true });
  desktop = spawn(executable, ["-test.run=^TestTapnowDesktop$", "-test.v"], { env: { ...env, PAIR_USER: user } });
  let text = "";
  desktop.stdout.on("data", chunk => { text += chunk; });
  desktop.stderr.on("data", chunk => { text += chunk; });
  for (let i=0; i<100 && !text.includes("PAIR_READY") && desktop.exitCode===null; i++) await delay(150);
  assert(text.includes("PAIR_READY"), text.slice(-400));
  await delay(9000);
  assert.equal(desktop.exitCode,null,text.slice(-400));
  shot(`desktop-${user}`);
  console.log("Wails started",user);
}
async function install(profile) {
  if (browser) await browser.close();
  const userDir = path.join(home,profile);
  fs.mkdirSync(userDir,{recursive:true});
  fs.symlinkSync(path.join(env.XDG_CONFIG_HOME,"google-chrome","NativeMessagingHosts"),path.join(userDir,"NativeMessagingHosts"));
  const extension=path.resolve(".output/companion/chrome-mv3");
  browser = await chromium.launchPersistentContext(userDir, {
    headless:false, executablePath:process.env.CFT ? chromium.executablePath() : "/opt/google/chrome/chrome", env,
    ignoreDefaultArgs:["--disable-extensions"], args:["--no-sandbox","--disable-background-networking", "--disable-sync",
      ...(process.env.CFT ? [`--disable-extensions-except=${extension}`,`--load-extension=${extension}`] : [])]
  });
  page = browser.pages()[0];
  page.setDefaultTimeout(30000);
  if (!process.env.CFT) {
  await page.goto("chrome://extensions/");
  const toggle = page.locator("#devMode");
  if (await toggle.getAttribute("aria-pressed") !== "true" && await toggle.getAttribute("aria-checked") !== "true") await toggle.click();
  await page.locator("#loadUnpacked").click();
  console.log("Chrome directory picker");
  await delay(3000);
  x("mousemove","155","95","click","1");await delay(900);
  x("key","ctrl+l"); await delay(250);
  x("type","--delay","10",extension+"/");
  await delay(2000);x("key","Return");await delay(2000);
  if (x("getactivewindow","getwindowname").toString().includes("directory")) {
    shot("picker");
    x("key","Return");
    await delay(1300);
    if (x("getactivewindow","getwindowname").toString().includes("directory")) x("mousemove","1150","830","click","1");
  }
  }
  for (let i=0;i<60 && !browser.pages().some(p=>p.url().startsWith(origin));i++) await delay(250);
  const connect = browser.pages().find(p => p.url() === `${origin}/connect.html`);
  assert(connect,"install did not open the Companion connection page");
  page = connect;
  await page.waitForFunction(()=>document.querySelector("#status").dataset.state === "error");
  await page.screenshot({path:`${output}/install-${profile}.png`});
  console.log("Install",profile,await page.locator("#status").innerText());
}
async function popup() {
  await page.bringToFront();
  await page.goto(`${origin}/popup.html`);
  await page.waitForFunction(()=>["success","error"].includes(document.querySelector("#runtime-status")?.dataset.state));
  console.log("Popup",await page.locator("#runtime-status").innerText());
  return page.locator("#runtime-status").getAttribute("data-state");
}
async function review(user, label) {
  const result = await page.evaluate(async () => {
    const data = await chrome.storage.local.get(null);
    const sync = await chrome.storage.sync.get(null);
    const review = await chrome.runtime.sendMessage({type:"tapnow:llm-review",clientRequestId:crypto.randomUUID(),draft:{
      nodeId:"fixture",canvasId:"isolated",nodeType:"text",prompt:"test",upstreamSummary:"",imageMaterials:[],videoMaterials:[],referenceBindings:[]}});
    return {keyFree:!data.apiKey && !sync.apiKey && !JSON.stringify(data).includes("isolated-pair-fixture"),
      pending:!!data.runtimePendingReceipt, managed:data.runtimeConnection?.managed, ok:review.ok, summary:review.result?.summary,error:review.error};
  });
  console.log(label,result);
  assert(result.keyFree && result.managed && !result.pending);
  if (user) assert.equal(result.summary,`isolated-account-${user}`);
  else assert.equal(result.ok,false);
  await page.screenshot({path:`${output}/${label}.png`});
}
async function checkManagedRequests() {
  if (process.env.ACU_TAPNOW_VIDEO_SMOKE === "1") {
    const tools = path.join(env.XDG_CONFIG_HOME, "ACURuntime/tools/video-mcp");
    assert(!fs.existsSync(tools), "first request must start without a video tool");
    const result = await page.evaluate(async () => {
      const { runtimeConnection } = await chrome.storage.local.get("runtimeConnection");
      const reply = await chrome.runtime.sendNativeMessage("com.acucompute.tapnow", {
        version: chrome.runtime.getManifest().version, action: "request", grant: runtimeConnection.grant,
        call: { path: "/video-frames", videoUrl: "https://files.tapnow.media/fixture.mov#isolated" }
      });
      return { ok: reply.ok, rejectedByTool: reply.result?.video?.error?.includes("视频来源") };
    });
    assert(result.ok && result.rejectedByTool && fs.existsSync(tools), "first video did not reach the pinned tool");
    console.log("First video installed and reached the native tool without loading live media");
  }
  if (process.env.ACU_TAPNOW_SLOW_SMOKE === "1") {
    const result = await page.evaluate(async () => {
      const start = performance.now();
      const reply = await chrome.runtime.sendMessage({ type: "tapnow:llm-review", clientRequestId: crypto.randomUUID(),
        draft: { nodeId: "fixture", canvasId: "isolated", nodeType: "text", prompt: "isolated-slow-memory",
          upstreamSummary: "", imageMaterials: [], videoMaterials: [], referenceBindings: [] } });
      return { elapsed: Math.round(performance.now()-start), memory: reply.creativeMemory?.status, summary: reply.result?.summary };
    });
    console.log("Slow memory fallback", result);
    assert.equal(result.memory, "unavailable");
    assert.equal(result.summary, "isolated-account-1");
    assert(result.elapsed >= 48000 && result.elapsed < 70000, "review waited for the 75 s late reply");
  }
}
try {
  await start("A");
  await install("Default");
  await page.locator("#retry").click();
  await page.locator("#open-tapnow").waitFor();
  await checkManagedRequests();
  await review(1,"fresh");
  assert.equal(await popup(),"success");
  await page.locator("#save").click();
  await page.locator('#status[data-state="success"]').waitFor();
  assert.equal(await popup(),"success");
  await review(1,"settings");
  await install("Profile 1");
  assert.equal(await popup(),"error");
  await page.locator("#runtime-connect").click();
  await page.locator('#runtime-status[data-state="success"]').waitFor();
  await review(1,"new-profile");
  x("search","--onlyvisible","--name","^ACU Runtime$","windowactivate");
  await delay(2000);shot("desktop-connected");
  x("mousemove","610","905","click","1");
  await delay(900);x("click","5","click","5","click","5");
  await delay(2000);shot("desktop-other");
  await start("A");
  assert.equal(await popup(),"success");
  await review(1,"restart");
  await start("B");
  assert.equal(await popup(),"error");
  await review(null,"blocked-account");
  await page.locator("#runtime-connect").click();
  await page.locator('#runtime-status[data-state="success"]').waitFor();
  await review(2,"explicit-account");
  if (process.env.ACU_LEGACY_HOST) {
    await stop();
    const file = path.join(env.XDG_CONFIG_HOME,"google-chrome/NativeMessagingHosts/com.acucompute.tapnow.json");
    const manifest = JSON.parse(fs.readFileSync(file));
    fs.writeFileSync(file, JSON.stringify({ ...manifest, path:path.resolve(process.env.ACU_LEGACY_HOST) }));
    assert.equal(await popup(),"error");
    await page.locator("#runtime-connect").click();
    await page.getByText(/应用更新中安装支持一键连接/).waitFor();
    await page.screenshot({path:`${output}/legacy-host.png`});
    assert.equal(await page.evaluate(async () => !!(await chrome.storage.local.get("apiKey")).apiKey),false);
  }
} catch (error) {
  console.error(error.message.slice(0,400));
  shot("diagnostic");
  throw error;
} finally {
  await browser?.close();
  try { await stop(); } finally { wm.kill(); }
}
