import { INSTRUCTIONS } from "../../extension/lib/ad-instructions.js";

// Reuse the existing brand/subject field and all original segmentation instructions.
export const NONE_BRAND_PROMPT = `${INSTRUCTIONS}

每个广告候选的subject填写你识别到的具体品牌名称。识别不出具体品牌名称时，subject填写字符串"none"，并保留该候选的广告区间。
程序仅过滤subject为"none"的候选；其余候选保留。广告区间继续按上述边界规则划分。`;
