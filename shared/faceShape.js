/**
 * faceShape.js —— 脸型几何特征提取 + 脸型分类 + 协调度评分
 *
 * 纯函数模块，不依赖 DOM / Node API，
 * 前端（浏览器 ES Module）与后端（Node）共用同一份代码。
 *
 * 输入：MediaPipe FaceLandmarker 输出的 478 个归一化关键点
 * 输出：可解释的几何指标、脸型类别、0-100 协调度评分
 *
 * 设计原则：所有结论都要能回溯到具体指标，
 * 这是「评分可解释」的基础，也是报告里「特征提取」章节的依据。
 */

// ---------------------------------------------------------------- 关键点索引
// MediaPipe Face Mesh 标准索引（左右对称）
export const LM = {
  foreheadTop: 10, // 额头最高点（发际线附近，头发遮挡时会被拉高）
  chin: 152, // 下巴最低点
  cheekL: 234, // 左侧颧弓最宽点
  cheekR: 454, // 右侧颧弓最宽点
  // 额角点：位于上额两侧、眉尾上方。不用 103/332（发际线顶端），
  // 因为刘海/头发遮挡时该处轮廓会明显内收，导致"额头偏窄"的误判。
  foreheadL: 251,
  foreheadR: 21,
  jawL: 172, // 左侧下颌角
  jawR: 397, // 右侧下颌角
  jawUpperL: 58, // 左侧下颌升支
  jawUpperR: 288, // 右侧下颌升支
  // 下巴两侧靠下的轮廓点（比 148/377 更能反映下巴宽度，148/377 过于贴近下巴尖）
  chinL: 400,
  chinR: 176,
  noseBridge: 168, // 鼻梁根部（用于估算中线与中下面部高度）
  noseTip: 1, // 鼻尖
};

// 脸轮廓（用于前端绘制轮廓线）
export const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
  152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];

// ---------------------------------------------------------------- 脸型定义
export const FACE_TYPES = {
  oval: { name: '鹅蛋脸', desc: '脸长宽比适中，颧骨最宽、下颌渐收，轮廓线条柔和' },
  round: { name: '圆脸', desc: '脸长宽比接近 1，额头与下颌宽度接近，脸颊饱满' },
  square: { name: '方形脸', desc: '下颌角明显、下颌宽度接近颧骨宽度，下巴较方' },
  long: { name: '长脸', desc: '脸长宽比偏大，中庭偏长，横向宽度相对不足' },
  heart: { name: '心形脸', desc: '额头较宽、颧骨饱满，下颌与下巴明显收窄' },
  diamond: { name: '菱形脸', desc: '颧骨最宽，额头与下颌均偏窄，轮廓呈菱形' },
};

// ---------------------------------------------------------------- 基础几何
function toPx(landmarks, imgW, imgH) {
  return landmarks.map((p) => ({ x: p.x * imgW, y: p.y * imgH, z: (p.z || 0) * imgW }));
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** 夹角 ∠ABC（度） */
function angleDeg(a, b, c) {
  const v1 = { x: a.x - b.x, y: a.y - b.y };
  const v2 = { x: c.x - b.x, y: c.y - b.y };
  const dot = v1.x * v2.x + v1.y * v2.y;
  const n = Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y) || 1;
  return (Math.acos(Math.max(-1, Math.min(1, dot / n))) * 180) / Math.PI;
}

/**
 * 由关键点计算几何指标。所有比值都与图片缩放无关。
 * @param {Array<{x:number,y:number,z?:number}>} landmarks 归一化关键点
 * @param {number} imgW 图片宽（像素）
 * @param {number} imgH 图片高（像素）
 */
