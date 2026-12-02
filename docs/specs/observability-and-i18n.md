# 品牌、双语、可观测性与附件体验

**设计记录** `2026-11-22T20:52:00+08:00`。确立 Roundtable（圆桌）英文优先界面、被动用量采集与隐私边界。

## 品牌与语言

- 产品名称为 **Roundtable**（中文对齐 **圆桌**）。Web 界面默认英文（`en`），支持在设置中一键切换 `English / 中文`，偏好保存在浏览器本地存储（`roundtable-locale`）。
- 兼容既有 SQLite 中的默认所有者名称 `你`：界面在英文下显示为 `You`，不改写历史数据库记录。

## 被动可观测性

- **Token 与缓存用量**：Connector 从 Claude Code `result` 和 Codex `turn.completed` 事件解析 `inputTokens`、`cacheReadTokens`、`cacheWriteTokens`、`outputTokens`、可选 `costUsd` 与耗时 `durationMs`。Claude 输入总数汇总未缓存与缓存读取/写入 token；Codex `input_tokens` 已包含缓存 token，不得重复累加。
- **零额外请求的配额余量**：原生 Codex 执行完成后，Connector 仅以只读方式扫描本机 `CODEX_HOME/sessions`（或 `~/.codex/sessions`）最近 14 个日期目录中对应 `thread_id` 的 rollout JSONL，提取最后一条 `token_count.rate_limits`（将 10 位秒级 `resets_at` 转为毫秒）。不发起任何额外网络请求，不触碰 OAuth 或订阅接口。
- **可见性与隐私边界**：当前项目会话累计用量对房间成员可见；7 天本地累计与订阅窗口剩余百分比（`rateLimits`）仅对 Agent 所有者本人返回，对其他协作者省略。人工重置或自动开启新会话后，会话统计从新会话起点重新累计。

## 贴图与附件限制

- 输入框粘贴同时支持 `clipboardData.files` 与 `clipboardData.items` 文件兜底，并支持拖拽文件进入输入框及发送前图片缩略图预览。
- 每条消息最多 4 个附件，单个附件上限 4 MiB，总体积上限 10 MiB。
