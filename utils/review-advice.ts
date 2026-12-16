export interface ReviewAdvice {
  finding: string;
  next: string;
  input: "references" | "result" | "material" | "text";
  paste?: string;
}

export function splitReviewAdvice(item: string) {
  return item.split(/(?=「问题定位」|【问题定位】)|\n(?=问题定位[：:])/).map(part => part.trim()).filter(Boolean);
}

// Normalize only the comparison keys, never the displayed prompt or evidence.
function comparisonText(text: string) {
  return text.normalize("NFKC").replace(/〇/g, "0").replace(/两/g, "2")
    .replace(/[零一二三四五六七八九]/g, digit => String("零一二三四五六七八九".indexOf(digit)))
    .replace(/(\d?)十(\d?)/g, (_, tens, ones) => `${tens || 1}${ones || 0}`)
    .replace(/\s+/g, (space, offset, source) => /\d/.test(source[offset - 1]) && /\d/.test(source[offset + space.length]) ? " " : "");
}

function positions(text: string) {
  // Grid dimensions describe a layout, not a particular cell of a previous result.
  return text.replace(/\d+[×xX*]\d+(?:宫格|网格|格)?|\d+宫格/g, " ")
    .replace(/([左右][上下])(?:(?:角|方)?的?(?:这|那)?1?格|角)/g, "$1格")
    .match(/[百\d]+(?:行|列|格|秒|帧|宫)|\d{1,2}:\d{2}(?::\d{2})?|[左右][上下]格/g) || [];
}

// Keep the model's evidence and correction replay intact. Only offer a whole
// paste block when its dependencies agree with the proposed next inputs.
export function reviewAdvice(item: string, context: {
  output: boolean; references: boolean; prompt: string; resultIds: string[];
}): ReviewAdvice | null {
  const [detail, paste, ...extra] = item.split(/(?:「可粘贴提示」|【可粘贴提示】|\n可粘贴提示)[：:]?\s*/);
  if (paste === undefined) return null;
  const [finding, action = ""] = detail.split(/(?:「下一步」|【下一步】|\n下一步)[：:]?\s*/);
  const regenerate = /(?:重新生成|重生成|重绘|重新出图)/.test(action) && /原(?:始)?(?:参考)?图|参考图/.test(action);
  const edit = /(?:当前结果|旧成品|结果图|当前成品|旧结果).*(?:局改|局部|底图|编辑|修改)/.test(action);
  const input = regenerate ? "references" : edit ? "result" : /先修/.test(action) ? "material" : "text";
  const advice: ReviewAdvice = { finding: finding.trim(), next: action.trim(), input };
  if (!paste.trim() || extra.length || (edit && regenerate)) return advice;
  if (input === "result") {
    if (!context.output) return advice;
    const withReference = /另带|同时带|附带|配合|加上/.test(action) && !/不(?:再|用|需要)?另带|无需|不带/.test(action);
    if (withReference && !context.references) return advice;
    advice.next = `${action.trim()}（底图为当前结果${withReference ? "，另带原参考图" : "，不另带原参考图"}）`;
  } else {
    if (regenerate && !context.references) return advice;
    const candidate = comparisonText(paste);
    const fixed = new Set(positions(comparisonText(context.prompt)));
    const refersToResult = /旧(?:图|稿|成品|结果)|(?:当前|本轮)(?:图|结果|成品)|结果图|成品图|生成图|(?:修复|修改|调整|删除)(?:该处|此处|这里|那里)|上述位置|此格|该格/.test(candidate) ||
      context.resultIds.some(id => {
        const index = /^image-(\d+)$/.exec(id)?.[1];
        return index && new RegExp(`(?:image|图)[-#]?0*${index}(?!\\d)`, "i").test(candidate);
      });
    if (refersToResult || positions(candidate).some(position => !fixed.has(position))) return advice;
  }
  advice.paste = paste.trim();
  return advice;
}
