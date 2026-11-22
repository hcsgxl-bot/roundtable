# Chatroom 提示词与 CLI 边界

执行协议和输入分段由 [prompts.ts](../packages/connector/prompts.ts) 生成。[provider.ts](../packages/connector/provider.ts) 选择 CLI 模式、生成评审 Schema，并解析 session ID 和缓存用量。

Claude Code 执行时以 `--append-system-prompt` 添加稳定的房间身份、@handle、授权范围和协作规则。Codex 在新的执行 thread 首轮收到相同协议。两者在同一房间续接时，将公共增量和本轮工作追加到各自的原生会话。项目指令由 CLI 加载。

| 当轮字段         | 内容                                                                               |
| ---------------- | ---------------------------------------------------------------------------------- |
| room_delta       | 成功游标后的公共消息、补充和其他成员的最终回复。带序号、时间、作者、截断和折叠提示 |
| room_members     | 冷启动或名单变化后的项目 Agent 提及名                                              |
| workspace_notice | 工作区可能变化时提醒重新读取                                                       |
| current_task     | 本轮完整要求。返工时附固定版本的评审意见                                           |
| relay、附件      | 当前转送对象、本次附件的名称与执行机路径                                           |

通知在发送方成功后留在房间；明确指定下游工作才启动接收者。历史队列里的 notify 仍可由兼容分支收尾。多人点名分别执行，箭头派发使用独立评审。

评审使用一次性 CLI 会话。输入仅包含任务和固定快照，Claude 使用空工具列表、独立系统规则和 JSON Schema，Codex 使用只读 sandbox、ephemeral 和 output-schema。两端输出同一格式，服务端核验 verdict、findings、artifact_id 和 artifact_sha256。

缓存读数取自真实 CLI 用量事件。供应商可因缓存时效、路由和输入长度返回零。协议、游标与恢复规则见[持久执行会话](specs/agent-sessions.md)。
