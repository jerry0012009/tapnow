import { browser, type Browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { loadCompanionSettings } from "../utils/companion-settings";
import { LlmRequestError, reviewWithLlm } from "../utils/llm";
import { MAX_SINGLE_IMAGE_BYTES } from "../utils/limits";
import { messageListener } from "../utils/messages";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

async function compressImage(
  bytes: Uint8Array,
  contentType: string
): Promise<{ bytes: Uint8Array; method: string } | null> {
  try {
    const bitmap = await createImageBitmap(
      new Blob([bytes.slice()], { type: contentType })
    );
    const maxDimension = 2048;
    const scale = Math.min(
      1,
      maxDimension / Math.max(bitmap.width, bitmap.height)
    );
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(bitmap.width * scale)),
      Math.max(1, Math.round(bitmap.height * scale))
    );
    canvas.getContext("2d")?.drawImage(
      bitmap,
      0,
      0,
      canvas.width,
      canvas.height
    );
    bitmap.close();
    for (const quality of [0.82, 0.68, 0.52]) {
      const output = await canvas.convertToBlob({
        type: "image/jpeg",
        quality
      });
      if (output.size <= MAX_SINGLE_IMAGE_BYTES) {
        return {
          bytes: new Uint8Array(await output.arrayBuffer()),
          method: `offscreen-canvas-jpeg-${maxDimension}`
        };
      }
    }
  } catch {
    // Some browsers cannot decode or re-encode a remote media format in a worker.
  }
  return null;
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== "tapnow:open-panel" || !sender.tab) return false;
    // Keep Chrome's user gesture when the canvas dock opens the global side panel.
    browser.sidePanel.open({ windowId: sender.tab.windowId }).then(
      () => respond({ ok: true }), () => respond({ ok: false })
    );
    return true;
  });
  browser.runtime.onMessage.addListener(messageListener<Browser.runtime.MessageSender>([
    "tapnow:capture-image", "tapnow:llm-review"
  ], async (message, sender) => {
    if (message?.type === "tapnow:capture-image") {
      try {
        const source = new URL(String(message.url || ""));
        if (
          source.protocol !== "https:" ||
          !(
            source.hostname === "app.tapnow.ai" ||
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
              headers: { Referer: "https://app.tapnow.ai/" }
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
        const contentType = response.headers.get("content-type") || "image/jpeg";
        if (!contentType.startsWith("image/")) {
          return { ok: false, error: "媒体响应不是图片。" };
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length > MAX_SINGLE_IMAGE_BYTES) {
          const compressed = await compressImage(bytes, contentType);
          if (!compressed) {
            return {
            ok: false,
            error: `原图超过 ${MAX_SINGLE_IMAGE_BYTES / 1_000_000} MB，压缩后仍无法控制在发送上限内。`
            };
          }
          return {
            ok: true,
            sourceUrl,
            dataUrl: `data:image/jpeg;base64,${bytesToBase64(compressed.bytes)}`,
            compression: {
              applied: true,
              method: compressed.method,
              originalBytes: bytes.length,
              preparedBytes: compressed.bytes.length
            }
          };
        }
        return {
          ok: true,
          sourceUrl,
          dataUrl: `data:${contentType.split(";")[0]};base64,${bytesToBase64(bytes)}`,
          compression: {
            applied: false,
            method: "original",
            originalBytes: bytes.length,
            preparedBytes: bytes.length
          }
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        };
      }
    }

    if (message?.type !== "tapnow:llm-review") return undefined;

    const { settings, apiKey } = await loadCompanionSettings(browser.storage);
    if (!apiKey) return { ok: false, error: "请在副驾驶设置中配置 API Key。" };
    if (!settings.llmEnabled) {
      return { ok: false, error: "LLM 审阅未启用。" };
    }

    try {
      let draft = message.draft;
      if (new URL(settings.llmBaseUrl).hostname === "api.acucompute.com") {
        try {
          const response = await fetch(`${settings.llmBaseUrl.replace(/\/$/, "")}/private-acu/creative-assist`, {
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
            signal: AbortSignal.timeout(48_000),
            body: JSON.stringify({ mode: "review", prompt: String(draft.prompt || ""),
              context: JSON.stringify({ canvasId: draft.canvasId, nodeId: draft.nodeId,
                upstream: draft.upstreamSummary, referenceBindings: draft.referenceBindings }).slice(0, 60_000) })
          });
          if (!response.ok) throw new Error("Creative memory unavailable");
          const memory = await response.json();
          draft = { ...draft, creativeMemory: { status: memory.status, supplement: memory.supplement || "", references: memory.references || [] } };
        } catch {
          draft = { ...draft, creativeMemory: { status: "unavailable", supplement: "", references: [] } };
        }
      }
      const result = await reviewWithLlm(draft, {
        apiKey,
        includeImages: settings.llmIncludeImages,
        prompt: settings.llmPrompt,
        protocol: settings.llmProtocol,
        model: settings.llmModel,
        baseUrl: settings.llmBaseUrl
      }, {
        clientRequestId: String(message.clientRequestId || "")
      });
      if (draft.creativeMemory?.status === "unavailable") result.suggestions.push("本次历史经验暂不可用，审阅仅依据当前素材。");
      return { ok: true, result };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        diagnostics:
          error instanceof LlmRequestError ? error.diagnostics : undefined
      };
    }
  }));
});
