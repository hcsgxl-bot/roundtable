# 版本与发布

## 版本是验收契约

使用 [SemVer](https://semver.org/spec/v2.0.0.html)，tag 为 `v<package.json version>`。首个候选版是 `0.1.0-alpha.1`；继续修正候选版递增 `alpha.2`，达到稳定要求后再发布 `0.1.0`。稳定阶段以 major / minor / patch 表示不兼容变化、兼容新增和兼容修复；`0.x` 阶段的不兼容变化至少提升 minor，并写迁移说明。

版本同时更新 package、lockfile、CHANGELOG 和对应 spec。tag 指向经过验证的精确 commit，使用 annotated tag；已公开 tag 不移动、不覆盖，修正另发版本。

## 每版的最小流程

1. **Spec 先行。** 在 `docs/specs/<version>.md` 写目标、验收与兼容影响，链接涉及的[核心模块 design spec](specs/README.md)。重要设计变更在所属模块留时间戳，具体功能 PR 引用对应 spec。小修复沿用已有设计。
2. **实现与检查。** 短期分支、小而完整的改动；必要回归、界面检查及版本核对。`npm run check` 是基础检查；Ubuntu 运行完整检查，Windows 运行测试和生产构建。发布工作流复用同一提交的双平台 CI 结果，并检查 Git 历史、标签和审阅记录。真实 CLI、实体多机和手机验证按变化范围补充，明确缺项。
3. **Review。** 对照 spec 与精确 head 审阅正确性、授权、持久性和失败恢复，先处理阻断问题。AI 自查可以辅助，不代替独立维护者的发布审阅；修改 head 后重新确认受影响结论。
4. **收敛再发布。** 发布 commit 进入 main，Windows / Linux 的 CI 对该 SHA 成功；相关 PR 的最新实现获得独立维护者批准，且没有未解决的 changes requested。补齐变更、限制与迁移说明，再创建不可变 tag。

`npm run release:check` 只核对本地版本、spec 与变更记录，不宣称 CI/review 通过。`npm run release:verify -- --tag v<version>` 还检查 annotated tag、干净工作区、main 归属、GitHub 上该 SHA 的 CI 及合并 PR 的独立 review；缺证据即失败，不接受手填“pass”。它是只读验证，不创建 tag、推送或发布。

创建 tag 之前先在 GitHub 确认上述状态；创建后用发布验证复核，再创建 GitHub Release。仓库管理员还须启用 main 的 PR / 必需检查、撤销过期批准及 tag 保护。workflow 文件不等于这些远端规则已生效；当前尚未配置远端，首次公开历史与作者信息仍须由所有者决定。

## 较大迭代的修剪

稳定 major、新的 `0.x` minor，以及明显扩大架构/权限/依赖的版本，执行 [chatroom-prune](../.agents/skills/chatroom-prune/SKILL.md)。先查实际消费者、配置优先级和历史原因，再判断哪些状态、API、依赖、测试或文档已无维护价值。

保留授权、数据兼容、结果补交与失败恢复等必要边界。没有足够证据时可以不删；不设删行数或删文件配额。候选与取舍写在对应 spec / PR，实施改动单独验证；不要把完整巡检报告塞回产品原则或 AGENTS.md。

这套方法参考 DeepSeek Harness 的 [simplifications](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/skills/dsh-find-simplifications/SKILL.md)、[Agent Notes 整理](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/skills/dsh-archive-agent-notes/SKILL.md)、[review](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/skills/dsh-code-review/SKILL.md) 和 [CI 可靠性](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/skills/dsh-ci-test-reliability/SKILL.md)。只借鉴方法，不复制其仓库专属约束、代码或流程规模。
