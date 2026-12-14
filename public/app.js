/**
 * FaceFit 前端主逻辑。
 *
 * 流程：
 *   1. 浏览器本地运行 MediaPipe FaceLandmarker，提取 478 个人脸关键点
 *   2. 用 shared/faceShape.js 计算几何指标 → 脸型分类 → 协调度评分（全部可解释）
 *   3. 把指标发给后端 /api/analyze，由大模型生成脸型描述与发型推荐
 *   4. 用户确认某款发型后，提交 /api/generate 生成效果图并提供下载
 */
import { FaceLandmarker, FilesetResolver } from '/vendor/mediapipe/vision_bundle.mjs';
import { analyzeLandmarks, FACE_TYPES, FACE_OVAL, LM } from '/shared/faceShape.js';

const $ = (id) => document.getElementById(id);
const MAX_SIDE = 1024; // 上传前统一缩放，避免 base64 过大

const state = {
  landmarker: null,
  analysis: null, // { metrics, shape, score, summary }
  analysisId: null,
  imageDataUrl: null,
  recommendations: [],
  selected: null,
  pollTimer: null,
};

// ---------------------------------------------------------------- 模型加载
async function initLandmarker() {
  const el = $('modelStatus');
  try {
    const fileset = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
    state.landmarker = await FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: '/models/face_landmarker.task' },
      runningMode: 'IMAGE',
      numFaces: 1,
      outputFaceBlendshapes: false,
    });
    el.textContent = '人脸关键点模型已就绪（本地运行）';
    el.classList.add('ok');
  } catch (e) {
    el.textContent = `模型加载失败：${e.message}`;
    el.classList.add('err');
    showAlert('uploadAlert', `人脸关键点模型加载失败，请确认 /vendor/mediapipe 与 /models 目录完整。${e.message}`);
  }
}

// ---------------------------------------------------------------- 工具
function showAlert(id, text, type = 'error') {
  const el = $(id);
  el.textContent = text;
  el.classList.remove('hidden', 'info');
  if (type === 'info') el.classList.add('info');
}

function hideAlert(id) {
  $(id).classList.add('hidden');
}

function setStep(n) {
  document.querySelectorAll('.step').forEach((el) => {
    const s = Number(el.dataset.step);
    el.classList.toggle('active', s === n);
    el.classList.toggle('done', s < n);
  });
}

/**
 * 统一的 POST 封装。
 * 如果服务端开启了访问口令（401 + needCode），提示输入一次并保存在会话里重试。
 */
async function apiPost(path, body) {
  const headers = { 'Content-Type': 'application/json' };
  const code = sessionStorage.getItem('facefit_code');
  if (code) headers['X-Access-Code'] = code;

  const res = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const data = await res.json();
  if (res.status === 401 && data.needCode) {
    const input = window.prompt('该服务需要访问口令，请输入：');
    if (!input) throw new Error('需要访问口令才能使用大模型功能');
    sessionStorage.setItem('facefit_code', input);
    return apiPost(path, body);
  }
  if (!res.ok) throw new Error(data.error || '请求失败');
  return data;
}

function fileToImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => reject(new Error('图片无法读取，请换一张'));
    img.src = url;
  });
}

/** 缩放到 MAX_SIDE 以内，返回干净的 canvas（用于检测与上传） */
function toCanvas(img) {
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const w = Math.round(img.width * scale);
  const h = Math.round(img.height * scale);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d').drawImage(img, 0, 0, w, h);
  return c;
}

