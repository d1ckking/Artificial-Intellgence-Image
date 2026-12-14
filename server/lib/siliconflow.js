/**
 * 硅基流动 API 封装（零依赖，基于 fetch）。
 *
 * 覆盖三个能力：
 *   chatCompletion  —— /chat/completions，文本与多模态理解
 *   generateImage   —— /images/generations，文生图 / 图像编辑
 *   downloadImage   —— 把返回的临时图片 URL 落盘（URL 只有 1 小时有效期）
 *
 * 统一处理：超时、429 指数退避重试、错误信息归一化。
 */
import { writeFile } from 'node:fs/promises';
import { config, assertApiKey } from '../config.js';

class ApiError extends Error {
  constructor(message, statusCode = 502, detail = '') {
    super(message);
    this.statusCode = statusCode;
    this.detail = detail;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function request(path, { method = 'POST', body, timeoutMs, retry = config.maxRetry } = {}) {
  assertApiKey();
  let lastError;
  for (let attempt = 0; attempt <= retry; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs || config.requestTimeoutMs);
    try {
      const res = await fetch(config.apiBase + path, {
        method,
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        // 429 / 5xx 值得重试，其余（400/401/404）直接失败
        const retryable = res.status === 429 || res.status >= 500;
        const err = new ApiError(
          `硅基流动接口返回 ${res.status}`,
          res.status === 429 ? 429 : 502,
          text.slice(0, 500),
        );
        if (retryable && attempt < retry) {
          lastError = err;
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        throw err;
      }
      return JSON.parse(text);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      lastError = e;
      if (attempt < retry) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      throw new ApiError(`请求失败：${e.name === 'AbortError' ? '超时' : e.message}`, 504, String(e));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

/**
 * 对话补全。messages 支持多模态内容：
 *   { role:'user', content:[{type:'image_url',image_url:{url}}, {type:'text',text}] }
 */
export async function chatCompletion({ model, messages, maxTokens = 1200, temperature = 0.4 }) {
  const data = await request('/chat/completions', {
    body: { model, messages, max_tokens: maxTokens, temperature },
  });
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new ApiError('模型返回内容为空', 502, JSON.stringify(data).slice(0, 300));
  }
  return { content, usage: data.usage || null, model: data.model || model };
}

/**
 * 图像生成 / 图像编辑。
 * @param {object} o
 * @param {string} o.model   模型 ID
 * @param {string} o.prompt  提示词
 * @param {string} [o.image] 输入图（data URL 或 http URL），图像编辑模型使用
 * @param {string} [o.imageSize] 输出尺寸；Qwen-Image-Edit 系列不支持此参数
 */
export async function generateImage({ model, prompt, image, imageSize, steps = 20 }) {
  const body = { model, prompt, num_inference_steps: steps };
  if (image) body.image = image;
  // Qwen-Image-Edit 系列不接受 image_size，输出尺寸跟随输入图
  if (imageSize && !/Qwen-Image-Edit/i.test(model)) body.image_size = imageSize;
  const data = await request('/images/generations', {
    body,
    timeoutMs: config.imageTimeoutMs,
  });
  const url = data?.images?.[0]?.url;
  if (!url) throw new ApiError('模型未返回图片地址', 502, JSON.stringify(data).slice(0, 300));
  return { url, timings: data.timings || null, seed: data.seed ?? null };
}

/** 下载图片并写入本地文件，返回字节数 */
export async function downloadImage(url, filePath) {
  const res = await fetch(url);
  if (!res.ok) throw new ApiError(`下载生成图片失败：${res.status}`, 502);
  const buf = Buffer.from(await res.arrayBuffer());
  await writeFile(filePath, buf);
  return buf.length;
}

/** 从模型输出里稳健地取出 JSON（模型常把 JSON 包在 ```json 代码块里） */
export function parseJsonFromText(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = (fenced ? fenced[1] : text).trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('输出中未找到 JSON');
  return JSON.parse(raw.slice(start, end + 1));
}

export { ApiError };