export function extractMetrics(landmarks, imgW, imgH) {
  if (!landmarks || landmarks.length < 400) {
    throw new Error('关键点数量不足，无法分析');
  }
  const p = toPx(landmarks, imgW, imgH);

  const faceLength = dist(p[LM.foreheadTop], p[LM.chin]);
  const cheekWidth = dist(p[LM.cheekL], p[LM.cheekR]);
  const foreheadWidth = dist(p[LM.foreheadL], p[LM.foreheadR]);
  const jawWidth = dist(p[LM.jawL], p[LM.jawR]);
  const chinWidth = dist(p[LM.chinL], p[LM.chinR]);
  // 中下面部高度：鼻梁根到下巴。几乎不受刘海影响，可作为脸长的稳健替代
  const lowerFaceLength = dist(p[LM.noseBridge], p[LM.chin]);

  // 下颌角内侧夹角：颧弓点 - 下颌角 - 下巴。
  // 注意方向：数值越小说明下颌角越外凸、转折越急（偏方）；
  //          数值越大说明下颌线越平缓（偏尖/偏圆滑）。
  const jawAngleL = angleDeg(p[LM.cheekL], p[LM.jawL], p[LM.chin]);
  const jawAngleR = angleDeg(p[LM.cheekR], p[LM.jawR], p[LM.chin]);
  // 下巴尖处夹角：下巴越宽越接近直线，数值越大（仅作参考指标，不参与分类）
  const chinAngle = angleDeg(p[LM.chinL], p[LM.chin], p[LM.chinR]);

  // 左右对称度：中线（鼻梁-下巴）到左右对应点的距离差异
  const midX = (p[LM.noseBridge].x + p[LM.chin].x) / 2;
  const symL = Math.abs(p[LM.cheekL].x - midX);
  const symR = Math.abs(p[LM.cheekR].x - midX);
  const symmetry = 1 - Math.abs(symL - symR) / (symL + symR || 1);

  const m = {
    faceLength: round(faceLength),
    cheekWidth: round(cheekWidth),
    foreheadWidth: round(foreheadWidth),
    jawWidth: round(jawWidth),
    chinWidth: round(chinWidth),
    lowerFaceLength: round(lowerFaceLength),
    lengthWidthRatio: round(faceLength / cheekWidth, 3),
    lowerFaceRatio: round(lowerFaceLength / cheekWidth, 3),
    foreheadCheekRatio: round(foreheadWidth / cheekWidth, 3),
    jawCheekRatio: round(jawWidth / cheekWidth, 3),
    chinCheekRatio: round(chinWidth / cheekWidth, 3),
    jawAngle: round((jawAngleL + jawAngleR) / 2, 1),
    chinAngle: round(chinAngle, 1),
    symmetry: round(symmetry, 3),
  };
  return m;
}

function round(v, n = 1) {
  const k = 10 ** n;
  return Math.round(v * k) / k;
}

// ---------------------------------------------------------------- 脸型分类
/**
 * 模糊匹配打分：每种脸型给出一组「理想区间」，
 * 指标落在区间内得满分，偏离越远扣分越多，最后取总分最高者。
 * 优点：结论可解释、不会出现"硬阈值"导致的跳变。
 *
 * ⚠️ 区间为经验初值（参考人体测量学常见比例），尚未用标注样本校准。
 *    组员任务：收集 50-100 张标注脸型的照片，用 tools/extract_landmarks.py
 *    批量导出指标后重新拟合区间，再回来改这里。
 */
const PROFILES = {
  oval: { lengthWidthRatio: [1.3, 1.5], jawCheekRatio: [0.72, 0.86], foreheadCheekRatio: [0.86, 1.0], jawAngle: [125, 148], chinCheekRatio: [0.25, 0.42] },
  round: { lengthWidthRatio: [1.0, 1.25], jawCheekRatio: [0.84, 1.0], foreheadCheekRatio: [0.85, 1.0], jawAngle: [118, 145], chinCheekRatio: [0.3, 0.5] },
  square: { lengthWidthRatio: [1.15, 1.4], jawCheekRatio: [0.88, 1.02], foreheadCheekRatio: [0.88, 1.02], jawAngle: [100, 125], chinCheekRatio: [0.38, 0.6] },
  long: { lengthWidthRatio: [1.5, 1.9], jawCheekRatio: [0.72, 0.9], foreheadCheekRatio: [0.82, 1.0], jawAngle: [125, 150], chinCheekRatio: [0.25, 0.45] },
  heart: { lengthWidthRatio: [1.2, 1.5], jawCheekRatio: [0.6, 0.76], foreheadCheekRatio: [0.94, 1.08], jawAngle: [145, 172], chinCheekRatio: [0.15, 0.32] },
  diamond: { lengthWidthRatio: [1.25, 1.55], jawCheekRatio: [0.6, 0.78], foreheadCheekRatio: [0.72, 0.86], jawAngle: [140, 168], chinCheekRatio: [0.18, 0.35] },
};

// 各指标对分类的权重
const WEIGHTS = { lengthWidthRatio: 3, jawCheekRatio: 2.5, foreheadCheekRatio: 2, jawAngle: 1.5, chinCheekRatio: 1 };

function rangeScore(value, [lo, hi]) {
  if (value >= lo && value <= hi) return 1;
  const span = hi - lo || 1;
  const d = value < lo ? lo - value : value - hi;
  // 偏离一个区间宽度时得分降到 0
  return Math.max(0, 1 - d / span);
}

/**
 * 协调度评分用的柔和衰减：区间内满分，偏离后按高斯曲线下降。
 * 相比 rangeScore 不会因为"差一点点"就归零，更符合"协调度"的主观感受。
 */
