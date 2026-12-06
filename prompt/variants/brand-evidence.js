import { INSTRUCTIONS } from "../../extension/lib/ad-instructions.js";

const ORIGINAL_SCHEMA =
  '{"topic":"30字内视频主题","blocks":[{"start":11,"end":20,"type":"ad","subject":"品牌","confidence":0.95,"reason":"推广证据"}]}';
const EVIDENCE_SCHEMA =
  '{"topic":"30字内视频主题","blocks":[{"start":11,"end":20,"type":"ad","subject":"广告对象","confidence":0.95,"reason":"推广证据","brand_name":"具体品牌名","brand_kind":"commercial","brand_cue_ids":[15]}]}';

// Experimental protocol only. The runtime parser/cache identity remains at v6.
export const BRAND_EVIDENCE_PROMPT = `${INSTRUCTIONS.replace(ORIGINAL_SCHEMA, EVIDENCE_SCHEMA)}

每个广告候选都要额外填写可由程序核对的品牌证据：
1. brand_name：该段字幕实际出现的具体品牌、厂商、店铺或平台专名。采用字幕原文的名称；名称跨相邻字幕时可以连起来。品类、产品功能、泛称、指代属于名称证据缺失，此时填null。
2. brand_kind：只能为commercial、fictional、generic、unknown之一。
   commercial表示面向视频观众推广的现实商业品牌或商家；fictional表示影视、小说、游戏世界中的虚构组织、商店、服务或交易；generic表示只有商品品类或代词；unknown表示归属证据不足。
   角色之间的赠送、交易与故事内的优惠属于剧情，具有具体名字的虚构服务仍为fictional。游戏道具、游戏内货币和机制按视频正文判断。用剧情演绎向观众推广现实赞助商的片段，可填写commercial。
3. brand_cue_ids：包含brand_name原文的字幕编号数组，编号来自当前广告段，按顺序填写1至8项。名称跨字幕时填写所有相邻编号。brand_name为null时填空数组。
subject仍用于描述候选推广对象，与brand_name分别填写。例如“某品牌酒”“这款饮料”“凉席”等可描述商品，具体品牌缺失时brand_name为null、brand_kind为generic、brand_cue_ids为空数组。
候选的证据缺失情况如实填写，由程序统一验收这些字段。每个候选都包含上述三个字段。
品牌证据用于核对推广对象，广告边界仍覆盖完整的连续引入和推广过程，起点可以早于品牌首次出现。`;

export const BRAND_EVIDENCE_REFINED_PROMPT = `${BRAND_EVIDENCE_PROMPT}

填写品牌前，先通读该广告候选的全部字幕，找到赞助方、出品方、商家或导购平台的专名。优先使用这些主体名称，商品类型和昵称作为subject描述。
例如相邻字幕分别为“这是海”和“岚家居送来的凉席”，品牌原文为“海岚家居”，brand_cue_ids填写这两条连续字幕的编号；“凉席”是商品类型。名称跨相邻字幕时先合并核对，保留前后完整的专名。
brand_name只摘取专名本身，介绍性的“的”“科幻”“旗下”等修饰语保留在字幕或subject中。具体专名自带的文字保持原样。

最终逐段复核边界：
1. 一句品牌口号结束后，紧接着的正常正文从下一条字幕开始另分body段。广告结束编号截止在口号本身。
2. 广告中途恢复的正文保留为body，后续推广另分ad段。广告品牌证据核对和边界核对分别执行。
3. 广告开始前连续引出购买需求的语句仍保留在同一广告段。各段边界依照正文与推广的转换确定。`;
