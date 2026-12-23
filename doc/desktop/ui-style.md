# 界面视觉风格：星夜（Astral）

> 范围：桌面端（ADM Tauri 与 ADM-Go 共用 `src/`）的配色令牌、七套主题、壳层与视图的视觉覆盖层、图标与字体约定。
> 本风格不改 DOM 结构、id/class 命名、路由与任何交互行为，只通过令牌与皮肤层改变「看起来怎样」，并允许用外边距 / 圆角 / 阴影做少量版面微调（如浮动侧栏、弹窗留白）；前端结构约定见 [frontend-architecture.md](frontend-architecture.md)。

---

## 设计语言

- **一个语言、七种色调**：冷石墨蓝黑底 + 柔和长春花蓝主色为旗舰配色；另外六套只换色相与明暗，不换形状、圆角、间距与动效。浅色两套（云母白 / 青瓷）用冷灰白底 + 深墨字，主色加深以保住对比度。
- **克制的层叠质感**：无高饱和渐变、无发光描边、无厚重阴影。层次靠底色明度阶梯（`--c-bg` → `--c-panel` → `--c-raise`）与 1px 细线描边（`--c-border` / `--c-border-soft`）表达；卡片叠加极淡的主色径向罩层、内顶高光与大扩散低透明度投影，悬停上浮 2px；弹窗使用 28px 大圆角 + 径向罩层 + 深投影；仅状态圆点保留轻量脉冲。
- **形状**：卡片 24px（`--r-lg`）、弹窗 28px（`--r-xl`）、按钮与输入 11–12px（在 `--r-sm` / `--r-md` 附近取值）、状态 / 能力徽章用全圆角胶囊（`--r-pill`）、自定义复选框 6px、主题卡 20px。标签页用分段控件（`--c-track` 底槽 + `--c-track-active` 抬升滑块），不用药丸。
- **主色用法**：主按钮为纯色 `var(--c-accent)`，其上文字一律用 `--c-on-accent`（深墨字，浅色主题为白字）；焦点描边、激活态、运行中标识用主色或 `--c-accent-soft` / `--c-accent-line`。标题左侧不再有彩色竖条。
- **底栏**：`#hardware-bar` 为贴边的 slim 磨砂玻璃状态栏（`--c-glass` + `backdrop-filter: blur(28px) saturate(180%)`，顶部 1px 细线）。导航项为淡主色底 + 内描边的 11px 圆角分段，不再做浮动圆角胶囊 dock。
- **版面微调**：Agent 左侧栏与设置页左侧导航从贴边通栏改为内缩的浮动圆角卡片（24px 圆角 + 细线 + 投影），聊天头部与底栏共用磨砂玻璃；云端模型弹窗收紧留白（空提示隐藏、操作栏分隔线 + 右对齐）；模型卡保持 1440px 宽度下 4 列网格不变。
- **字体**：标题用 `--font-display`，正文 `--font-sans`（Inter / Segoe UI Variable / PingFang SC …），代码与硬件数值用 `--font-mono` 且 `font-variant-numeric: tabular-nums`（数字不跳动）。
- **动效**：只做 150–250ms 的悬浮 / 展开 / 切换过渡，缓动统一 `--ease`；`@media (prefers-reduced-motion: reduce)` 下关闭动画与过渡。
- **图标**：壳层导航、技能图标、Agent 工具栏 / 侧栏 / 附件与思考图标一律内联 SVG 线性图标（`viewBox="0 0 24 24"`，`fill="none"`，`stroke="currentColor"`，`stroke-width="1.7"`，14–16px），不再用 emoji 充当功能图标；动态生成的标题与结果文案也不再带 emoji 前缀，工具错误 / 成功颜色改用 `var(--c-danger)` / `var(--c-success)`。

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

> 星夜 2.0 在原有令牌上新增 `--c-card-border`（卡片 / 分栏描边，浅色主题自动加深）、`--c-track` / `--c-track-active`（分段控件底槽与滑块，浅色主题为白底）。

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

