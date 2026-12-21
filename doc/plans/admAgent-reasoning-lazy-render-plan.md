# 推理内容前端懒渲染（A 方案，含“实时思考”设置开关）

> 状态：**已落地**（默认懒渲染；设置「实时思考」可切回实时模式）。本文件保留为方案记录。
> 边界：桌面端前端（`src/views/agent/*`、`src/i18n.js`）+ 桌面端设置（Rust `Settings` / `save_settings`、Wails `config.Settings` / `SettingsService`）与文档；`adm-go/frontend` 仍由镜像脚本生成；服务端 / DB / SSE 协议不改。
> 运行行为见 [`frontend-agent-conventions.md`](../desktop/frontend-agent-conventions.md) 与 [`agent-settings.md`](../desktop/agent-settings.md)。

---

## 1. 背景与结论

「会话越长、输入框打字越卡」的日志分析（详见 `admAgent.jsonl` / `adm-desktop.jsonl` 与本地 `admAgent.db`）显示：

- 流式期间 `renderMessages` 每秒被调度 18–20 次，单次 p50 约 20–25ms、p90 33–36ms，主线程被周期性占满；渲染任务之间才轮到键盘事件。
- 库内 **22,533 条消息含推理、最终思考文本 51.6MB、单条最大 87KB**；流式期服务端按 33ms 防抖发布整条消息快照（含累积推理）。
- 推理正文当前是**急切渲染**：思考期每帧按纯文本追加，思考结束后一次性 `renderMarkdown`。实测 90KB 文本追加 + 强制布局约 1.5ms/次，40KB Markdown≈7.7ms、90KB≈17ms。

**A 方案的结论**：数据库已经完整保存推理内容，前端可以只显示“正在思考中…”，等用户展开时再建 DOM/转 Markdown。它能省掉推理 DOM、文本布局、每步一次 Markdown 与内存/GC，但**不减少 SSE/IPC 传输与落库量**（那是服务端裁剪方案 B 的职责），也**不是**每帧 `renderMessages` 主体成本（工具卡对齐、强制布局、大纲）的根治手段。适合与低风险渲染优化批次叠加实施。

---

## 2. 目标与非目标

**做**：

- 流式思考期间只显示摘要“正在思考中…”，不创建推理正文 DOM；
- 思考结束后摘要改为“思考过程 · N 字”，用户点击展开时才构建正文；
- 历史消息（含压缩后的历史）同样默认折叠、按需构建；
- 思考中途用户主动展开时，行为与现状一致（纯文本追加，结束后转 Markdown）；
- Agent 设置新增「实时思考」开关（默认关 = 懒渲染；开启 = 现状：思考时自动展开并实时追加），作为行为回退入口。

**不做**：

- 不改变 `message` SSE 载荷（推理文本仍随快照下发），不做服务端裁剪；
- 不改变 DB schema、落库频率、压缩语义；
- 不改工具卡、决策卡、轮折叠、大纲与统计逻辑。

---

## 3. 现状实现（源码定位）

- `src/views/agent/render.js`
  - `buildPartElement` 的 `case "reasoning"`：立即创建正文 div；纯思考期 `textContent = thinking`，否则 `innerHTML = renderMarkdown(thinking)`；默认 `details.open = thinkingOpen`（自动展开）。
  - `updateMessageNode` 的 `case "reasoning"`：每帧更新正文（思考期经 `scheduleMarkdownText` 纯文本追加；思考结束后一次性 `innerHTML = renderMarkdown`），并 `pe.open = thinkingNow` 自动展开。
  - `_admDetailsState`：按 `partKey` 保存用户手动开合，节点重建时在 `alignMessagesInContainer` 内转移。
  - `partSig`：**包含 `thinking.length`**，因此每个 delta 都会让该消息签名变化、触发一次 `updateMessageNode`。
- `src/views/agent/template.js`：推理正文样式目前是内联样式，无 `.msg-reasoning-body` 类；摘要文案固定“💭 推理过程”。
- `src/i18n.js`：已有 `t()` 与 `tV()`（占位符替换），已有“推理过程”“正在思考...”等词条。
- 数据链路：历史消息由 `session.js` 的 `selectConversation` 一次拉全量（`GET /sessions/{sid}/messages`，DB 含 reasoning）；流式期 `store.updateMessage` 把整条消息快照写入 `S.messages`。服务端 `proto.ReasoningContent` 带 `started_at` / `finished_at`。

