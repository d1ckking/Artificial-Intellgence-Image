/**
 * FaceFit 后端入口：零依赖 HTTP 服务（Node 内置 http）。
 *
 * 接口一览：
 *   GET  /api/health              健康检查 + 当前模型配置
 *   GET  /api/hairstyles          发型库
 *   POST /api/analyze             脸型指标 → 大模型描述与发型推荐
 *   POST /api/generate            提交效果图生成任务
 *   GET  /api/generate/:id        查询任务状态
 *   GET  /api/history             最近的分析与生成记录
 */
import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { randomUUID } from 'node:crypto';
import { config, ROOT } from './config.js';
import { recommend, HAIRSTYLES } from './lib/recommend.js';
import { createJob, getJob, UPLOAD_DIR } from './lib/generate.js';
import { saveAnalysis, saveGeneration, listAnalyses, listGenerations } from './lib/store.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
};

const MAX_BODY = 20 * 1024 * 1024; // 20MB，足够放一张 base64 照片

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('请求体过大'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(Object.assign(new Error('请求体不是合法 JSON'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, baseDir, relPath) {
  const safePath = normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = join(baseDir, safePath);
  if (!filePath.startsWith(baseDir) || !existsSync(filePath) || !statSync(filePath).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  createReadStream(filePath).pipe(res);
}

async function handleApi(req, res, url) {
  const path = url.pathname;

  // 访问口令校验（仅保护会消耗大模型额度的接口）
  const protectedRoute = req.method === 'POST' && (path === '/api/analyze' || path === '/api/generate');
  if (config.accessCode && protectedRoute) {
    const provided = req.headers['x-access-code'] || '';
    if (provided !== config.accessCode) {
      return sendJson(res, 401, { error: '需要访问口令', needCode: true });
    }
  }

  if (req.method === 'GET' && path === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      apiKeyConfigured: Boolean(config.apiKey),
      accessCodeRequired: Boolean(config.accessCode),
      models: {
        text: config.textModel,
        vision: config.useVisionCheck ? config.visionModel : null,
        edit: config.editModel,
        fallbackImage: config.fallbackImageModel,
      },
    });
  }

  if (req.method === 'GET' && path === '/api/hairstyles') {
    return sendJson(res, 200, { hairstyles: HAIRSTYLES });
  }

  if (req.method === 'GET' && path === '/api/history') {
    return sendJson(res, 200, { analyses: listAnalyses(20), generations: listGenerations(20) });
  }

  // POST /api/analyze —— 接收前端算好的几何指标，交给大模型生成描述与推荐
  if (req.method === 'POST' && path === '/api/analyze') {
    const body = await readJsonBody(req);
    const { metrics, shape, score, image } = body;
    if (!metrics || !shape || !score) {
      return sendJson(res, 400, { error: '缺少 metrics / shape / score' });
    }
    const rec = await recommend({ metrics, shape, score, imageDataUrl: image });
    const analysisId = randomUUID();
    saveAnalysis({
      id: analysisId,
      faceType: shape.type,
      confidence: shape.confidence,
      totalScore: score.total,
      metrics,
      shape,
      score,
      recommend: rec,
      recommendSrc: rec.source,
    });
    return sendJson(res, 200, { analysisId, ...rec });
  }

  // POST /api/generate —— 提交效果图任务（异步，前端轮询）
  if (req.method === 'POST' && path === '/api/generate') {
    const body = await readJsonBody(req);
    const { analysisId, image, hairstyleName, hairstylePrompt, shapeName } = body;
    if (!image || !hairstyleName) {
      return sendJson(res, 400, { error: '缺少 image / hairstyleName' });
    }
    const job = createJob({
      analysisId,
      imageDataUrl: image,
      hairstyleName,
      hairstylePrompt: hairstylePrompt || hairstyleName,
      shapeName,
    });
    saveGeneration(job);
    return sendJson(res, 202, { taskId: job.id, status: job.status });
  }

  // GET /api/generate/:id —— 查询任务
  if (req.method === 'GET' && path.startsWith('/api/generate/')) {
    const id = path.slice('/api/generate/'.length);
    const job = getJob(id);
    if (!job) return sendJson(res, 404, { error: '任务不存在或服务已重启' });
    saveGeneration(job);
    return sendJson(res, 200, {
      taskId: job.id,
      status: job.status,
      imageUrl: job.imageUrl,
      model: job.model,
      note: job.note,
      error: job.error,
      hairstyleName: job.hairstyleName,
    });
  }

  return sendJson(res, 404, { error: '未知接口' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (url.pathname.startsWith('/uploads/')) {
      return serveStatic(res, UPLOAD_DIR, url.pathname.slice('/uploads/'.length));
    }
    if (url.pathname.startsWith('/shared/')) {
      return serveStatic(res, join(ROOT, 'shared'), url.pathname.slice('/shared/'.length));
    }
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    return serveStatic(res, join(ROOT, 'public'), rel);
  } catch (e) {
    const status = e.statusCode || 500;
    console.error(`[${new Date().toISOString()}] ${req.method} ${url.pathname} -> ${status}: ${e.message}`);
    if (!res.headersSent) sendJson(res, status, { error: e.message, detail: e.detail || '' });
  }
});

server.listen(config.port, () => {
  console.log(`FaceFit 已启动： http://localhost:${config.port}`);
  console.log(`文本模型：${config.textModel}`);
  console.log(`图像编辑：${config.editModel}（兜底：${config.fallbackImageModel}）`);
  if (!config.apiKey) console.warn('⚠️ 未检测到 SF_API_KEY，大模型相关接口将返回错误');
});
