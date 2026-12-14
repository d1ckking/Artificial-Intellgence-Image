/**
 * 提示词模板。集中放在这里，方便组员做提示词工程对比实验。
 * 改动提示词前请先跑通 tests/ 与 /api/analyze，确认输出 JSON 结构不变。
 */
import { FACE_TYPES } from '../../shared/faceShape.js';

export const RECOMMEND_SYSTEM = `你是一位专业的形象设计师，擅长根据脸型几何特征与真人照片推荐发型。
你会同时看到用户的照片和算法测得的几何指标：指标是客观依据，照片用于观察五官、气质与发量等指标之外的信息。
请严格只输出一个 JSON 对象，不要输出任何额外说明文字。JSON 结构如下：
{
  "description": "用 2-3 句话描述用户脸型特征与整体观感",
  "recommendations": [
    { "name": "发型名称", "reason": "为什么适合该脸型（要引用具体指标或照片中的特征）", "styling": "打理要点" }
  ],
  "avoid": [
    { "name": "应避免的发型", "reason": "不适合的原因" }
  ]
}
要求：recommendations 恰好 3 条，avoid 恰好 2 条；理由必须结合给定的量化指标或照片中可见的特征，不要空泛夸奖。`;

export function buildRecommendUserPrompt({ metrics, shape, score, library, crossCheck }) {
  const libText = library
    .map((h) => `- ${h.name}：适合[${h.suit.map((t) => FACE_TYPES[t].name).join('、')}]，${h.desc}`)
    .join('\n');
  const crossText = crossCheck && crossCheck.faceType
    ? `\n- 另一个多模态模型独立判断的脸型：${FACE_TYPES[crossCheck.faceType]?.name || crossCheck.faceType}（依据：${crossCheck.reason || '未说明'}）` +
      `\n  若与几何算法的判定不一致，请在 description 中说明可能原因，但推荐仍以几何指标为主。`
    : '';
  return `用户脸型分析结果：
- 判定脸型：${shape.name}（匹配度 ${shape.confidence}%），次要倾向：${shape.runnerUp.name}
- 协调度评分：${score.total}/100（${score.level}）
- 量化指标：
  · 脸长宽比 ${metrics.lengthWidthRatio}（标准 1.30–1.45）
  · 中下面部高度/颧骨宽 ${metrics.lowerFaceRatio}
  · 额头/颧骨宽度比 ${metrics.foreheadCheekRatio}（标准 0.88–1.00）
  · 下颌/颧骨宽度比 ${metrics.jawCheekRatio}（标准 0.74–0.86）
  · 下巴/颧骨宽度比 ${metrics.chinCheekRatio}（参考 0.25–0.45）
  · 下颌角内侧夹角 ${metrics.jawAngle}°（标准 125–148，越小下颌角越外凸偏方，越大越平缓偏尖）
  · 左右对称度 ${metrics.symmetry}${crossText}

可选发型库（可从中挑选，也可提出库外发型，但名称需具体）：
${libText}

请根据以上数据与照片给出推荐。`;
}

/** 视觉模型交叉校验（可选）：让多模态模型独立判断脸型，与几何算法结果比对 */
export const VISION_CHECK_SYSTEM =
  '你是人脸形态分析助手。请判断照片中人物的脸型类别，并只输出 JSON：{"faceType":"oval|round|square|long|heart|diamond","reason":"依据"}';

export function buildVisionUserPrompt() {
  return '请判断这张照片中人物的脸型属于哪一类（oval 鹅蛋 / round 圆 / square 方 / long 长 / heart 心形 / diamond 菱形），并说明依据。';
}

/** 图像编辑提示词：强调保持身份与背景不变，只改发型 */
export function buildEditPrompt(hairstylePrompt) {
  return (
    `保持照片中人物的面部特征、五官、身份、表情、姿态、服装和背景完全不变，` +
    `只改变发型：${hairstylePrompt}。写实摄影风格，光线与原图一致，发丝细节自然，不要改变脸型，不要添加文字或水印。`
  );
}

/** 兜底文生图提示词（当前策略已关闭兜底，留作备用：文生图画不出本人脸，只能做参考图） */
export function buildFallbackPrompt(hairstylePrompt, shapeName) {
  return `一位亚洲年轻人的正面半身肖像，${shapeName}，${hairstylePrompt}，室内自然光，写实摄影风格，高清细节`;
}
