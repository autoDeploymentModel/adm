# 界面视觉风格：星夜（Astral）

> 范围：桌面端（ADM Tauri 与 ADM-Go 共用 `src/`）的配色令牌、七套主题、壳层与视图的视觉覆盖层、图标与字体约定。
> 本风格不改 DOM 结构、id/class 命名、路由与任何交互行为，只通过令牌与皮肤层改变「看起来怎样」，并允许用外边距 / 圆角 / 阴影做少量版面微调（如浮动侧栏、弹窗留白）；前端结构约定见 [frontend-architecture.md](frontend-architecture.md)。

---

## 设计语言

- **一个语言、七种色调**：冷石墨蓝黑底 + 柔和长春花蓝主色为旗舰配色；另外六套只换色相与明暗，不换形状、圆角、间距与动效。浅色两套（云母白 / 青瓷）用冷灰白底 + 深墨字，主色加深以保住对比度。
- **克制的层叠质感**：无高饱和渐变、无发光描边、无厚重阴影。层次靠底色明度阶梯（`--c-bg` → `--c-panel` → `--c-raise`）与 1px 细线描边（`--c-border` / `--c-border-soft`）表达；卡片叠加极淡的主色径向罩层、内顶高光与大扩散低透明度投影，悬停上浮 2px；弹窗使用 28px 大圆角 + 径向罩层 + 深投影；仅状态圆点保留轻量脉冲。
- **形状**：卡片 24px（`--r-lg`）、弹窗 28px（`--r-xl`）、标准按钮与输入 12px（`--ctl-r` / `--btn-r`）、紧凑控件 10px、图标按钮 10px / 8px、状态 / 能力徽章用全圆角胶囊（`--r-pill`）、自定义复选框 6px、主题卡 24px。所有标签页统一为分段控件（`--c-track` 底槽 + `--c-track-active` 抬升滑块），不用药丸。
- **主色用法**：主按钮为纯色 `var(--c-accent)`，其上文字一律用 `--c-on-accent`（深墨字，浅色主题为白字）；焦点描边、激活态、运行中标识用主色或 `--c-accent-soft` / `--c-accent-line`。标题左侧不再有彩色竖条。
- **底栏**：`#hardware-bar` 为贴边的 slim 磨砂玻璃状态栏（`--c-glass` + `backdrop-filter: blur(28px) saturate(180%)`，顶部 1px 细线）。导航项为淡主色底 + 内描边的 11px 圆角分段，不再做浮动圆角胶囊 dock。
- **版面微调**：Agent 左侧栏与设置页左侧导航从贴边通栏改为内缩的浮动圆角卡片（24px 圆角 + 细线 + 投影），聊天头部与底栏共用磨砂玻璃；云端模型弹窗收紧留白（空提示隐藏、操作栏分隔线 + 右对齐）；模型卡保持 1440px 宽度下 4 列网格不变。
- **字体**：标题用 `--font-display`，正文 `--font-sans`（Inter / Segoe UI Variable / PingFang SC …），代码与硬件数值用 `--font-mono` 且 `font-variant-numeric: tabular-nums`（数字不跳动）。
- **动效**：只做 150–250ms 的悬浮 / 展开 / 切换过渡，缓动统一 `--ease`；`@media (prefers-reduced-motion: reduce)` 下关闭动画与过渡。
- **图标**：全应用统一使用「星夜图标系统 / Astral Icons」（`src/views/icons.js`，46 枚自绘线性图标）：`viewBox="0 0 24 24"`、`fill="none"`、`stroke="currentColor"`、`stroke-width="1.7"`、`stroke-linecap="round"`、`stroke-linejoin="round"`，尺寸随场景在 11–32px 间取值。壳层导航、更新弹窗、设置、云端、技能、Agent 全部图标（含关闭 / 下拉 / 加减 / 勾选 / 方向 / 状态 / 工具等）均由该图标库渲染，不使用 emoji、Unicode 符号字形或散落的内联 SVG 充当功能图标；图标继承 `currentColor`，随七套主题自动换色。
- **控件统一（Astral Controls）**：所有视图与弹窗的按钮、输入框、下拉框、文本域、分段标签、图标按钮、弹窗、卡片、复选框与吐司统一到同一套尺寸 / 圆角 / 状态梯度，消灭各视图各自的圆角与高度（详见下文「控件统一规范」）。

