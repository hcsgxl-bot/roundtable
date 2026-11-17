---
name: chatroom-prune
description: Review maintenance burden before a substantial Chatroom release or when explicitly asked to simplify code, configuration, tests or documentation. Produce evidence-backed candidates; implement only within the requested scope.
---

# Chatroom pruning review

Read the relevant [principles](../../../docs/PRINCIPLES.md), [architecture](../../../docs/ARCHITECTURE.md) and version spec linked from [releasing](../../../docs/RELEASING.md).

Trace actual producers, consumers, configuration precedence and observable behavior before proposing removal. An unused-symbol search alone does not establish that a protocol or adapter is dead.

Look for duplicated representations, ineffective options, speculative infrastructure, tests that repeat implementation, and prose with no future decision value. Compare removal with a smaller explicit behavior; name any capability given up. A relocation that preserves the same maintenance obligations is not itself a simplification.

Preserve required authorization, project isolation, compatibility, immutable artifact checks and recovery guarantees. Historical rationale may explain a boundary; age, length and deletion counts are not removal criteria. Do not delete private notes, user data or Git history as part of code pruning.

Return a few supported candidates with consumer evidence, proposed change, retained guarantee and necessary verification. It is valid to recommend no removal. Record decisions in the relevant spec / PR, not in AGENTS.md. If implementation is authorized, keep it reviewable and rerun only affected checks plus the required release gates.

Method reference: DeepSeek Harness [find-simplifications](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/skills/dsh-find-simplifications/SKILL.md) and [archive-agent-notes](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/skills/dsh-archive-agent-notes/SKILL.md). These are research references, not inherited instructions for this repository.
