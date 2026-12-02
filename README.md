# Roundtable（圆桌）

本地优先的项目协作房间，供人和原生编码 Agent 共同推进任务。当前为 `0.1.0-alpha.5` 候选版本，界面默认为英文并在设置页提供中英文切换。

[文档](docs/README.md) · [贡献](CONTRIBUTING.md) · [安全](SECURITY.md) · [许可证](LICENSE) · [版本与发布](docs/RELEASING.md)

一个轻量、自部署的项目聊天室。成员可以选择 `@Codex` 执行任务，完成后由 Claude Code 独立评审；评审要求修改时自动交回执行者，最多返工两轮，通过后自动完成。也可以发送图片（支持剪贴板粘贴、拖拽与预览，单文件 4 MiB / 合计 10 MiB）或附件，让执行者把结果直接通知另一位成员。

React + Fastify + SQLite，一个 Node 服务。无需 PostgreSQL、Redis、Docker 或外部聊天软件。Agent 使用本机已有的原生 CLI 和登录配置，Roundtable 不代管模型订阅凭据；Token、缓存命中与原生 Codex 配额余量均来自执行结束后的被动解析，不额外请求供应商接口。[规格说明](docs/specs/observability-and-i18n.md)

界面以项目列表、聊天和可收起的详情栏为主，支持浅色、深色与跟随系统；设计约定见 [交互与视觉约定](docs/DESIGN.md)。输入正文直接 `@` Agent，可提及多位。执行期间聊天只显示一条工作中状态，完成后展示 Agent 的实际回复；右栏显示各执行端的待命、工作中、排队、离线及停用状态。在线依据 Connector 心跳，不代表模型服务或登录状态检查。当前任务、评审和返工提示词见 [提示词审阅文档](docs/AGENT_PROMPTS.md)。

## 本机启动

需要 Node **24.15–24.x**、npm、Git，以及已登录的 Claude Code 或 Codex CLI。Windows 调用 WSL 中的 CLI 时还需要 WSL2 和 Python 3。

```sh
npm ci
npm run build
npm start
```

打开 <http://127.0.0.1:4317>。首次启动创建 `.local/config.json`、SQLite 数据库和独立 Git sandbox，不修改原有项目或全局 CLI 设置。默认仅监听本机；默认 Windows profile 使用 `Ubuntu-22.04` 中的 `~/.local/bin/claude` 和 `~/.local/bin/codex`，其他系统使用 PATH 中的 CLI。

手机使用网页，无需安装 App。局域网体验时，手机与电脑连接同一路由器；服务设置 `HOST=0.0.0.0` 和 `CHATROOM_PUBLIC_URL=http://<电脑局域网IP>:4317`，仅向本地子网放行 TCP 4317。电脑页顶部点击“连接手机”，手机用相机扫描二维码并在浏览器打开，即可用当前账号加入同一房间；配对链接十分钟内有效且只能使用一次。未配置可供手机访问的地址时不会生成 localhost 配对链接。二维码由前端本地生成，不调用第三方二维码服务。

手机使用移动数据时，先建立手机可访问的 HTTPS 入口或专用网络，再将 `CHATROOM_PUBLIC_URL` 设为该入口的根地址，重启 Chatroom 后在电脑上重新生成配对码。仅修改这个变量会改变二维码中的网址，外部网络仍需要有到服务的实际连接。使用反向代理时应保留入口的 Host，并验证经该入口请求 `POST /api/session/local` 返回 403。

按实际环境修改 `.local/config.json` 后重启服务：

```json
{
  "profiles": [
    {
      "id": "claude",
      "name": "Claude Code",
      "provider": "claude",
      "model": "",
      "platform": "wsl",
      "distribution": "Ubuntu-22.04",
      "binary": "~/.local/bin/claude"
    },
    {
      "id": "codex",
      "name": "Codex",
      "provider": "codex",
      "model": "",
      "platform": "wsl",
      "distribution": "Ubuntu-22.04",
      "binary": "~/.local/bin/codex"
    }
  ],
  "projects": { "sandbox": "D:\\chatroom-projects\\sandbox" }
}
```

