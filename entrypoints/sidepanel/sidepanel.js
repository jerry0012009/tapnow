import {
  MAX_CONTEXT_CHARS,
  MAX_SOURCE_CHARS,
  SHOTLIST_SOURCE,
  buildLocalAssist,
  buildPrompt,
  readShotlist
} from "./lib/draft.js";
import { capturePage } from "./lib/page-context.js";
import { collectOriginals, fetchOriginal, originalArchive } from "./lib/originals.js";
import { companionRoute } from "../../utils/tapnow-route";
import { loadCompanionSettings } from "../../utils/companion-settings";
import { answerQuestion } from "../../utils/llm";

const DB_NAME = "workrally-copilot";
const DB_VERSION = 1;
const STORE_NAME = "backups";

const state = {
  context: null,
  contextRevision: 0,
  backups: [],
  packingId: null,
  activeRequest: null
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

function setStatus(kind = "", message = "") {
  const dot = $("#statusDot");
  dot.className = `status-dot${kind ? ` is-${kind}` : ""}`;
  if (message) setFeedback(message, kind === "error");
}

function setFeedback(message, isError = false) {
  const feedback = $("#feedback");
  feedback.textContent = message;
  feedback.style.color = isError ? "var(--danger)" : "var(--green)";
}

function setResult(element, text, isError = false) {
  element.textContent = text;
  element.classList.remove("is-hidden");
  element.classList.toggle("error", isError);
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
}

async function showSiteHint() {
  const tab = await getActiveTab();
  const url = tab?.url && new URL(tab.url);
  let hint = "普通网页请先点浏览器的副驾驶图标授权。可先选中文字，再读取当前页。";
  if (url?.origin === "https://workrally.qq.com") {
    hint = /^\/toolbox\/canvas(?:\/|$)/.test(url.pathname)
      ? "选中一个节点并展开提示词，再读取当前页。"
      : "请登录 WorkRally，点击「无限画布」并打开具体画布，再读取当前页。";
  } else if (["https://app.tapnow.ai", "https://app.tapnow.media"].includes(url?.origin)) {
    hint = companionRoute(tab.url).canvasId ? "点击「节点审阅」检查聚焦节点，或读取当前画布。"
      : "请登录 TapNow，从「工作空间」进入具体画布，再读取当前页。";
  }
  $("#siteHint").textContent = hint;
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("createdAt", "createdAt");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction(mode, action) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const request = action(tx.objectStore(STORE_NAME));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function refreshBackups() {
  const backups = await transaction("readonly", store => store.getAll());
  state.backups = backups.sort((a, b) => b.createdAt - a.createdAt);
  renderBackups();
}

function renderContext() {
  const summary = $("#contextSummary");
  const context = state.context;
  if (!context) {
    summary.classList.add("is-hidden");
    $("#pageTitle").textContent = "尚无上下文";
    $("#pageUrl").textContent = "读取当前页或导入项目资料";
    $("#pageUrl").title = "";
    $("#contextStats").textContent = "0 字";
    $("#contextExcerpt").textContent = "";
    $("#contextChips").replaceChildren();
    return;
  }
  summary.classList.remove("is-hidden");
  $("#pageTitle").textContent = context.title;
  $("#pageUrl").textContent = context.source;
  $("#pageUrl").title = context.source;
  $("#contextKind").textContent = context.kind === "project" ? "已导入项目资料" : "页面上下文";
  $("#contextStats").textContent = `${context.text.length.toLocaleString()} 字`;
  $("#contextExcerpt").textContent = context.text + (context.truncated ? "\n摘要仅显示前 14,000 字。" : "");
  const chips = context.kind === "project" ? [context.shots ? `${context.shots.length} 个场次` : "纯文本", "本次侧栏会话"] : [
    context.selection ? "已选区" : "页面文本",
    `${context.headings.length} 个标题`,
    `${context.media.images} 图`,
    `${context.media.videos} 视频`,
    `${context.media.canvases} canvas`,
    ...(context.canvas ? [
      context.canvas.site === "tapnow" ? "TapNow 画布" : "WorkRally 画布",
      `${context.canvas.nodeCount} 节点`,
      `${context.canvas.edgeCount} 连线`
    ] : [])
  ];
  $("#contextChips").replaceChildren(...chips.map((chip) => {
    const span = document.createElement("span");
    span.className = "chip";
    span.textContent = chip;
    return span;
  }));
}

function replaceContext(context) {
  state.context = context;
  state.contextRevision += 1;
  state.activeRequest?.abort();
  $("#question").value = "";
  $("#answerBox").textContent = "";
  $("#answerBox").classList.add("is-hidden");
  $("#assistBox").value = "";
  $("#assistBox").classList.add("is-hidden");
  $("#assistActions").classList.add("is-hidden");
  $("#exportHandoff").classList.add("is-hidden");
  $("#exportCanvasSnapshot").classList.toggle("is-hidden", !context?.canvas);
  renderContext();
}

function invalidateContext(message) {
  replaceContext(null);
  setResult($("#answerBox"), message, true);
  setFeedback(message, true);
}

function renderImportHint() {
  const formatHint = $("#importFormat").value === "shotlist"
    ? "粘贴 workrally shotlist list --series-id <ID> -o json 的输出。读取 story_list 下的场次 ID 与图片、视频、音频提示词。"
    : "粘贴项目简介、场次笔记或素材名称。也可粘贴经删减的 CLI 只读输出，作为普通文本处理。";
  $("#importHint").textContent = `${formatHint} 上限 14,000 字符。请先移除凭据和临时素材链接。`;
}

function toggleImport(open) {
  $("#projectImport").classList.toggle("is-hidden", !open);
  $("#openImport").setAttribute("aria-expanded", String(open));
  if (open) $("#importFormat").focus();
}

function handleImport(event) {
  event.preventDefault();
  replaceContext(null);
  const input = $("#importText").value;
  const label = $("#importSource").value.trim();
  try {
    if (input.length > MAX_CONTEXT_CHARS) throw new Error("粘贴内容超过 14,000 字符，请删减后重试");
    if (!input.trim()) throw new Error("请粘贴非空的项目资料");
    if (label.length > MAX_SOURCE_CHARS) throw new Error("项目名 / 来源备注超过 120 字符");
    const shots = $("#importFormat").value === "shotlist" ? readShotlist(input) : null;
    const text = shots ? shots.join("\n\n") : input.trim();
    if (text.length > MAX_CONTEXT_CHARS) throw new Error("整理后的场次超过 14,000 字符，请分批导入");
    replaceContext({
      kind: "project",
      title: label || (shots ? "场次列表" : "项目资料"),
      source: shots ? SHOTLIST_SOURCE : "用户粘贴 · 项目纯文本",
      text,
      shots,
      capturedAt: new Date().toISOString()
    });
    event.currentTarget.reset();
    renderImportHint();
    toggleImport(false);
    $("#openImport").focus();
    setStatus("success");
    setFeedback("已在侧栏导入项目资料");
  } catch (error) {
    setStatus("error");
    setFeedback(`导入失败：${error.message}`, true);
  }
}

function renderBackups() {
  const list = $("#backupList");
  const query = $("#backupSearch").value.trim().toLowerCase();
  const backups = state.backups.filter((backup) => {
    if (!query) return true;
    return `${backup.title} ${backup.url} ${backup.searchText}`.toLowerCase().includes(query);
  });
  list.replaceChildren();
  if (!backups.length) {
    const empty = document.createElement("div");
    empty.className = "backup-empty";
    empty.textContent = state.backups.length ? "没有匹配的本地备份" : "还没有备份。打开一个页面后点击“备份当前页”。";
    list.append(empty);
    return;
  }
  backups.forEach((backup) => {
    const item = document.createElement("article");
    item.className = "backup-item";
    const title = document.createElement("h3");
    title.textContent = backup.title || "无标题页面";
    const meta = document.createElement("p");
    meta.textContent = `${backup.media?.embedded ? `含 ${backup.media.embedded} 张静态图` : '仅文字'} · ${new Date(backup.createdAt).toLocaleString()} · ${backup.url}`;
    const actions = document.createElement("div");
    actions.className = "backup-item-actions";
    const view = document.createElement("button");
    view.className = "small-button";
    view.textContent = "查看";
    view.addEventListener("click", () => openBackupPreview(backup));
    const exportButton = document.createElement("button");
    exportButton.className = "small-button";
    exportButton.textContent = "导出 HTML";
    exportButton.addEventListener("click", () => exportBackup(backup));
    const remove = document.createElement("button");
    remove.className = "small-button danger";
    remove.textContent = "删除";
    remove.disabled = state.packingId === backup.id;
    remove.addEventListener("click", async () => {
      if (!confirm("从本机删除这份快照？")) return;
      await transaction("readwrite", store => store.delete(backup.id));
      state.backups = state.backups.filter((entry) => entry.id !== backup.id);
      renderBackups();
      setFeedback("已从本地备份库删除");
    });
    actions.append(view, exportButton, remove);
    item.append(title, meta, actions);
    if (backup.scan) {
      const report = document.createElement("div");
      report.className = "backup-note";
      report.textContent = scanSummary(backup);
      if (backup.media.originals.length) {
        const retry = document.createElement("button");
        retry.className = "small-button";
        retry.textContent = "重新打包原图";
        retry.disabled = !!state.packingId;
        retry.addEventListener("click", () => downloadAllOriginals(backup));
        actions.insertBefore(retry, remove);
      }
      item.append(report);
    }
    if (backup.media?.originals?.length) item.append(originalControls(backup));
    list.append(item);
  });
}

function originalControls(backup) {
  const row = document.createElement("div");
  row.className = "backup-item-actions";
  const images = backup.media.originals;
  const select = document.createElement("select");
  select.setAttribute("aria-label", "选择要下载的画布图片");
  for (const image of images) {
    const label = `${image.selected ? "★ 已选 " : ""}节点 ${image.node} · 预览 ${image.width}×${image.height}`;
    select.add(new Option(label));
  }
  const button = document.createElement("button");
  button.className = "small-button";
  button.textContent = "下载原图";
  button.addEventListener("click", async () => {
    const image = images[select.selectedIndex];
    button.disabled = select.disabled = true;
    setFeedback("正在获取原图并核对尺寸…");
    try {
      const { width, height, extension, bytes } = await downloadOriginal(backup, image);
      setFeedback(`已请求下载原图 ${width}×${height} · ${extension.toUpperCase()} · ${bytes.toLocaleString()} 字节`);
    } catch (error) {
      setFeedback(error.name === "Error" ? error.message : "获取原图失败，请检查网络或使用平台下载按钮。", true);
    } finally {
      button.disabled = select.disabled = false;
    }
  });
  row.append(select, button);
  return row;
}

async function downloadOriginal(backup, image) {
  const { blob, width, height, extension } = await fetchOriginal(backup.url, image);
  const name = `${safeFilename(backup.title)}-node${image.node}-${width}x${height}.${extension}`;
  await downloadFile(name, blob);
  return { width, height, extension, bytes: blob.size };
}

function scanSummary(backup) {
  const { total, seen, imageNodes, matched, batch } = backup.scan;
  const coverage = total ? `已扫描 ${seen}/${total} 个节点` : `已扫描 ${seen} 个节点，未取得全图总数`;
  const count = `已识别 ${matched}/${imageNodes} 个图片节点，去重后 ${backup.media.originals.length} 张。`;
  const summary = `${coverage}。${count}`;
  if (state.packingId === backup.id) return summary + "正在打包，请保持侧栏打开。";
  if (!batch) return summary + (backup.media.originals.length ? "尚未完成打包。" : "");
  const failed = batch.failures.length ? `失败节点 ${batch.failures.join("、")}，可单独重试。` : "";
  return `${summary}已打包 ${batch.completed} 张。${failed}`;
}

async function downloadAllOriginals(backup) {
  if (state.packingId) return;
  state.packingId = backup.id;
  $("#backupPage").disabled = true;
  renderBackups();
  try {
    const { archive, completed, failures } = await originalArchive(backup, (index, count) => {
      setStatus("working", `快照已保存，正在获取原图 ${index}/${count}。请保持侧栏打开。`);
    });
    if (completed) {
      const name = `${safeFilename(backup.title)}-WorkRally-${datePart(backup.createdAt)}-originals.zip`;
      await downloadFile(name, archive);
    }
    const total = backup.media.originals.length;
    const result = completed ? `已请求下载原图 ZIP，已打包 ${completed}/${total} 张。` : "原图获取全部失败，可在卡片中重新打包。";
    setStatus(failures.length ? "error" : "success", result);
    backup.scan.batch = { completed, failures };
    await transaction("readwrite", store => store.put(backup));
  } catch {
    setStatus("error", "快照已保存，打包或记录结果失败。请检查下载列表后重试。");
  } finally {
    state.packingId = null;
    $("#backupPage").disabled = false;
    await refreshBackups();
  }
}

function openBackupPreview(backup) {
  let dialog = $("#backupPreviewDialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "backupPreviewDialog";
    dialog.style.cssText = "width:96vw;height:92vh;padding:0;border:1px solid #494463;border-radius:10px;background:#141326;color:#f5f3ff";
    dialog.innerHTML = `<form method="dialog" style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border-bottom:1px solid #333148"><strong id="previewTitle"></strong><button class="small-button">关闭</button></form><iframe title="网页备份预览" sandbox style="width:100%;height:calc(100% - 44px);border:0;background:#fff"></iframe>`;
    document.body.append(dialog);
  }
  $("#previewTitle").textContent = backup.title;
  dialog.querySelector("iframe").srcdoc = backup.html;
  dialog.showModal();
}

async function downloadFile(filename, content, type = "text/html;charset=utf-8") {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

async function exportBackup(backup) {
  const filename = `${safeFilename(backup.title || "workrally-backup")}-${datePart(backup.createdAt)}.html`;
  await downloadFile(filename, backup.html);
  setFeedback("已导出网页备份，可在断网状态用浏览器打开");
}

function safeFilename(value) {
  return value.replace(/[\\/:*?"<>|\n\r]+/g, "-").trim().slice(0, 80) || "workrally-backup";
}

function datePart(timestamp) {
  return new Date(timestamp).toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

async function askModel(question, context) {
  state.activeRequest = new AbortController();
  const { signal } = state.activeRequest;
  const { settings, apiKey } = await loadCompanionSettings(chrome.storage);
  signal.throwIfAborted();
  if (context !== await requireCurrentContext()) throw new DOMException("页面已切换", "AbortError");
  return answerQuestion(buildPrompt(question, context), settings, apiKey, signal);
}

async function requireCurrentContext() {
  const context = state.context;
  if (!context) {
    setFeedback("请先读取当前页或导入项目资料", true);
    return null;
  }
  if (context.kind === "project") return context;
  const tab = await getActiveTab();
  if (state.context !== context) return null;
  if (!tab?.id || tab.id !== context.tabId || tab.url !== context.url) {
    invalidateContext("当前标签页已经切换或导航，旧上下文已清除。请重新读取当前页。");
    return null;
  }
  return context;
}

async function capture(archive) {
  const tab = await getActiveTab();
  if (!tab?.id || !/^https?:/.test(tab.url)) {
    throw new Error("请在普通网页点击扩展图标授权当前标签。浏览器内部页面不支持读取。");
  }
  const { canvasId } = companionRoute(tab.url);
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: capturePage, args: [tab.url, canvasId, archive]
  }).catch(() => { throw new Error("页面不允许读取，请点击扩展图标重新授权。"); });
  const current = await getActiveTab();
  if (current?.id !== tab.id || current.url !== tab.url) throw new Error("标签页已切换，请重试。");
  const result = injection?.result;
  if (!result || result.error) throw new Error(result?.error || "页面没有返回内容，请刷新后重试。");
  return archive ? result : { ...result, kind: "page", tabId: tab.id, url: tab.url };
}

async function handleReadPage() {
  replaceContext(null);
  const revision = state.contextRevision;
  $("#readPage").disabled = true;
  setStatus("working", "正在读取当前页…");
  try {
    const context = await capture(false);
    if (revision !== state.contextRevision) return;
    replaceContext(context);
    setStatus("success", "已读取当前页，可继续问答或生成创作稿。");
  } catch (error) {
    if (revision === state.contextRevision) setStatus("error", "读取失败：" + error.message);
  } finally {
    $("#readPage").disabled = false;
  }
}

async function handleBackup() {
  $("#backupPage").disabled = true;
  setStatus("working", "正在扫描页面并生成备份，请保持侧栏打开…");
  try {
    const { previews, ...result } = await capture(true);
    const matched = new Set();
    result.media.originals = collectOriginals(result.url, previews, matched);
    if (result.scan) result.scan.matched = matched.size;
    const backup = { ...result, id: crypto.randomUUID(), createdAt: Date.now() };
    await transaction("readwrite", store => store.put(backup));
    $("#backupSearch").value = "";
    await refreshBackups();
    const { embedded, images, canvases, videos, audios } = backup.media;
    if (backup.scan && backup.media.originals.length) {
      await downloadAllOriginals(backup);
      return;
    }
    setStatus("success", `已保存。内嵌 ${embedded}/${images + canvases} 张图片或画布，识别到 ${backup.media.originals.length} 个原图链接，省略 ${videos} 视频、${audios} 音频。`);
  } catch (error) {
    if (state.context?.kind === "page") replaceContext(null);
    setStatus("error", "备份失败：" + error.message);
  } finally {
    $("#backupPage").disabled = false;
  }
}

async function handleQuestion() {
  const context = await requireCurrentContext();
  if (!context || state.context !== context || $("#askQuestion").disabled) return;
  const question = $("#question").value.trim();
  if (!question) {
    setFeedback("先输入一个关于当前上下文的问题", true);
    return;
  }
  const button = $("#askQuestion");
  const cancelButton = $("#cancelQuestion");
  button.disabled = true;
  $("#answerBox").classList.add("is-hidden");
  cancelButton.classList.remove("is-hidden");
  setStatus("working", "模型处理中…");
  try {
    const answer = await askModel(question, context);
    if (state.context !== context) return;
    setResult($("#answerBox"), answer);
    setStatus("success", "已生成回答");
  } catch (error) {
    if (state.context !== context) return;
    const message = error.name === "AbortError" ? "已取消模型请求" : (error.message || "模型请求失败");
    setResult($("#answerBox"), message, error.name !== "AbortError");
    setStatus("error", message);
  } finally {
    button.disabled = false;
    cancelButton.classList.add("is-hidden");
    state.activeRequest = null;
  }
}

async function handleAssist(kind) {
  const context = await requireCurrentContext();
  if (!context || state.context !== context) return;
  $("#assistBox").value = buildLocalAssist(kind, context);
  $("#assistBox").classList.remove("is-hidden");
  $("#assistActions").classList.remove("is-hidden");
  $("#exportHandoff").classList.remove("is-hidden");
  setStatus("success");
  setFeedback("创作稿已生成，可编辑和复制");
}

async function handleExportHandoff() {
  const context = await requireCurrentContext();
  if (!context || state.context !== context || $("#exportHandoff").classList.contains("is-hidden")) return;
  const filename = `${safeFilename(context.title || "workrally-handoff")}-${datePart(Date.now())}.md`;
  await downloadFile(filename, $("#assistBox").value, "text/markdown;charset=utf-8");
  setFeedback("已请求下载当前 Markdown 稿件");
}

async function handleExportCanvasSnapshot() {
  const context = await requireCurrentContext();
  if (!context || state.context !== context || !context.canvas) return;
  const filename = `${safeFilename(context.canvas.title || `${context.canvas.site}-canvas`)}-${datePart(Date.now())}.json`;
  const snapshot = {
    version: 1,
    kind: "canvas-context-snapshot",
    capturedAt: context.capturedAt,
    source: context.source,
    site: context.canvas.site,
    canvasId: context.canvas.canvasId,
    title: context.canvas.title,
    nodeCount: context.canvas.nodeCount,
    edgeCount: context.canvas.edgeCount,
    nodes: context.canvas.nodes,
    edges: context.canvas.edges,
    coverage: context.canvas.coverage
  };
  await downloadFile(filename, JSON.stringify(snapshot, null, 2), "application/json;charset=utf-8");
  setFeedback("画布上下文快照已导出，仅含页面可见字段，不含登录态");
}

async function handleCopyAssist() {
  const context = await requireCurrentContext();
  const draft = $("#assistBox");
  if (!context || state.context !== context || draft.classList.contains("is-hidden")) return;
  try {
    await navigator.clipboard.writeText(draft.value);
    setFeedback("已复制当前创作稿");
  } catch {
    draft.focus();
    draft.select();
    setFeedback("已选中创作稿，请按 Ctrl+C 或 ⌘C 复制", true);
  }
}

function bindEvents() {
  $$(".tab").forEach((tab) => tab.addEventListener("click", () => {
    $$(".tab").forEach((entry) => entry.classList.toggle("is-active", entry === tab));
    $$(".panel").forEach((panel) => panel.classList.toggle("is-active", panel.id === `panel-${tab.dataset.tab}`));
  }));
  $("#readPage").addEventListener("click", handleReadPage);
  $("#openImport").addEventListener("click", () => toggleImport($("#projectImport").classList.contains("is-hidden")));
  $("#importFormat").addEventListener("change", renderImportHint);
  $("#projectImport").addEventListener("submit", handleImport);
  $("#backupPage").addEventListener("click", handleBackup);
  $("#askQuestion").addEventListener("click", handleQuestion);
  $("#cancelQuestion").addEventListener("click", () => {
    state.activeRequest?.abort();
  });
  $("#clearContext").addEventListener("click", () => {
    replaceContext(null);
    $("#projectImport").reset();
    renderImportHint();
    setStatus();
    setFeedback("已清除当前上下文");
  });
  $$(".assist-card").forEach((card) => card.addEventListener("click", () => handleAssist(card.dataset.assist)));
  $("#exportHandoff").addEventListener("click", handleExportHandoff);
  $("#exportCanvasSnapshot").addEventListener("click", handleExportCanvasSnapshot);
  $("#copyAssist").addEventListener("click", handleCopyAssist);
  $("#backupSearch").addEventListener("input", renderBackups);
}

async function init() {
  const current = await chrome.windows.getCurrent();
  function clearPage() {
    void showSiteHint();
    if (state.context?.kind === "page" || $("#readPage").disabled) {
      invalidateContext("标签页或页面已切换，请重新读取当前页。");
    }
  }
  chrome.tabs.onActivated.addListener(info => {
    if (info.windowId === current.id) clearPage();
  });
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (change.url) void showSiteHint();
    if (state.context?.tabId === id && (change.status === "loading" ||
      (change.url && change.url !== state.context.url))) clearPage();
  });
  chrome.permissions.onRemoved.addListener(clearPage);
  bindEvents();
  void showSiteHint();
  renderImportHint();
  await refreshBackups();
}

init().catch((error) => setFeedback(`初始化失败：${error.message}`, true));
