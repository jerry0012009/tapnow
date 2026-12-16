import { parseRuntimeSettings } from "./runtime-config";

const HOST = "com.acucompute.tapnow";
const receipt = /^[a-f0-9]{64}$/;
interface NativeAPI {
  sendNativeMessage(host: string, message: unknown): Promise<any>;
  getManifest(): { version: string };
}
interface LocalStorage {
  get(keys: string[] | null): Promise<Record<string, any>>;
  set(value: Record<string, unknown>): Promise<void>;
}

// Only the digest crosses the content-script boundary. Include pending and
// version state: a grant alone cannot distinguish every pairing transition.
function connectionSnapshot(local: Record<string, any>) {
  const c = local.runtimeConnection, p = local.runtimePendingReceipt;
  return JSON.stringify([local.apiKey || "", c?.managed, c?.grant, c?.version,
    c?.settings?.llmBaseUrl, c?.settings?.llmProtocol, c?.settings?.llmModel, p?.grant, p?.version]);
}

export async function connectionId(local: Record<string, any>) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(connectionSnapshot(local)));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}

async function send(runtime: NativeAPI, message: Record<string, unknown>) {
  const reply = await runtime.sendNativeMessage(HOST, { ...message, version: runtime.getManifest().version })
    .catch(() => { throw new Error("请启动或更新 ACU Runtime 桌面应用，然后点击连接。"); });
  if (!reply?.ok) {
    const detail = String(reply?.error || "");
    if (detail === "invalid native message") throw new Error("请在 ACU Runtime 的应用更新中安装支持一键连接的版本。");
    if (/已过期|暂不可连接|请先打开/.test(detail)) throw new Error("请启动或更新 ACU Runtime，完成登录后点击连接。");
    throw new Error(detail || "本机连接失败，请检查 Runtime 是否已启动。");
  }
  return reply;
}