## 分层结构（为什么这样写）

| 层 | 位置 | 负责 |
| --- | --- | --- |
| 令牌层 | `index.html` `<head>` 内 `<style>` 的 `:root` 与 6 个 `html[data-theme="…"]` 块 | 只声明 CSS 变量（颜色、圆角、缓动、字体、阴影基色），不写选择器规则 |
| 壳层样式 | `index.html` `<head>` 内同一段 `<style>` | `#app` 环境光、`#hardware-bar` 贴边玻璃底栏、`.hw-*`、更新弹窗、加载进度、全局横幅 |
| 皮肤覆盖层 | `index.html` `</style>` 前、`#app` 之后的 `<style id="adm-skin">` | 对五个视图（模型列表 / 设置 / 技能 / 云端 / Agent）既有 DOM 的视觉覆盖 |

- **为什么令牌放 `<head>`、视图样式放 `#adm-skin`**：视图的 `<style>` 写在各自 ES 模块的 `template` 字符串里，随视图注入 `#view-root`；`#adm-skin` 位于 `#view-root` 之后的文档末尾，同优先级时后出现者胜出，因此**不需要改任何视图模板的结构或删除旧 CSS**，只靠覆盖层就能整体换肤，旧样式仍可作为兜底、也方便回滚。
- **为什么皮肤层只写选择器规则**：`template` 之外的 `document.body` 直挂元素（设置页的 `.save-toast` / `.error-toast`，技能页 `.skills-toast`）不在 `#view-root` 内，给它们写规则不能加 `#view-root` 前缀，否则命中不到（旧实现曾出现通知仍是旧版绿色方块的问题）。
- **视图内规则优先级**：皮肤层多数直接沿用视图的 class 选择器（同优先级靠文档顺序胜出）；只有当视图里有更高优先级的规则（`#xxx`、复合选择器或后写的覆盖）压不住时，才加 `#view-root` 前缀或提高一级选择器，不使用 `!important`。

## 主题

主题 id 保持不变（`ui.theme` 存在服务端 `admAgent.json` 的 `desktop.ui.theme`，`localStorage["adm-theme"]` 只做首屏缓存）：旧用户升级后不需要迁移配置，`default` 等历史 id 直接映射到新配色。`vscode` 是旗舰也是兜底——没有独立的 `html[data-theme="vscode"]` 块，直接复用 `:root`。

| id | 中文名 | 英文名 | 类型 | 主色 | 背景 |
| --- | --- | --- | --- | --- | --- |
| `vscode` | 星夜蓝 | Astral Blue | 暗色（旗舰，兜底） | `#8b9cff` | `#0b0d12` |
| `default` | 极光青 | Aurora Mint | 暗色 | `#56e0c2` | `#0a0f10` |
| `onedark` | 晴空蓝 | Clear Sky | 暗色 | `#6fb8ff` | `#0a0e14` |
| `github` | 紫藤 | Iris | 暗色 | `#b199ff` | `#0c0b13` |
| `dracula` | 蔷薇粉 | Rose | 暗色 | `#ff8fc4` | `#100c11` |
| `light` | 云母白 | Mica | 浅色 | `#2f55e8` | `#f4f5f8` |
| `sepia` | 青瓷 | Celadon | 浅色 | `#0c8a6e` | `#eef4f1` |

