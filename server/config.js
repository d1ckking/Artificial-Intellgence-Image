/**
 * 全局配置。全部通过环境变量注入，方便部署与切换模型。
 * 本地开发：在项目根目录建 .env（参考 .env.example），或在命令行里 export。
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// 极简 .env 读取（避免引入 dotenv 依赖）
function loadDotEnv() {
  const file = join(ROOT, '.env');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadDotEnv();

export const config = {
  port: Number(process.env.PORT || 5173),

  // 访问口令：设置后，调用分析/生成接口必须携带 X-Access-Code 请求头。
  // 线上公开部署时强烈建议设置，避免别人用你的链接刷掉 API 额度。
  accessCode: process.env.ACCESS_CODE || '',

  // 硅基流动 API
  apiBase: process.env.SF_API_BASE || 'https://api.siliconflow.cn/v1',
  apiKey: process.env.SF_API_KEY || '',

  // 模型选型（均可用环境变量覆盖）
  // 文本模型：免费，做发型推荐与理由生成
  textModel: process.env.SF_TEXT_MODEL || 'THUDM/GLM-Z1-9B-0414',
  // 视觉模型：付费但极便宜，可选；开启后会让大模型对脸型做一次交叉校验
  visionModel: process.env.SF_VISION_MODEL || 'Qwen/Qwen3-VL-8B-Instruct',
  useVisionCheck: process.env.SF_USE_VISION_CHECK === '1',
  // 图像编辑模型：保留本人脸的换发型效果图，¥0.30/张
  editModel: process.env.SF_EDIT_MODEL || 'Qwen/Qwen-Image-Edit-2509',
  // 兜底生图模型：免费文生图（画不出本人脸，只做参考图）
  fallbackImageModel: process.env.SF_FALLBACK_IMAGE_MODEL || 'Kwai-Kolors/Kolors',

  // 限流与超时
  requestTimeoutMs: Number(process.env.REQUEST_TIMEOUT_MS || 120000),
  imageTimeoutMs: Number(process.env.IMAGE_TIMEOUT_MS || 240000),
  maxRetry: Number(process.env.MAX_RETRY || 2),
  // 图像生成并发（官方限流 IPM=2，这里留足余量）
  imageConcurrency: Number(process.env.IMAGE_CONCURRENCY || 1),
  imageMinIntervalMs: Number(process.env.IMAGE_MIN_INTERVAL_MS || 3000),
};

export function assertApiKey() {
  if (!config.apiKey) {
    const err = new Error('未配置 SF_API_KEY，请复制 .env.example 为 .env 并填入硅基流动 API Key');
    err.statusCode = 500;
    throw err;
  }
}
