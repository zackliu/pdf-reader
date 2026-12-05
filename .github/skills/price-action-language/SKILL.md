---
name: price-action-language
description: 分析、研究、数据挖掘与结构统计一律使用 Al Brooks 价格行为（price action）术语：术语出处、禁用的其它流派词汇及替换、概率与统计结论的写法。在命名研究、写研究说明、指标定义、图上标签、文档或向用户解释行情时使用。
---

# 价格行为用语

本项目的分析、研究、统计与界面文字只说 Al Brooks 的价格行为语言。术语的权威出处是用户的知识库 `C:\Users\chenyl\trading-ana`：

- `ai-knowledge\glossary.md`：认可词汇表，取自 Al Brooks 官方 glossary，用词以它为准。
- `knowledge\networks\price-action\23-glossary-and-boundaries.md`：中文术语总索引与用词边界。
- `knowledge\networks\price-action\17-intraday-and-multitimeframe.md`：Globex（隔夜）与 RTH、前日高低、跨周期语境。
- `ai-knowledge\learning\market-cycle\breakouts.md`：突破、跟进与突破失败。
- `ai-knowledge\learning\support-resistance-and-basic-patterns\support-and-resistance.md`：支撑、阻力、磁体。
- `ai-knowledge\learning\how-to-trade-prerequisites\traders-equation-and-probability.md`：交易者方程与概率口径。

拿不准的词先查这些文件，再回 Brooks 官方 glossary 核对，不造新词。

## 写法

- 中文正文用中文术语，首次出现附 Brooks 英文，如“突破失败（failed breakout）”；代码标识符、研究 ID 用英文术语，如 `prior_day_high`、`failed_breakout`。
- 描述看得见的价格行为：哪根 K 线、越过了哪个价位、有没有跟进（follow-through）、是否退回区间。价格去往前高前低，用磁体（magnet）、测试（test）、支撑 / 阻力（support / resistance）说明。
- 没有 Brooks 对应术语的现象，用平实的话描述可观察的价格变化，不借用其它流派的名字。

## 禁用词与替换

| 不用 | 用 |
|---|---|
| 扫流动性、liquidity sweep / grab | 测试（test）、突破（breakout）、突破失败（failed breakout）、磁体（magnet） |
| 猎杀止损、stop hunt、stop run | 突破失败（failed breakout）、陷阱（trap）、被套 / 被甩出（trapped in / out） |
| 库存、inventory | 被套的交易者（trapped traders）、保本离场（break-even exit）、买压 / 卖压（buying / selling pressure） |
| order block、supply / demand zone | 支撑 / 阻力（support / resistance）、信号棒（signal bar）、突破点（breakout point） |
| FVG、fair value gap、imbalance | 缺口（gap）、实体缺口（body gap）、微型缺口（micro gap）、测量缺口（measuring gap）、趋势棒（trend bar） |
| smart money | 强多 / 强空（strong bulls / bears）、机构（institution，仅确有语境时） |
| BOS、CHoCH、displacement、mitigation、premium / discount | 按可见行为写：突破、突破失败、趋势棒、测试、支撑 / 阻力 |
| auction、value area、mean reversion、Elliott wave | 交易区间（trading range）、磁体、测量走势（measured move）等对应的 Brooks 概念 |

## 概率与统计

- 每个概率写明事件、参考价位、时间窗与样本数，如“亚洲段越过前日 RTH 高点：38%（近 180 个交易日，68/180）”。
- 结构出现的频率不是交易胜率；涉及交易时按交易者方程（trader's equation）写出入场、止损、目标与概率。
- 结论只陈述统计到的事实；解释用 Brooks 的机制（磁体、突破与跟进、区间里双向交易约 50%），并与统计事实分开写。