- **色板注册表** `window.__ADM_THEMES`（`index.html` 头部脚本）：数组顺序即设置页「外观主题」的卡片顺序，第一项 `vscode` 排第一；每项 `{ id, name, colors }`，`colors` 是 4 色 swatch（依次取该主题的 `--c-bg` / `--c-panel` / `--c-accent` / `--c-text-hi`），设置页直接按它渲染预览条，**新增主题时这里与 `:root`/主题块两处必须一起加**。
- **主题名翻译**：`src/i18n.js` 按中文名作 key 映射英文名（上表英文名）；主题说明文案的英文翻译也在 `i18n.js`。改主题名要同步改这两处。
- **`applyTheme(id)`**（`index.html` 头部脚本）：校验 id 是否在 `__ADM_THEMES` 中，非法值回落到 `vscode`；无论是否命中都执行 `documentElement.setAttribute("data-theme", theme)` 并写入 `localStorage["adm-theme"]`，所以 `html[data-theme]` 永远是合法 id（`vscode` 时走 `:root` 变量）。
- **切换链路不变**：设置页点击主题卡 → `applyTheme(id)` → 成功 `PATCH /v1/settings { ui: { theme } }`，失败回滚到上一个主题并弹 `.error-toast`（见 [agent-settings.md](agent-settings.md) 的配置读写链路）。

## 令牌清单（`index.html` `:root` 及各主题块）

> 星夜 2.0 在原有令牌上新增 `--c-card-border`（卡片 / 分栏描边，浅色主题自动加深）、`--c-track` / `--c-track-active`（分段控件底槽与滑块，浅色主题为白底）。控件统一在皮肤层追加 `--ctl-h: 40px`、`--ctl-r: 12px`、`--btn-h: 36px` / `--btn-h-sm: 32px` / `--btn-h-micro: 28px`、`--btn-r: 12px` / `--btn-r-sm: 10px`、`--icon-btn: 32px` / `--icon-btn-sm: 26px` / `--icon-btn-micro: 18px` 等语义变量（全部引用既有 `--r-*` 或固定刻度）。

- **表面**：`--c-bg` 页面底、`--c-bg-deep` 更深一层（输入框 / 代码块底）、`--c-panel` 卡片、`--c-panel-2` 次级卡片、`--c-raise` / `--c-raise-2` 悬浮态、`--c-overlay` / `--c-overlay-strong` 低透明度叠层。
- **描边**：`--c-border`、`--c-border-soft`、`--c-border-hi`、`--c-card-border`（卡片与浮动侧栏专用）。
- **分段控件**：`--c-track`（底槽）、`--c-track-active`（激活滑块）。
- **主色**：`--c-accent`、`--c-accent-2`（按压与次级强调）、`--c-accent-rgb`、`--c-accent-soft`（13–14% 透明底）、`--c-accent-line`（32–34% 透明描边）、`--c-on-accent`（主色上的文字，深墨色；浅色主题为白）。
- **状态**：`--c-success` / `--c-danger` / `--c-warning` / `--c-info` 及各自的 `-rgb` 三通道变量（用于 `rgba(var(--c-xxx-rgb), 0.14)` 这类半透明底）。
- **文字**：`--c-text-hi`（高亮标题）、`--c-text`、`--c-text-2`、`--c-text-3`（说明文字，最低可读档）、`--c-text-4`（弱化装饰）。正文说明不要低于 `--c-text-3`。
- **氛围与玻璃**：`--c-ambient-1` / `--c-ambient-2`（页面顶部极淡的两团径向光，透明度 ≤ 0.10）、`--c-glass`（底栏 / 浮层半透明底）。
- **几何与动效**：`--r-xs: 8px`、`--r-sm: 12px`、`--r-md: 16px`、`--r-lg: 24px`、`--r-xl: 28px`、`--r-pill: 999px`、`--ease: cubic-bezier(0.2, 0.8, 0.2, 1)`、`--shadow-color`（阴影 RGB 三通道，浅色主题为冷灰蓝 `15, 23, 42` 而非纯黑）。
- **字体**：`--font-sans`、`--font-display`、`--font-mono`。

## 皮肤层覆盖范围（`<style id="adm-skin">`）

