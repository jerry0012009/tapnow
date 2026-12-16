import { connectRuntime } from "./runtime-native";

type Runtime = Parameters<typeof connectRuntime>[1];
type Storage = Parameters<typeof connectRuntime>[2];

export function bindRuntimePopup(
  button: HTMLButtonElement, status: HTMLElement,
  edition: "companion" | "backup", runtime: Runtime, storage: Storage,
  onConnected: () => Promise<void> = async () => {}
) {
  let busy = false;
  const connect = async (explicit: boolean) => {
    if (busy) return;
    busy = true; button.disabled = true;
    status.textContent = "正在连接…";
    if (status.dataset) status.dataset.state = "busy";
    try {
      const restored = await navigator.locks.request("acu-runtime-connection", () => connectRuntime(edition, runtime, storage, explicit));
      if (restored === false) {
        status.dataset.state = "saved";
        status.textContent = "使用手动配置的 Key。";
        return;
      }
      await onConnected();
      if (status.dataset) status.dataset.state = "success";
      status.textContent = edition === "companion"
        ? "已连接。刷新 TapNow 画布后开始检测。"
        : "已连接。打开画布后点击“备份当前画布”。";
    } catch (error) {
      const saved = edition === "backup" && await storage.get(["runtimePendingReceipt", "runtimeBackupVersion"]).catch(() => null);
      if (saved && !saved.runtimePendingReceipt && saved.runtimeBackupVersion) {
        if (status.dataset) status.dataset.state = "saved";
        await onConnected();
        status.textContent = "本机配置已保存，可直接备份画布。";
      } else {
        if (status.dataset) status.dataset.state = "error";
        const detail = error instanceof Error ? error.message : "本机连接暂不可用";
        status.textContent = detail;
      }
    } finally {
      busy = false; button.disabled = false;
    }
  };
  button.addEventListener("click", () => void connect(true));
  // Opening the installed popup is enough when Runtime already has a grant.
  // No pending grant means no credential write or inference request.
  void connect(false);
}