// ---------------------------------------------------------------- 关键点叠加
function drawOverlay(canvas, srcCanvas, landmarks) {
  const ctx = canvas.getContext('2d');
  canvas.width = srcCanvas.width;
  canvas.height = srcCanvas.height;
  ctx.drawImage(srcCanvas, 0, 0);
  if (!landmarks) return;

  const px = (i) => ({ x: landmarks[i].x * canvas.width, y: landmarks[i].y * canvas.height });

  // 脸轮廓
  ctx.beginPath();
  FACE_OVAL.forEach((idx, i) => {
    const p = px(idx);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  ctx.closePath();
  ctx.strokeStyle = 'rgba(91, 75, 219, 0.9)';
  ctx.lineWidth = Math.max(2, canvas.width / 300);
  ctx.stroke();

  // 关键测量点
  const keyPoints = Object.values(LM);
  ctx.fillStyle = '#ff6b6b';
  for (const idx of keyPoints) {
    const p = px(idx);
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(3, canvas.width / 160), 0, Math.PI * 2);
    ctx.fill();
  }
}

// ---------------------------------------------------------------- 渲染：评分
function renderScore(analysis) {
  const { metrics, shape, score } = analysis;
  $('scoreSection').classList.remove('hidden');

  // 环形进度
  const circumference = 327;
  $('ringFg').style.strokeDashoffset = String(circumference * (1 - score.total / 100));
  $('scoreValue').textContent = score.total;
  $('scoreLevel').textContent = score.level;

  $('shapeName').textContent = shape.name;
  $('shapeConfidence').textContent = `匹配度 ${shape.confidence}%`;
  $('shapeDesc').textContent = shape.desc;

  // 各脸型匹配度分布
  const ranked = Object.entries(shape.scores).sort((a, b) => b[1] - a[1]);
  $('altShapes').innerHTML = ranked
    .map(([type, val], i) => {
      const name = FACE_TYPES[type].name;
      return `<div class="alt-row ${i === 0 ? 'top' : ''}">
        <span>${name}</span>
        <div class="bar"><i style="width:${val}%"></i></div>
        <span class="muted">${val}%</span>
      </div>`;
    })
    .join('');

  // 评分明细
  $('breakdown').innerHTML = score.breakdown
    .map(
      (b) => `<div class="bd-item">
        <div class="bd-head">
          <span class="bd-name">${b.label}</span>
          <span class="bd-val">当前 ${b.value}${b.unit} · 标准 ${b.ideal}${b.unit}</span>
          <span class="bd-score">${b.score}/${b.weight}</span>
        </div>
        <div class="bar bd-bar"><i style="width:${(b.score / b.weight) * 100}%"></i></div>
        <div class="bd-comment">${b.comment}</div>
      </div>`,
    )
    .join('');

  // 原始指标
  const labelMap = {
    faceLength: '脸长（像素）',
    cheekWidth: '颧骨宽（像素）',
    foreheadWidth: '额头宽（像素）',
    jawWidth: '下颌宽（像素）',
    chinWidth: '下巴宽（像素）',
    lowerFaceLength: '中下面部高（像素）',
    lengthWidthRatio: '脸长宽比',
    lowerFaceRatio: '中下面部高/颧骨宽',
    foreheadCheekRatio: '额头/颧骨比',
    jawCheekRatio: '下颌/颧骨比',
    chinCheekRatio: '下巴/颧骨比',
    jawAngle: '下颌角内侧夹角（°）',
    chinAngle: '下巴尖夹角（°）',
    symmetry: '左右对称度',
  };
  $('metricsGrid').innerHTML = Object.entries(metrics)
    .map(([k, v]) => `<div class="metric"><b>${v}</b><span>${labelMap[k] || k}</span></div>`)
    .join('');

  setStep(2);
}

// ---------------------------------------------------------------- 渲染：推荐
function renderRecommendations(rec) {
  $('recommendSection').classList.remove('hidden');
  const srcLabel = rec.source === 'llm' ? `由大模型生成（${rec.model || ''}）` : '大模型不可用，已使用本地规则推荐';
  let meta = `<span class="badge">${srcLabel}</span>`;
  // 多模态模型的独立脸型判断，与几何算法交叉比对
  if (rec.crossCheck && rec.crossCheck.faceType) {
    const ccName = FACE_TYPES[rec.crossCheck.faceType]?.name || rec.crossCheck.faceType;
    const same = rec.crossCheck.faceType === state.analysis?.shape?.type;
    meta += `<span class="badge">多模态模型独立判断：${ccName}${same ? '（与算法一致）' : '（与算法不一致）'}</span>`;
  } else if (rec.crossCheck && rec.crossCheck.error) {
    meta += `<span class="badge">交叉校验未完成</span>`;
  }
  $('recMeta').innerHTML = meta;
  $('recDescription').textContent = rec.description || '';

  state.recommendations = rec.recommendations || [];
  $('recList').innerHTML = state.recommendations
    .map(
      (r, i) => `<div class="rec-card">
        <h4>${i + 1}. ${r.name}</h4>
        <div class="reason">${r.reason || ''}</div>
        <div class="styling">打理要点：${r.styling || '—'}</div>
        <button class="btn primary" data-idx="${i}">就选这款，生成效果图</button>
      </div>`,
    )
    .join('');

  document.querySelectorAll('#recList button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const r = state.recommendations[Number(btn.dataset.idx)];
      startGenerate(r);
    });
  });

  $('avoidList').innerHTML = (rec.avoid || [])
    .map((a) => `<div class="avoid-item"><b>${a.name}</b>：${a.reason || ''}</div>`)
    .join('');

  setStep(3);
}