- **壳层**：`#app` 环境光背景、`#hardware-bar` 贴边磨砂玻璃底栏 + 导航分段（激活态淡主色底 + 主色字）、HTTP 状态点、更新弹窗（64px 圆角图标徽章 + 成功 / 警告 / 错误色语义）、`#view-progress` 加载条、`#agent-unavailable-banner`。
- **模型列表**：14px 圆角分段式类型 TAB（底槽 + 抬升滑块，单项高 32px / 10px 圆角）、24px 圆角模型卡片（22px 内边距、极淡主色径向罩层 + 内顶高光 + 大扩散投影，运行中主色描边 + 主色淡罩）、胶囊状态 / 能力徽章、卡片内 32px 高紧凑按钮组（主按钮 / 次按钮 / 淡主色下载 / 幽灵危险 / 危险柔和五种变体）、进度条、确认弹窗。
- **设置**：顶部返回栏（36px 次按钮）、左侧浮动圆角导航卡（210px + 24px 圆角 + 投影，激活项淡主色底 + 主色字 + 内描边）、各面板（12px 圆角 40px 高输入框与下拉框，统一自定义下拉箭头）、自定义复选框（16px 圆角方框 + `--c-on-accent` 勾选 + 主色环）、24px 圆角主题卡（4 色 swatch、激活主色描边 + 柔光环）、微信 Bot 操作按钮（主 / 次 / 危险柔和 36px 同高）、确认与配对码弹窗、关于页。
- **技能**：分段 TAB、12px 圆角 40px 搜索框与 36px 上传按钮、24px 圆角卡片（22px 内边距、40px 圆角图标块、胶囊徽章、32px 紧凑操作按钮；操作栏 `flex-wrap` + 不换行按钮，状态与按钮永不竖排挤压）、安装 / 卸载对话框。
- **云端模型**：24px 圆角模型卡（22px 内边距）、32px 幽灵文字操作按钮（修改 / 删除）、48px 圆角 16px 虚线添加区、28px 圆角添加 / 编辑弹窗（分隔线 + 右对齐 36px 操作按钮）、12px 圆角 40px 输入框、复选框（与设置页同款自定义外观）。
- **Agent**：内缩浮动侧栏（268px + 24px 圆角 + 细线 + 投影）、会话列表（12px 圆角项，激活项淡主色底 + 主色小圆点 + 内描边）、12px 圆角工作区选择、36px 新建会话主按钮、工具区（`tools-tabs` 改为紧凑分段标签：12px 圆角底槽 / 28px 高单项 / 8px 圆角滑块）、磨砂玻璃聊天头部、24px 圆角 `msg-round` 卡片（用户气泡 16px 圆角淡主色底 + 主色细线，assistant 透明无底）、工具消息 / 推理块 / 决策卡、22px 圆角贴底 composer 与统一 30px 高 / 10px 圆角工具栏按钮（模型 / 推理 / 决策 / 技能 / 压缩 / 记忆 / 微信 / 附件 / 停止 / 发送同高同圆角，激活态统一淡主色）、16px 圆角下拉、28px 圆角设置 / 记忆 / MCP 弹窗（40px 高统一字段 + 自定义下拉箭头 + 16px 圆角内部分区）、状态栏、12px 圆角 outline fab、todo 面板。
- **全局浮层**：`.cloud-toast` / `.skills-toast` 统一 14px 圆角 / 11×18 内边距 / 磨砂玻璃；遮罩层与弹窗统一 28px 圆角、径向罩层与深投影。

## 视图侧为配合新风格做的最小改动

