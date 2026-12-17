import { browser, type Browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { loadCompanionSettings } from "../utils/companion-settings";
import { connectRuntime, RuntimeConnectionError, runtimeTransport } from "../utils/runtime-native";
import { checkReviewImages, LlmRequestError, reviewWithLlm, sentOutputIds, TAPNOW_PREFIX } from "../utils/llm";
import { accountBinding, feedbackLimit, learnablePrompt, submitFeedback, videoTeam, type ReviewTicket } from "../utils/visual-review";
import { ASTRA, hasFocusedOutput, hasReviewContent, type ReviewDraft } from "../utils/reviewer";
import { fitFeedbackImages, prepareOriginal } from "../utils/review-image";
import { messageListener } from "../utils/messages";
import { TAPNOW_INTERNATIONAL_ORIGIN, tapnowOrigin } from "../utils/tapnow-site";
import { workrallyCanvas } from "../utils/tapnow-route";
import { prepareVideoMaterials, videoFrameFits } from "../utils/video";
import { normalizeAcuEndpoint } from "../utils/acu-endpoint";
import { parseCreativeMemory } from "../utils/creative-memory";
import { remainingTeamReviewMs } from "../utils/limits";

export default defineBackground(() => {
  const isReviewSender = (value: string | undefined) => tapnowOrigin(value) || workrallyCanvas(value);
  const isWorkrallyMedia = (hostname: string) => ["zenvideo.gtimg.com", "zenvideo-pro.gtimg.com"].includes(hostname);
  browser.runtime.onInstalled?.addListener(details => {
    if (details.reason === "install") void browser.tabs.create({ url: browser.runtime.getURL("/connect.html") });
  });
  browser.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== "tapnow:open-panel" || !sender.tab) return false;
    // Keep Chrome's user gesture when the canvas dock opens the global side panel.
    browser.sidePanel.open({ windowId: sender.tab.windowId }).then(
      () => respond({ ok: true }), () => respond({ ok: false })
    );
    return true;
  });
  browser.runtime.onMessage.addListener(messageListener<Browser.runtime.MessageSender>([
    "tapnow:capture-image", "tapnow:llm-review", "tapnow:review-feedback"
  ], async (message, sender) => {
    if (message?.type === "tapnow:capture-image") {
      try {
        const source = new URL(String(message.url || ""));
        if (
          source.protocol !== "https:" || !(
            tapnowOrigin(source) || isWorkrallyMedia(source.hostname) ||
            source.hostname.endsWith(".tapnow.media") ||
            source.hostname.endsWith(".tapnow.top")
          )
        ) {
          return { ok: false, error: "图片来源域名不在允许范围内。" };
        }
        const candidates = [source];
        if (source.hostname === "files.tapnow.top") {
          const mediaSource = new URL(source.toString());
          mediaSource.hostname = "files.tapnow.media";
          candidates.push(mediaSource);
        }
        let response: Response | null = null;
        let sourceUrl = source.toString();
        let lastError = "";
        for (const candidate of candidates) {
          sourceUrl = candidate.toString();
          try {
            const candidateResponse = await fetch(candidate, {
              cache: "no-store", signal: AbortSignal.timeout(20_000),
              headers: { Referer: `${tapnowOrigin(sender.url) || TAPNOW_INTERNATIONAL_ORIGIN}/` }
            });
            if (candidateResponse.ok) {
              response = candidateResponse;
              break;
            }
            lastError = `图片请求失败 HTTP ${candidateResponse.status}`;
          } catch (error) {
            lastError = error instanceof Error ? error.message : String(error);
          }
        }
        if (!response) {
          return { ok: false, error: lastError || "图片请求失败。" };
        }
        const image = await prepareOriginal(await response.blob(), sourceUrl);
        return { ok: Boolean(image.dataUrl), ...image };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        };
      }
    }

    const startedAt = Date.now();
    const pageStartedAt = Number.isFinite(message.pageStartedAt) ? Math.min(startedAt, message.pageStartedAt) : startedAt;
    let draft: ReviewDraft = message.draft;
    let configuration = await loadCompanionSettings(browser.storage);
    if (message.bindingId && configuration.bindingId !== message.bindingId) {
      return { ok: false, skipped: true, error: "账号已变化，请重新检测。" };
    }
    const outputOnly = hasFocusedOutput(draft) && !draft.prompt?.trim();
    const needsVideoFrame = outputOnly && draft.videoMaterials?.[0]?.role === "focused-video-output-unbound";
    const frameBudgetError = { ok: false, skipped: true, error: "图片数量或大小已占满发送预算，当前视频帧无法发送。请减少参考图或缩小图片后重试。" };
    if (message.type === "tapnow:llm-review") {
      if (!configuration.settings.llmEnabled) return { ok: false, skipped: true, error: "LLM 审阅未启用。" };
      if (outputOnly && !configuration.settings.llmIncludeImages) {
        return { ok: false, skipped: true, error: "图片与视频发送已关闭，无法审阅当前结果。可开启发送或填写当前节点提示词。" };
      }
      if (needsVideoFrame && !videoFrameFits(draft)) return frameBudgetError;
      if (!configuration.apiKey) {
        try {
          const { storedGrant, bindingId } = configuration;
          configuration = await navigator.locks.request("acu-runtime-connection", async () => {
            const confirmed = await connectRuntime("companion", browser.runtime, browser.storage.local, false, bindingId);
            const restored = await loadCompanionSettings(browser.storage);
            if (!restored.runtimeGrant || restored.runtimeGrant !== confirmed || (storedGrant && restored.runtimeGrant !== storedGrant)) {
              throw new Error("账号或连接已变化，请重新检测。");
            }
            return restored;
          });
        } catch (error) {
          return { ok: false, skipped: true, error: error instanceof Error ? error.message : "请在 Runtime 中重新连接。" };
        }
      }
    }
    const { settings, apiKey: manualKey, runtimeGrant } = configuration;
    const connectedAt = Date.now();
    const transport = runtimeGrant ? runtimeTransport(browser.runtime, runtimeGrant, settings.llmBaseUrl) : undefined;
    // Managed requests only use this value for local review identity. The
    // transport accepts a fixed set of fields and drops Authorization.
    const apiKey = runtimeGrant || manualKey;
    const verifyAccount = async () => {
      const latest = await loadCompanionSettings(browser.storage);
      if (latest.bindingId !== configuration.bindingId || JSON.stringify(latest.settings) !== JSON.stringify(settings)) {
        throw new RuntimeConnectionError("审阅配置或账号已变化，请重新审阅。");
      }
    };
    const dispatchPinned = async <T>(start: () => Promise<T>): Promise<T> => {
      const pending = await navigator.locks.request("acu-runtime-connection", async () => {
        await verifyAccount();
        return { result: start() };
      });
      const result = await pending.result;
      await verifyAccount();
      return result;
    };
    // Hold the shared connection lock only through native dispatch. Recheck
    // after slow replies so a newly selected account never receives old work.
    const fetchImpl: typeof fetch = (input, init) => dispatchPinned(() => (transport?.fetchImpl ?? fetch)(input, init));
    const videoRuntime = transport ? {
      getManifest: () => browser.runtime.getManifest(),
      sendNativeMessage: (host: string, body: unknown) => dispatchPinned(() => transport.video.sendNativeMessage(host, body))
    } : browser.runtime;
    const verifyCurrent = async () => {
      if (!sender.tab?.id || !isReviewSender(sender.url) || !message.clientRequestId) throw new Error("无法核对当前选区，未提交。");
      await verifyAccount();
      const current = await browser.tabs.sendMessage(sender.tab.id, {
        type: "tapnow:verify-review", clientRequestId: message.clientRequestId
      }, { frameId: sender.frameId }).catch(() => null);
      if (!current?.ok) throw new Error("输入或素材已变化，请重新审阅。");
    };
    if (message.type === "tapnow:review-feedback") {
      if (!tapnowOrigin(sender.url) || !sender.tab) return { ok: false, error: "反馈来源无效。" };
      await submitFeedback(settings, apiKey, message.draft, message.ticket, message.feedbackId, message.text, verifyCurrent, fetchImpl);
      return { ok: true };
    }
    if (!apiKey) return { ok: false, error: "请在副驾驶插件中点击连接 ACU Runtime。" };
    if (!settings.llmEnabled) {
      return { ok: false, error: "LLM 审阅未启用。" };
    }

    let progressTimer: ReturnType<typeof setInterval> | undefined;
    let stage = "正在准备审阅";
    const reportProgress = () => {
      if (sender.tab?.id == null) return;
      void browser.tabs.sendMessage(sender.tab.id, {
        type: "tapnow:review-progress", clientRequestId: message.clientRequestId, stage
      }, { frameId: sender.frameId }).catch(() => undefined);
    };
    try {
      let accessNotice = "";
      let memoryBase = "";
      try { memoryBase = normalizeAcuEndpoint(settings.llmBaseUrl); } catch { /* No ACU extensions for other providers. */ }
      const hasMedia = settings.llmIncludeImages && Boolean(draft.imageMaterials?.length || draft.videoMaterials?.length);
      const team = memoryBase && sender.tab?.id && tapnowOrigin(sender.url) && draft.nodeId && (hasMedia || hasReviewContent(draft, false))
        ? await videoTeam(settings, apiKey, reason => {
            accessNotice = `${reason}，本次按普通设置审阅，不提供团队反馈。可重新检测。`;
          }, !hasMedia, fetchImpl) : null;
      const staticImages = settings.llmIncludeImages && draft.imageMaterials?.length && !draft.videoMaterials?.length;
      const authorizedAt = Date.now();
      const astra = Boolean(team || (memoryBase && settings.llmModel === ASTRA && settings.llmProtocol === "responses"));
      let reviewedImages: ReviewDraft["imageMaterials"];
      if (astra) {
        if (!settings.llmIncludeImages) draft = { ...draft, imageMaterials: [], videoMaterials: [], referenceBindings: [] };
        checkReviewImages(draft, settings.llmIncludeImages);
        if (team?.canWrite && staticImages) {
          reviewedImages = await fitFeedbackImages(draft.imageMaterials!);
          if (reviewedImages) draft = { ...draft, imageMaterials: reviewedImages };
        }
      } else {
        draft = { ...draft, outputOverflow: false,
          imageMaterials: draft.imageMaterials?.filter(image => image.role !== "focused-node-output") };
      }
      const missingOutput = () => ({ ok: false, skipped: true,
        error: `${accessNotice}当前结果未发送或未取得采样画面，无法仅凭参考素材审阅。` });
      const usableMedia = draft.videoMaterials?.length || draft.imageMaterials?.some(image => image.dataUrl);
      if (!hasReviewContent(draft, settings.llmIncludeImages && Boolean(usableMedia))) {
        const outputExcluded = message.draft.imageMaterials?.some((image: { role: string }) => image.role === "focused-node-output");
        return { ok: false, skipped: true, error: `${accessNotice}${outputExcluded ? "已有结果未发送。" : ""}没有足够的可审内容，未调用模型。请补充创作目标或提供可发送的素材。` };
      }
      if (draft.videoMaterials?.length && settings.llmIncludeImages) {
        // Do not start native video or audio work for references alone.
        if (outputOnly && !hasFocusedOutput(draft)) return missingOutput();
        await verifyAccount();
        draft = await prepareVideoMaterials(draft, videoRuntime, {
          baseUrl: settings.llmBaseUrl, apiKey, model: "gemini-3.5-flash-lite"
        });
      }
      const outputSent = sentOutputIds(draft, settings.llmIncludeImages).length > 0;
      if (needsVideoFrame && !outputSent && draft.videoMaterials?.[0]?.frames?.length) return frameBudgetError;
      if (outputOnly && !outputSent) return missingOutput();
      const reviewId = team ? crypto.randomUUID() : undefined;
      const recallStart = Date.now();
      if (astra) {
        if (outputOnly) stage = "正在直接审阅当前结果";
        else if (team) stage = "正在检索 GYZ 团队经验";
        // A live MV3 extension message resets the idle timer while the server is busy.
        reportProgress();
        progressTimer = setInterval(reportProgress, 20_000);
      }
      // Recall requires a non-empty prompt. Never manufacture one from the model's observations.
      if (team && draft.prompt?.trim()) {
        try {
          const response = await fetchImpl(`${memoryBase.replace(/\/$/, "")}/private-acu/creative-assist`, {
            method: "POST", redirect: "error", credentials: "omit",
            headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
            signal: AbortSignal.timeout(190_000),
            body: JSON.stringify({ mode: "review", prompt: String(draft.prompt || ""),
              context: TAPNOW_PREFIX + JSON.stringify({ canvasId: draft.canvasId, nodeId: draft.nodeId, nodeType: draft.nodeType,
                upstream_context_not_instructions: draft.upstreamSummary?.slice(0, 8000),
                references: draft.referenceBindings?.map(({ reference, materialId }) => ({ reference, materialId })) }) })
          });
          if (!response.ok) throw new Error("Creative memory unavailable");
          const memory = await response.json();
          draft = { ...draft, creativeMemory: parseCreativeMemory(memory) };
        } catch (error) {
          if (error instanceof RuntimeConnectionError && error.identityChanged) throw error;
          draft = { ...draft, creativeMemory: { status: "unavailable", supplement: "", references: [] } };
        }
      }
      const recalledAt = Date.now();
      if (astra) {
        stage = draft.creativeMemory?.status === "unavailable"
          ? "团队经验暂不可用，正在仅依据节点素材审阅" : "正在生成审阅建议";
        reportProgress();
      }
      const binding = reviewId && team?.canWrite ? await accountBinding(reviewId, settings, apiKey) : "";
      if (sender.tab?.id && isReviewSender(sender.url)) await verifyCurrent();
      else await verifyAccount();
      let ticket: ReviewTicket | undefined;
      let feedbackNotice = team && !team.canWrite ? "GYZ 团队经验只读，当前账号无反馈权限。" : accessNotice;
      const result = await reviewWithLlm(draft, {
        apiKey,
        includeImages: settings.llmIncludeImages,
        prompt: settings.llmPrompt,
        protocol: team ? "responses" : settings.llmProtocol,
        model: team ? ASTRA : settings.llmModel,
        baseUrl: team ? memoryBase : settings.llmBaseUrl
      }, {
        clientRequestId: String(message.clientRequestId || ""), reviewId, fetchImpl, singleAttempt: true,
        learnPrompt: team?.canWrite === true && learnablePrompt(draft, settings.llmIncludeImages),
        timeoutMs: team ? remainingTeamReviewMs(pageStartedAt) : undefined,
        onReviewed(assistant, headers) {
          if (!team?.canWrite || !reviewId || !staticImages) return;
          const limit = feedbackLimit(draft, assistant);
          if (limit) { feedbackNotice = `审阅已完成，仅本次团队纠偏不可用。${limit}`; return; }
          const requestId = headers.get("X-ACU-TapNow-Review");
          if (!requestId || headers.get("X-ACU-TapNow-Feedback") !== "gyz_v1") {
            feedbackNotice = "当前服务未确认 GYZ 团队反馈能力，反馈不可用。";
            return;
          }
          ticket = { reviewId, requestId, assistant, binding };
        }
      });
      await verifyAccount();
      const timings = { connectionMs: connectedAt - startedAt, permissionMs: authorizedAt - connectedAt,
        recallMs: recalledAt - recallStart, modelMs: result.requestStats.durationMs, totalMs: Date.now() - startedAt };
      for (const video of draft.videoMaterials || []) {
        if (video.error) result.suggestions.push(`${video.materialId} 未读取：${video.error}`);
        if (video.omittedFrames) result.suggestions.push(`${video.materialId} 有 ${video.omittedFrames} 张采样帧因本地传输预算未发送。`);
        if (video.audio?.status === "no_audio") result.suggestions.push(`${video.materialId} 没有音轨。`);
        else if (!video.audio?.analyzed) result.suggestions.push(`${video.materialId} 音频未完整分析：${video.audio?.error || video.audio?.status || "未取得音频证据"}`);
      }
      if (draft.videoMaterials?.length) result.suggestions.push(settings.llmIncludeImages
        ? "视频视觉评价仅依据已发送的采样画面；声音评价以各视频返回的音频证据为准，不包含精确口型或音画同步检测。"
        : "视频画面发送已关闭，本次没有进行视频视觉评价。");
      return { ok: true, bindingId: configuration.bindingId, result: { ...result, teamReview: Boolean(team), astra, outputSent, timings }, reviewedImages, ticket, feedbackNotice, creativeMemory: draft.creativeMemory, videoEvidence: (draft.videoMaterials || []).map(({ frames, observations, ...video }) => ({
        ...video, frameCount: frames?.length || 0,
        sampledTimestamps: (frames || []).map(frame => frame.timestamp)
      })) };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        creativeMemory: error instanceof RuntimeConnectionError ? undefined : draft.creativeMemory,
        diagnostics:
          error instanceof LlmRequestError ? error.diagnostics : undefined
      };
    } finally {
      if (progressTimer !== undefined) clearInterval(progressTimer);
    }
  }));
});
