import { browser, type Browser } from "wxt/browser";
import { createElement, GripVertical, RotateCcw, X, ScanLine, Sparkles, Send, LocateFixed } from "lucide";
import { digest, draftIdentity, type ReviewTicket } from "../utils/visual-review";
import { prepareOriginal, type CapturedImage } from "../utils/review-image";
import acuTheme from "../viewer/acu-theme.css?inline";
import panelStyle from "../utils/companion-panel.css?inline";
import { parseCreativeMemory, creativeMemoryMarkup } from "../utils/creative-memory";
import { companionRoute, canvasReviewUrl, workrallyCanvas } from "../utils/tapnow-route";
import { confirmCanvasFocus, FOCUS_NODE_PARAM, useCanvasFocus } from "../utils/tapnow-locate";
import { TAPNOW_MATCHES } from "../utils/tapnow-site";
import { isVideoMaterial } from "../utils/video";
import { loadCompanionSettings } from "../utils/companion-settings";
import { reviewAdvice, splitReviewAdvice } from "../utils/review-advice";
import {
  canvasRoot,
  canvasNodeFor,
  canvasNodeId,
  selectedCanvasNode,
  CANVAS_NODE_SELECTOR,
  PROMPT_SELECTOR
} from "../utils/tapnow-dom";
import {
  DEFAULT_SETTINGS,
  hasFocusedOutput,
  reviewDraft,
  inferPromptFromNodeText,
  inferNodeTypeFromId,
  type LocalReview,
  type ReviewConnectionInfo,
  type ReviewDraft,
  type ReviewNodeInfo,
  type ReviewSettings
} from "../utils/reviewer";
import {
  buildReferenceBindings,
  toReviewConnectionInfo,
  toReviewNodeInfo,
  type TapNowApiNode,
  type TapNowCanvasSnapshot
} from "../utils/tapnow";
import { readTapNowSnapshot } from "../utils/tapnow-api";
import {
  IMAGE_REVIEW_TIMEOUT_MS,
  MAX_IMAGE_DATA_URL_CHARS,
  selectPreparedImages
} from "../utils/limits";
import {
  reviewPayloadStats,
  type LlmRequestDiagnostics
} from "../utils/llm";
import {
  MAX_REVIEW_IMAGE_MATERIALS,
  MAX_REVIEW_PROMPT_CHARS,
  MAX_REVIEW_TEXT_MATERIAL_ITEM_CHARS,
  MAX_REVIEW_TEXT_MATERIALS,
  MAX_REVIEW_UPSTREAM_CHARS,
  MAX_REVIEW_REQUEST_BYTES,
  MAX_REVIEW_TEXT_CHARS,
  MAX_SINGLE_IMAGE_BYTES
} from "../utils/limits";

interface LlmResponse {
  bindingId?: string;
  reviewedImages?: ReviewDraft["imageMaterials"];
  ticket?: ReviewTicket;
  feedbackNotice?: string;
  creativeMemory?: ReviewDraft["creativeMemory"];
  videoEvidence?: Array<{
    materialId: string;
    url: string;
    frameCount: number;
    sampledTimestamps: string[];
    audio?: NonNullable<ReviewDraft["videoMaterials"]>[number]["audio"];
    error?: string;
    omittedFrames?: number;
  }>;
  ok: boolean;
  skipped?: boolean;
  stale?: boolean;
  error?: string;
  diagnostics?: LlmRequestDiagnostics;
  result?: {
    astra?: boolean;
    timings?: { connectionMs: number; permissionMs: number; recallMs: number; modelMs: number; totalMs: number };
    teamReview?: boolean;
    outputSent?: boolean;
    decision: "allow" | "warn" | "block";
    summary: string;
    issues: LocalReview["issues"];
    suggestions: string[];
    model: string;
    requestStats?: ReturnType<typeof reviewPayloadStats> & {
      requestBytes: number;
      endpoint: string;
      protocol: "responses" | "chat_completions";
      startedAt: string;
      finishedAt: string;
      durationMs: number;
      attempts: number;
      responseStatus: number | null;
      responseContentType: string | null;
      responseBytes: number;
      responseMode: "json" | "sse" | "unknown";
      terminalEvent: string | null;
      firstByteMs: number | null;
      terminalEventMs: number | null;
      connectionClosedMs: number | null;
      fallbackUsed: boolean;
      clientRequestId: string;
      responseRequestId: string | null;
    };
  };
}

type ActiveField = HTMLTextAreaElement | HTMLInputElement | HTMLElement;
type ReviewTarget = { canvasId: string | null; nodeId: string };
type SavedReviewInputs = { prompt: string; materials: string };
type ReviewTask = {
  id: number;
  draft: ReviewDraft;
  saved: SavedReviewInputs | null;
  editedPrompt?: string;
  status: "running" | "done" | "error";
  title: string;
  container: HTMLElement;
  tab: HTMLButtonElement;
  row: HTMLElement;
  stage: HTMLElement;
  close: HTMLButtonElement;
  canvasUrl: string;
  timer?: ReturnType<typeof setInterval>;
};