---

## 4. 行为规格（审核重点）

| 场景 | 预期行为 |
| --- | --- |
| 纯思考流式中（`msgThinkingOpen` 为 true） | 摘要显示“💭 正在思考中…”（可选 CSS 动画点 / 已思考秒数）；**正文不建 DOM**；默认折叠 |
| 思考结束（出现正文 / finish part） | 摘要改为“💭 思考过程 · N 字”；正文仍不构建 |
| 点击展开（已结束） | 一次性 `renderMarkdown` 构建正文并缓存，之后开合复用 |
| 点击展开（仍在思考） | 先按纯文本显示已收内容，后续按现有 80ms 策略追加；思考结束时一次性转 Markdown（复用 `_admMdPlain`） |
| 展开后又收起（仍在思考） | 停止正文更新并置 dirty；摘要继续更新；再次展开时用最新文本重建 |
| 历史消息 / 压缩后的历史 | 默认折叠、无正文；展开时从 `S.messages` 取 reasoning 渲染 |
| 决策轮 | 沿用 `DECISION_HIDDEN_PART_TYPES` 隐藏规则，不新增分支 |
| 推理被丢弃（`message deleted`） | 沿用现有删除与提示逻辑 |
| 空 reasoning | 不渲染空块（与现状的差异需评审确认） |
| 设置开启「实时思考」 | 回到现状：思考时自动展开、逐字实时追加；新消息不再懒构建 |
| 运行中切换开关 | 开启 → 当前仍在思考的消息补建正文并展开；关闭 → 已展开内容不销毁，后续新消息回到懒渲染 |

待确认：

1. 「实时思考」默认关闭（懒渲染）；开启后是否即时作用于当前正在思考的消息（建议是：自动展开并补建正文）。
2. 用户展开思考时是否进入手动滚动模式（建议是，避免后续输出把阅读位置推走；与轮 header 展开行为一致）。
3. 超大文本（>200KB）是否“先纯文本立即可读、idle 再格式化”（首版可只做一次性 Markdown，观察实测耗时后再加）。

---

## 5. 实施设计

### 5.1 元素状态

推理 `<details>` 元素上挂 `_admThink`：

```
{ text, built, dirty, plain, shownChars, startedAt, thinking }
```

摘要元素与正文元素引用也挂在 `<details>` 上，避免每帧 `querySelector`。

### 5.2 `buildPartElement`（reasoning 分支）

- 只创建 `<details class="msg-reasoning" data-key data-msgkey data-part-idx>` + `<summary class="msg-reasoning-summary">`；正文容器延后创建。
- 默认 `open = userState === true`；仅当设置开着「实时思考」时才用 `open = thinkingOpen` 自动展开。
- `toggle` 监听：保存 `_admDetailsState` 的同时调用 `ensureReasoningBody(details)`；若 `open` 是恢复出来的，构建后补调用一次（helper 幂等）。
- 摘要文本由 `updateReasoningSummary()` 生成。

### 5.3 新增 helper（`render.js`）

- `ensureReasoningBody(details)`：
  - `built && !dirty` 直接返回；
  - 文本优先取 `_admThink.text`，兜底按 `data-msgkey` 在 `S.messages` 查 `parts[partIdx].data.thinking`；
  - 思考中：`textContent` + `_admMdPlain = true`；已结束：`renderMarkdown` + `_admMdFence = endsInOpenFence(text)`；
  - 置 `built = true, dirty = false`。
- `updateReasoningSummary(details, text, thinkingNow, startedAt)`：
  - 只在“状态切换 / 字数跨过 200 字 / 秒数变化”时写 `textContent`，避免每个 delta 改 DOM；
  - 秒数取 `started_at`（服务端已写入）；缺失时用元素首次见到 delta 的 `Date.now()`；**不使用 setInterval**。

### 5.4 `updateMessageNode`（reasoning 分支）

