import { relationsFromPayload, snapshotFromPayload, type TapNowCanvasSnapshot } from "./tapnow";

export interface TapNowSnapshotReadResult {
  snapshot: TapNowCanvasSnapshot;
  endpoint: string;
  relationsEndpoint: string;
  relationsError: string;
}

export async function readTapNowSnapshot(
  endpoint: string,
  relationsEndpoint: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<TapNowSnapshotReadResult> {
  const options: RequestInit = {
    mode: "same-origin",
    credentials: "include",
    redirect: "error",
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined
  };
  const response = await fetchImpl(endpoint, options);
  if (!response.ok) throw new Error(`TapNow 画布接口 HTTP ${response.status}`);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("TapNow 画布接口返回了无效 JSON。");
  }
  const snapshot = snapshotFromPayload(payload);
  if (!snapshot) throw new Error("TapNow 画布接口没有返回节点和连线数据。");

  let relationsError = "";
  try {
    const relationsResponse = await fetchImpl(relationsEndpoint, options);
    if (!relationsResponse.ok) {
      throw new Error(`TapNow 节点关系接口 HTTP ${relationsResponse.status}`);
    }
    let relationsPayload: unknown;
    try {
      relationsPayload = await relationsResponse.json();
    } catch {
      throw new Error("TapNow 节点关系接口返回了无效 JSON。");
    }
    const relations = relationsFromPayload(relationsPayload);
    if (!relations) throw new Error("TapNow 节点关系接口没有返回 relations。");
    snapshot.relations = relations;
  } catch (error) {
    relationsError = error instanceof Error ? error.message : String(error);
  }
  return { snapshot, endpoint, relationsEndpoint, relationsError };
}
