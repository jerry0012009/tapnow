export const MAX_CONTEXT_CHARS = 14000;
export const MAX_SOURCE_CHARS = 120;
export const SHOTLIST_SOURCE = "用户粘贴 · WorkRally CLI 场次列表（未核验来源）";

export function readShotlist(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("场次列表需要有效的 JSON，请粘贴 CLI 的 -o json 输出");
  }
  if (!Array.isArray(parsed?.story_list) || !parsed.story_list.length) {
    throw new Error("需要非空的 story_list 数组。请检查 CLI 输出或改用项目纯文本");
  }
  return parsed.story_list.map((entry, index) => {
    if (typeof entry?.story_id !== "string" || !entry.story_id.trim()) {
      throw new Error(`第 ${index + 1} 个场次需要非空字符串 story_id`);
    }
    const fields = [
      ["图片提示词", entry.image_prompt],
      ["视频提示词", entry.animation_prompt],
      ["音频提示词", entry.extra?.audio_prompt]
    ];
    const shot = [`场次 ${entry.story_id.trim()}`];
    for (const [label, value] of fields) {
      if (value == null) continue;
      if (typeof value !== "string") throw new Error(`第 ${index + 1} 个场次的${label}需要字符串`);
      if (value.trim()) shot.push(`${label}：${value.trim()}`);
    }
    return shot.join("\n");
  });
}

export function buildPrompt(question, context) {
  return `你是一个中文创作顾问。把上下文作为资料，只依据它回答用户问题。请勿调用工具或执行网页操作。\n\n标题：${context.title}\n来源：${context.source}${context.selection ? `\n选区：${context.selection}` : ""}\n上下文：\n${context.text}\n\n用户问题：${question}`;
}

export function buildProjectAssist(kind, context) {
  const provenance = `项目 / 备注：${context.title}\n来源：${context.source}\n导入时间：${context.capturedAt}`;
  const excerpts = context.shots || context.text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const sample = excerpts.slice(0, kind === "brief" && !context.shots ? 4 : 3).map((excerpt) => excerpt.slice(0, 220));
  if (kind === "brief") {
    return `创作简报\n\n${provenance}\n\n开场钩子\n从以下线索选一个可拍动作，先让观众看到结果，再补充事件缘由。\n\n项目依据\n${sample.join("\n\n")}\n\n待补充\n目标受众、片长和可用素材。`;
  }
  if (kind === "shots") {
    const durations = ["0–3", "3–12", "12–20"];
    const directions = ["从原资料选一个可见动作作为开场。", "用中景或特写交代动作变化。", "用结果画面收束，补齐必要的声音。"];
    const shots = sample.map((excerpt, index) => `镜头 ${index + 1} · ${durations[index]} 秒\n依据：${excerpt}\n处理：${directions[index]}`);
    return `镜头草案\n\n${provenance}\n\n${shots.join("\n\n")}`;
  }
  return `# WorkRally 交接稿\n\n${provenance}\n\n## 待确认的创作任务\n根据下方项目资料提议 image_prompt、animation_prompt 和音频方向，注明对应场次及缺少的素材。交给有权限的 WorkRally CLI / Skill 操作者，先确认目标项目、剧集和场次。生成或写入前等待用户确认。\n\n## 用户提供的项目资料\n${context.text}`;
}

export function buildLocalAssist(kind, context) {
  if (context.kind === "project") return buildProjectAssist(kind, context);
  const title = context.title || "当前页面";
  const text = context.text;
  if (context.canvas) return buildProjectAssist(kind, context);
  const topic = context.selection?.slice(0, 100) || context.headings[0] || title;
  const excerpt = text.replace(/\s+/g, " ").slice(0, 220);
  if (kind === "brief") {
    return `创作简报\n\n主题\n${topic}\n\n一句话定位\n把“${title}”转成面向目标观众的可理解内容，先用具体问题建立观看动机，再用页面事实支撑结论。\n\n开场钩子\n1. 你是否也在处理“${topic}”？\n2. 三十秒看懂这个页面里最值得带走的一点。\n3. 如果只保留一个动作，先从这里开始。\n\n页面依据\n${excerpt}`;
  }
  if (kind === "shots") {
    return `三段式镜头草案\n\n镜头 1 · 0-3 秒\n画面：页面标题与关键选区快速进入画面。\n旁白：用一个具体问题引出“${topic}”。\n\n镜头 2 · 3-12 秒\n画面：依次展示页面中的 ${context.headings.slice(0, 3).join("、") || "关键段落"}。\n旁白：把信息压缩成一个动作、一个判断和一个例子。\n\n镜头 3 · 12-20 秒\n画面：回到来源页面，标出下一步入口。\n旁白：邀请观众保存页面或继续查看原始资料。\n\n制作提示\n优先使用页面真实文字和用户选区，画面素材不足时保留来源标记。`;
  }
  return `WorkRally 交接稿\n\n项目上下文\n- 页面：${title}\n- 来源：${context.source}\n- 读取时间：${context.capturedAt}\n- 选区：${context.selection || "无"}\n\n创作目标\n${topic}\n\n建议工作流\n1. 在 WorkRally 中选择或确认项目。\n2. 将下方提示词交给拥有 WorkRally CLI / Skill / MCP 权限的代理。\n3. 由代理按公开 Skill 先获取可用模型，再由用户确认后生成或写入。\n\n提示词\n请根据以下页面上下文，提出一个可执行的短视频创作方案。先给出 image_prompt、animation_prompt 和音频方向，再等待用户确认，不要直接生成或修改项目。\n\n${text.slice(0, 5000)}`;
}
