/**
 * 脸型算法自测（无需网络、无需模型文件）。
 * 运行：npm test
 *
 * 做法：构造已知脸型的"合成关键点"，验证分类与评分是否符合预期。
 * 这类测试也是组员后续调整阈值时的回归保护——改区间后先跑一遍。
 */
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { analyzeLandmarks, classify, extractMetrics } from '../shared/faceShape.js';

const W = 1000;
const H = 1000;

/**
 * 合成一张脸的关键点。
 * @param {object} o
 * @param {number} o.length   脸长（像素）
 * @param {number} o.cheek    颧骨宽
 * @param {number} o.forehead 额头宽
 * @param {number} o.jaw      下颌宽
 * @param {number} o.chin     下巴宽
 * @param {number} [o.jawY]   下颌角相对高度（0=顶 1=下巴），越靠下下巴越方
 */
function makeFace({ length, cheek, forehead, jaw, chin, jawY = 0.78 }) {
  const pts = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  const set = (i, x, y) => {
    pts[i] = { x: x / W, y: y / H, z: 0 };
  };
  const cx = 500;
  const top = 100;
  set(10, cx, top); // 额头最高点
  set(152, cx, top + length); // 下巴
  set(234, cx - cheek / 2, top + length * 0.43); // 左颧骨
  set(454, cx + cheek / 2, top + length * 0.43); // 右颧骨
  set(251, cx - forehead / 2, top + length * 0.18); // 左额角
  set(21, cx + forehead / 2, top + length * 0.18); // 右额角
  set(172, cx - jaw / 2, top + length * jawY); // 左下颌角
  set(397, cx + jaw / 2, top + length * jawY); // 右下颌角
  set(148, cx - chin / 2, top + length * 0.99); // 下巴左（贴近下巴尖）
  set(377, cx + chin / 2, top + length * 0.99); // 下巴右
  set(400, cx - chin / 2, top + length * 0.96); // 下巴两侧靠下（算法使用）
  set(176, cx + chin / 2, top + length * 0.96);
  set(168, cx, top + length * 0.3); // 鼻梁根
  set(1, cx, top + length * 0.5); // 鼻尖
  return pts;
}

const cases = [
  { name: '圆脸', expect: 'round', face: { length: 550, cheek: 500, forehead: 470, jaw: 440, chin: 200, jawY: 0.8 } },
  { name: '鹅蛋脸', expect: 'oval', face: { length: 680, cheek: 500, forehead: 460, jaw: 400, chin: 170, jawY: 0.76 } },
  { name: '方形脸', expect: 'square', face: { length: 640, cheek: 500, forehead: 470, jaw: 460, chin: 240, jawY: 0.86 } },
  { name: '长脸', expect: 'long', face: { length: 850, cheek: 500, forehead: 450, jaw: 410, chin: 180, jawY: 0.78 } },
  { name: '心形脸', expect: 'heart', face: { length: 660, cheek: 500, forehead: 490, jaw: 340, chin: 120, jawY: 0.72 } },
  { name: '菱形脸', expect: 'diamond', face: { length: 680, cheek: 500, forehead: 400, jaw: 350, chin: 130, jawY: 0.74 } },
];

let failed = 0;
console.log('== 合成脸型分类测试 ==');
for (const c of cases) {
  const lm = makeFace(c.face);
  const { shape, score, metrics } = analyzeLandmarks(lm, W, H);
  const ok = shape.type === c.expect;
  if (!ok) failed++;
  console.log(
    `${ok ? '✅' : '❌'} ${c.name} → 判定 ${shape.name}（${shape.confidence}%）` +
      ` 长宽比 ${metrics.lengthWidthRatio} 额头比 ${metrics.foreheadCheekRatio} 下颌比 ${metrics.jawCheekRatio}` +
      ` 协调度 ${score.total}`,
  );
  assert.ok(metrics.symmetry > 0.95, '对称的人脸应对称度接近 1');
}

// 比例与缩放无关
{
  const lm = makeFace(cases[1].face);
  const a = extractMetrics(lm, W, H);
  const b = extractMetrics(lm, W * 2, H * 2);
  assert.equal(a.lengthWidthRatio, b.lengthWidthRatio, '比例指标不应随图片尺寸变化');
  assert.equal(a.jawCheekRatio, b.jawCheekRatio);
  console.log('✅ 比例指标与图片缩放无关');
}

// 关键点不足时应抛错
{
  assert.throws(() => extractMetrics(new Array(10).fill({ x: 0, y: 0 }), W, H));
  console.log('✅ 关键点不足时正确报错');
}

// 可选：用真实关键点做一次冒烟验证（需要先用 tools/extract_landmarks.py 导出）
const real = process.env.REAL_LANDMARKS;
if (real && existsSync(real)) {
  const d = JSON.parse(readFileSync(real, 'utf8'));
  const r = analyzeLandmarks(d.landmarks, d.width, d.height);
  console.log('\n== 真实关键点 ==');
  console.log(`脸型 ${r.shape.name}（${r.shape.confidence}%） 协调度 ${r.score.total}`);
  console.log(r.summary);
}

if (failed) {
  console.error(`\n有 ${failed} 个用例未通过，请检查 shared/faceShape.js 中的区间设定`);
  process.exit(1);
}
console.log('\n全部通过');