export async function connectRuntime(edition: "backup" | "companion", runtime: NativeAPI, storage: LocalStorage, explicit = true, expectedId?: string, requestedModel?: string) {
  const version = runtime.getManifest().version;
  const saved = await storage.get(["runtimePendingReceipt", "runtimeConnection", "runtimeBackupGrant", "runtimeBackupVersion", "apiKey"]);
  const pending = saved.runtimePendingReceipt;
  const previous = edition === "companion" ? saved.runtimeConnection : { version: saved.runtimeBackupVersion, grant: saved.runtimeBackupGrant };
  if (edition === "companion" && !explicit && saved.apiKey && !previous) return false;
  const valid = previous?.version === version && receipt.test(previous?.grant);
  const managed = edition === "companion" && previous?.managed === true;
  const canRestore = managed && receipt.test(previous.grant) && /^\d+\.\d+\.\d+$/.test(previous.version);
  const automatic = edition === "companion" && !explicit;
  const changed = "账号或连接已改变，请在插件中点击连接后重新检测。";
  if (automatic && (!canRestore || pending)) throw new Error("没有可自动恢复的已确认连接，请启动或更新 ACU Runtime，点击连接后重新检测。");
  if (expectedId && expectedId !== await connectionId(saved)) throw new Error(changed);
  const acknowledge = (grant: string) => send(runtime, edition === "companion" ? { action: "commit", grant } : { action: "ack", grant, success: true });
  const editModel = requestedModel || "";
  if (!editModel && (explicit || edition === "backup") && valid && pending?.version === version && pending.grant === previous.grant && (managed || edition === "backup")) {
    try {
      if (managed) parseRuntimeSettings(previous.settings);
      await acknowledge(pending.grant);
      await storage.set({ runtimePendingReceipt: null });
      return;
    } catch { /* A restart or a new explicit pairing may supersede this receipt. */ }
  }
  const reply = edition === "companion"
    ? await send(runtime, { action: explicit ? "pair" : "restore", ...(editModel && managed && valid ? { grant: previous.grant } : {}), ...(editModel ? { model: editModel } : {}), ...(!explicit && canRestore ? { grant: previous.grant } : {}) })
    : await send(runtime, { action: "connect" });
  if (typeof reply.grant !== "string" || !receipt.test(reply.grant)) throw new Error("接入回复无效，请更新 ACU Runtime。");
  const grant = reply.grant;
  const settings = edition === "companion" ? parseRuntimeSettings(reply.settings) : undefined;
  if (editModel && settings?.llmModel !== editModel) {
    if (!reply.confirmed) await send(runtime, { action: "reject", grant, success: false }).catch(() => {});
    throw new Error("ACU Runtime 未应用所选模型，现有连接仍保留。请更新 Runtime 后重试。");
  }
  if (automatic) {
    // A restore is confirmation of this receipt only, never a new pairing.
    const latest = await storage.get(["runtimeConnection", "runtimePendingReceipt", "apiKey"]);
    if (connectionSnapshot(latest) !== connectionSnapshot(saved) || reply.confirmed !== true || grant !== previous.grant) throw new Error(changed);
  }
  if (reply.confirmed) {
    if (reply.config != null || reply.apiKey != null) throw new Error("接入回复无效，请更新 ACU Runtime。");
    if (!(edition === "companion" ? canRestore : valid) || previous.grant !== grant) throw new Error("请点击连接，使用 Runtime 当前账号。");
    if (managed && JSON.stringify(parseRuntimeSettings(previous.settings)) !== JSON.stringify(parseRuntimeSettings(reply.settings))) {
      throw new Error("模型配置已改变，请点击连接。");
    }
    if (managed && !valid && automatic) {
      await storage.set({ runtimeConnection: { managed: true, settings: parseRuntimeSettings(previous.settings), grant, version } });
    } else if (pending) await storage.set({ runtimePendingReceipt: null });
    return grant;
  }
  try {
    if (reply.config != null || reply.apiKey != null) throw new Error();
    const runtimePendingReceipt = { grant, version };
    await storage.set(edition === "companion" ? {
      apiKey: "", companionTrialDefaultsVersion: 1, runtimePendingReceipt,
      runtimeConnection: { managed: true, settings, version, grant }
    } : { runtimePendingReceipt, runtimeBackupVersion: version, runtimeBackupGrant: grant });
    const check = await storage.get(["runtimePendingReceipt", "runtimeConnection", "apiKey", "runtimeBackupGrant", "runtimeBackupVersion"]);
    if (check.runtimePendingReceipt?.grant !== grant || check.runtimePendingReceipt.version !== version ||
      (edition === "companion" ? check.apiKey !== "" || check.runtimeConnection?.managed !== true ||
        check.runtimeConnection.version !== version || check.runtimeConnection.grant !== grant ||
        JSON.stringify(parseRuntimeSettings(check.runtimeConnection.settings)) !== JSON.stringify(settings)
        : check.runtimeBackupGrant !== grant || check.runtimeBackupVersion !== version)) throw new Error();
  } catch {
    await storage.set({ runtimePendingReceipt: null }).catch(() => {});
    await send(runtime, { action: edition === "backup" ? "ack" : "reject", grant, success: false }).catch(() => {});
    throw new Error("无法保存设置，请检查 Chrome 存储空间后重试。");
  }
  await acknowledge(grant);
  await storage.set({ runtimePendingReceipt: null });
  return grant;
}

export class RuntimeConnectionError extends Error {
  get identityChanged() { return /账号|登录|Key|配对|连接已改变|重新加载|模型配置|授权已过期/i.test(this.message); }
}

export function runtimeTransport(runtime: NativeAPI, grant: string, base: string) {
  const request = async (call: object) => {
    try { return (await send(runtime, { action: "request", grant, call })).result; }
    catch (error) { throw new RuntimeConnectionError(error instanceof Error ? error.message : "Runtime 连接失败"); }
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    if (!url.startsWith(`${base}/`)) throw new Error("Runtime 地址已改变，请点击连接。");
    const signal = init?.signal;
    signal?.throwIfAborted();
    const headers = new Headers(init?.headers);
    const call = { path: url.slice(base.length), body: init?.body ? JSON.parse(String(init.body)) : undefined,
      requestId: headers.get("X-Client-Request-Id") || undefined, session: headers.get("session-id") || undefined };
    // sendNativeMessage has no cancellation handle. Stop waiting at the caller's
    // deadline and leave the late reply attached only to this race.
    let onAbort: (() => void) | undefined;
    try {
      const aborted = signal && new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
      });
      const result = await (aborted ? Promise.race([request(call), aborted]) : request(call));
      signal?.throwIfAborted();
      return new Response(result.body || null, { status: result.status, headers: result.headers });
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  };
  const video = { getManifest: () => runtime.getManifest(), sendNativeMessage: async (_: string, message: any) =>
    (await request({ path: "/video-frames", videoUrl: message.url })).video };
  return { fetchImpl, video };
}
