import { capturePage } from "./lib/page-context.js";
import { collectOriginals, fetchOriginal, originalArchive } from "./lib/originals.js";
import { companionRoute } from "../../utils/tapnow-route";
const DB_NAME = "workrally-copilot";
const DB_VERSION = 1;
const STORE_NAME = "backups";

const state = {
  backups: [],
  packingId: null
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

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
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

async function captureBackup() {
  const tab = await getActiveTab();
  if (!tab?.id || !/^https?:/.test(tab.url)) {
    throw new Error("请在普通网页点击扩展图标授权当前标签。浏览器内部页面不支持读取。");
  }
  const { canvasId } = companionRoute(tab.url);
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: capturePage, args: [tab.url, canvasId, true]
  }).catch(() => { throw new Error("页面不允许读取，请点击扩展图标重新授权。"); });
  const current = await getActiveTab();
  if (current?.id !== tab.id || current.url !== tab.url) throw new Error("标签页已切换，请重试。");
  const result = injection?.result;
  if (!result || result.error) throw new Error(result?.error || "页面没有返回内容，请刷新后重试。");
  return result;
}

async function handleBackup() {
  $("#backupPage").disabled = true;
  setStatus("working", "正在扫描页面并生成备份，请保持侧栏打开…");
  try {
    const { previews, ...result } = await captureBackup();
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
    setStatus("error", "备份失败：" + error.message);
  } finally {
    $("#backupPage").disabled = false;
  }
}

function bindEvents() {
  $$(".tab").forEach((tab) => tab.addEventListener("click", () => {
    $$(".tab").forEach((entry) => entry.classList.toggle("is-active", entry === tab));
    $$(".panel").forEach((panel) => panel.classList.toggle("is-active", panel.id === `panel-${tab.dataset.tab}`));
  }));
  $("#backupPage").addEventListener("click", handleBackup);
  $("#backupSearch").addEventListener("input", renderBackups);
}

async function init() {
  bindEvents();
  await refreshBackups();
}

init().catch((error) => setFeedback(`初始化失败：${error.message}`, true));
