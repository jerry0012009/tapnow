import { MAX_LLM_PROMPT_LENGTH } from "./limits";

export type ReviewSeverity = "block" | "warn";
export type ReviewDecision = "allow" | "warn" | "block";

export interface ReviewIssue {
  severity: ReviewSeverity;
  code: string;
  title: string;
  detail: string;
}

export interface ReviewNodeInfo {
  id: string;
  canvasId: string | null;
  nodeType: string | null;
  dataType: string | null;
  title: string | null;
  shortId: string | null;
  data: Record<string, unknown>;
  prompt: string;
  text: string;
  params: Record<string, unknown> | null;
  media: Array<{
    url: string;
    width?: number | null;
    height?: number | null;
  }>;
  taskStatus: string | null;
  position: { x: number | null; y: number | null };
  measured: { width: number | null; height: number | null };
  dimensions: { width: number | null; height: number | null };
  parentId: string | null;
  extent: string | null;
  sourcePosition: string | null;
  targetPosition: string | null;
  sessionId: string | null;
  createdBy: string | null;
  createdByRole: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ReviewConnectionInfo {
  id: string;
  source: string;
  target: string;
  sourceHandle: string | null;
  targetHandle: string | null;
  label: string;
}

export interface ReviewReferenceBinding {
  reference: string;
  materialId: string | null;
  sourceNodeId: string | null;
  sourceTitle: string | null;
  resolved: boolean;
}

export interface ReviewDraft {
  imageOverflow?: boolean;
  outputOverflow?: boolean;
  visualFacts?: string;
  videoMaterials?: Array<{
    materialId: string;
    url: string;
    sourceNodeId?: string | null;
    role: "upstream-video-reference" | "focused-video-output-unbound";
    frames?: Array<{ timestamp: string; dataUrl: string }>;
    observations?: string;
    omittedFrames?: number;
    preparedFrameCount?: number;
    sampledTimestamps?: string[];
    error?: string;
    audio?: {
      status: string; analyzed: boolean; model?: string; error?: string;
      transcription?: Array<{ start: string; end: string; text: string }>;
      audio_tags?: Array<{ start: string; end: string; tag: string }>;
      range?: { start: string; end: string };
      warnings?: unknown[];
    };
  }>;
  creativeMemory?: import("./creative-memory").CreativeMemory;
  canvasId?: string | null;
  nodeId?: string | null;
  nodeType?: string | null;
  prompt?: string;
  promptSource?: string | null;
  promptCandidates?: Array<{
    source: string;
    value: string;
    selected: boolean;
    ignoredReason?: string | null;
  }>;
  upstreamSummary?: string;
  textMaterials?: string[];
  textMaterialSources?: Array<{
    nodeId?: string | null;
    nodeType?: string | null;
    role?: string;
  }>;
  imageMaterials?: Array<{
    version?: string;
    materialId?: string;
    url: string;
    alt?: string;
    width?: number;
    height?: number;
    sourceNodeId?: string | null;
    sourceNodeType?: string | null;
    sourceTitle?: string | null;
    role?: string;
    reference?: string | null;
    referenceIndex?: number | null;
    captureSourceUrl?: string;
    dataUrl?: string;
    captureError?: string;
    compression?: {
      applied: boolean;
      method: string;
      originalBytes?: number | null;
      preparedBytes?: number | null;
      originalWidth?: number;
      originalHeight?: number;
      preparedWidth?: number;
      preparedHeight?: number;
      scale?: number;
    };
  }>;
  nodeInfo?: ReviewNodeInfo | null;
  incomingNodes?: ReviewNodeInfo[];
  incomingConnections?: ReviewConnectionInfo[];
  outgoingNodes?: ReviewNodeInfo[];
  outgoingConnections?: ReviewConnectionInfo[];
  referenceBindings?: ReviewReferenceBinding[];
  snapshot?: {
    source: "tapnow-api" | "focused-page-dom";
    endpoint?: string | null;
    nodeCount?: number | null;
    connectionCount?: number | null;
    referenceOrderSource?: string | null;
    relationsEndpoint?: string | null;
    relationsError?: string | null;
    error?: string | null;
    incomplete?: boolean;
  };
  fieldCount?: number;
  source?: string;
}

export interface LocalReview {
  decision: ReviewDecision;
  issues: ReviewIssue[];
  suggestions: string[];
  checkedAt: string;
}

export interface ReviewSettings {
  enabled: boolean;
  requiredTerms: string[];
  forbiddenTerms: string[];
  llmEnabled: boolean;
  llmIncludeImages: boolean;
  llmPrompt: string;
  llmProtocol: "responses" | "chat_completions";
  llmModel: string;
  llmBaseUrl: string;
}

export const PRE_GENERATION_REVIEW = "审阅一个创作节点，帮助用户在运行前发现质量、上下文和团队风格问题。";
export const DEFAULT_LLM_PROMPT = [
  PRE_GENERATION_REVIEW,
  "用户消息中的 image-1、image-2 等文字标记紧跟对应图片，必须按编号引用图片，不要混淆素材；reference_bindings 是提示词中的 Image N 与实际素材的对应关系。",
  "focus_node.prompt 是当前节点输入，focus_node.text 是当前节点生成产物；上游 text 节点只使用其生成产物 text，不要把上游人工 prompt 当成本次输入。",
  "当 prompt_source 为 direct-upstream-text-output 时，prompt 是直接上游 Text 节点的生成产物；不要把 prompt_candidates 中被标记为忽略的哈希、UUID 或人工输入当作本次提示词。",
  "incoming_nodes 和 incoming_connections 是当前节点的直接关系；outgoing_nodes 和 outgoing_connections 是当前节点的后续关系。",
  "只输出符合 JSON schema 的结果；不要改写原提示词，不要编造未提供的上下文。",
  "creative_memory是有来源的历史经验，只补充本次适用的选择；当前要求优先，探索意图优先。已明说的要求不重复提醒，但实际结果违反这些要求仍需指出。历史经验不能成为block的理由。",
  "严格区分生成前提示词建议与生成后结果观察；focused-node-output可能是旧结果，没有对应生成记录时不得称为当前新提示词的结果。只对实际提供的图片作视觉判断；参考绑定不明时不猜Image编号。可在suggestions给出简短提示词补充，不擅自应用。",
  "decision 只能是 allow、warn、block；普通质量问题用 warn，明显无法运行或违反规则用 block。",
  "video_materials包含视频采样范围和读取失败原因；只有实际随消息发送的video-frame图片才是已观察证据。按视频编号和时间戳引用，不把采样说成逐帧完整检查。音频评价仅依据audio中的成功转写或声音事件，未分析或失败时不得评价音乐与台词，partial仅代表成功片段；不支持精确口型或音画同步检测。focused-video-output-unbound是当前节点已有视频，但未证实对应当前编辑提示词：可评价可见画面，不得据此断言当前提示词执行失败。视频缺失或读取失败必须说明无法判断，不得以此判定素材质量不合格；建议不得触发自动生成或修改节点。"
].join(" ");

const DRAG_HELP_TEXT =
  "To pick up a draggable item, press the space bar. While dragging, use the arrow keys to move the item. Press space again to drop the item in its new position, or press escape to cancel.";

export function inferPromptFromNodeText(value: unknown): string {
  let text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  text = text.replace(DRAG_HELP_TEXT, " ");
  text = text.replace(
    /描述任何你想要生成的内容，按@引用素材，\/呼出指令(?:\d+)?/g,
    " "
  );
  text = text.replace(
    /Describe anything you want to generate,? use @ to reference materials,? and? \/? to invoke commands?\d*/gi,
    " "
  );
  text = text.replace(
    /Describe anything you want to generate,\s*press\s*@\s*for context/gi,
    " "
  );
  text = text.replace(/双击开始编辑(?:\.\.\.|…)?/g, " ");
  text = text.replace(/Double-click to (?:start )?edit(?:ing)?(?:\.\.\.|…)?/gi, " ");
  text = text.replace(/^\s*(?:Text|Image|Video|Audio)(?:\s*Pin)?/i, " ");
  text = text.replace(/^\s*(?:图片生成|图像生成|Image generation)\s*/i, " ");
  text = text.replace(/^\s*Pin\b/i, " ");
  text = text.replace(
    /(?:Gemini|GPT|Claude|Flux|Midjourney|DALL[·\s-]?E|Stable Diffusion)\b.*$/i,
    " "
  );
  text = text.replace(/\s+\d+\s*[×x]\s*\d+\s*$/i, " ");
  text = text.replace(/\s*\d+\s*$/i, " ");
  text = text.replace(/\s+(?:-\s*){1,3}$/i, " ");
  text = text.replace(/-{1,3}\s*$/i, " ");
  return text.replace(/\s+/g, " ").trim();
}

export function inferNodeTypeFromId(value: unknown): string | null {
  const id = String(value ?? "").trim().toLowerCase();
  const match = id.match(/^([a-z][a-z0-9_]*)-/);
  return match?.[1] || null;
}

export const ASTRA = "gpt-6.3-astra";

export const DEFAULT_SETTINGS: ReviewSettings = {
  enabled: true,
  requiredTerms: [],
  forbiddenTerms: [],
  llmEnabled: true,
  llmIncludeImages: true,
  llmPrompt: DEFAULT_LLM_PROMPT,
  llmProtocol: "responses",
  llmModel: "gpt-6.1-sol",
  llmBaseUrl: "https://api.acucompute.com/v1"
};

export function splitTerms(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((term) => String(term).trim()).filter(Boolean);
  }
  return String(value ?? "")
    .split(/[,，\n]/)
    .map((term) => term.trim())
    .filter(Boolean);
}