- `src/views/agent/utils.js`：Markdown 代码块改 10px 圆角 + `--font-mono`；行内代码由深色硬编码底改为 `rgba(128,128,128,0.2)` + `color: inherit`。
- `src/views/skills.js`：搜索框增加图标前缀，上传按钮与技能卡片图标统一调用 `icons.js`（搜索 `search` / 上传 `upload` / 卡片 `blocks` / 已安装 `check`），并交给皮肤层染成 40×40 圆角主色方块。
- `src/views/settings.js` 与 `src/i18n.js`：主题说明文案改为「同一套『星夜』设计语言下的七种色调」，主题名换新。
- `src/views/icons.js`（新增）：星夜图标系统唯一来源，导出 `icon(name, size)` 与 `ICON_NAMES`；`icon()` 输出带 `.adm-icon` / `.adm-icon-{name}` class 的统一内联 SVG（24×24 网格、1.7px 圆角描边、`currentColor`、`aria-hidden="true"`）。
- `src/views/agent/template.js`、`ui.js`、`render.js`、`session.js`、`memory.js`、`tools.js`、`workspace.js`、`decision_mode.js`、`model.js`、`skill_selector.js`、`attach.js`：工具栏 / 侧栏 / 附件 / 思考 / 空态 / 权限提示 / 会话操作 / 项目记忆 / 工作目录 / 决策卡等全部改为调用 `icon()`（如 `plus`、`x`、`chevron-down`、`rotate-ccw`、`diamond`、`split`、`trending-up`、`edit`、`check`、`circle-dot`、`circle`、`refresh`、`search` 等）；工具调用与结果标题去掉符号前缀，成功 / 失败文字颜色改用 `var(--c-success)` / `var(--c-danger)`；本地 / 云端模型与支持图片的标记改为纯文字标签；会话列表的星标、选中项圆点改为 CSS 小圆点。
- `src/views/settings.js`、`cloud_models.js`、`skills.js`、`index.html`：返回 / 添加 / 搜索 / 上传 / 关闭 / 选中勾等图标改为 `icon()`；`index.html` 头部静态壳层导航直接内嵌图标库同源路径（避免首屏闪烁），更新弹窗全部 emoji（下载 / 最新 / 失败 / 安装包 / 清单 / 警告 / 完成 / 安装 / 修复）换为统一图标徽章；`i18n.js` 清理带 emoji 的旧文案键（`最新` / `收` / `发` / `取消排队` 改为纯文字 + 图标）。

## 图标系统（Astral Icons）

- **唯一来源**：`src/views/icons.js` 的 `ICONS` 字典按名称保存路径片段；视图、弹窗、模板必须通过 `icon(name, size)` 取图标，不直接手写 `<svg>`，也不使用 emoji / Unicode 符号字形。
- **统一规格**：`viewBox="0 0 24 24"`、`fill="none"`、`stroke="currentColor"`、`stroke-width="1.7"`、`stroke-linecap="round"`、`stroke-linejoin="round"`；2px 关键线、圆角端点、几何中心对齐 24 网格；输出根节点自带 `class="adm-icon adm-icon-{name}"` 与 `aria-hidden="true"`，默认 `size=16`。
- **尺寸梯度**：行内 / 徽章 11–14px（按钮、下拉箭头、移除、勾选、工作目录标记）、导航 / 卡片 15–18px（底栏、工具栏、技能卡、空态）、弹窗主图标 22–32px（更新弹窗徽章 32px，外框 64px 圆角 20px + 主色 12% 透明底）。
- **颜色语义**：默认继承 `currentColor`（按钮 / 标题 / 工具栏）；更新弹窗图标徽章支持 `.ok`（成功绿）、`.warn`（警告琥珀）、`.err`（失败红）三档语义色，均用固定可读色 + 12% 透明底。
- **静态壳层**：`index.html` 的 5 个底栏导航图标位于模块脚本之前，直接内嵌与 `icons.js` 完全一致的路径、class 与 1.7 描边；改图标形状时两处同步（其余所有图标都走 `icon()`，无需改 HTML）。
- **新增图标**：在 `ICONS` 中按 kebab-case 命名追加（如 `chevron-right`、`rotate-ccw`），保持上述网格与线宽；同时更新本文件与图标总览截图。图标名清单可直接读 `ICON_NAMES`。

## 控件统一规范（Astral Controls）