// ---------------------------------------------------------------- 生成效果图
async function startGenerate(rec) {
  if (!rec || !state.imageDataUrl) return;
  state.selected = rec;
  $('generateSection').classList.remove('hidden');
  $('genResult').classList.add('hidden');
  setStep(4);
  $('generateSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('genStatus').textContent = `正在生成「${rec.name}」的效果图，通常需要 20–60 秒…`;

  try {
    const data = await apiPost('/api/generate', {
      analysisId: state.analysisId,
      image: state.imageDataUrl,
      hairstyleName: rec.name,
      hairstylePrompt: rec.prompt || rec.name,
      shapeName: state.analysis?.shape?.name || '',
    });
    pollTask(data.taskId);
  } catch (e) {
    $('genStatus').textContent = `提交失败：${e.message}`;
  }
}

function pollTask(taskId) {
  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    try {
      const res = await fetch(`/api/generate/${taskId}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '查询失败');

      if (data.status === 'done') {
        clearInterval(state.pollTimer);
        $('genStatus').textContent = `「${data.hairstyleName}」效果图已生成（模型：${data.model}）`;
        $('genImage').src = data.imageUrl;
        $('downloadLink').href = data.imageUrl;
        $('downloadLink').setAttribute('download', `FaceFit-${data.hairstyleName}.jpg`);
        $('genNote').textContent = data.note || '';
        $('genResult').classList.remove('hidden');
      } else if (data.status === 'failed') {
        clearInterval(state.pollTimer);
        $('genStatus').textContent = `生成失败：${data.error || '未知错误'}`;
      } else {
        $('genStatus').textContent = data.status === 'running' ? '模型正在绘制，请稍候…' : '排队中…';
      }
    } catch (e) {
      clearInterval(state.pollTimer);
      $('genStatus').textContent = `查询失败：${e.message}`;
    }
  }, 2000);
}

$('regenBtn').addEventListener('click', () => startGenerate(state.selected));

// ---------------------------------------------------------------- 主流程
async function handleFile(file) {
  hideAlert('uploadAlert');
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    showAlert('uploadAlert', '请选择图片文件');
    return;
  }
  if (!state.landmarker) {
    showAlert('uploadAlert', '人脸关键点模型尚未就绪，请稍候再试');
    return;
  }

  try {
    const img = await fileToImage(file);
    const clean = toCanvas(img);
    state.imageDataUrl = clean.toDataURL('image/jpeg', 0.9);

    $('dropzone').classList.add('hidden');
    $('previewWrap').classList.remove('hidden');
    $('detectInfo').textContent = '正在检测人脸关键点…';

    const result = state.landmarker.detect(clean);
    const landmarks = result?.faceLandmarks?.[0];
    if (!landmarks) {
      drawOverlay($('previewCanvas'), clean, null);
      $('detectInfo').textContent = '';
      showAlert('uploadAlert', '没有检测到人脸，请换一张正面清晰的照片');
      return;
    }

    const analysis = analyzeLandmarks(landmarks, clean.width, clean.height);
    state.analysis = analysis;
    drawOverlay($('previewCanvas'), clean, landmarks);
    $('detectInfo').textContent = `已检测到人脸，关键点 ${landmarks.length} 个`;

    renderScore(analysis);
    await requestRecommendation();
  } catch (e) {
    console.error(e);
    showAlert('uploadAlert', `分析失败：${e.message}`);
  }
}

async function requestRecommendation() {
  $('recommendSection').classList.add('hidden');
  const { metrics, shape, score } = state.analysis;
  try {
    const data = await apiPost('/api/analyze', { metrics, shape, score, image: state.imageDataUrl });
    state.analysisId = data.analysisId;
    renderRecommendations(data);
  } catch (e) {
    showAlert('uploadAlert', `获取发型推荐失败：${e.message}`, 'info');
  }
}

function reset() {
  clearInterval(state.pollTimer);
  state.analysis = null;
  state.analysisId = null;
  state.imageDataUrl = null;
  state.recommendations = [];
  state.selected = null;
  $('fileInput').value = '';
  $('dropzone').classList.remove('hidden');
  $('previewWrap').classList.add('hidden');
  ['scoreSection', 'recommendSection', 'generateSection'].forEach((id) => $(id).classList.add('hidden'));
  hideAlert('uploadAlert');
  setStep(1);
}

// ---------------------------------------------------------------- 事件绑定
$('fileInput').addEventListener('change', (e) => handleFile(e.target.files[0]));
$('resetBtn').addEventListener('click', reset);

const dz = $('dropzone');
['dragenter', 'dragover'].forEach((ev) =>
  dz.addEventListener(ev, (e) => {
    e.preventDefault();
    dz.classList.add('dragover');
  }),
);
['dragleave', 'drop'].forEach((ev) =>
  dz.addEventListener(ev, (e) => {
    e.preventDefault();
    dz.classList.remove('dragover');
  }),
);
dz.addEventListener('drop', (e) => handleFile(e.dataTransfer.files[0]));

initLandmarker();
