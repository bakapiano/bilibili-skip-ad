import { INSTRUCTIONS } from "../../extension/lib/ad-instructions.js";

export const ORDINARY_INTERACTION_VARIANT = "ordinary-interaction-v1";
export const ORDINARY_INTERACTION_RULES = String.raw`- 普通的点赞、投币、收藏、关注作者账号、转发、评论、订阅频道、催更和更新预告，均按正文保留，不标记为广告；即使单独成段或与视频主题无关，也不构成商业广告。

普通互动不包括商品购买、付费会员、课程报名等商业推广；这些内容仍按上述四项条件判断，不因同时出现点赞、关注等话术而豁免。`;

const INSERT_AFTER = "- 与主线相关的举例、比较、类比、玩笑和相关视频推荐。";
if (INSTRUCTIONS.split(INSERT_AFTER).length !== 2) {
  throw new Error("生产提示词正文保护段已变化，请重新检查普通互动候选的插入位置。");
}

// Local candidate only: the runtime v6 prompt and shared-cache identity stay unchanged.
export const ORDINARY_INTERACTION_PROMPT = INSTRUCTIONS.replace(
  INSERT_AFTER,
  `${INSERT_AFTER}\n${ORDINARY_INTERACTION_RULES}`,
);
