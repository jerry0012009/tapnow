import { DEFAULT_SETTINGS, normalizeSettings, type ReviewSettings } from "./reviewer";
import { parseRuntimeSettings } from "./runtime-config";
import { connectionId } from "./runtime-native";

declare const __TAPNOW_TRIAL_API_KEY__: string;

const TRIAL_DEFAULTS_VERSION = 1;
const bundledTrialKey = typeof __TAPNOW_TRIAL_API_KEY__ === "string"
  ? __TAPNOW_TRIAL_API_KEY__
  : "";

interface SettingsStorage {
  sync: {
    get(defaults: Record<string, unknown>): Promise<Record<string, unknown>>;
    set(values: Record<string, unknown>): Promise<void>;
  };
  local: {
    get(defaults: Record<string, unknown>): Promise<Record<string, unknown>>;
    set(values: Record<string, unknown>): Promise<void>;
  };
}

export async function loadCompanionSettings(
  storage: SettingsStorage,
  trialKey = bundledTrialKey
): Promise<{ settings: ReviewSettings; apiKey: string; runtimeGrant?: string; storedGrant?: string; bindingId: string }> {
  const [saved, local] = await Promise.all([
    storage.sync.get({ ...DEFAULT_SETTINGS }),
    storage.local.get({ apiKey: "", companionTrialDefaultsVersion: 0, runtimeConnection: null, runtimePendingReceipt: null })
  ]);
  if (local.companionTrialDefaultsVersion !== TRIAL_DEFAULTS_VERSION) {
    const update = {
      llmEnabled: saved.llmEnabled !== false,
      llmIncludeImages: saved.llmIncludeImages !== false,
      llmModel: saved.llmModel || DEFAULT_SETTINGS.llmModel
    };
    Object.assign(saved, update);
    await storage.sync.set(update);
    // Only local storage receives the trial key. Never replace a user's key.
    if (!local.apiKey && trialKey) local.apiKey = trialKey;
    await storage.local.set({
      companionTrialDefaultsVersion: TRIAL_DEFAULTS_VERSION,
      ...(local.apiKey ? { apiKey: local.apiKey } : {})
    });
  }
  const managed = local.runtimeConnection as { settings?: unknown; managed?: boolean; grant?: string } | null;
  const storedGrant = managed?.grant || (local.runtimePendingReceipt as { grant?: string } | null)?.grant;
  const bindingId = await connectionId(local);
  if (managed) {
    // Keep the popup usable even when an old profile has a damaged receipt.
    try {
      const settings = normalizeSettings({ ...saved, ...parseRuntimeSettings(managed.settings) });
      const runtimeGrant = managed.managed && !local.runtimePendingReceipt && managed.grant && /^[a-f0-9]{64}$/.test(managed.grant) ? managed.grant : undefined;
      return { settings, apiKey: "", runtimeGrant, storedGrant, bindingId };
    } catch { return { settings: normalizeSettings(saved), apiKey: "", storedGrant, bindingId }; }
  }
  return { settings: normalizeSettings(saved), apiKey: String(local.apiKey || ""), storedGrant, bindingId };
}