Linux 改用 `"platform": "native"` 和 CLI 的绝对路径或 PATH 名称。`model` 留空时使用 CLI 已配置的默认模型；也可显式填写已获授权的模型。Claude Code 可沿用所有者已配置的兼容 API 服务；仅填模型名不会产生订阅或访问权限。既有配置不会因更新默认值而被覆盖。

WSL 非交互进程若缺少 Node，桥接程序会使用 `~/.nvm/versions/node/` 中已安装的最高版本；不安装软件，不修改 shell 配置。单个 CLI 执行上限为 10 分钟。

## 使用与任务语义

1. 直接在输入框键入 `@`，从候选列表选择 Agent，支持方向键/回车和手机点选；无需固定执行者或评审者下拉框。未提及 Agent 时只发普通消息。
2. 房间显示执行进度、结果和固定产物；任务面板显示执行、评审、返工和待确认状态。
3. 静态评审引用产物 ID 与 SHA-256。非结构化、版本不符或矛盾的评审转入人工核对。
4. `changes_required` 触发下一轮执行；`pass` 自动完成。达到两轮返工上限或 `blocked` 时停止自动推进。
5. “停止任务”撤销后续推进，Connector 会终止自己启动的进程。已经产生的文件修改需要自行核对；停止不回滚代码。

例如：`@Codex 修复这个问题` 派发一位；`@Codex @Claude 分别分析这个方案` 为每位创建关联任务，只保留一条源消息；`@Codex → @Claude 实现功能并评审` 或 `@Codex 实现功能，完成后交给 @Claude 评审` 表达执行后评审。发送前显示实际分工。重复提及去重，重名时从列表选择具体 Agent；任一接收者无权限时整条任务不会部分派发。代码块、行内代码、引用、链接、邮件中的 `@` 不启动 Agent。单独未识别的提及会提示并作为普通消息；混合有效和未识别提及时需要先确认后发送。

同一执行队列仍串行运行；同时提及多个 Agent 不等于让它们同时改同一目录。草稿在当前浏览器标签页中保存，刷新可恢复；失败后重发同一内容复用发送标识，避免重复任务。

每个房间的每位 Agent 复用自己的执行会话。新一轮收到自上次成功执行以来的公共增量，右栏可重置自己的 Agent 会话。普通通知在房间记账；例如“@Codex 查目录，然后让 @Claude 分析风险”会唤醒 Claude 继续工作。独立评审使用临时会话与固定产物。[会话协议](docs/specs/agent-sessions.md)

## 邀请成员和接入他人的 Agent

房间所有者通过“邀请成员”创建一小时、一次性邀请；协作者获得独立用户身份。在“接入我的 Agent”创建自己的 Connector 配置，保存到那台机器的 `.local/remote-connector.json`，修改本机项目路径与 CLI profile：

```sh
npm run connector -- .local/remote-connector.json
```

Connector 向服务端注册 Agent，主动领取任务，执行本机项目白名单中的任务，补交完成结果。服务器不向 Connector 下发可执行文件路径或任意工作目录。房间成员可以调用所有者已分享到房间的 Agent；只有 Agent 所有者能撤销其房间授权，撤销会停止相关未交付任务。

跨机器评审读取固定快照，不假设共享文件系统。当前快照包含结果说明、Git base commit、相对 HEAD 的 patch 和最多 30 个、每个不超过 64 KiB 的未跟踪文本文件。常见凭据文件、符号链接、二进制和超限文件不会纳入，遗漏会写入快照说明；目录没有独立 Git HEAD、凭据路径被修改或超出总传输上限时仅提供报告，不能据此确认代码通过。不自动同步整个仓库或应用补丁。同一个项目标识可以在不同机器映射到各自的绝对路径，但应由所有者确保代表同一个仓库。远程 Connector 加入新项目时须在配置中设置该房间的 `project_key` 到本机目录的映射；不会自动授权任意路径。执行测试由执行者负责，评审者只做静态评审。