1. 刷新 `_admThink.text` / `_admThink.thinking`；
2. `updateReasoningSummary(...)`；
3. `!built || !details.open` → `dirty = true`，跳过正文；
4. `built && details.open` → 沿用现有逻辑（思考中 `scheduleMarkdownText` 纯文本追加；结束时一次性转 Markdown）；
5. `pe.open = thinkingNow` 的自动展开只在设置「实时思考」开启时保留。

`partSig` 首版**保持现状**（含 `thinking.length`）：它只让该消息每帧多访问一次 `updateMessageNode`，成本很小；若后续需再降，可改为“非空 + 完成态 + 每 512 字一档”，与摘要节流对齐。

### 5.5 重建 / 恢复路径

- `alignMessagesInContainer` 全量重建分支：转移 `_admDetailsState` 后，对 `fresh.querySelectorAll("details.msg-reasoning[open]")` 调 `ensureReasoningBody`；
- `tryAppendMessageParts` 不重建已有 part，天然兼容；
- 切会话 / 切工作区时 DOM 销毁，无需处理。

### 5.6 样式与文案

- `template.js`：新增 `.msg-reasoning-summary`、`.msg-reasoning-body` 样式；思考中的点动画用纯 CSS（避免 JS 定时器）。
- `i18n.js`：新增“正在思考中…”“思考过程”“{n} 字”“实时思考”等词条，使用 `tV` 占位符。
- 可选（建议二期）：末条 assistant 消息处于纯思考态时，把底部“正在工作”指示器文案改成“正在思考中…”。

### 5.7 设置项「实时思考」

- 契约字段：`agent_live_reasoning`（`Option<bool>`；`None` / `false` = 懒渲染，`true` = 现状）。只存桌面端 `config.json`，**不同步 `admAgent.json`**，服务端无感知。
- 前端接线：
  - `render.js` 读 `S.settings.agent_live_reasoning === true`：决定 `buildPartElement` 是否按 `thinkingOpen` 自动展开、`updateMessageNode` 是否在“未展开”时也继续建正文；切换后下一条渲染生效。
  - `template.js`：在 Agent 设置「基础设置」组新增复选框 `settings-live-reasoning`，文案「实时思考」，说明「默认关闭：思考期间只显示“正在思考中…”，点击展开时才渲染；开启后恢复实时展开与逐字追加（长思考会明显增加渲染开销）」。
  - `agent.js`：把 `settings-live-reasoning` 加入 `change` 监听列表；`applySettings` 读取 `checked` 写入 `S.settings.agent_live_reasoning`。
  - `settings_dialog.js`：`updateSettingsUI` 回显 `checked = S.settings.agent_live_reasoning === true`；`saveSettings` **必须**加 `s.agent_live_reasoning = S.settings.agent_live_reasoning === true;`——该函数用 `load_settings` 结果逐字段重建后整体写盘，漏掉会被任何一次设置保存静默丢弃。
- Rust（ADM）：`src-tauri/src/common/types.rs` 的 `Settings` 增加
  `#[serde(default, skip_serializing_if = "Option::is_none")] pub agent_live_reasoning: Option<bool>`；
  `save_settings` 整体写盘即可，无需加入 `changed_agent_config` 的 admAgent.json 同步分支（纯桌面 UI 选项）。
- Wails（ADM-Go）：`adm-go/internal/config/config.go` 的 `Settings` 增加 `AgentLiveReasoning *bool`（tag `json:"agent_live_reasoning,omitempty"`）；`config.SaveSettings` 整体序列化即可持久化；`service/settings.go` 不需要把它加入 agent 同步字段。
- 行为细则：
  - 默认（`None` / `false`）走懒渲染；开启后新建的推理块默认展开并实时追加；
  - 开启瞬间对“当前仍在思考”的消息执行一次 `ensureReasoningBody` + `open = true`；
  - 关闭时不销毁已展开的正文（避免滚动跳动），只让后续新消息/新渲染回到懒模式。
- 文档：`doc/desktop/agent-settings.md` 增加该开关；`doc/desktop/frontend-agent-conventions.md` 增加“设置开/关两种渲染路径”的约定。