export default defineContentScript({
  matches: [...TAPNOW_MATCHES, "https://workrally.qq.com/*"],
  runAt: "document_idle",
  main(ctx) {
    const workrally = location.origin === "https://workrally.qq.com";
    function dockRoute(url: string) {
      if (!workrally) return companionRoute(url);
      const canvasId = workrallyCanvas(url);
      return { workspace: true, canvasId };
    }
    let updateRoute = (_url?: string) => {};
    let disposeMount = () => {};
    const mount = () => {
      updateRoute();
      if (
        !dockRoute(location.href).workspace ||
        document.getElementById("tapnow-companion-host")
      ) {
        return;
      }
      disposeMount();
      const lifecycle = new AbortController();
      disposeMount = () => {
        lifecycle.abort();
        locateRequest?.abort();
        clearTimeout(locateStatusTimer);
        closePanel();
        host.remove();
      };

      const state: {
        settings: ReviewSettings;
        activeField: ActiveField | null;
        activeNode: Element | null;
        dragging: boolean;
        movedDuringDrag: boolean;
        suppressNextClick: boolean;
        dragStartX: number;
        dragStartY: number;
        dragOriginLeft: number;
        dragOriginTop: number;
        reviewSequence: number;
        previewSequence: number;
        activeNodeId: string | null;
        lastDraft: ReviewDraft | null;
        tasks: Map<number, ReviewTask>;
        activeTaskId: number | null;
      } = {
        settings: DEFAULT_SETTINGS,
        activeField: null,
        activeNode: null,
        dragging: false,
        movedDuringDrag: false,
        suppressNextClick: false,
        dragStartX: 0,
        dragStartY: 0,
        dragOriginLeft: 0,
        dragOriginTop: 0,
        reviewSequence: 0,
        previewSequence: 0,
        activeNodeId: null,
        lastDraft: null,
        tasks: new Map(),
        activeTaskId: null
      };

      const host = document.createElement("div");
      host.id = "tapnow-companion-host";
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = `
        <style>${acuTheme}\n${panelStyle}</style>
        <div class="dock" role="toolbar" aria-label="TapNow 插件">
          <button class="grip" title="拖动插件入口" aria-label="拖动插件入口"></button>
          <button class="launcher" type="button" title="审阅当前聚焦节点">节点审阅</button>
          <button class="backup-panel" type="button" title="打开网页备份与设置">网页备份</button>
          <button class="reset-position" title="恢复入口位置" aria-label="恢复入口位置"></button>
        </div>
        <section class="panel hidden" aria-label="TapNow Companion 审核面板">
          <header class="header">
            <div class="acu-brand"><span class="acu-mark" aria-hidden="true">A</span><div><span class="acu-wordmark">ACU 节点审阅</span></div></div>
            <button class="close" type="button" aria-label="关闭" title="关闭"></button>
          </header>
          <div class="review-strip" hidden>
            <div class="review-tabs" role="tablist" aria-label="并行审阅任务"></div>
            <p class="review-tab-note" hidden>关闭在途标签会停止等待。已发出的检测仍可能完成并计费。</p>
          </div>
          <div class="body"></div>
          <div class="learn-notice">有写入权限的 GYZ 成员提交审阅后，系统会自动评估当前提示词，供团队复用。无提示词时跳过评估。</div>
          <footer class="footer">
            <button class="action close-action" type="button">关闭</button>
            <button class="action primary detect" type="button">检测</button>
          </footer>
        </section>
        <div class="locate-status" role="status"></div>
        <dialog class="material-preview" aria-label="审阅图片">
          <form method="dialog"><button type="submit">关闭图片</button></form>
          <img alt="">
        </dialog>
      `;

      document.documentElement.append(host);
      // A manual popover keeps the entry out of TapNow's stacking contexts.
      host.popover = "manual";
      host.showPopover();
      document.addEventListener("fullscreenchange", () => {
        host.hidePopover();
        (document.fullscreenElement || document.documentElement).append(host);
        host.showPopover();
      }, { signal: lifecycle.signal });
      const launcher = shadow.querySelector<HTMLButtonElement>(".launcher")!;
      const dock = shadow.querySelector<HTMLDivElement>(".dock")!;
      launcher.hidden = false;
      const backupPanel = shadow.querySelector<HTMLButtonElement>(".backup-panel")!;
      backupPanel.onclick = async () => {
        try {
          const response = await browser.runtime.sendMessage({ type: "tapnow:open-panel" });
          if (response?.ok) {
            backupPanel.textContent = "网页备份";
            return;
          }
        } catch { /* The extension may have just been updated. */ }
        backupPanel.textContent = "请从扩展图标打开";
      };
      const grip = shadow.querySelector<HTMLButtonElement>(".grip")!;
      const resetPosition = shadow.querySelector<HTMLButtonElement>(".reset-position")!;
      grip.append(createElement(GripVertical));
      resetPosition.append(createElement(RotateCcw));
      const panel = shadow.querySelector<HTMLElement>(".panel")!;
      const materialPreview = shadow.querySelector<HTMLDialogElement>(".material-preview")!;
      const materialImage = materialPreview.querySelector("img")!;
      materialPreview.addEventListener("close", () => materialImage.removeAttribute("src"));
      let body = shadow.querySelector<HTMLElement>(".body")!;
      const previewBody = body;
      body.setAttribute("role", "tabpanel");
      const tabs = shadow.querySelector<HTMLElement>(".review-tabs")!;
      const strip = shadow.querySelector<HTMLElement>(".review-strip")!;
      const tabNote = shadow.querySelector<HTMLElement>(".review-tab-note")!;
      const locateStatus = shadow.querySelector<HTMLElement>(".locate-status")!;
      let locateRequest: AbortController | undefined;
      let locateStatusTimer: ReturnType<typeof setTimeout> | undefined;
      let taskNumber = 0;
      let previewCanvasUrl = "";
      let accessToken = workrally ? null : localStorage.getItem("access_token");
      function checkCanvasSession() {
        if (workrally) return true;
        const token = localStorage.getItem("access_token");
        if (accessToken === token) return true;
        accessToken = token;
        clearReviews();
        return false;
      }
      function updateTabStrip() {
        strip.hidden = !state.tasks.size;
        tabNote.hidden = ![...state.tasks.values()].some(task => task.status === "running");
      }
      function showTask(id: number) {
        const next = state.tasks.get(id);
        if (!next) return;
        previewBody.hidden = true;
        body = next.container;
        state.activeTaskId = id;
        for (const task of state.tasks.values()) {
          task.container.hidden = task !== next;
          task.tab.setAttribute("aria-selected", String(task.id === id));
          task.tab.tabIndex = task.id === id ? 0 : -1;
        }
        detectButton.disabled = next.status === "running";
      }
      function showPreview() {
        state.activeTaskId = null;
        previewBody.hidden = false;
        body = previewBody;
        let first = true;
        for (const task of state.tasks.values()) {
          task.container.hidden = true;
          task.tab.setAttribute("aria-selected", "false");
          task.tab.tabIndex = first ? 0 : -1;
          first = false;
        }
        detectButton.disabled = !state.lastDraft || !matchesSelection(state.lastDraft);
      }
      function removeTask(task: ReviewTask) {
        const ordered = [...state.tasks.values()];
        const index = ordered.indexOf(task);
        const neighbor = ordered[index + 1] || ordered[index - 1];
        if (task.timer) clearInterval(task.timer);
        state.tasks.delete(task.id);
        task.row.remove();
        task.container.remove();
        updateTabStrip();
        if (state.activeTaskId === task.id) {
          if (neighbor) showTask(neighbor.id);
          else showPreview();
        } else if (state.activeTaskId === null) showPreview();
        (state.tasks.get(state.activeTaskId ?? -1)?.tab || neighbor?.tab || close).focus();
      }
      function addTask(draft: ReviewDraft) {
        const id = ++state.reviewSequence;
        const tab = document.createElement("button");
        tab.type = "button";
        tab.className = "review-tab";
        tab.id = `review-tab-${id}`;
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-controls", `review-task-${id}`);
        const number = ++taskNumber;
        const title = `审阅任务 ${number} · ${draft.nodeInfo?.title || draft.nodeType || draft.nodeId || "节点"}`;
        const label = document.createElement("span");
        label.className = "review-tab-label";
        label.textContent = title;
        const stage = document.createElement("span");
        stage.className = "review-tab-stage";
        tab.append(label, stage);
        const row = document.createElement("div");
        row.className = "review-tab-row";
        const locate = document.createElement("button");
        locate.type = "button";
        locate.className = "review-tab-action";
        locate.title = `定位${title}的原节点`;
        locate.setAttribute("aria-label", locate.title);
        locate.append(createElement(LocateFixed));
        const dismiss = document.createElement("button");
        dismiss.type = "button";
        dismiss.className = "review-tab-action";
        dismiss.append(createElement(X));
        const container = document.createElement("div");
        container.id = `review-task-${id}`;
        container.className = "body review-task";
        container.setAttribute("role", "tabpanel");
        container.setAttribute("aria-labelledby", tab.id);
        row.append(tab, locate, dismiss);
        tabs.append(row);
        body.after(container);
        const task: ReviewTask = { id, draft, saved: null, status: "running", title, container, tab,
          row, stage, close: dismiss, canvasUrl: previewCanvasUrl };
        tab.onclick = () => {
          if (!checkCanvasSession()) return;
          showTask(id);
          row.scrollIntoView({ block: "nearest", inline: "nearest" });
        };
        locate.disabled = !task.canvasUrl || !draft.nodeId;
        locate.onclick = event => {
          if (event.isTrusted && draft.nodeId) void locateNode(task.canvasUrl, draft.nodeId);
        };
        dismiss.onclick = () => removeTask(task);
        tab.onkeydown = event => {
          if (!checkCanvasSession()) return;
          if (event.key === "Delete") {
            event.preventDefault();
            removeTask(task);
          } else if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            const tasks = [...state.tasks.values()];
            const offset = event.key === "ArrowLeft" ? -1 : 1;
            const next = event.key === "Home" ? tasks[0] : event.key === "End" ? tasks.at(-1)!
              : tasks[(tasks.indexOf(task) + offset + tasks.length) % tasks.length];
            showTask(next.id);
            next.tab.focus();
            next.row.scrollIntoView({ block: "nearest", inline: "nearest" });
          }
        };
        state.tasks.set(id, task);
        showTask(id);
        updateTask(id);
        row.scrollIntoView({ block: "nearest", inline: "nearest" });
        return id;
      }
      function updateTask(id: number, status?: "done" | "error", suffix = "") {
        const task = state.tasks.get(id);
        if (!task) return;
        if (status) task.status = status;
        const stage = status === "done" ? "已完成" : status === "error" ? "未完成" : suffix || "检查中";
        task.stage.textContent = stage;
        task.row.dataset.status = task.status;
        task.tab.title = `${task.title} · ${stage}`;
        task.tab.setAttribute("aria-label", task.tab.title);
        task.close.setAttribute("aria-label", `关闭${task.title}`);
        task.close.title = task.status === "running" ? "关闭标签并停止等待。已发出的检测仍可能完成并计费。" : `关闭${task.title}`;
        if (state.activeTaskId === id) detectButton.disabled = task.status === "running";
        updateTabStrip();
      }
      function renderTask(id: number, renderNow: () => void) {
        const task = state.tasks.get(id);
        if (!task) return;
        const active = body;
        body = task.container;
        try { renderNow(); } finally { body = active; }
      }
      const close = shadow.querySelector<HTMLButtonElement>(".close")!;
      const closeAction = shadow.querySelector<HTMLButtonElement>(".close-action")!;
      const detectButton = shadow.querySelector<HTMLButtonElement>(".detect")!;
      let previousReview: { identity: string; result: NonNullable<LlmResponse["result"]> } | null = null;
      close.append(createElement(X));
      detectButton.prepend(createElement(ScanLine));
      launcher.prepend(createElement(Sparkles));

      function reportLocation(message: string) {
        clearTimeout(locateStatusTimer);
        locateStatus.textContent = message;
        locateStatusTimer = setTimeout(() => { locateStatus.textContent = ""; }, 5_000);
      }
      async function locateNode(canvasUrl: string, nodeId: string) {
        if (!checkCanvasSession()) return;
        locateRequest?.abort();
        const request = new AbortController();
        locateRequest = request;
        const target = new URL(canvasUrl);
        if (workrally) {
          if (target.origin !== location.origin || target.pathname !== location.pathname) {
            reportLocation("请先打开原 WorkRally 画布，再定位节点。");
            return;
          }
          const node = findNodeById(currentCanvasRoot(), nodeId);
          if (!node) { reportLocation("未能定位原节点，请确认节点仍在画布上。"); return; }
          const viewport = node.closest(".react-flow")?.querySelector<HTMLElement>(".react-flow__viewport");
          if (viewport) {
            const canvas = viewport.closest<HTMLElement>(".react-flow");
            const canvasRect = canvas?.getBoundingClientRect();
            const nodeRect = node.getBoundingClientRect();
            const transform = getComputedStyle(viewport).transform;
            const currentTransform = transform === "none" ? new DOMMatrixReadOnly() : new DOMMatrixReadOnly(transform);
            const scale = currentTransform.a || 1;
            const targetX = (canvasRect?.left ?? 0) + (canvasRect?.width ?? innerWidth) / 2;
            const targetY = (canvasRect?.top ?? 0) + (canvasRect?.height ?? innerHeight) / 2;
            const deltaX = targetX - (nodeRect.left + nodeRect.width / 2);
            const deltaY = targetY - (nodeRect.top + nodeRect.height / 2);
            viewport.style.transform = `translate(${currentTransform.e + deltaX / scale}px, ${currentTransform.f + deltaY / scale}px) scale(${scale})`;
          } else {
            node.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
          }
          node.animate([{ outline: "3px solid #ff9c42", outlineOffset: "4px" }, { outline: "3px solid transparent", outlineOffset: "4px" }],
            { duration: 2_200, easing: "ease-out" });
          const rect = node.getBoundingClientRect();
          reportLocation(node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
            ? "已定位原节点。" : "节点不在当前视野，请调整画布视口。");
          return;
        }
        const canvasId = companionRoute(canvasUrl).canvasId;
        if (!canvasId || target.origin !== location.origin || !nodeId || nodeId.length >= 200) return;
        if (companionRoute(location.href).canvasId !== canvasId) {
          target.searchParams.set(FOCUS_NODE_PARAM, nodeId);
          window.open(target.href, "_blank", "noopener,noreferrer");
          return;
        }
        reportLocation("正在定位原节点…");
        try {
          const back = [...document.querySelectorAll<HTMLButtonElement>('button[data-media-editor-leading-action="back"]')]
            .filter(button => visible(button) && !button.disabled && !button.closest("[inert]"));
          if (back.length === 1) back[0].click();
          const canvasView = currentCanvasRoot().querySelector(".react-flow")?.getBoundingClientRect();
          const center = canvasView ? canvasView.left + canvasView.width / 2 : innerWidth / 2;
          if (!panel.classList.contains("hidden") && panel.getBoundingClientRect().left < center + 48) closePanel();
          useCanvasFocus(new URL(location.href), nodeId);
          const found = await confirmCanvasFocus(canvasId, nodeId, request.signal,
            () => panel.classList.contains("hidden") ? innerWidth : panel.getBoundingClientRect().left);
          if (!request.signal.aborted) reportLocation(found ? "已定位原节点。" : "未能定位原节点，请确认节点仍在画布上。");
        } catch {
          if (!request.signal.aborted) reportLocation("无法打开原画布，请检查 TapNow 登录与画布权限。");
        }
      }

      function textOf(element: Element | null | undefined): string {
        const candidate = element as (Element & { value?: string }) | null | undefined;
        return (candidate?.value || candidate?.textContent || "")
          .replace(/\s+/g, " ")
          .trim();
      }

      function nodeFor(target: Element | null): Element | null {
        if (!target || host.contains(target)) return null;
        return canvasNodeFor(target, currentCanvasRoot());
      }

      function currentCanvasRoot(): Element | Document {
        return canvasRoot(document, dockRoute(location.href).canvasId);
      }

      function currentSelection() {
        const root = currentCanvasRoot();
        const selected = root.querySelectorAll(`${CANVAS_NODE_SELECTOR}.selected`);
        if (selected.length === 1) return getNodeId(selected[0]);
        if (selected.length || root.querySelector(CANVAS_NODE_SELECTOR)) return null;
        return state.activeNode && root.contains(state.activeNode) ? getNodeId(state.activeNode) : null;
      }

      function matchesSelection(draft: ReviewDraft) {
        return Boolean(draft.nodeId && draft.nodeId === currentSelection() &&
          draft.canvasId === dockRoute(location.href).canvasId);
      }

      const selectionObserver = new MutationObserver(() => {
        if (state.lastDraft && !matchesSelection(state.lastDraft)) closePanel();
      });
      function clearReviews() {
        locateRequest?.abort();
        reportLocation("");
        for (const task of state.tasks.values()) {
          clearInterval(task.timer);
          task.row.remove();
          task.container.remove();
        }
        state.tasks.clear();
        previousReview = null;
        closePanel();
        showPreview();
        previewBody.replaceChildren();
        updateTabStrip();
      }

      function rememberActive(target: Element | null) {
        if (!target || host.contains(target)) return;
        updateRoute();
        const root = currentCanvasRoot();
        if (!root.contains(target)) return;
        const node = nodeFor(target);
        const field = target.closest("textarea, input:not([type=hidden]), [contenteditable=true]") as ActiveField | null;
        // V2's floating prompt editor is portaled outside the node wrapper.
        // Keep the node identity while editing it or interacting with canvas chrome.
        if (!node) {
          if (field?.closest(PROMPT_SELECTOR) && currentSelection()) {
            state.activeField = field;
            state.activeNodeId = currentSelection();
            state.activeNode = findNodeById(root, state.activeNodeId);
          }
          return;
        }
        state.activeField = target.closest(
          "textarea, input:not([type=hidden]), [contenteditable=true]"
        ) as ActiveField | null;
        state.activeNode = node;
        state.activeNodeId = getNodeId(state.activeNode);
        console.info("[TapNow Companion] focus", {
          nodeId: state.activeNodeId,
          nodeType: inferNodeTypeFromId(state.activeNodeId),
          fieldTag: state.activeField?.tagName || null
        });
      }

      function nodeTextOf(element: Element | null): string {
        if (!element) return "";
        const output = element.querySelector(
          "[data-testid='canvas-node-text-content']"
        );
        const clone = (
          output ? output.cloneNode(true) : element.cloneNode(true)
        ) as Element;
        clone
          .querySelectorAll(
            "button, [role=button], script, style, " +
              "[data-testid='canvas-node-generation-input-bar'], " +
              "[data-testid='canvas-node-title'], input, textarea, " +
              "[contenteditable=true]"
          )
          .forEach((control) => control.remove());
        return inferPromptFromNodeText(textOf(clone));
      }

      function getNodeId(element: Element | null): string | null {
        return canvasNodeId(element);
      }

      function nodeTypeOf(element: Element | null): string | null {
        if (!element) return null;
        const nodeId = getNodeId(element);
        return (
          element.getAttribute("data-node-type") ||
          element.getAttribute("data-type") ||
          inferNodeTypeFromId(nodeId)
        )
          ?.toLowerCase() || null;
      }

      function domNodeInfo(element: Element): ReviewNodeInfo | null {
        const id = getNodeId(element);
        if (!id) return null;
        const nodeType = nodeTypeOf(element);
        const media = [...element.querySelectorAll("img")]
          .filter(
            (image) =>
              visible(image) &&
              image.naturalWidth >= 64 &&
              image.naturalHeight >= 64 &&
              !image.closest(
                "[data-testid='canvas-node-generation-input-bar']"
              )
          )
          .map((image) => ({
            url: sourceImageUrl(image.currentSrc || image.src),
            alt: image.alt,
            width: image.naturalWidth,
            height: image.naturalHeight
          }))
          .filter((item) => /^https?:\/\//i.test(item.url));
        return {
          id,
          canvasId: null,
          nodeType,
          dataType: null,
          title: null,
          shortId: null,
          data: {},
          prompt: "",
          text: nodeType === "text" ? nodeTextOf(element) : "",
          params: null,
          media,
          taskStatus: null,
          position: { x: null, y: null },
          measured: { width: null, height: null },
          dimensions: { width: null, height: null },
          parentId: null,
          extent: null,
          sourcePosition: null,
          targetPosition: null,
          sessionId: null,
          createdBy: null,
          createdByRole: null,
          createdAt: null,
          updatedAt: null
        };
      }

      function findNodeById(root: ParentNode, nodeId: string | null): Element | null {
        if (!nodeId) return null;
        return [...root.querySelectorAll(CANVAS_NODE_SELECTOR)].find(
          (node) => node.getAttribute("data-id") === nodeId
        ) || null;
      }

      function domConnectionsFor(
        root: ParentNode,
        nodeId: string | null,
        direction: "incoming" | "outgoing"
      ): ReviewConnectionInfo[] {
        if (!nodeId) return [];
        const result: ReviewConnectionInfo[] = [];
        for (const edge of root.querySelectorAll("[aria-label^='Edge from ']")) {
          const label = edge.getAttribute("aria-label") || "";
          const match = label.match(/^Edge from (.+) to (.+)$/);
          if (!match) continue;
          const source = match[1];
          const target = match[2];
          if (
            (direction === "incoming" && target !== nodeId) ||
            (direction === "outgoing" && source !== nodeId)
          ) {
            continue;
          }
          const id =
            edge.getAttribute("data-id") ||
            `dom-edge-${source}-${target}`;
          result.push({
            id,
            source,
            target,
            sourceHandle: null,
            targetHandle: null,
            label: ""
          });
        }
        return result;
      }

      function normalizedImageUrl(value: string): string {
        try {
          const parsed = new URL(sourceImageUrl(value));
          parsed.searchParams.delete("tap_mx");
          return parsed.toString();
        } catch {
          return value;
        }
      }

      function sourceImageUrl(value: string): string {
        try {
          if (workrally && value.startsWith("/")) return new URL(value, location.origin).toString();
          const parsed = new URL(value);
          parsed.searchParams.delete("variant_name");
          return parsed.toString();
        } catch {
          return value;
        }
      }

      function captureSourceUrl(value: string): string {
        const source = sourceImageUrl(value);
        try {
          const parsed = new URL(source);
          if (parsed.hostname === "files.tapnow.top") {
            parsed.hostname = "files.tapnow.media";
          }
          return parsed.toString();
        } catch {
          return source;
        }
      }

      function promptValue(value: unknown): string {
        const prompt = String(value ?? "").trim();
        return prompt === "/" || prompt === "-" ? "" : prompt;
      }

      function opaquePromptReason(value: string): string | null {
        if (/^[a-f0-9]{32}$/i.test(value)) {
          return "仅包含 32 位内部哈希，未作为用户提示词使用。";
        }
        if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) {
          return "仅包含内部 UUID，未作为用户提示词使用。";
        }
        return null;
      }

      function imageIdentity(value: string): string {
        try {
          const parsed = new URL(sourceImageUrl(value));
          parsed.searchParams.delete("tap_mx");
          if (/^files\.tapnow\.(?:media|top)$/i.test(parsed.hostname)) {
            return parsed.pathname;
          }
          return parsed.toString();
        } catch {
          return value;
        }
      }

      async function fetchCanvasSnapshot(
        canvasId: string
      ): Promise<{
        snapshot: TapNowCanvasSnapshot;
        endpoint: string;
        relationsEndpoint: string;
        relationsError: string;
      }> {
        const endpoint = new URL(
          `/api/canvas/v1/canvases/${encodeURIComponent(
            canvasId
          )}?with_nodes=true&with_connections=true`,
          location.origin
        ).toString();
        const relationsEndpoint = new URL(
          `/api/canvas/v1/canvases/${encodeURIComponent(
            canvasId
          )}/nodes?limit=1000&include_relations=true`,
          location.origin
        ).toString();
        const accessToken = localStorage.getItem("access_token") || "";
        return readTapNowSnapshot(endpoint, relationsEndpoint, accessToken, fetch);
      }

      function focusedReferenceUrls(element: Element | null): string[] {
        if (!element) return [];
        return [...element.querySelectorAll<HTMLImageElement>(
          "[data-testid='canvas-node-generation-input-bar'] img"
        )]
          .filter(visible)
          .map((image) =>
            ({
              image,
              url: sourceImageUrl(
                image.currentSrc || image.getAttribute("src") || ""
              )
            })
          )
          .filter(
            ({ image, url }) =>
              image.naturalWidth >= 64 &&
              image.naturalHeight >= 64 &&
              /^https?:\/\//i.test(url)
          )
          .map(({ url }) => url)
          .filter(Boolean);
      }

      function visible(element: Element): boolean {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden"
        );
      }

      async function captureImage(url: string): Promise<CapturedImage> {
        const source = captureSourceUrl(url);
        try {
          const response = await fetch(source, { credentials: "include", cache: "no-store", signal: AbortSignal.timeout(20_000) });
          if (response.ok) return await prepareOriginal(await response.blob(), source);
        } catch { /* The extension can fetch originals when the page cannot use CORS. */ }
        try {
          return await browser.runtime.sendMessage({ type: "tapnow:capture-image", url: source }) as CapturedImage;
        } catch { return { error: "无法读取图片。" }; }
      }

      async function getDraft(target?: ReviewTarget): Promise<{ draft: ReviewDraft; saved: SavedReviewInputs | null; live: boolean }> {
        const activeCanvas = dockRoute(location.href).canvasId;
        const canvasId = target ? target.canvasId : activeCanvas;
        const live = !target || (canvasId === activeCanvas && currentSelection() === target.nodeId);
        const root = live ? currentCanvasRoot() : document.createElement("div");
        if (!target && !currentSelection() && root.querySelector(CANVAS_NODE_SELECTOR)) return { draft: { canvasId }, saved: null, live };
        const selectedNode = live ? selectedCanvasNode(root, state.activeNodeId) : null;
        const editor = selectedNode?.querySelector<ActiveField>(`${PROMPT_SELECTOR.split(", ").map(selector => `${selector} textarea, ${selector} [contenteditable=true]`).join(", ")}`) ||
          (root.querySelectorAll(`${CANVAS_NODE_SELECTOR}.selected`).length === 1
            ? root.querySelector<ActiveField>("[data-node-generation-workbench]:not([inert]) textarea, [data-node-generation-workbench]:not([inert]) [contenteditable=true]")
            : null);
        const field = editor || (
          state.activeField &&
          root.contains(state.activeField) &&
          (selectedNode ? selectedNode.contains(state.activeField) ||
            (state.activeNodeId === getNodeId(selectedNode) && !nodeFor(state.activeField) &&
              state.activeField.closest(PROMPT_SELECTOR) && !state.activeField.closest("[inert]")) :
            nodeFor(state.activeField) === state.activeNode)
            ? state.activeField
            : null);
        // TapNow's selected node is the authoritative focus. The pointer event
        // can be swallowed by a scaled image child, leaving our remembered
        // node one interaction behind.
        const rememberedNode =
          selectedNode ||
          (live && state.activeNode && root.contains(state.activeNode)
            ? state.activeNode
            : findNodeById(root, target?.nodeId || state.activeNodeId));
        const nodeElement = live ? rememberedNode || (field ? nodeFor(field) : null) : null;
        const nodeId = target?.nodeId || getNodeId(nodeElement) || state.activeNodeId;
        const domNodeType = nodeTypeOf(nodeElement);
        const currentNodeText = nodeTextOf(nodeElement);
        const fieldIsPrompt = Boolean(
          field?.closest(PROMPT_SELECTOR)
        );
        const fieldPrompt = fieldIsPrompt && field
          ? promptValue("value" in field ? field.value : field.textContent)
          : "";
        // Snapshot every DOM value before the first await. A canvas switch can
        // replace the shared editor, node wrappers and edges during the fetch.
        const runningPrompt = nodeElement?.querySelector<HTMLElement>(".cv2-node-running__prompt");
        const runningPromptValue = !fieldIsPrompt && runningPrompt && visible(runningPrompt) ? promptValue(runningPrompt.innerText) : "";
        const domReferenceUrls = focusedReferenceUrls(nodeElement);
        const domFocusInfo = nodeElement ? domNodeInfo(nodeElement) : null;
        const domIncoming = domConnectionsFor(root, nodeId, "incoming");
        const domOutgoing = domConnectionsFor(root, nodeId, "outgoing");
        const domInfos = (ids: string[]) => [...new Set(ids)].flatMap(id => {
          const node = findNodeById(root, id);
          const info = node && domNodeInfo(node);
          return info ? [info] : [];
        });
        const domIncomingInfos = domInfos(domIncoming.map(edge => edge.source));
        const domOutgoingInfos = domInfos(domOutgoing.map(edge => edge.target));
        let apiSnapshot: TapNowCanvasSnapshot | null = null;
        let apiEndpoint = "";
        let apiSnapshotError = "";
        let apiRelationsEndpoint = "";
        let apiRelationsError = "";
        if (!workrally && canvasId && nodeId) {
          try {
            const result = await fetchCanvasSnapshot(canvasId);
            apiSnapshot = result.snapshot;
            apiEndpoint = result.endpoint;
            apiRelationsEndpoint = result.relationsEndpoint;
            apiRelationsError = result.relationsError;
          } catch (error) {
            apiSnapshotError =
              error instanceof Error ? error.message : String(error);
            console.info("[TapNow Companion] canvas API unavailable", {
              error: apiSnapshotError
            });
          }
        }

        const apiNodeMap = new Map(
          (apiSnapshot?.nodes || [])
            .map((node) => [String(node.id || ""), node] as const)
            .filter(([id, node]) => Boolean(id) && (!node.canvas_id || node.canvas_id === canvasId))
        );
        const apiFocusRecord = nodeId
          ? apiNodeMap.get(nodeId) || null
          : null;
        const apiFocusInfo = apiFocusRecord
          ? toReviewNodeInfo(apiFocusRecord, sourceImageUrl)
          : null;
        const nodeType =
          apiFocusInfo?.nodeType ||
          domNodeType ||
          inferNodeTypeFromId(nodeId);
        const apiIncomingConnectionsUnordered = (apiSnapshot?.connections || [])
          .filter((connection) => String(connection.target || "") === nodeId)
          .map(toReviewConnectionInfo)
          .filter((connection): connection is ReviewConnectionInfo =>
            Boolean(connection)
          );
        const relationIncomingIds =
          (nodeId && apiSnapshot?.relations?.[nodeId]?.incoming) || [];
        const incomingRelationRank = new Map(
          relationIncomingIds.map((sourceId, index) => [sourceId, index] as const)
        );
        // The canvas endpoint keeps connection order stable. The relations
        // endpoint does not: its peer arrays can arrive in a different order
        // between identical requests, so it must not define Image N mapping.
        const apiIncomingConnections = apiIncomingConnectionsUnordered;
        const apiIncomingRecords = apiIncomingConnections
          .map((connection) => apiNodeMap.get(connection.source))
          .filter((node): node is TapNowApiNode => Boolean(node));
        const apiIncomingInfos = apiIncomingRecords
          .map((node) => toReviewNodeInfo(node, sourceImageUrl))
          .filter((node): node is ReviewNodeInfo => Boolean(node));
        const saved = apiSnapshot ? {
          prompt: promptValue(apiFocusInfo?.prompt),
          materials: JSON.stringify([
            apiFocusInfo && [apiFocusInfo.nodeType, apiFocusInfo.nodeType === "text" ? apiFocusInfo.text : "",
              apiFocusInfo.data.src, apiFocusInfo.media.map(media => media.url)],
            apiIncomingConnections.map(({ source, targetHandle }) => [source, targetHandle]),
            apiIncomingInfos.map(info => [info.id, info.nodeType, info.nodeType === "text" ? info.text : "", info.media.map(media => media.url)])
          ])
        } : null;
        const apiOutgoingConnectionsUnordered = (apiSnapshot?.connections || [])
          .filter((connection) => String(connection.source || "") === nodeId)
          .map(toReviewConnectionInfo)
          .filter((connection): connection is ReviewConnectionInfo =>
            Boolean(connection)
          );
        const apiOutgoingConnections = apiOutgoingConnectionsUnordered;
        const apiOutgoingRecords = apiOutgoingConnections
          .map((connection) => apiNodeMap.get(connection.target))
          .filter((node): node is TapNowApiNode => Boolean(node));
        const apiOutgoingInfos = apiOutgoingRecords
          .map((node) => toReviewNodeInfo(node, sourceImageUrl))
          .filter((node): node is ReviewNodeInfo => Boolean(node));
        const incomingCandidateInfos = [
          ...new Map(
            [
              ...domIncomingInfos,
              ...apiIncomingInfos
            ].map((info) => [info.id, info] as const)
          ).values()
        ];
        const outgoingCandidateInfos = [
          ...new Map(
            [
              ...domOutgoingInfos,
              ...apiOutgoingInfos
            ].map((info) => [info.id, info] as const)
          ).values()
        ];
        const domReferenceOrder = domReferenceUrls.map(imageIdentity);
        const domReferenceRank = new Map(
          domReferenceOrder.map((key, index) => [key, index] as const)
        );
        const incomingInfos = [...incomingCandidateInfos].sort((left, right) => {
          const leftRank = Math.min(
            ...left.media.map((media) => domReferenceRank.get(
              imageIdentity(media.url)
            ) ?? Number.MAX_SAFE_INTEGER)
          );
          const rightRank = Math.min(
            ...right.media.map((media) => domReferenceRank.get(
              imageIdentity(media.url)
            ) ?? Number.MAX_SAFE_INTEGER)
          );
          const leftConnectionRank = apiIncomingConnections.findIndex(
            (connection) => connection.source === left.id
          );
          const rightConnectionRank = apiIncomingConnections.findIndex(
            (connection) => connection.source === right.id
          );
          const leftFallbackRank =
            leftConnectionRank >= 0
              ? leftConnectionRank
              : incomingRelationRank.get(left.id) ?? Number.MAX_SAFE_INTEGER;
          const rightFallbackRank =
            rightConnectionRank >= 0
              ? rightConnectionRank
              : incomingRelationRank.get(right.id) ?? Number.MAX_SAFE_INTEGER;
          return leftRank - rightRank || leftFallbackRank - rightFallbackRank;
        });
        const incomingNodeRank = new Map(
          incomingInfos.map((info, index) => [info.id, index] as const)
        );
        const incomingConnectionCandidates = [
          ...new Map(
            [
              ...apiIncomingConnections,
              ...domIncoming
            ].map((connection) => [connection.id, connection] as const)
          ).values()
        ];
        const incomingConnections = incomingConnectionCandidates.sort(
          (left, right) =>
            (incomingNodeRank.get(left.source) ?? Number.MAX_SAFE_INTEGER) -
            (incomingNodeRank.get(right.source) ?? Number.MAX_SAFE_INTEGER)
        );
        const outgoingNodes = [...outgoingCandidateInfos];
        const outgoingNodeRank = new Map(
          outgoingNodes.map((info, index) => [info.id, index] as const)
        );
        const outgoingConnectionCandidates = [
          ...new Map(
            [
              ...apiOutgoingConnections,
              ...domOutgoing
            ].map((connection) => [connection.id, connection] as const)
          ).values()
        ];
        const outgoingConnections = outgoingConnectionCandidates.sort(
          (left, right) =>
            (outgoingNodeRank.get(left.target) ?? Number.MAX_SAFE_INTEGER) -
            (outgoingNodeRank.get(right.target) ?? Number.MAX_SAFE_INTEGER)
        );
        const textMaterials: string[] = [];
        const textMaterialSources: NonNullable<
          ReviewDraft["textMaterialSources"]
        > = [];
        const addText = (
          value: string,
          source: { nodeId?: string | null; nodeType?: string | null; role?: string }
        ) => {
          const text = value.slice(0, MAX_REVIEW_TEXT_MATERIAL_ITEM_CHARS);
          if (!text || textMaterials.includes(text)) return;
          if (textMaterials.length >= MAX_REVIEW_TEXT_MATERIALS) return;
          textMaterials.push(text);
          textMaterialSources.push(source);
        };

        const apiPrompt = promptValue(apiFocusInfo?.prompt);
        const apiOutputText = apiFocusInfo?.text || "";
        const domCurrentPrompt =
          nodeType === "text" ? promptValue(currentNodeText) : "";
        const promptCandidates = [
          { source: "focused-node-input", value: fieldPrompt },
          { source: "running-node-prompt", value: runningPromptValue },
          { source: "tapnow-api.node.data.prompt", value: fieldIsPrompt ? "" : apiPrompt },
          {
            source: "tapnow-api.node.data.text",
            value: nodeType === "text" ? apiOutputText : ""
          },
          {
            source: "focused-node-dom",
            value: apiFocusInfo ? "" : domCurrentPrompt
          }
        ]
          .map((candidate) => ({
            ...candidate,
            selected: false,
            ignoredReason: candidate.value
              ? opaquePromptReason(candidate.value)
              : "该来源没有可用值。"
          }));
        const selectedPromptCandidate =
          promptCandidates.find(
            (candidate) => Boolean(candidate.value) && !candidate.ignoredReason
          ) || null;
        if (selectedPromptCandidate) selectedPromptCandidate.selected = true;
        const currentPrompt = selectedPromptCandidate?.value || "";
        for (const connectedInfo of incomingInfos) {
          if (connectedInfo.nodeType !== "text") continue;
          const connectedText = connectedInfo.text;
          if (!connectedText) continue;
          addText(connectedText, {
            nodeId: connectedInfo.id,
            nodeType: connectedInfo.nodeType,
            role: "upstream-node-output"
          });
        }

        const referenceSources: Array<{
          info: ReviewNodeInfo | null;
          url: string;
          alt?: string;
          width?: number | null;
          height?: number | null;
        }> = [];
        const addReferenceSource = (candidate: {
          info: ReviewNodeInfo | null;
          url: string;
          alt?: string;
          width?: number | null;
          height?: number | null;
        }) => {
          const url = sourceImageUrl(candidate.url).slice(0, 2_000);
          if (!/^https?:\/\//i.test(url)) return;
          const key = imageIdentity(url);
          if (referenceSources.some((source) => imageIdentity(source.url) === key)) {
            return;
          }
          referenceSources.push({ ...candidate, url });
        };
        if (domReferenceUrls.length) {
          for (const domUrl of domReferenceUrls) {
            const referenceKey = imageIdentity(domUrl);
            const matchingInfo =
              incomingInfos.find((info) =>
                info.media.some(
                  (media) => imageIdentity(media.url) === referenceKey
                )
              ) || null;
            const matchingMedia = matchingInfo?.media.find(
              (media) => imageIdentity(media.url) === referenceKey
            );
            addReferenceSource({
              info: matchingInfo,
              url: domUrl,
              alt: "referenceImage",
              width: matchingMedia?.width,
              height: matchingMedia?.height
            });
          }
        } else {
          for (const info of incomingInfos) {
            if (!info.media.length) continue;
            const media = info.media[0];
            addReferenceSource({
              info,
              url: media.url,
              alt: "referenceImage",
              width: media.width,
              height: media.height
            });
          }
        }
        if (!apiSnapshot) {
          for (const info of domIncomingInfos) {
            const image = info.media[0];
            if (!image) continue;
            addReferenceSource({
              info,
              url: image.url,
              alt: "referenceImage",
              width: image.width,
              height: image.height
            });
          }
        }

        const outputSources: Array<{
          url: string;
          alt?: string;
          width?: number | null;
          height?: number | null;
        }> = [];
        const addOutputSource = (candidate: {
          url: string;
          alt?: string;
          width?: number | null;
          height?: number | null;
        }) => {
          const url = sourceImageUrl(candidate.url).slice(0, 2_000);
          if (!/^https?:\/\//i.test(url)) return;
          if (outputSources.some((source) => imageIdentity(source.url) === imageIdentity(url))) {
            return;
          }
          outputSources.push({ ...candidate, url });
        };
        // data.options can contain other takes and posters. Only data.src
        // identifies the selected video, even if sampling that URL fails.
        const activeSource = apiFocusInfo?.data.src;
        if (typeof activeSource === "string" && isVideoMaterial(activeSource, nodeType)) {
          addOutputSource({ url: activeSource });
        } else {
          for (const media of apiFocusInfo?.media || []) addOutputSource(media);
        }
        // Video-node thumbnails and reference strips are not video outputs.
        if (nodeType !== "video") {
          for (const media of domFocusInfo?.media || []) addOutputSource(media);
        }

        const imageMaterials: NonNullable<ReviewDraft["imageMaterials"]> = [];
        const videoMaterials: NonNullable<ReviewDraft["videoMaterials"]> = [];
        let imageOverflow = false;
        let outputOverflow = false;
        const addImageMaterial = (candidate: {
          url: string;
          alt?: string;
          width?: number | null;
          height?: number | null;
          sourceNodeId?: string | null;
          sourceNodeType?: string | null;
          sourceTitle?: string | null;
          role: string;
        }) => {
          const url = sourceImageUrl(candidate.url).slice(0, 2_000);
          if (isVideoMaterial(url, candidate.sourceNodeType)) {
            if (!videoMaterials.some(video => video.url === url) && videoMaterials.length < 8) {
              videoMaterials.push({
                materialId: `video-${videoMaterials.length + 1}`,
                url,
                sourceNodeId: candidate.sourceNodeId,
                role: candidate.role === "focused-node-output" ? "focused-video-output-unbound" : "upstream-video-reference"
              });
            }
            return null;
          }
          if (imageMaterials.length >= MAX_REVIEW_IMAGE_MATERIALS) {
            if (candidate.role === "focused-node-output") outputOverflow = true;
            else imageOverflow = true;
            return null;
          }
          if (!/^https?:\/\//i.test(url)) return null;
          const material: NonNullable<
            ReviewDraft["imageMaterials"]
          >[number] = {
            materialId: `image-${imageMaterials.length + 1}`,
            url,
            alt: (candidate.alt || "").slice(0, 300),
            width: candidate.width || null,
            height: candidate.height || null,
            sourceNodeId: candidate.sourceNodeId || null,
            sourceNodeType: candidate.sourceNodeType || null,
            sourceTitle: candidate.sourceTitle || null,
            role: candidate.role
          };
          imageMaterials.push(material);
          return material;
        };

        // The native sampler reads at most three videos. Reserve the first slot
        // for the active result even when several upstream videos are connected.
        for (const source of outputSources.filter(item => isVideoMaterial(item.url, nodeType))) {
          addImageMaterial({ ...source, sourceNodeId: nodeId, sourceNodeType: nodeType, role: "focused-node-output" });
        }
        const referenceMaterialIds: Array<string | null> = [];
        for (const source of referenceSources) {
          const material = addImageMaterial({
            url: source.url,
            alt: source.alt,
            width: source.width,
            height: source.height,
            sourceNodeId: source.info?.id,
            sourceNodeType: source.info?.nodeType,
            sourceTitle: source.info?.title,
            role: "upstream-reference"
          });
          referenceMaterialIds.push(material?.materialId || null);
        }
        for (const source of outputSources) {
          if (isVideoMaterial(source.url, nodeType)) continue;
          addImageMaterial({
            ...source,
            sourceNodeId: nodeId,
            sourceNodeType: nodeType,
            sourceTitle: apiFocusInfo?.title,
            role: "focused-node-output"
          });
        }
        // A DOM image-reference strip can omit upstream video inputs entirely.
        for (const info of incomingInfos) {
          for (const media of info.media) {
            if (isVideoMaterial(media.url, info.nodeType)) {
              addImageMaterial({
                ...media,
                sourceNodeId: info.id,
                sourceNodeType: info.nodeType,
                sourceTitle: info.title,
                role: "upstream-reference"
              });
            }
          }
        }
        // A connected text result is context, never the selected output's generation goal.
        const output = hasFocusedOutput({ imageMaterials, videoMaterials, outputOverflow });
        const fallback = output ? "" : textMaterials[0];
        const prompt = (currentPrompt || fallback || "").slice(0, MAX_REVIEW_PROMPT_CHARS);
        const promptSource = currentPrompt ? selectedPromptCandidate?.source || null
          : fallback ? "direct-upstream-text-output" : null;
        const referenceBindings = buildReferenceBindings(
          prompt,
          referenceSources.map((source) => source.info),
          referenceMaterialIds
        );
        for (const binding of referenceBindings) {
          const material = imageMaterials.find(
            (candidate) => candidate.materialId === binding.materialId
          );
          if (material) {
            material.reference = binding.reference;
            material.referenceIndex = Number(
              binding.reference.match(/\d+/)?.[0] || 0
            );
          }
        }
        const referenceNumberByNodeId = new Map(
          referenceSources
            .map((source, index) => [source.info?.id, index + 1] as const)
            .filter(([id]) => Boolean(id))
        );
        const upstreamSummaryParts: string[] = [];
        for (const info of incomingInfos) {
          if (info.nodeType === "text" && info.text) {
            upstreamSummaryParts.push(
              `[上游文字 ${info.id}${info.title ? ` / ${info.title}` : ""}]\n${info.text}`
            );
            continue;
          }
          if (info.media.length) {
            if (info.media.some(media => isVideoMaterial(media.url, info.nodeType))) {
              upstreamSummaryParts.push(`[引用视频 ${info.id}${info.title ? ` / ${info.title}` : ""}]`);
              continue;
            }
            const referenceNumber = referenceNumberByNodeId.get(info.id);
            upstreamSummaryParts.push(
              `[引用图片${referenceNumber ? ` Image ${referenceNumber}` : ""} ${info.id}${info.title ? ` / ${info.title}` : ""}]`
            );
          }
        }

        const draft: ReviewDraft = {
          canvasId,
          nodeId,
          nodeType,
          prompt,
          promptSource,
          promptCandidates,
          upstreamSummary: upstreamSummaryParts
            .join("\n\n")
            .slice(0, MAX_REVIEW_UPSTREAM_CHARS),
          textMaterials,
          textMaterialSources,
          imageMaterials,
          imageOverflow,
          outputOverflow,
          videoMaterials,
          nodeInfo: apiFocusInfo,
          incomingNodes: incomingInfos,
          incomingConnections,
          outgoingNodes,
          outgoingConnections,
          referenceBindings,
          snapshot: {
            source: apiSnapshot && apiFocusInfo ? "tapnow-api" : "focused-page-dom",
            endpoint: apiEndpoint || null,
            nodeCount: apiSnapshot?.nodes.length ?? null,
            connectionCount: apiSnapshot?.connections.length ?? null,
            referenceOrderSource: domReferenceOrder.length
              ? "focused-node-dom"
              : apiIncomingConnections.length
                ? "tapnow-api-connections"
                : relationIncomingIds.length
                  ? "tapnow-api-relations-fallback"
                  : apiSnapshot
                    ? "tapnow-api-connections"
                    : "dom-edge-order",
            relationsEndpoint: apiRelationsEndpoint || null,
            relationsError: apiRelationsError || null,
            error: apiSnapshotError || null,
            incomplete: !apiSnapshot || Boolean(apiRelationsError)
          },
          fieldCount: textMaterials.length,
          source: apiSnapshot && apiFocusInfo
            ? "focused-page-node+tapnow-api"
            : "focused-page-node"
        };
        return { draft, saved, live };
      }

      async function prepareDraftImages(draft: ReviewDraft, current: () => boolean): Promise<ReviewDraft> {
        if (!draft.imageMaterials?.length) return draft;
        const imageMaterials = [];
        let { imageOverflow, outputOverflow } = draft;
        let chars = 0;
        for (const image of draft.imageMaterials) {
          if (!current()) return draft;
          const captured = image.dataUrl ? { dataUrl: image.dataUrl, compression: image.compression,
            sourceUrl: image.captureSourceUrl } : await captureImage(image.url);
          const length = captured.dataUrl?.length || 0;
          if (chars + length > MAX_IMAGE_DATA_URL_CHARS) {
            // Keep the original slot so later references retain their Image N binding.
            if (image.role === "focused-node-output") outputOverflow = true;
            else imageOverflow = true;
            imageMaterials.push({ ...image, dataUrl: undefined, captureError: "超出图片预算" });
            continue;
          }
          chars += length;
          imageMaterials.push({
            ...image,
            version: captured.dataUrl ? await digest(captured.dataUrl) : undefined,
            dataUrl: captured.dataUrl,
            captureSourceUrl: captured.sourceUrl,
            captureError: captured.error,
            compression: captured.compression
          });
        }
        return { ...draft, imageMaterials, imageOverflow, outputOverflow };
      }

      function escapeHtml(value: unknown): string {
        return String(value ?? "").replace(/[&<>"']/g, (character) => ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;"
        })[character] as string);
      }

      function formatBytes(value: number): string {
        if (value < 1_000_000) return `${(value / 1_000).toFixed(1)} KB`;
        return `${(value / 1_000_000).toFixed(1)} MB`;
      }

      function reviewImageSource(image: NonNullable<ReviewDraft["imageMaterials"]>[number], canvasId: string | null | undefined) {
        if (image.dataUrl) return image.dataUrl;
        try {
          const url = new URL(image.url);
          if (url.protocol !== "https:" || url.username || url.password || url.port) return "";
          if (url.origin === location.origin && canvasId === dockRoute(location.href).canvasId) return url.href;
          if (["files.tapnow.media", "files.tapnow.top", "zenvideo.gtimg.com", "zenvideo-pro.gtimg.com"].includes(url.hostname)) return url.href;
        } catch { /* An unavailable source still has a node to locate. */ }
        return "";
      }

      function render(
        draft: ReviewDraft,
        local: LocalReview,
        llm: LlmResponse["result"] | null = null,
        llmError = "",
        imagePreparationAttempted = false,
        llmCalled = false,
        requestDiagnostics: LlmRequestDiagnostics | null = null,
        staleResult = false
      ) {
        const renderIssues = (issues: LocalReview["issues"]) => issues.map((issue) => `
              <div class="issue ${issue.severity}">
                <strong>${escapeHtml(issue.title)}</strong>
                <span>${escapeHtml(issue.detail)}</span>
              </div>`).join("");
        const renderSuggestions = (items: string[]) => items.flatMap(splitReviewAdvice).map(item => {
          const parsed = reviewAdvice(item, {
            output: Boolean(advice?.outputSent), prompt: draft.prompt || "",
            references: Boolean(draft.imageMaterials?.some(i => i.role === "upstream-reference" && selectedImageIds.has(i.materialId))),
            resultIds: (draft.imageMaterials || []).filter(i => i.role === "focused-node-output" && i.materialId).map(i => i.materialId!)
          });
          if (!parsed) return `<div class="suggestion">${escapeHtml(item)}</div>`;
          return `<div class="suggestion" data-input="${parsed.input}">${escapeHtml(parsed.finding)}${parsed.next ? `<div class="next-input">「下一步」${escapeHtml(parsed.next)}</div>` : ""}${parsed.paste
            ? `<div class="label">可粘贴提示</div><div class="replacement">${escapeHtml(parsed.paste)}</div>`
            : `<div class="notice">提示与下一步输入不符，未提供可粘贴内容。</div>`}</div>`;
        }).join("");
        if (/账号|登录|Key|配对|连接已改变|重新加载/i.test(llmError)) previousReview = null;
        const previous = !llm && previousReview?.identity === draftIdentity(draft) ? previousReview.result : null;
        const advice = llm || previous;
        const outputMode = llm ? llm.outputSent : !llmError && state.settings.llmIncludeImages && hasFocusedOutput(draft);
        const mode = outputMode ? (draft.prompt ? "对照提示词审阅当前结果" : "直接审阅当前结果") : "";
        const llmHtml = llm
          ? `<div class="llm"><div class="label">${llm.teamReview ? "GYZ 团队经验辅助审阅" : "节点审阅"}${mode ? ` · ${mode}` : ""}</div><div class="context">${escapeHtml(llm.summary)}</div></div>`
          : llmError
            ? `<div class="llm"><div class="label">LLM 审阅</div><div class="issue"><strong>${staleResult ? "审阅结果已失效" : llmCalled ? "调用失败" : "未发起审阅"}</strong><span>${escapeHtml(llmError)}</span></div></div>`
            : "";
        const imageCount = draft.imageMaterials?.length || 0;
        const referenceImageCount =
          draft.imageMaterials?.filter(
            (image) => image.role === "upstream-reference"
          ).length || 0;
        const outputImageCount =
          draft.imageMaterials?.filter(
            (image) => image.role === "focused-node-output"
          ).length || 0;
        const uploadable =
          draft.imageMaterials?.filter(image => image.dataUrl).length || 0;
        const selectedImageIds = new Set(
          selectPreparedImages((draft.imageMaterials || []).filter(image => state.settings.llmIncludeImages &&
            (!llm || llm.astra || image.role !== "focused-node-output"))).map(
            ({ image }) => image.materialId
          )
        );
        const payloadStats = llm?.requestStats || reviewPayloadStats(
          draft,
          state.settings.llmIncludeImages
        );
        const captureErrors = [
          ...new Set(
            (draft.imageMaterials || [])
              .filter((image) => !image.dataUrl && image.captureError)
              .map((image) => image.captureError)
          )
        ];
        const materialSummary = state.settings.llmIncludeImages
          ? imagePreparationAttempted
            ? `文字 ${draft.textMaterials?.length || 0} 项 · 图片 ${imageCount} 项（引用 ${referenceImageCount}，产物 ${outputImageCount}） · 可发送图片 ${payloadStats.sentCount} 项 · ${formatBytes(payloadStats.sentImageBytes)}`
            : `文字 ${draft.textMaterials?.length || 0} 项 · 图片 ${imageCount} 项（引用 ${referenceImageCount}，产物 ${outputImageCount}） · 正在检查图片可发送性`
          : `文字 ${draft.textMaterials?.length || 0} 项 · 图片 ${imageCount} 项（引用 ${referenceImageCount}，产物 ${outputImageCount}） · 图片发送未开启`;
        const missingReferences = (draft.imageMaterials || [])
          .filter(image => image.role === "upstream-reference" && !selectedImageIds.has(image.materialId))
          .map(image => `${image.materialId} ${image.captureError === "超出图片预算" ? "超出预算" : "读取失败"}，未发送。`)
          .join("");
        const imageNotice = state.settings.llmIncludeImages
          ? llm ? `已发送 ${payloadStats.sentCount} 张图片。${missingReferences}${draft.imageOverflow && !missingReferences ? "超过数量上限的参考图未发送。" : ""}${(outputImageCount || draft.outputOverflow) && !llm.astra ? "当前审阅范围仅含参考图，已有结果未发送，无法评价。" : ""}`
            : draft.imageOverflow || draft.outputOverflow ? "图片超出审阅预算，请减少素材后重试。"
            : requestDiagnostics?.phase === "started"
            ? `正在请求 LLM 审阅，已等待 ${Math.floor(
                (requestDiagnostics.durationMs || 0) / 1000
              )} 秒；请求仍在处理中。`
            : imagePreparationAttempted
            ? `${captureErrors.length ? captureErrors.join(" ") + " " : ""}图片仅在本地完成预检；点击“检测”才会按总请求预算发送。${payloadStats.omittedCount ? ` 有 ${payloadStats.omittedCount} 项因预算未发送。` : ""}`
            : "正在本地准备图片；此过程不会调用 LLM。"
          : "图片发送已关闭，本次只审阅文字。";
        const videoNotice = draft.videoMaterials?.length ? `视频 ${draft.videoMaterials.length} 项 · ${state.settings.llmIncludeImages ? "采样画面与音轨" : "画面发送已关闭"}` : "";
        const debugInfo = {
          creativeMemory: draft.creativeMemory || { status: "not_requested", references: [] },
          canvasId: draft.canvasId || null,
          nodeId: draft.nodeId || null,
          nodeType: draft.nodeType || null,
          source: draft.source || null,
          prompt: draft.prompt || "",
          promptSource: draft.promptSource || null,
          promptCandidates: draft.promptCandidates || [],
          upstreamSummary: draft.upstreamSummary || "",
          textMaterials: draft.textMaterials || [],
          textMaterialSources: draft.textMaterialSources || [],
          nodeInfo: draft.nodeInfo || null,
          incomingNodes: draft.incomingNodes || [],
          incomingConnections: draft.incomingConnections || [],
          outgoingNodes: draft.outgoingNodes || [],
          outgoingConnections: draft.outgoingConnections || [],
          referenceBindings: draft.referenceBindings || [],
          snapshot: draft.snapshot || null,
          videos: (draft.videoMaterials || []).map(({ frames, ...video }) => ({ ...video, frameCount: frames?.length || video.preparedFrameCount || 0 })),
          images: (draft.imageMaterials || []).map((image) => ({
            materialId: image.materialId || null,
            url: image.url,
            alt: image.alt || "",
            width: image.width || null,
            height: image.height || null,
            sourceNodeId: image.sourceNodeId || null,
            sourceNodeType: image.sourceNodeType || null,
            sourceTitle: image.sourceTitle || null,
            role: image.role || null,
            reference: image.reference || null,
            referenceIndex: image.referenceIndex || null,
            captureSourceUrl: image.captureSourceUrl || null,
            prepared: Boolean(image.dataUrl),
            selectedForRequest: selectedImageIds.has(image.materialId),
            version: image.version,
            preparedBytes: image.compression?.preparedBytes || 0,
            sentBytes: llm && selectedImageIds.has(image.materialId) ? image.compression?.preparedBytes : 0,
            sentDimensions: llm && selectedImageIds.has(image.materialId)
              ? [image.compression?.preparedWidth, image.compression?.preparedHeight] : null,
            compression: image.compression
              ? {
                  ...image.compression,
                  originalBytes: image.compression.originalBytes ?? null,
                  preparedBytes:
                    image.compression.preparedBytes ??
                    (image.dataUrl
                      ? Math.round((image.dataUrl.length * 3) / 4)
                      : null),
                  savedBytes:
                    image.compression.originalBytes != null &&
                    image.compression.preparedBytes != null
                      ? image.compression.originalBytes -
                        image.compression.preparedBytes
                      : null,
                  ratio:
                    image.compression.originalBytes &&
                    image.compression.preparedBytes
                      ? Number(
                          (
                            image.compression.preparedBytes /
                            image.compression.originalBytes
                          ).toFixed(4)
                        )
                      : null
                }
              : null,
            captureError: image.captureError || null
          })),
          settings: {
            llmEnabled: state.settings.llmEnabled,
            llmIncludeImages: state.settings.llmIncludeImages,
            llmProtocol: state.settings.llmProtocol,
            llmModel: state.settings.llmModel,
            llmPrompt: state.settings.llmPrompt
          },
          request: {
            budget: { requestBytes: MAX_REVIEW_REQUEST_BYTES, imageDataUrlChars: MAX_IMAGE_DATA_URL_CHARS,
              singleImageBytes: MAX_SINGLE_IMAGE_BYTES, contextTextChars: MAX_REVIEW_TEXT_CHARS },
            called: llmCalled,
            endpoint:
              state.settings.llmProtocol === "responses"
                ? `${state.settings.llmBaseUrl}/responses`
                : `${state.settings.llmBaseUrl}/chat/completions`,
            preparedImagesAvailable: uploadable,
            preparedImagesSent: payloadStats.sentCount,
            omittedImages: payloadStats.omittedCount,
            imageBytesSent: payloadStats.sentImageBytes,
            textCharsSource: payloadStats.sourceTextChars,
            textCharsIncluded: payloadStats.includedTextChars,
            textCharsOmitted: payloadStats.omittedTextChars,
            requestBytes: llm?.requestStats?.requestBytes ||
              requestDiagnostics?.requestBytes ||
              null,
            clientRequestId: requestDiagnostics?.clientRequestId || null,
            responseRequestId: requestDiagnostics?.responseRequestId || null,
            ...(requestDiagnostics || {})
          },
          llm: llm
            ? {
              called: llmCalled,
                model: llm.model,
                decision: llm.decision,
                summary: llm.summary,
                issues: llm.issues,
                suggestions: llm.suggestions,
                requestStats: llm.requestStats || null
              }
            : {
                called: llmCalled,
                error: llmError || null,
                diagnostics: requestDiagnostics
              }
        };

        const timings = llm?.timings;
        const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} 秒`;
        body.innerHTML = `
          ${llmHtml}
          ${previous ? `<div class="label">当前稿件 · 上次成功审阅</div><div class="context">${escapeHtml(previous.summary)}</div>` : ""}
          ${advice ? renderIssues(advice.issues) + renderSuggestions(advice.suggestions) : ""}
          ${creativeMemoryMarkup(draft.creativeMemory)}
          ${draft.creativeMemory?.status === "unavailable" ? `<div class="notice">${llm?.teamReview ? "本次未使用 GYZ 团队经验" : "经验召回暂不可用"}，仅依据节点素材审阅。可重新检测。</div>` : ""}
          <div class="notice review-status">${escapeHtml(imageNotice)}</div>
          <div class="feedback-anchor"></div>
          ${timings ? `<div class="meta review-timing">连接与权限 ${seconds(timings.connectionMs + timings.permissionMs)}${llm?.teamReview && draft.prompt ? ` · 团队经验检索 ${seconds(timings.recallMs)}` : ""} · 共 ${seconds(timings.totalMs)}</div>` : ""}
          ${local.issues.length ? `<div class="label">本地规则</div>${renderIssues(local.issues)}${renderSuggestions(local.suggestions)}` : ""}
          <div class="meta">画布：${escapeHtml(draft.canvasId || "未识别")}<br>节点：${escapeHtml(draft.nodeId || "未识别")}<br>来源：${escapeHtml(draft.source || "页面")}</div>
          <div class="label">当前输入</div>
          <div class="prompt">${escapeHtml(draft.prompt || (mode ? "没有当前提示词，直接审阅当前结果。" : "未检测到当前节点文字输入"))}</div>
          <div class="label">节点上下文</div>
          <div class="context">${escapeHtml(draft.upstreamSummary || "未检测到可见上下文")}</div>
          <div class="context-nodes"></div>
          <div class="label">素材</div>
          <div class="materials">${materialSummary}</div>
          <div class="review-materials"></div>
          ${videoNotice ? `<div class="notice">${escapeHtml(videoNotice)}</div>` : ""}
          <details class="debug">
            <summary>开发者信息</summary>
            <pre>${escapeHtml(JSON.stringify(debugInfo, null, 2))}</pre>
          </details>
        `;
        const canvasUrl = [...state.tasks.values()].find(task => task.container === body)?.canvasUrl || previewCanvasUrl;
        if (canvasUrl) {
          const contextNodes = body.querySelector(".context-nodes")!;
          for (const node of draft.incomingNodes || []) {
            if (node.canvasId && node.canvasId !== draft.canvasId) continue;
            const button = document.createElement("button");
            button.type = "button";
            button.className = "review-locate-node";
            button.textContent = `定位 ${node.title || node.id}`;
            button.title = button.textContent;
            button.prepend(createElement(LocateFixed));
            button.onclick = event => { if (event.isTrusted) void locateNode(canvasUrl, node.id); };
            contextNodes.append(button);
          }
        }
        const materials = body.querySelector(".review-materials")!;
        for (const image of draft.imageMaterials || []) {
          const element = document.createElement("div");
          element.className = "review-material";
          const label = image.reference || image.materialId || "图片";
          const source = reviewImageSource(image, draft.canvasId);
          const preview = document.createElement("button");
          preview.type = "button";
          preview.className = "review-image";
          preview.textContent = label;
          preview.setAttribute("aria-label", `预览 ${label}`);
          const unavailable = () => {
            preview.disabled = true;
            preview.textContent = `${label} · 图片不可用`;
          };
          if (source) {
            const thumb = document.createElement("img");
            thumb.alt = "";
            thumb.loading = "lazy";
            thumb.referrerPolicy = "no-referrer";
            thumb.crossOrigin = "anonymous";
            thumb.onerror = unavailable;
            thumb.src = source;
            preview.prepend(thumb);
          } else unavailable();
          preview.onclick = event => {
            if (!event.isTrusted || !checkCanvasSession()) return;
            materialImage.crossOrigin = "anonymous";
            materialImage.referrerPolicy = "no-referrer";
            materialImage.src = source;
            materialImage.alt = label;
            materialPreview.showModal();
          };
          element.append(preview);
          if (canvasUrl && image.sourceNodeId) {
            const locate = document.createElement("button");
            locate.type = "button";
            locate.className = "review-material-locate";
            locate.title = `定位 ${label} 的原节点`;
            locate.setAttribute("aria-label", locate.title);
            locate.append(createElement(LocateFixed));
            const nodeId = image.sourceNodeId;
            locate.onclick = event => { if (event.isTrusted) void locateNode(canvasUrl, nodeId); };
            element.append(locate);
          }
          materials.append(element);
        }
      }

      async function verifyTask(task: ReviewTask) {
        if (!checkCanvasSession()) return false;
        const original = task.draft;
        if (!original.nodeId) return false;
        const current = await getDraft({ canvasId: original.canvasId ?? null, nodeId: original.nodeId });
        if (task.saved && (!current.saved || task.saved.materials !== current.saved.materials ||
          (task.saved.prompt !== current.saved.prompt && current.saved.prompt !== original.prompt))) return false;
        if (current.live) {
          // The editor may have reopened with the same content from a different source.
          const identity = (draft: ReviewDraft) => draftIdentity({ ...draft, promptSource: undefined,
            nodeInfo: draft.nodeInfo ? { ...draft.nodeInfo, updatedAt: null } : null,
            imageMaterials: draft.imageMaterials?.map(image => ({ ...image, version: undefined })) });
          if (identity(current.draft) !== identity(original)) return false;
        }
        // Check the originals by URL even when their nodes are off-screen.
        for (const image of original.imageMaterials || []) {
          if (!image.version) continue;
          const captured = await captureImage(image.url);
          if (!captured.dataUrl || await digest(captured.dataUrl) !== image.version) return false;
        }
        return checkCanvasSession() && (task.editedPrompt === undefined || task.editedPrompt === original.prompt);
      }

      // Revalidate after slow recall/permission checks, just before a trusted POST.
      async function sendBoundMessage(draft: ReviewDraft, task: ReviewTask, message: { clientRequestId: string; type: string; [key: string]: unknown }) {
        const verify = (request: any, _sender: unknown, respond: (value: { ok: boolean }) => void) => {
          if (request?.type !== "tapnow:verify-review" || request.clientRequestId !== message.clientRequestId) return false;
          if (!state.tasks.has(task.id)) {
            respond({ ok: false });
            return false;
          }
          void verifyTask(task).then(ok => respond({ ok: ok && state.tasks.has(task.id) }), () => respond({ ok: false }));
          return true;
        };
        browser.runtime.onMessage.addListener(verify);
        try { return await browser.runtime.sendMessage({ ...message, draft }); }
        finally { browser.runtime.onMessage.removeListener?.(verify); }
      }

      function showFeedback(draft: ReviewDraft, response: LlmResponse, task: ReviewTask) {
        const { ticket, feedbackNotice } = response;
        const anchor = body.querySelector(".feedback-anchor")!;
        if (!ticket) {
          if (feedbackNotice) anchor.insertAdjacentHTML("beforebegin", `<div class="notice">${escapeHtml(feedbackNotice)}</div>`);
          return;
        }
        const form = document.createElement("form");
        form.className = "feedback";
        form.innerHTML = `<label>对这次建议的团队反馈<textarea rows="3" maxlength="2000" placeholder="哪里需要调整？"></textarea></label>
          <div class="notice">本次目标、${draft.imageMaterials?.length} 张图、原审阅和反馈将提交给 Private ACU 评估，可能成为 GYZ 团队共享经验。仅提交可共享的团队素材和反馈。</div>
          <div class="feedback-actions"><button type="reset">清空</button><button type="submit" class="primary">提交反馈</button></div>
          <div role="status" aria-live="polite"></div>`;
        anchor.before(form);
        const field = form.querySelector("textarea")!;
        const submit = form.querySelector<HTMLButtonElement>("[type=submit]")!;
        const status = form.querySelector<HTMLElement>("[role=status]")!;
        const reset = form.querySelector<HTMLButtonElement>("[type=reset]")!;
        const sent = new Set<string>();
        let attempt = { text: "", id: "" };
        function refresh() {
          submit.disabled = !field.value.trim() || sent.has(field.value.trim());
          submit.textContent = attempt.text === field.value.trim() && !sent.has(attempt.text) && attempt.id
            ? "重试提交" : sent.size ? "更新反馈" : "提交反馈";
          submit.prepend(createElement(Send));
        }
        field.oninput = () => { status.textContent = ""; delete status.dataset.done; refresh(); };
        form.onreset = () => { field.value = ""; status.textContent = ""; refresh(); };
        refresh();
        // Only a real gesture can submit. The host page can see the open shadow DOM.
        form.onsubmit = event => event.preventDefault();
        submit.onclick = async event => {
          event.preventDefault();
          const text = field.value.trim();
          if (!event.isTrusted || submit.disabled || !text || sent.has(text)) return;
          field.disabled = reset.disabled = submit.disabled = true;
          delete status.dataset.done;
          status.textContent = "正在核对原图和目标…";
          try {
            const verified = await verifyTask(task);
            if (!state.tasks.has(task.id) || !form.isConnected) return;
            if (!verified) {
              status.textContent = "输入或素材已变化，未提交反馈。请重新审阅。";
              return;
            }
            if (attempt.text !== text) attempt = { text, id: crypto.randomUUID() };
            status.textContent = "正在提交 GYZ 团队反馈…";
            const reply = await sendBoundMessage(draft, task, { type: "tapnow:review-feedback", ticket, clientRequestId: crypto.randomUUID(),
              text, feedbackId: attempt.id });
            if (!state.tasks.has(task.id) || !form.isConnected) return;
            if (!reply?.ok) {
              status.textContent = reply?.error || "未能确认提交，请重试。";
              return;
            }
            sent.add(text);
            status.textContent = "反馈已提交评估，尚未确认写入 GYZ 团队经验。";
          } catch {
            status.textContent = "未能确认提交，请检查连接后重试。";
          } finally {
            status.dataset.done = "true";
            field.disabled = reset.disabled = false;
            refresh();
          }
        };
      }

      async function sendLlmReview(
        draft: ReviewDraft,
        clientRequestId: string,
        task: ReviewTask,
        bindingId: string
      ): Promise<LlmResponse> {
        const pageStartedAt = Date.now();
        const timeoutMs = IMAGE_REVIEW_TIMEOUT_MS;
        const progress = (message: any) => {
          if (state.tasks.has(task.id) && message?.type === "tapnow:review-progress" && message.clientRequestId === clientRequestId) {
            updateTask(task.id, undefined, message.stage);
          }
        };
        browser.runtime.onMessage.addListener(progress);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            (sendBoundMessage(draft, task, {
              type: "tapnow:llm-review",
              clientRequestId, bindingId, pageStartedAt
            }) as Promise<LlmResponse>).then(async response => {
              if (response?.ok && state.tasks.has(task.id) && !(await verifyTask(task))) {
                return { ok: false, stale: true, error: "输入或素材已变化（检测期间有更新），请重新审阅该节点。" };
              }
              return response;
            }),
            new Promise<LlmResponse>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error(`LLM 请求超过 ${(timeoutMs / 1000).toFixed(0)} 秒，已停止等待。`)),
                timeoutMs
              );
            })
          ]);
        } finally {
          if (timer) clearTimeout(timer);
          browser.runtime.onMessage.removeListener?.(progress);
        }
      }

      function startedDiagnostics(): LlmRequestDiagnostics {
        return {
          phase: "started",
          endpoint:
            state.settings.llmProtocol === "responses"
              ? `${state.settings.llmBaseUrl}/responses`
              : `${state.settings.llmBaseUrl}/chat/completions`,
          protocol: state.settings.llmProtocol,
          model: state.settings.llmModel,
          startedAt: new Date().toISOString(),
          durationMs: 0,
          attempts: 0,
          responseStatus: null,
          responseContentType: null,
          responseBytes: 0,
          requestBytes: 0
        };
      }

      function clamp(value: number, minimum: number, maximum: number): number {
        return Math.min(Math.max(value, minimum), Math.max(minimum, maximum));
      }

      function applyLauncherPosition(left: number, top: number) {
        const rect = dock.getBoundingClientRect();
        dock.style.left = `${clamp(
          left,
          8,
          window.innerWidth - rect.width - 8
        )}px`;
        dock.style.top = `${clamp(
          top,
          8,
          window.innerHeight - rect.height - 8
        )}px`;
        dock.style.right = "auto";
        dock.style.bottom = "auto";
      }

      async function openPanel() {
        updateRoute();
        if (!panel.classList.contains("hidden") && state.lastDraft && matchesSelection(state.lastDraft)) return;
        closePanel();
        const sequence = ++state.previewSequence;
        const canvas = dockRoute(location.href).canvasId;
        const canvasUrl = workrally ? new URL(location.pathname, location.origin).href : canvasReviewUrl(location.href) || "";
        const { draft } = await getDraft();
        if (sequence !== state.previewSequence || canvas !== dockRoute(location.href).canvasId) return;
        if (currentSelection() && !matchesSelection(draft)) return;
        state.lastDraft = draft;
        previewCanvasUrl = canvasUrl;
        panel.classList.remove("hidden");
        showPreview();
        detectButton.disabled = !matchesSelection(draft);
        if (detectButton.disabled) {
          render(draft, reviewDraft(draft, state.settings), null, "请先选中一个当前画布节点。", false);
          return;
        }
        selectionObserver.observe(document.documentElement, { subtree: true, childList: true, attributes: true,
          attributeFilter: ["class", "data-id", "data-canvas-active"] });
        render(draft, reviewDraft(draft, state.settings));
        if (
          state.settings.llmIncludeImages &&
          (draft.imageMaterials?.length || 0) > 0
        ) {
          const preparedDraft = await prepareDraftImages(draft, () => sequence === state.previewSequence);
          if (
            sequence === state.previewSequence &&
            !panel.classList.contains("hidden")
          ) {
            state.lastDraft = preparedDraft;
            const active = body;
            body = previewBody;
            try { render(preparedDraft, reviewDraft(preparedDraft, state.settings), null, "", true); }
            finally { body = active; }
          }
        }
      }

      async function detect() {
        if (!checkCanvasSession()) return;
        const preview = state.lastDraft;
        if (!preview?.nodeId || !matchesSelection(preview)) { closePanel(); return; }
        const pendingDraft = getDraft({ canvasId: preview.canvasId ?? null, nodeId: preview.nodeId });
        const sequence = addTask(preview);
        const task = state.tasks.get(sequence)!;
        panel.classList.remove("hidden");
        const prepareImages = state.settings.llmIncludeImages;
        const taskSettings = state.settings;
        let draft = task.draft;
        const failTask = (message: string) => {
          task.status = "error";
          updateTask(sequence, "error");
          renderTask(sequence, () => render(draft, reviewDraft(draft, taskSettings), null, message, prepareImages));
        };
        let bindingId: string;
        try {
          const [snapshot, config] = await Promise.all([pendingDraft, loadCompanionSettings(browser.storage)]);
          if (!checkCanvasSession() || !state.tasks.has(sequence)) return;
          bindingId = config.bindingId;
          draft = snapshot.draft;
          task.saved = snapshot.saved;
          renderTask(sequence, () => render(draft, reviewDraft(draft, taskSettings)));
          if (prepareImages) draft = await prepareDraftImages(draft, () => state.tasks.has(sequence));
        } catch (error) {
          failTask(error instanceof Error ? error.message : String(error));
          return;
        }
        if (!checkCanvasSession() || !state.tasks.has(sequence)) return;
        task.draft = draft;
        if (previousReview?.identity !== draftIdentity(draft)) previousReview = null;
        const taskLocal = reviewDraft(draft, taskSettings);
        renderTask(sequence, () => render(draft, taskLocal, null, "", prepareImages));
        if (!taskSettings.llmEnabled) {
          task.status = "error";
          updateTask(sequence, "error");
          renderTask(sequence, () => render(
            draft,
            taskLocal,
            null,
            "LLM 审阅未启用，请在扩展 popup 中开启。",
            prepareImages
          ));
          return;
        }
        const started = startedDiagnostics();
        const clientRequestId = crypto.randomUUID();
        started.clientRequestId = clientRequestId;
        renderTask(sequence, () => render(draft, taskLocal, null, "", prepareImages, false, started));
        const refreshPendingState = () => {
          const notice = task.container.querySelector(".review-status");
          if (notice && prepareImages && !draft.imageOverflow && !draft.outputOverflow) {
            const seconds = Math.floor((Date.now() - Date.parse(started.startedAt)) / 1000);
            notice.textContent = `正在请求 LLM 审阅，已等待 ${seconds} 秒；请求仍在处理中。`;
          }
        };
        task.timer = setInterval(refreshPendingState, 1_000);
        try {
          const response = await sendLlmReview(draft, clientRequestId, task, bindingId);
          if (!checkCanvasSession() || !state.tasks.has(sequence)) return;
          draft = { ...draft };
          if (response?.reviewedImages) draft.imageMaterials = response.reviewedImages;
          if (response?.creativeMemory) draft.creativeMemory = parseCreativeMemory(response.creativeMemory);
          if (Array.isArray(response?.videoEvidence)) {
            draft.videoMaterials = draft.videoMaterials?.map(video => {
              const evidence = response.videoEvidence.find((item: any) => item.materialId === video.materialId && item.url === video.url);
              return evidence ? { ...video,
                  audio: evidence.audio,
                  error: evidence.error,
                  omittedFrames: evidence.omittedFrames,
                  preparedFrameCount: evidence.frameCount,
                  sampledTimestamps: evidence.sampledTimestamps
              } : video;
            });
          }
          if (response?.bindingId && response.bindingId !== (await loadCompanionSettings(browser.storage)).bindingId) {
            throw new Error("账号已变化，请重新检测。");
          }
          const responseDiagnostics =
            response?.diagnostics ||
            (response?.result?.requestStats
              ? {
                  ...response.result.requestStats,
                    model: response.result.model,
                  phase: "completed" as const,
                  timedOut: false
                }
              : null);
          if (state.tasks.has(sequence)) {
            if (response?.ok && response.result) previousReview = { identity: draftIdentity(draft), result: response.result };
            task.status = response?.ok ? "done" : "error";
            updateTask(sequence, response?.ok ? "done" : "error");
            renderTask(sequence, () => render(
              draft,
              taskLocal,
              response?.ok ? response.result || null : null,
              response?.error || "",
              prepareImages,
              !response?.skipped,
              responseDiagnostics,
              response?.stale
            ));
            task.container.scrollTop = 0;
            if (response?.ok && response.result) renderTask(sequence, () => showFeedback(draft, response, task));
          }
        } catch (error) {
          if (state.tasks.has(sequence)) {
            task.status = "error";
            updateTask(sequence, "error");
            renderTask(sequence, () => render(
              draft,
              taskLocal,
              null,
              error instanceof Error ? error.message : String(error),
              prepareImages,
              true,
              {
                ...started,
                phase: /超过 \d+ 秒|超时/i.test(
                  error instanceof Error ? error.message : String(error)
                )
                  ? "timeout"
                  : "failed",
                durationMs: Date.now() -
                  new Date(started.startedAt).getTime(),
                finishedAt: new Date().toISOString(),
                error: error instanceof Error ? error.message : String(error),
                timedOut: /超时|超过/i.test(
                  error instanceof Error ? error.message : String(error)
                )
              }
            ));
          }
        } finally {
          if (task.timer) clearInterval(task.timer);
        }
      }

      function closePanel() {
        selectionObserver.disconnect();
        materialPreview.close();
        panel.classList.add("hidden");
        state.lastDraft = null;
        state.previewSequence++;
      }

      function loadLauncherPosition() {
        void browser.storage.local.get({ companionDockPosition: null }).then((value) => {
          const position = value.companionDockPosition as {
            left?: number;
            top?: number;
          } | null;
          if (typeof position?.left === "number" && typeof position?.top === "number") {
            applyLauncherPosition(position.left, position.top);
          }
        });
      }

      grip.addEventListener("pointerdown", (event) => {
        state.dragging = true;
        state.movedDuringDrag = false;
        state.dragStartX = event.clientX;
        state.dragStartY = event.clientY;
        const rect = dock.getBoundingClientRect();
        state.dragOriginLeft = rect.left;
        state.dragOriginTop = rect.top;
        grip.classList.add("dragging");
        grip.setPointerCapture(event.pointerId);
      });
      grip.addEventListener("pointermove", (event) => {
        if (!state.dragging) return;
        const deltaX = event.clientX - state.dragStartX;
        const deltaY = event.clientY - state.dragStartY;
        if (Math.abs(deltaX) + Math.abs(deltaY) > 4) state.movedDuringDrag = true;
        applyLauncherPosition(
          state.dragOriginLeft + deltaX,
          state.dragOriginTop + deltaY
        );
      });
      grip.addEventListener("pointerup", (event) => {
        if (!state.dragging) return;
        state.dragging = false;
        grip.classList.remove("dragging");
        grip.releasePointerCapture(event.pointerId);
        if (state.movedDuringDrag) {
          const rect = dock.getBoundingClientRect();
          void browser.storage.local.set({
            companionDockPosition: { left: rect.left, top: rect.top }
          });
        }
      });
      launcher.addEventListener("click", () => {
        if (state.suppressNextClick) {
          state.suppressNextClick = false;
          return;
        }
        void openPanel();
      });
      close.addEventListener("click", closePanel);
      closeAction.addEventListener("click", closePanel);
      resetPosition.onclick = () => { dock.removeAttribute("style"); void browser.storage.local.remove("companionDockPosition"); };
      window.addEventListener("resize", () => {
        const rect = dock.getBoundingClientRect();
        applyLauncherPosition(rect.left, rect.top);
        if (state.activeTaskId !== null && !panel.classList.contains("hidden")) {
          state.tasks.get(state.activeTaskId)?.row.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      }, { signal: lifecycle.signal });
      let lastRoute = "";
      updateRoute = (url = location.href) => {
        checkCanvasSession();
        const { canvasId: canvas, workspace } = dockRoute(url);
        const route = `${new URL(url).pathname}:${canvas || ""}`;
        if (route !== lastRoute) {
          lastRoute = route;
          locateRequest?.abort();
          closePanel();
          state.activeField = null;
          state.activeNode = null;
          state.activeNodeId = null;
          state.lastDraft = null;
          state.reviewSequence++;
          launcher.hidden = workrally && !canvas;
          launcher.disabled = !canvas;
          launcher.title = canvas ? "审阅当前聚焦节点" : "请先进入具体画布";
          host.style.display = workspace ? "" : "none";
        }
      };
      updateRoute();
      if (!workrally) {
        window.addEventListener("storage", checkCanvasSession, { signal: lifecycle.signal });
        const url = new URL(location.href);
        const canvasId = companionRoute(url.href).canvasId;
        const nodeId = url.searchParams.get(FOCUS_NODE_PARAM);
        if (canvasId && nodeId && nodeId.length < 200) {
          void confirmCanvasFocus(canvasId, nodeId, lifecycle.signal, () => innerWidth).then(found => {
            if (!found && !lifecycle.signal.aborted && location.href === url.href) {
              reportLocation("未能定位原节点，请确认节点仍在画布上。");
            }
          });
        }
      }
      detectButton.addEventListener("click", event => { if (event.isTrusted) void detect(); });

      document.addEventListener("focusin", (event) => {
        rememberActive(event.target as Element | null);
      }, { capture: true, signal: lifecycle.signal });
      document.addEventListener("pointerdown", (event) => {
        rememberActive(event.target as Element | null);
      }, { capture: true, signal: lifecycle.signal });
      if (!workrally) document.addEventListener("input", event => {
        const field = event.target as ActiveField | null;
        if (!field?.closest(PROMPT_SELECTOR) || !currentCanvasRoot().contains(field)) return;
        const node = nodeFor(field);
        const nodeId = node ? getNodeId(node) : currentSelection();
        const canvasId = companionRoute(location.href).canvasId;
        const value = promptValue("value" in field ? field.value : field.textContent);
        for (const task of state.tasks.values()) {
          if (task.draft.canvasId === canvasId && task.draft.nodeId === nodeId) {
            task.editedPrompt = opaquePromptReason(value) ? "" : value;
          }
        }
      }, { capture: true, signal: lifecycle.signal });

      const applySettings = async () => {
        const { settings } = await loadCompanionSettings(browser.storage);
        state.settings = settings;
        dock.hidden = !settings.enabled;
      };
      void applySettings();
      const settingsChanged = (changes: Record<string, Browser.storage.StorageChange>, area: string) => {
        const grant = (value: unknown) => (value as { grant?: string } | undefined)?.grant;
        if (area === "local" && (changes.apiKey || grant(changes.runtimeConnection?.oldValue) !== grant(changes.runtimeConnection?.newValue))) {
          clearReviews();
          void applySettings();
        } else if (area === "sync") void applySettings();
      };
      browser.storage.onChanged?.addListener(settingsChanged);
      lifecycle.signal.addEventListener("abort", () => browser.storage.onChanged?.removeListener(settingsChanged));
      loadLauncherPosition();
    };

    mount();
    ctx.addEventListener(window, "wxt:locationchange", event => updateRoute(event.newUrl.href));
    ctx.onInvalidated(() => disposeMount());
    ctx.setInterval(mount, 1000);
  }
});