远程设备需要可到达的 HTTPS 地址（例如受控反向代理或 SSH 转发）。默认服务地址是本机地址；本项目不会自动开放防火墙或公网端口。可信局域网实验可自行设置 `HOST=0.0.0.0` 并在 Connector 配置显式设置 `allowInsecureHttp: true`；HTTP 会明文传输会话和 Connector 凭据。反向代理必须保留真实 Host/Origin，且不要把外部请求伪装为本机回环请求。

## 存储与恢复

- `.local/chatroom.sqlite`：WAL、外键、短事务；包含用户、授权、任务、执行和有序事件。
- `.local/artifacts/`：按 SHA-256 存储的固定产物，读取时校验。
- `.local/connector/outbox/`：已完成结果的持久补交队列；同 key 同内容幂等确认。
- `.local/projects/sandbox/`：原工作室执行目录。
- `.local/projects/project-<UUID>/`：新项目默认独立执行目录，重启时自动恢复绑定。

浏览器刷新、服务重启后保留记录。执行 lease 过期会进入人工核对，**不会自动重跑**；先确认上一阶段的文件副作用，再使用“核对后重试”。停止后迟到的结果无法推进状态，永久拒绝的结果保留为 outbox 中的 `.json.blocked` 文件供人工检查，网络错误则保留 `.json` 自动补交。

备份时先停止服务和 Connector，再备份整个数据目录；不要只复制一个仍在写入的 SQLite 主文件。数据库应放在服务所在操作系统的本地磁盘，不放网络共享目录。`CHATROOM_DATA_DIR` 可指定数据目录。

## 开发与验证

```sh
npm run dev       # Vite 5173，/api 转发到 4317；另开终端 npm run server
npm run setup:local  # 可选，仅设置个人文档的本地 Git 排除
npm run check
```

测试使用临时 SQLite 文件和可控 Connector，覆盖状态推进、有限返工、身份隔离、撤销授权、回调幂等、停止、lease 恢复、持久补交和真实 HTTP Connector 协议。原生 CLI 的实际模型可用性需要在部署机器另做真实任务验证。

`npm run test:live` 是显式启用的真实 Claude Code 测试，会使用已有账号产生模型用量。默认选择第一个 Claude profile，`LIVE_CHECK_AGENT` 可指定 ID；`LIVE_CHECK_MODEL` 可指定期望的实际模型并校验。先配置本机 `.local/config.json`，再运行；脚本在独立临时工作区创建另一成员身份，经 HTTP Connector 调用原生 CLI 实际写文件，核对模型、会话、文件、产物哈希和确认状态。结果默认保存在 `.local/live-check/`，测试后撤销所创建的 Connector 凭据，不改全局 Claude 设置。此测试在同一机器验证跨成员协议，不替代另一台实体机器或真实手机的验收。

## 当前范围

这是可信小团队使用的 MVP。支持多个独立项目（每项目一个房间）、邀请登录、浏览器多端进度和 Claude/Codex Connector；手机使用响应式网页。项目可新建、重命名、个人置顶、归档及恢复。每个项目有独立消息、任务、成员授权和草稿；新项目默认建立独立 Git 执行目录。存在未结束任务时不能归档，归档后只读并保留历史。时间线展示最近 300 条，历史事件通过 `/api/rooms/<room>/events?after=<seq>` 分页读取，任务面板保留最近 100 项。

尚未提供 OAuth/组织权限、Agent 订阅池、任意 Agent 协商、dsh/Antigravity adapter、每任务独立 worktree、合并冲突处理或审计级沙箱。Connector 每次串行执行一个阶段；请勿让多个 Connector 同时写同一工作目录。CLI 的文件权限与沙箱仍由其自身和操作系统决定，提示词限制不等于文件系统隔离。

本仓库为重新实现的最小核心；架构研究参考 OpenAgents 的公开设计，没有复制其产品源码。上游项目不作为运行依赖，项目不继承上游的功能或稳定性承诺。第三方依赖许可证见各包。

代码以 Apache-2.0 准备开源；上游复用条件、独立实现关系和发布范围见 [开源说明](docs/OPEN_SOURCE.md)。当前最接近的替代产品与取舍见 [竞品研究](docs/COMPETITORS.md)。