---

## 6. 风险清单

1. **重建时漏建正文**：`_admDetailsState` 恢复为 open 的节点必须补 `ensureReasoningBody`，否则展开空白——最高频回归点。
2. **思考中展开**：正文持续增长会推走阅读位置，需决定是否切手动滚动模式。
3. **超大文本展开**：90KB≈17ms 可接受；>200KB 建议纯文本先显示、idle 再格式化，否则点击会掉帧。
4. **摘要写入节流**：必须按状态/字数档/秒数节流，否则每个 delta 写 summary，等于把省下的 DOM 写回去。
5. **双端设置同步与字段丢失**：新字段必须同时进 ADM（Rust `Settings` + 前端 `saveSettings` 逐字段重建）与 ADM-Go（`config.Settings`），否则会出现一端能存、另一端保存时丢字段；`saveSettings` 漏加字段会被静默重置。默认值用 `Option<bool>` 表达“未设置 = 懒渲染”，避免旧 config 被当成用户主动“关闭”写回。
6. **空 reasoning / 异常数据**：`thinking` 为空时不建空块；`data-part-idx` 依赖 part 下标稳定（现有 `data-pk` 已按 part 下标写入）。
7. **`toggle` 程序化触发**：`details.open = true` 可能异步派发 `toggle`，helper 必须幂等。
8. **收益边界**：A 不减少 SSE/IPC 与落库；对输入卡顿只是部分改善，需与大纲/滚动/签名预计算等低风险项叠加验证。

---

## 7. 验证矩阵

- `pnpm typecheck`。
- 手动场景：
  1. 纯思考流式：正文无 DOM；结束后摘要变化；
  2. 思考中展开：实时追加；结束转 Markdown 不闪烁；
  3. 展开后收起：正文停止更新；再展开为最新文本；
  4. 历史轮展开：大量 reasoning 默认折叠、按需构建；
  5. 决策轮、推理丢弃、切会话返回、压缩后历史；
  6. 87KB 长思考展开耗时与输入延迟；
  7. 底部自动跟随 / 手动滚动 / 回到底部圆球；
  8. 中英文文案。
- 设置项：勾选/取消即时生效且重启后保留；保存其它设置不会重置该字段；ADM 与 ADM-Go 各验证一次；开启时恢复旧行为（自动展开 + 实时追加），关闭时回到懒渲染；运行中切换不销毁已展开内容。
- DevTools 检查：折叠时 `<details>` 无正文子节点；收起后正文不增长；改造前后 `renderMessages` PERF 计数、DOM 节点数、长任务数对比。
- ADM-Go：`adm-go/scripts/sync-frontend.mjs` 镜像后验证同样行为。

---

## 8. 回退方案（设置开关）

- 回退入口是设置项，不是代码常量：默认 `agent_live_reasoning = false`（懒渲染）；用户在「设置 → 基础设置」勾选「实时思考」即恢复旧行为（思考时自动展开 + 逐字追加），取消勾选回到懒渲染。
- 只存桌面端 `config.json`：无服务端改动、无 DB 迁移、无协议影响；紧急情况下也可直接编辑 `config.json` 把 `agent_live_reasoning` 置 `false`。
- 若开关本身回归（例如字段被保存流程丢弃），修复只涉及设置接线，不影响懒渲染/急切渲染两条渲染路径的代码。

---

## 9. 实施顺序

1. `render.js`：状态结构与两个 helper；
2. `buildPartElement` + `updateMessageNode` 改造（自动展开仅在设置开启时保留）；
3. 重建恢复路径补建；
4. 设置项接线：`template.js` / `agent.js` / `settings_dialog.js` + Rust `Settings` + Wails `config.Settings`（ADM 与 ADM-Go 同一次改动）；
5. `template.js` / `i18n.js` 样式与文案；
6. `doc/desktop/agent-settings.md` / `frontend-agent-conventions.md` 文档同步；
7. 手动长会话验证与指标对比；
8. 与低风险渲染优化批次（大纲不每帧刷新、写-only 滚动、签名预计算、工具输入缓存）一起复测输入延迟。

---