所有规则集中在 `<style id="adm-skin">` 末尾的控件统一块，通过 `:is(#app, #update-dialog)` 前缀压制视图内联样式与旧的零散覆盖；模板中不再为按钮 / 输入写死内联样式。

| 控件族 | 高度 / 尺寸 | 圆角 | 内边距 / 字号 | 使用场景 |
| --- | --- | --- | --- | --- |
| 标准按钮 | 36px | 12px | 0 16px / 13px / 550（主按钮 600） | 保存、恢复默认、返回、新建会话、上传技能、弹窗确定 / 取消、云端与设置按钮、微信 Bot 操作 |
| 紧凑按钮 | 32px | 10px | 0 12px / 12.5px / 550 | 模型卡操作 `.card-actions .btn`、技能卡 `.skill-btn`、云端卡 `.cloud-action-btn`、日志按钮 `.browse-btn`、侧栏设置按钮、重装按钮 |
| 工具条按钮 | 30px | 10px | 0 10–12px / 12.5px / 550 | Agent composer 的模型 / 推理 / 决策 / 技能 / 压缩 / 记忆 / 微信 / 附件 / 停止 / 发送，全部同高同圆角 |
| 微按钮 | 28px | 8px | 0 10px / 12px / 550 | 提示条修复按钮 `.hint-fix-btn`；更轻的侧栏元按钮（清除全部 / 添加 MCP）为 24px / 8px / 11.5px |
| 大号添加区 | 48px | 16px | 0 16px / 13.5px / 550，虚线描边 | 云端模型页「添加云端模型」 |
| 图标按钮 | 32×32 | 10px | 0 / 图标 16px | 弹窗关闭（设置 / 云端 / outline）；紧凑 26×26 / 8px 用于消息撤销、记忆操作、工作目录删除、技能刷新；18×18 / 6px 用于附件移除；浮动按钮为 36–38px / 12px |
| 输入框 / 下拉框 | 40px | 12px | 0 14px / 13.5px / 450，背景 `--c-bg-deep`，下拉箭头由皮肤层统一绘制 | 设置参数、语言 / 推理 / 分片方式、云端模型弹窗、技能搜索、Agent 设置 / 记忆 / MCP 弹窗；AI 设置项仍可按行内布局收窄宽度 |
| 文本域 | 自适应，最小 84px | 12px | 10px 14px / 13.5px / 1.55 | 记忆内容、MCP 参数 / 环境变量 / 请求头；配对码输入框为 46px 高居中数字 |
| 分段标签 | 单项 32px | 容器 14px / 单项 10px | 0 16px / 13px | 模型列表 TAB、技能商店 / 我的技能 TAB；Agent 工具区为紧凑版：单项 28px、容器 12px、单项 8px |
| 弹窗 | — | 28px | 常规 28px；settings 标题区 18×22 / 内容 20×22；cloud 标题区 20×24×16 / 内容 20×24×24 | `.modal-box` / `.confirm-dialog` / `.skills-dialog` / `.cloud-dialog` / `.settings-modal` / `#update-dialog` 共用同一表面、描边、径向罩层与深投影 |
| 卡片 | — | 24px | 22px 内边距、12px 间距 | 模型卡、技能卡、云端服务商卡、主题卡统一；卡片内图标块 40×40 / 12px |
| 复选框 | 16×16 | 6px | 主色勾选 + `--c-on-accent` 勾 | 设置、云端、MCP 全部复用同一外观；`.agent-switch` 开关保持 38×22 并排除在普通复选框外观之外（整块可点） |
| 吐司 | — | 14px | 11px 18px / 13px | 云端、技能保存提示统一磨砂玻璃表面 |

**按钮语义变体**（所有尺寸族共用同一语义配色）：

