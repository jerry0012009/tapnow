import assert from "node:assert/strict";
import test from "node:test";
import { reviewAdvice, splitReviewAdvice } from "../utils/review-advice";

const context = { references: true, output: true, prompt: "保持物件数量", resultIds: ["image-2"] };
const regenerate = (text: string) => `「问题定位」旧成品第4格矛盾\n「下一步」只用原参考图重生成\n「可粘贴提示」${text}`;

test("the next input determines whether a whole paste block is usable", () => {
  const valid = "桌上只保留一只杯子。";
  for (const bad of ["修复旧成品第4格。", "移除第2行第3格多余人物", "修复该处", "修复图2", "修改 Image 2", "调整 00:01:03"]) {
    const advice = reviewAdvice(regenerate(bad), context)!;
    assert.equal(advice.input, "references");
    assert.match(advice.finding, /第4格/);
    assert.equal(advice.paste, undefined);
  }
  assert.equal(reviewAdvice(regenerate(valid), context)?.paste, valid);
  assert.equal(reviewAdvice(regenerate(valid), { ...context, references: false })?.paste, undefined);
  const fixed = "第3格保留一只杯子。";
  assert.equal(reviewAdvice(regenerate(fixed), { ...context, prompt: fixed })?.paste, fixed);
});

test("regeneration compares normalized image numbers and positions without rewriting the prompt", () => {
  for (const bad of ["照图二（本轮成品）的布局摆放杯子。", "照图二的布局摆放杯子。", "删除右下那格多出来的杯子。", "修复第４格的遮挡。", "删除左上角的那一格。", "调整 ００：０２"]) {
    assert.equal(reviewAdvice(regenerate(bad), context)?.paste, undefined, bad);
  }
  assert.equal(reviewAdvice(regenerate("照图十二构图"), { ...context, resultIds: ["image-12"] })?.paste, undefined);
  for (const valid of ["保持图一的构图和灯光。", "保持图１２的构图。", "按３×３格布局。", "保持九宫格版式。", "保持 3×3 九宫格。"]) {
    assert.equal(reviewAdvice(regenerate(valid), context)?.paste, valid);
  }
  const fixed = { ...context, prompt: "九宫格，第四格保持留白，右下格放杯子。" };
  const allowed = "第４格留白，右下那格放一只杯子。";
  assert.equal(reviewAdvice(regenerate(allowed), fixed)?.paste, allowed);
  assert.equal(reviewAdvice(regenerate("修改第4格"), { ...context, prompt: "第十四格" })?.paste, undefined);
});

test("separate findings and keep a position only with the selected editing base", () => {
  const edit = "「问题定位」遮挡\n「下一步」基于当前结果局改，以旧成品为底图\n「可粘贴提示」第3格人物向左移动。";
  const parts = splitReviewAdvice(regenerate("保持空间关系") + "\n" + edit);
  assert.equal(parts.length, 2);
  assert.equal(reviewAdvice(parts[1], context)?.input, "result");
  assert.match(reviewAdvice(parts[1], context)!.paste!, /第3格/);
  assert.equal(reviewAdvice(edit, { ...context, output: false })?.paste, undefined);
});