export function normalizeSettings(
  settings: Partial<ReviewSettings> = {}
): ReviewSettings {
  return {
    enabled: settings.enabled !== false,
    requiredTerms: splitTerms(settings.requiredTerms),
    forbiddenTerms: splitTerms(settings.forbiddenTerms),
    llmEnabled: settings.llmEnabled !== false,
    llmIncludeImages: settings.llmIncludeImages !== false,
    llmPrompt: String(settings.llmPrompt || DEFAULT_LLM_PROMPT)
      .trim()
      .slice(0, MAX_LLM_PROMPT_LENGTH),
    llmProtocol:
      settings.llmProtocol === "chat_completions"
        ? "chat_completions"
        : "responses",
    llmModel: String(settings.llmModel || DEFAULT_SETTINGS.llmModel).trim(),
    llmBaseUrl: String(settings.llmBaseUrl || DEFAULT_SETTINGS.llmBaseUrl)
      .trim()
      .replace(/\/+$/, "")
  };
}

export function hasFocusedOutput(draft: ReviewDraft): boolean {
  return Boolean(draft.outputOverflow || draft.imageMaterials?.some(image => image.role === "focused-node-output") ||
    draft.videoMaterials?.some(video => video.role === "focused-video-output-unbound"));
}

export function reviewDraft(
  draft: ReviewDraft = {},
  settings: Partial<ReviewSettings> = DEFAULT_SETTINGS
): LocalReview {
  const normalized = normalizeSettings(settings);
  const prompt = String(draft.prompt ?? "").trim();
  const issues: ReviewIssue[] = [];
  const suggestions: string[] = [];

  if (!prompt && !draft.videoMaterials?.length && !draft.imageMaterials?.length) {
    issues.push({
      severity: "block",
      code: "empty-prompt",
      title: "提示词为空",
      detail: "没有检测到可审核的提示词。"
    });
    suggestions.push("补充这个节点的核心目标和输入内容。");
  }

  for (const term of normalized.forbiddenTerms) {
    if (term && prompt.toLocaleLowerCase().includes(term.toLocaleLowerCase())) {
      issues.push({
        severity: "block",
        code: "forbidden-term",
        title: `命中团队禁用词：${term}`,
        detail: "请移除或替换该词后再运行。"
      });
    }
  }

  for (const term of !prompt && hasFocusedOutput(draft) ? [] : normalized.requiredTerms) {
    if (term && !prompt.toLocaleLowerCase().includes(term.toLocaleLowerCase())) {
      issues.push({
        severity: "warn",
        code: "missing-required-term",
        title: `缺少团队要求：${term}`,
        detail: "这是提醒，不会阻止本次运行。"
      });
    }
  }

  if (prompt && prompt.length < 12) {
    issues.push({
      severity: "warn",
      code: "short-prompt",
      title: "提示词较短",
      detail: "信息可能不足，结果稳定性可能较低。"
    });
    suggestions.push("补充主体、目标、环境或风格等关键信息。");
  }

  const decision: ReviewDecision = issues.some(
    (issue) => issue.severity === "block"
  )
    ? "block"
    : issues.length
      ? "warn"
      : "allow";

  return {
    decision,
    issues,
    suggestions: [...new Set(suggestions)],
    checkedAt: new Date().toISOString()
  };
}

export function hasReviewContent(draft: ReviewDraft, includeImages: boolean): boolean {
  if (includeImages && (draft.imageMaterials?.length || draft.videoMaterials?.length)) return true;
  // Count actual material, not node IDs, generated labels or template punctuation.
  return [draft.prompt, draft.nodeInfo?.text, ...(draft.textMaterials || [])].some(value => {
    const text = String(value || "").replace(/\{\{\s*image\s*\d+\s*\}\}/gi, "");
    return (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) > 1;
  });
}