function softRangeScore(value, [lo, hi]) {
  if (value >= lo && value <= hi) return 1;
  const span = hi - lo || 1;
  const d = value < lo ? lo - value : value - hi;
  const t = d / (1.5 * span);
  return Math.exp(-(t * t));
}

export function classify(metrics) {
  const scores = {};
  for (const [type, profile] of Object.entries(PROFILES)) {
    let total = 0;
    let weightSum = 0;
    for (const [key, range] of Object.entries(profile)) {
      const w = WEIGHTS[key] || 1;
      total += rangeScore(metrics[key], range) * w;
      weightSum += w;
    }
    scores[type] = round((total / weightSum) * 100, 1);
  }
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  return {
    type: ranked[0][0],
    name: FACE_TYPES[ranked[0][0]].name,
    desc: FACE_TYPES[ranked[0][0]].desc,
    confidence: ranked[0][1],
    scores,
    runnerUp: { type: ranked[1][0], name: FACE_TYPES[ranked[1][0]].name, score: ranked[1][1] },
  };
}

// ---------------------------------------------------------------- 协调度评分
/**
 * 协调度评分（0-100）：与「标准脸型比例」的接近程度。
 * 每一项单独计分并给出评语，前端逐条展示，避免"黑箱打分"。
 */
const IDEAL = [
  {
    key: 'lengthWidthRatio',
    label: '脸长宽比',
    ideal: [1.3, 1.45],
    weight: 30,
    unit: '',
    good: '脸长宽比例协调',
    bad: (v) => (v < 1.3 ? '脸偏短、横向偏宽，容易显圆' : '脸偏长、横向偏窄，容易显瘦长'),
  },
  {
    key: 'jawCheekRatio',
    label: '下颌/颧骨宽度比',
    ideal: [0.74, 0.86],
    weight: 25,
    unit: '',
    good: '下颌收窄自然，轮廓线条柔和',
    bad: (v) => (v < 0.74 ? '下颌收窄明显，脸型偏尖' : '下颌偏宽，下颌角存在感强'),
  },
  {
    key: 'foreheadCheekRatio',
    label: '额头/颧骨宽度比',
    ideal: [0.88, 1.0],
    weight: 20,
    unit: '',
    good: '额头与颧骨宽度协调',
    bad: (v) => (v < 0.88 ? '额头偏窄，颧骨相对突出' : '额头偏宽，上庭存在感强'),
  },
  {
    key: 'jawAngle',
    label: '下颌角内侧夹角',
    ideal: [125, 148],
    weight: 15,
    unit: '°',
    good: '下颌线过渡自然',
    bad: (v) => (v < 125 ? '下颌角外凸明显，脸型偏方' : '下颌线过于平缓，脸型偏尖'),
  },
  {
    key: 'symmetry',
    label: '左右对称度',
    ideal: [0.93, 1.0],
    weight: 10,
    unit: '',
    good: '左右基本对称',
    bad: () => '左右存在一定不对称（可能受拍摄角度影响）',
  },
];

export function scoreFace(metrics) {
  const breakdown = [];
  let total = 0;
  for (const item of IDEAL) {
    const v = metrics[item.key];
    const s = softRangeScore(v, item.ideal);
    const got = s * item.weight;
    total += got;
    breakdown.push({
      key: item.key,
      label: item.label,
      value: v,
      unit: item.unit,
      ideal: `${item.ideal[0]} – ${item.ideal[1]}`,
      weight: item.weight,
      score: round(got, 1),
      comment: s >= 0.9 ? item.good : item.bad(v),
    });
  }
  return {
    total: Math.round(total),
    level: total >= 85 ? '协调度较高' : total >= 70 ? '协调度良好' : total >= 55 ? '协调度中等' : '协调度偏低',
    breakdown,
  };
}

/** 一句话摘要，供提示词与界面使用 */
export function describeMetrics(metrics, cls) {
  return (
    `脸长宽比 ${metrics.lengthWidthRatio}，中下面部高度/颧骨宽 ${metrics.lowerFaceRatio}，` +
    `额头/颧骨宽度比 ${metrics.foreheadCheekRatio}，` +
    `下颌/颧骨宽度比 ${metrics.jawCheekRatio}，下巴/颧骨宽度比 ${metrics.chinCheekRatio}，` +
    `下颌角角度 ${metrics.jawAngle}°，左右对称度 ${metrics.symmetry}。` +
    `判定为${cls.name}（匹配度 ${cls.confidence}%）。`
  );
}

/** 一步完成：关键点 → 指标 + 脸型 + 评分 */
export function analyzeLandmarks(landmarks, imgW, imgH) {
  const metrics = extractMetrics(landmarks, imgW, imgH);
  const shape = classify(metrics);
  const score = scoreFace(metrics);
  return { metrics, shape, score, summary: describeMetrics(metrics, shape) };
}