- **壳层**：`#app` 环境光背景、`#hardware-bar` 贴边磨砂玻璃底栏 + 导航分段（激活态淡主色底 + 主色字）、HTTP 状态点、更新弹窗、`#view-progress` 加载条、`#agent-unavailable-banner`。
- **模型列表**：14px 圆角分段式类型 TAB（底槽 + 抬升滑块）、24px 圆角模型卡片（极淡主色径向罩层 + 内顶高光 + 大扩散投影，运行中主色描边 + 主色淡罩）、胶囊状态 / 能力徽章、按钮体系（11px 圆角；启动为纯色主按钮带柔和主色投影，删除为无边框幽灵按钮）、进度条、确认弹窗。
- **设置**：顶部返回栏（内联填充式返回按钮）、左侧浮动圆角导航卡（210px + 24px 圆角 + 投影，激活项淡主色底 + 主色字 + 内描边）、各面板（26px 标题 / 34px 组间距 / 12px 圆角 42px 高输入框）、自定义复选框（16px 圆角方框 + `--c-on-accent` 勾选）、20px 圆角主题卡（4 色 swatch、激活主色描边 + 4px 柔光环）、保存按钮、确认弹窗、关于页。
- **技能**：分段 TAB、12px 圆角搜索框与上传按钮、24px 圆角卡片（40px 圆角图标块 + 胶囊徽章 + 11px 圆角按钮）、安装 / 卸载对话框。
- **云端模型**：24px 圆角模型卡、操作按钮、18px 圆角虚线添加区、28px 圆角添加 / 编辑弹窗（空提示占位隐藏、间距 12px、分隔线 + 右对齐操作按钮）、12px 圆角输入框、复选框（与设置页同款自定义外观）。
- **Agent**：内缩浮动侧栏（268px + 24px 圆角 + 细线 + 投影）、会话列表（12px 圆角项，激活项淡主色底 + 主色小圆点 + 内描边）、12px 圆角工作区选择与 13px 圆角新建按钮、工具区、磨砂玻璃聊天头部、24px 圆角 `msg-round` 卡片（用户气泡 16px 圆角淡主色底 + 主色细线，assistant 透明无底）、工具消息 / 推理块 / 决策卡、22px 圆角贴底 composer 与 10–11px 圆角工具栏按钮、16px 圆角下拉、28px 圆角设置弹窗、状态栏、12px 圆角 outline fab、todo 面板。
- **全局浮层**：`.save-toast` / `.error-toast` / `.skills-toast`（半透明成功 / 危险底 + 描边 + 模糊）、遮罩层与弹窗圆角阴影。

## 视图侧为配合新风格做的最小改动

- `src/views/agent/utils.js`：Markdown 代码块改 10px 圆角 + `--font-mono`；行内代码由深色硬编码底改为 `rgba(128,128,128,0.2)` + `color: inherit`。
- `src/views/skills.js`：去掉技能页标题与上传 / 安装 / 卸载弹窗的 emoji；技能卡片的 `skill-card-icon` 由 `🧩` 换为内联 SVG blocks 图标，并交给皮肤层染成 34×34 圆角主色方块。
- `src/views/settings.js` 与 `src/i18n.js`：主题说明文案改为「同一套『星夜』设计语言下的七种色调」，主题名换新。
- `src/views/agent/template.js`、`ui.js`、`render.js`、`decision_mode.js`、`model.js`、`skill_selector.js`、`attach.js`、`session.js`：工具栏 / 侧栏 / 附件 / 思考 / 空态 / 权限提示等处的 emoji 改为内联 SVG 线性图标；工具调用与结果标题去掉 `🔧` / `✅` / `❌` / `📎` / `💭` 前缀，成功 / 失败文字颜色改用 `var(--c-success)` / `var(--c-danger)`；本地 / 云端模型与支持图片的标记改为纯文字标签；会话列表的星标改为 CSS 小圆点。

## 维护约定

- **只动样式不动结构**：新增视觉一律通过令牌 + 皮肤层；不得改已有元素的 id、class、DOM 嵌套顺序或事件绑定。
- **禁止写死颜色**：视图与皮肤层内新写规则一律引用 `var(--c-*)` 或 `rgba(var(--c-*-rgb), a)`；阴影用 `rgba(var(--shadow-color), a)`，否则换主题或浅色主题下会露馅。
- **代码文件禁止注释**：`<style id="adm-skin">` 与其它源码一样不写 CSS 注释；分节标识只存在于设计草稿里，合入前全部剥离。
- **新增控件时先查令牌**：优先套用现有卡片 / 分段 / 按钮类，而不是另起一套尺寸与圆角；不引入渐变、发光或重阴影。
- **浅色主题是硬约束**：任何新的半透明白 / 黑叠层（`rgba(255,255,255, …)`）都要在 `light`、`sepia` 下目检，改用 `--c-overlay*` 或以主色 / 状态色半透明代替。
- **改完自检**：`pnpm typecheck`；在示例数据下逐页检查五个视图与关键弹窗，至少覆盖 `vscode`、`default`、`light` 三套主题。