import { CANVAS_NODE_SELECTOR, canvasRoot } from "./tapnow-dom";
import { companionRoute } from "./tapnow-route";

export const FOCUS_NODE_PARAM = "focus_node";

export function useCanvasFocus(url: URL, nodeId: string) {
  url.searchParams.set(FOCUS_NODE_PARAM, nodeId);
  // TapNow's Classic and V2 routers consume focus_node and fit the node in view.
  // Keep the current history entry, editor state, and Companion task list.
  history.replaceState(history.state, "", url);
  window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
}

export async function confirmCanvasFocus(
  canvasId: string, nodeId: string, signal: AbortSignal, coveredFrom: () => number
) {
  const deadline = performance.now() + 6_000;
  while (!signal.aborted && companionRoute(location.href).canvasId === canvasId && performance.now() < deadline) {
    const root = canvasRoot(document, canvasId);
    const matches = root.querySelectorAll(`${CANVAS_NODE_SELECTOR}[data-id="${CSS.escape(nodeId)}"]`);
    if (matches.length > 1) return false;
    const node = matches[0];
    if (node && !node.closest("[inert], [hidden], [aria-hidden=true]")) {
      const bounds = node.closest(".react-flow")?.getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      const left = Math.max(0, rect.left, bounds?.left ?? 0);
      const top = Math.max(0, rect.top, bounds?.top ?? 0);
      const right = Math.min(rect.right, bounds?.right ?? innerWidth, innerWidth, coveredFrom());
      const bottom = Math.min(rect.bottom, bounds?.bottom ?? innerHeight, innerHeight);
      const width = right - left;
      const height = bottom - top;
      if (width >= Math.min(24, rect.width) && height >= Math.min(24, rect.height) && rect.width > 0 && rect.height > 0 &&
          node.contains(document.elementFromPoint(left + width / 2, top + height / 2))) {
        node.animate([{ outline: "3px solid #ff9c42", outlineOffset: "4px" }, { outline: "3px solid transparent", outlineOffset: "4px" }],
          { duration: 2_200, easing: "ease-out" });
        return true;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  return false;
}
