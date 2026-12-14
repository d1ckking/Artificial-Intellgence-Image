/**
 * 数据存储。
 *
 * 首选：Node 22 内置的 node:sqlite（零依赖的关系型数据库）。
 * 兜底：运行环境没有 node:sqlite 时，自动降级为 JSON 文件存储，
 *       保证部署到不同 Node 版本的沙箱都能启动。
 *
 * 这两张表就是报告里「数据库表设计」章节的原型，组员可在此基础上扩展。
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../config.js';

const DATA_DIR = join(ROOT, 'data');
mkdirSync(DATA_DIR, { recursive: true });

let db = null;
let jsonStore = null;
let flush = () => {};

try {
  const { DatabaseSync } = await import('node:sqlite');
  db = new DatabaseSync(join(DATA_DIR, 'facefit.db'));
  db.exec(`
  PRAGMA journal_mode = WAL;

  -- 脸型分析记录
  CREATE TABLE IF NOT EXISTS analyses (
    id            TEXT PRIMARY KEY,
    created_at    INTEGER NOT NULL,
    face_type     TEXT NOT NULL,          -- oval/round/square/long/heart/diamond
    confidence    REAL,
    total_score   INTEGER,
    metrics_json  TEXT NOT NULL,          -- 几何指标
    shape_json    TEXT NOT NULL,          -- 分类结果
    score_json    TEXT NOT NULL,          -- 评分明细
    recommend_json TEXT,                  -- 大模型推荐结果
    recommend_src TEXT                    -- llm / fallback
  );

  -- 效果图生成记录
  CREATE TABLE IF NOT EXISTS generations (
    id             TEXT PRIMARY KEY,
    analysis_id    TEXT,
    created_at     INTEGER NOT NULL,
    hairstyle_name TEXT NOT NULL,
    hairstyle_prompt TEXT,
    status         TEXT NOT NULL,         -- queued/running/done/failed
    model          TEXT,
    image_path     TEXT,
    note           TEXT,
    error          TEXT,
    FOREIGN KEY (analysis_id) REFERENCES analyses(id)
  );
  `);
} catch (e) {
  // 没有 node:sqlite：用 JSON 文件模拟同样的接口
  const file = join(DATA_DIR, 'facefit.json');
  jsonStore = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { analyses: [], generations: [] };
  flush = () => writeFileSync(file, JSON.stringify(jsonStore, null, 2), 'utf8');
  console.warn(`[store] node:sqlite 不可用（${e.message}），已降级为 JSON 文件存储`);
}

export function saveAnalysis({ id, faceType, confidence, totalScore, metrics, shape, score, recommend, recommendSrc }) {
  const record = {
    id,
    created_at: Date.now(),
    face_type: faceType,
    confidence: confidence ?? null,
    total_score: totalScore ?? null,
    metrics_json: JSON.stringify(metrics),
    shape_json: JSON.stringify(shape),
    score_json: JSON.stringify(score),
    recommend_json: recommend ? JSON.stringify(recommend) : null,
    recommend_src: recommendSrc ?? null,
  };
  if (db) {
    db.prepare(
      `INSERT INTO analyses (id, created_at, face_type, confidence, total_score, metrics_json, shape_json, score_json, recommend_json, recommend_src)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      record.id,
      record.created_at,
      record.face_type,
      record.confidence,
      record.total_score,
      record.metrics_json,
      record.shape_json,
      record.score_json,
      record.recommend_json,
      record.recommend_src,
    );
  } else {
    jsonStore.analyses.push(record);
    flush();
  }
}

export function saveGeneration(job) {
  const record = {
    id: job.id,
    analysis_id: job.analysisId,
    created_at: job.createdAt,
    hairstyle_name: job.hairstyleName,
    hairstyle_prompt: job.hairstylePrompt,
    status: job.status,
    model: job.model,
    image_path: job.imageUrl,
    note: job.note,
    error: job.error,
  };
  if (db) {
    db.prepare(
      `INSERT INTO generations (id, analysis_id, created_at, hairstyle_name, hairstyle_prompt, status, model, image_path, note, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status=excluded.status, model=excluded.model,
         image_path=excluded.image_path, note=excluded.note, error=excluded.error`,
    ).run(
      record.id,
      record.analysis_id,
      record.created_at,
      record.hairstyle_name,
      record.hairstyle_prompt,
      record.status,
      record.model,
      record.image_path,
      record.note,
      record.error,
    );
  } else {
    const idx = jsonStore.generations.findIndex((g) => g.id === record.id);
    if (idx >= 0) jsonStore.generations[idx] = record;
    else jsonStore.generations.push(record);
    flush();
  }
}

export function listGenerations(limit = 20) {
  if (db) return db.prepare(`SELECT * FROM generations ORDER BY created_at DESC LIMIT ?`).all(limit);
  return [...jsonStore.generations].sort((a, b) => b.created_at - a.created_at).slice(0, limit);
}

export function listAnalyses(limit = 20) {
  if (db) {
    return db
      .prepare(`SELECT id, created_at, face_type, confidence, total_score, recommend_src FROM analyses ORDER BY created_at DESC LIMIT ?`)
      .all(limit);
  }
  return [...jsonStore.analyses]
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, limit)
    .map(({ id, created_at, face_type, confidence, total_score, recommend_src }) => ({
      id,
      created_at,
      face_type,
      confidence,
      total_score,
      recommend_src,
    }));
}

export default db;
