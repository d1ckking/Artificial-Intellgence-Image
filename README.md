# FaceFit · 脸型分析 + 发型推荐 + 换发型效果图

课程设计 MVP 版本。前端在浏览器里做脸型几何分析，后端调用硅基流动大模型做推荐与效果图生成。

## 快速开始

```bash
# 1. 需要 Node.js >= 22.5（用到内置 node:sqlite；版本更低会自动降级为 JSON 存储）
# 2. 配置 API Key
cp .env.example .env      # Windows: copy .env.example .env
#    编辑 .env，填入 SF_API_KEY；线上部署时同时填 ACCESS_CODE

npm start                 # 或 node server/index.js
# 打开 http://localhost:5173
```

人脸关键点模型与 MediaPipe 运行时已经放在 `public/` 下，**不需要联网下载**，也不需要 `npm install`。

```bash
npm test                  # 脸型算法自测（不需要网络与 Key）
```

## 技术路线

| 环节 | 实现 | 模型 / 库 | 成本 |
|---|---|---|---|
| 人脸关键点 | 浏览器本地推理 | MediaPipe FaceLandmarker（478 点） | 免费 |
| 脸型指标与评分 | 纯规则计算，可解释 | `shared/faceShape.js` | 免费 |
| 脸型交叉校验 | 多模态大模型独立判脸型 | `Qwen/Qwen3-VL-8B-Instruct` | ≈¥0.001/次 |
| 脸型描述 + 发型推荐 | 多模态大模型（看照片 + 指标） | `Qwen/Qwen3-VL-32B-Instruct` | ≈¥0.01/次 |
| 换发型效果图 | 图像编辑 | `Qwen/Qwen-Image-Edit-2509` | ¥0.30/张 |

> 效果图不设兜底：文生图模型画不出本人脸，拿陌生人的图当"效果图"会误导用户，所以生成失败直接报错。

## 目录结构

```
facefit/
├── public/                  前端（原生 ES Module，无构建步骤）
│   ├── index.html  styles.css  app.js
│   ├── vendor/mediapipe/     本地化的 MediaPipe 运行时
│   └── models/face_landmarker.task
├── shared/faceShape.js       ★ 脸型指标 / 分类 / 评分（前后端共用）
├── server/
│   ├── index.js              HTTP 服务与路由
│   ├── config.js             环境变量配置
│   └── lib/
│       ├── siliconflow.js    API 封装（超时、重试、JSON 解析）
│       ├── prompts.js        提示词模板
│       ├── recommend.js      推荐服务（LLM + 规则兜底）
│       ├── generate.js       效果图生成（串行队列 + 降级）
│       └── store.js          SQLite 存储
├── data/hairstyles.json      发型库
├── uploads/                  生成的效果图
├── tests/faceShape.test.mjs  算法自测
└── tools/extract_landmarks.py 批量导出关键点（用于校准阈值）
```

## 主流程

1. 用户上传照片 → 前端缩放到 1024px 以内
2. MediaPipe 提取关键点 → `analyzeLandmarks()` 算出指标、脸型、协调度评分（逐项可解释）
3. 前端把指标 POST 到 `/api/analyze` → 后端调用文本大模型输出 JSON 推荐 → 落库
4. 用户点"就选这款" → `/api/generate` 提交任务 → 前端每 2 秒轮询 → 完成后展示并提供下载

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查与当前模型配置 |
| GET | `/api/hairstyles` | 发型库 |
| POST | `/api/analyze` | 入参 `{metrics, shape, score, image}`，返回描述与推荐 |
| POST | `/api/generate` | 入参 `{analysisId, image, hairstyleName, hairstylePrompt, shapeName}`，返回 `taskId` |
| GET | `/api/generate/:id` | 查询任务：`queued / running / done / failed` |
| GET | `/api/history` | 最近的分析与生成记录 |

## 数据库表

- `analyses`：一次脸型分析的指标、分类、评分与推荐结果
- `generations`：一次效果图生成任务的状态、模型、图片路径

用 Node 内置 `node:sqlite`，零依赖，文件在 `data/facefit.db`。

## 线上部署

- 服务必须监听 `PORT` 环境变量（`server/config.js` 已支持），沙箱会自动注入。
- **务必设置 `ACCESS_CODE`**，否则拿到链接的任何人都能消耗你的 API 额度。
- 部署后先访问 `/api/health` 确认 `apiKeyConfigured: true`；若为 `false`，说明 `.env` 没有随源码上传，需要在沙箱环境变量里补上 `SF_API_KEY`。
- 数据库用 SQLite / JSON 文件即可，不要引入 MySQL / Redis 等外部服务，否则无法发布。

## 已知限制（组员优化时请重点关注）

1. **效果图接口尚未在开发环境验证**：`/v1/images/generations` 在当前网络下一直无响应，`generate.js` 的图像编辑与兜底逻辑都未实测。**第一件事就是用真实照片跑一次效果图生成**，确认 Qwen-Image-Edit 能保住人脸。
2. **脸型阈值未经校准**：`PROFILES` 与 `IDEAL` 是经验初值。需收集 50–100 张标注脸型的照片，用 `tools/extract_landmarks.py` 导出指标后重新拟合。
3. **拍摄角度影响大**：自拍广角畸变、仰头/低头都会让长宽比失真。可考虑加入姿态估计做校正。
4. **刘海遮挡额头**时，脸长会被高估；已改用额角点（251/21）测额头宽，但仍需样本验证。
5. **免费视觉模型不可用**：PaddleOCR-VL 会复读循环，DeepSeek-OCR 会幻觉，Xing4.1 不是视觉模型。所以脸型识别走本地 CV，不依赖大模型。
6. **限流**：图像生成 IPM=2、IPD=400，后端已做串行队列与最小间隔，前端仍需补排队进度提示。
7. **成本**：一次完整流程约 ¥0.31（推荐 ≈¥0.01 + 校验 ≈¥0.001 + 效果图 ¥0.30）。按 IPD=400 计算，每天最多约 400 张效果图。
7. **合规**：生成的图片默认带"AI 生成"水印；关闭水印（`X-Enable-Watermark: 0`）后开发者有义务自行添加。照片属于敏感个人信息，报告里要写明处理方式。

## 建议的分工落点

| 成员 | 可以从这些任务切入 |
|---|---|
| 组长 / 架构 | 接口契约维护、报告中的系统设计章节、把下面任务拆成 Issue |
| CV 算法 | 阈值校准、姿态校正、加入人脸分割（为合成方案做准备） |
| 大模型 | 提示词对比实验、效果图质量评估、失败重试策略 |
| 前端 | 摄像头拍照、排队进度、结果对比视图、移动端适配 |
| 后端 | 用户与历史记录、限流与缓存、部署（Docker / 内网穿透） |
