/**
 * 换发型效果图生成服务。
 *
 * 主路径：图像编辑模型（Qwen-Image-Edit），输入用户照片 + 提示词，保留本人脸只换发型。
 * 兜底路径：免费文生图模型（Kolors），只能画出"参考图"，结果里会明确标注非本人。
 *
 * 官方限流：图像生成 IPM=2、IPD=400，所以这里做了串行队列 + 最小间隔，
 * 避免前端连续点击直接触发 429。
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { config, ROOT } from '../config.js';
import { generateImage, downloadImage } from './siliconflow.js';
import { buildEditPrompt, buildFallbackPrompt } from './prompts.js';

export const UPLOAD_DIR = join(ROOT, 'uploads');
await mkdir(UPLOAD_DIR, { recursive: true });

// 内存任务表（进程重启后历史记录仍可从数据库查）
const jobs = new Map();
// 串行队列
const queue = [];
let running = 0;
let lastStartAt = 0;

function enqueue(task) {
  return new Promise((resolve, reject) => {
    queue.push({ task, resolve, reject });
    pump();
  });
}

async function pump() {
  if (running >= config.imageConcurrency || queue.length === 0) return;
  running++;
  const { task, resolve, reject } = queue.shift();
  try {
    // 控制最小间隔，避免触发 IPM 限流
    const wait = lastStartAt + config.imageMinIntervalMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastStartAt = Date.now();
    resolve(await task());
  } catch (e) {
    reject(e);
  } finally {
    running--;
    pump();
  }
}

export function createJob({ analysisId, imageDataUrl, hairstyleName, hairstylePrompt, shapeName }) {
  const id = randomUUID();
  const job = {
    id,
    analysisId: analysisId || null,
    status: 'queued', // queued | running | done | failed
    hairstyleName,
    hairstylePrompt,
    shapeName: shapeName || '',
    imageUrl: null,
    model: null,
    note: null,
    error: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  jobs.set(id, job);

  // 异步执行，不阻塞接口返回
  enqueue(() => runJob(job, imageDataUrl)).catch(() => {});
  return job;
}

export function getJob(id) {
  return jobs.get(id) || null;
}

async function runJob(job, imageDataUrl) {
  job.status = 'running';
  job.updatedAt = Date.now();
  const filePath = join(UPLOAD_DIR, `${job.id}.jpg`);

  // 1) 首选：图像编辑（保留本人脸）
  const editCandidates = [config.editModel, 'Qwen/Qwen-Image-Edit'].filter(
    (m, i, arr) => m && arr.indexOf(m) === i,
  );
  let lastError;
  for (const model of editCandidates) {
    try {
      const { url } = await generateImage({
        model,
        prompt: buildEditPrompt(job.hairstylePrompt),
        image: imageDataUrl,
      });
      await downloadImage(url, filePath);
      job.status = 'done';
      job.model = model;
      job.imageUrl = `/uploads/${job.id}.jpg`;
      job.updatedAt = Date.now();
      return job;
    } catch (e) {
      lastError = e;
    }
  }

  // 2) 兜底：文生图参考图（不是本人脸，界面会明确提示）
  try {
    const { url } = await generateImage({
      model: config.fallbackImageModel,
      prompt: buildFallbackPrompt(job.hairstylePrompt, job.shapeName),
      imageSize: '1024x1024',
    });
    await downloadImage(url, filePath);
    job.status = 'done';
    job.model = config.fallbackImageModel;
    job.imageUrl = `/uploads/${job.id}.jpg`;
    job.note = '图像编辑模型不可用，当前为文生图参考图，并非用户本人';
    job.updatedAt = Date.now();
    return job;
  } catch (e) {
    job.status = 'failed';
    job.error = `图像编辑失败：${lastError?.message || ''}；兜底生图失败：${e.message}`;
    job.updatedAt = Date.now();
    return job;
  }
}