- **主按钮**：`--c-accent` 纯色底 + `--c-on-accent` 字 + 600 字重 + 顶部 1px 内高光；悬停仅提亮 6%，禁用回落 `--c-overlay-strong` + `--c-text-4`。
- **次按钮**：`--c-overlay` 底 + `--c-border-soft` 描边 + `--c-text` 字；悬停 `--c-overlay-strong` + `--c-border-hi` + `--c-text-hi`。
- **幽灵按钮**：透明底、透明描边、`--c-text-3` 字；悬停 `--c-overlay` + `--c-text-hi`（云端卡「修改 / 删除」）。
- **淡主色按钮**：主色 10% 底 + 30% 描边 + 主色字（模型卡「下载」、`.btn-download`）。
- **危险实心**：`--c-danger` 底 + 白字（删除确认、云端删除）。
- **危险柔和**：危险色 8% 底 + 28% 描边 + 危险字（停止、卸载、解绑、重新安装、清空日志、修复提示）。
- **幽灵危险**：透明底，默认 `--c-text-3`，悬停才转为危险色 10% 底 + 危险字（模型卡「删除」）。
- **虚线添加**：主色 8% 底 + 42% 虚线描边 + 主色字（Agent 侧栏添加记忆 / MCP）。
- 所有按钮统一 `:focus-visible` 2px 主色焦点环、`transition` 使用 `--ease`、`:active` 轻微缩放 0.985；所有下拉与弹窗使用 16px 浮层 / 28px 弹窗圆角与同一深投影。

**模板清理（为统一控件做的最小必要改动）**：

- `src/views/settings.js`：微信 Bot 绑定 / 暂停 / 解绑三个按钮去掉写死的背景 / 圆角 / 内边距，分别挂 `.wxbot-bind-btn` / `.wxbot-toggle-btn` / `.wxbot-unbind-btn`；检查更新按钮、配对码输入框、更新弹窗次要按钮去掉内联样式，交给统一按钮与字段规则。
- `src/index.html`：更新弹窗「跳过此版本」去掉内联字号 / 内边距，融入标准次按钮。
- `src/views/skills.js` 的「我的技能」操作栏：`.skill-card-actions` 允许换行并设 8px 行距，`.skill-status` 不换行并 `margin-right:auto`，`.skill-btn` 不收缩不换行（`flex: 0 0 auto; white-space: nowrap`），修复窄卡片下「查看 / 打开目录 / 卸载」被压成竖排逐字换行的问题。
- Agent 记忆 / MCP 弹窗：皮肤层将其纵向 `.param-row` 改为拉伸对齐并释放标签固定宽度，避免长标签折行、嵌套字段宽度塌缩（字段统一占满弹窗宽度）。

## 维护约定

- **只动样式不动结构**：新增视觉一律通过令牌 + 皮肤层；不得改已有元素的 id、class、DOM 嵌套顺序或事件绑定。
- **禁止写死颜色**：视图与皮肤层内新写规则一律引用 `var(--c-*)` 或 `rgba(var(--c-*-rgb), a)`；阴影用 `rgba(var(--shadow-color), a)`，否则换主题或浅色主题下会露馅。
- **代码文件禁止注释**：`<style id="adm-skin">` 与其它源码一样不写 CSS 注释；分节标识只存在于设计草稿里，合入前全部剥离。
- **新增控件时先查令牌**：优先套用现有卡片 / 分段 / 按钮类，而不是另起一套尺寸与圆角；不引入渐变、发光或重阴影。新按钮 / 输入 / 下拉必须从上面的尺寸表选一档，变体从七种按钮语义里选一种，并用 `:is(#app, #update-dialog)` 前缀确保压过视图内联样式。
- **模板不写控件内联样式**：按钮 / 输入 / 下拉的圆角、高度、内边距、字号、颜色统一放在皮肤层；模板只负责结构、语义类名与 `display:none` 这类状态控制。
- **浅色主题是硬约束**：任何新的半透明白 / 黑叠层（`rgba(255,255,255, …)`）都要在 `light`、`sepia` 下目检，改用 `--c-overlay*` 或以主色 / 状态色半透明代替。
- **改完自检**：`pnpm typecheck`；在示例数据下逐页检查五个视图与关键弹窗，至少覆盖 `vscode`、`default`、`light` 三套主题。