# 开源与来源

核查：2026-11-17。以下区分实际来源、许可证文本和工程选择，不代表对所有未来代码的法律结论。

## 当前是什么

本仓库是独立实现的 Chatroom 最小核心，不是 OpenAgents 的 Git fork，也没有引入 OpenAI Agents SDK 作为运行依赖。OpenAgents 是此前架构和 CLI 接入研究对象，OpenMausBot 是后续视觉与交互参考。参考产品不自动成为本项目的代码来源。

既往 OpenAgents 源码研究固定于 [`9224aaf1c39cc28336703c73f8ba471809fcd045`](https://github.com/openagents-org/openagents/tree/9224aaf1c39cc28336703c73f8ba471809fcd045)。原计划中的“可提取模块”不是“已复制模块”；当前源码、依赖与 Git 历史检查未发现已提取这些模块的记录。文本相似性检查只能作为辅助证据，不能形式化证明作品独立性。

## 上游允许怎样复用

- [OpenAgents 根许可证](https://github.com/openagents-org/openagents/blob/develop/LICENSE) 为 Apache-2.0，允许依其条款修改、分发及制作衍生作品；修改整个项目并发布 fork 在许可范围内。
- 再分发时须附许可证、保留适用的版权及归属声明、标明修改；上游若有适用 NOTICE，应按第 4 条保留。第 6 条不授予品牌/商标权，不能宣传为官方产品或获得背书。[原始条款](https://www.apache.org/licenses/LICENSE-2.0)
- OpenAgents connector 的 [package.json](https://github.com/openagents-org/openagents/blob/develop/packages/agent-connector/package.json) 另有 MIT 声明；以后提取任何具体文件，应核对该文件及目录适用的许可证，而不是用某个包的声明覆盖全仓库。
- [OpenMausBot](https://github.com/milind-soni/OpenMausBot/blob/main/LICENSE) 根许可证也是 Apache-2.0。当前只参考公开交互原则；若以后复制组件，必须新增文件级来源、版本与修改记录。
- 如果这里所指其实是 [OpenAI Agents Python SDK](https://github.com/openai/openai-agents-python/blob/main/LICENSE)，该 SDK 为 MIT；它与 OpenAgents 是不同项目，目前均不是本仓库的运行依赖。

开源许可证不授予模型账号、订阅共享或第三方服务的使用权。CLI 连接方式须另遵守供应商政策；公开源码不等于任意个人订阅都可成为多人托管服务。

## 我们的发布选择

以 Apache-2.0 准备本仓库，许可文本见 [LICENSE](../LICENSE)。它是宽松开源许可，包含明确的专利许可与相关终止条款；不是要求下游必须开源的 copyleft 许可。`package.json` 的 `private: true` 仅防止误发 npm，不影响公开 Git 仓库。

当前继续维护独立轻量核心，不全面重构 OpenAgents。将来若改为 fork，应先记录版本、适用许可、保留内容及差异，再开始提取或修改；如果已有产品完整满足目标，优先采用或贡献上游。

第三方包仍受各自许可证约束。源码分发不包含 `node_modules`；安装保留依赖自带许可。前端构建包含的许可随 `dist/THIRD_PARTY_LICENSES.txt` 分发，来源说明见 [第三方声明](../THIRD_PARTY_NOTICES.md)。

## 首次公开的边界

公开候选的分发内容包括源码、文档、锁文件、模拟回归测试和 CI 配置。版本见 [Spec 索引](specs/README.md)。个人文档、运行数据、凭据和供应商 CLI 不在发布包内。

首次发布须通过仓库与历史扫描、干净安装、类型/测试/构建检查；托管 CI 的实际状态、主分支保护和真实多机/手机验证分开报告。没有完成的验收不标为通过。创建公开仓库还需要明确账号/组织与仓库名；在完成之前不写“已开源”或生成误导的 Release 标签。
