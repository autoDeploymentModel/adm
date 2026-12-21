# Agent 统计页面实施规格（面向 AI 开发）

> **状态：已按配置服务端化同步（待实施）。** 前置依赖 `config-server-centralization-plan.md` 已落地（P0–P3；服务端常驻租约、`admAgent.json.desktop.workdirs`、`/v1/settings`、`src/settings.js` 已就绪）；实施排期见其 §8（先做配置服务端化，暂不做本页）。
>
> **范围**：`admAgent/`（新增 `GET /v1/stats/overview` 与统计聚合）、`src/`（新增 `views/stats.js` 等共享前端）；ADM Rust（`src-tauri/`）与 ADM-Go Go 后端**不改**、不新增 SQLite 依赖与 IPC；ADM-Go 前端由 `adm-go/scripts/sync-frontend.mjs` 镜像。
>
> **需求原文**：底部栏在「技能管理」旁边增加「统计」；统计 Agent 页所有工作目录的对话轮次、全部时间、工具调用次数、每个项目消耗的 Token（按字符大概换算），并给出综合总汇；页面要求美观、清晰明了。
>
> 本文的字段名、端点、状态 token、口径公式、SQL 与夹具均为契约，实现必须逐字一致。关联方案：[`config-server-centralization-plan.md`](config-server-centralization-plan.md)。

## 1. 目标、边界与决策

### 1.1 目标

- **入口**：底部栏 `技能管理` 右侧新增 `统计`（`#stats-btn`，图标 📊，路由 `#/stats`，视图 `src/views/stats.js`）；ADM 与 ADM-Go 共用同一份前端（`adm-go/frontend/dist` 由 `sync-frontend.mjs` 镜像生成）。
- **数据源**：服务端 `desktop.workdirs` 生效视图（与 Agent 页下拉、`GET /v1/settings/workdirs` 同源）下每个工作目录的 `.admAgent/admAgent.db`（SQLite 只读聚合）；不依赖日志文件。
- **聚合**：admAgent 服务端单点实现 `GET /v1/stats/overview`；前端经 `agent_http_request` 调用（不新增桌面 IPC）。
- **核心口径**（详见 §2）：对话轮次 = 顶层会话 user 消息数；累计用时 = 每轮「用户发出 → 本轮最后一条消息结束」耗时之和（不含轮间闲置）；工具调用 = 全部会话（含子代理）`tool_call` part 数；估算 Token = 按字符折算（ASCII ≈ 4 字符 = 1 token，非 ASCII 1 字符 = 1 token），分五类。
- **页面**：顶部「综合总汇」大卡片（4 主指标 + Token 构成条 + 范围底栏）→ 近 30 天趋势 + 常用工具 → 「按项目」卡片列表（可排序、可展开看构成 / 会话 / 数据目录 / 工具分布）。全页只用主题 CSS 变量，适配现有 7 套主题。

### 1.2 非目标

- 不在桌面端读 SQLite：ADM 不加 `rusqlite`，ADM-Go 不加 `modernc.org/sqlite`；不新增 `get_agent_stats` IPC 或桌面统计后端。
- 不改 `admAgent.db` schema、不新增表；不做 `admAgent stats` CLI。
- 不统计已移除的工作目录、TUI/CLI 历史项目（不把 `projects.json` 当工作目录来源）。
- 不做区间筛选、费用估算、导出、模型维度明细页（见 §7 可选增强）。

### 1.3 已决策（实现不得偏离）

| # | 决策 | 结论 / 理由（被否方案） |
| --- | --- | --- |
| D1 聚合位置 | 服务端 `GET /v1/stats/overview` 单一实现，桌面只做展示 | 工作目录与配置已统一到服务端；两端各写一份 SQLite 统计会有两套实现 + 两份驱动依赖。被否：桌面 Rust/Go 各自读 SQLite；前端逐会话调 `/v1/workspaces/{id}/sessions/...` 拉取后统计（需要 workspace 副作用、大库 JSON 传输）；从日志统计（`20MB + 3` 轮转、路径默认 hash） |
| D2 工作目录 | 服务端 `desktop.workdirs` 生效视图 | 与 `GET /v1/settings/workdirs`、Agent 页下拉一致，ADM / ADM-Go 共享。`projects.json` 只作数据目录回退线索（服务端创建工作区不调用 `projects.Register`，该文件只有 CLI / TUI / eval 写入） |
| D3 Token 口径 | 按字符折算对话内容体量；页面一律标 `≈ 估算 Token` 并说明不等同于服务商计费 token | 全时段可算、稳定、无额外依赖。被否：`sessions.prompt_tokens/completion_tokens/cost`（每步覆盖写入，不是累计值；`cost` 在本地/包月模型恒为 0）；要账单级 token 需服务端为每条 assistant 消息落库 provider usage（跨 schema/协议，另立计划） |
| D4 「所有时间」 | 同时展示累计总用时 `active_seconds`（各轮耗时之和）与全部时间范围 `first_active_at` ~ `last_active_at`（all-time 累计，不按日期过滤） | — |
| D5 轮次叫法 | 主指标「对话轮次」`rounds` = 顶层会话 user 消息数；辅助「模型步数」`steps` = assistant 消息数 | 与 Agent 页底部状态栏「交互轮次」区分，避免两个「轮次」数字打架 |
| D6 排序偏好 | `desktop.ui.stats_sort`（枚举 `tokens` / `rounds` / `steps` / `tool_calls` / `active_seconds` / `last_active` / `name`，默认 `tokens`）；经 `src/settings.js` 的 `loadSettings()` 读取、`patchSettings({ ui: { stats_sort } })` 写入 | 配置服务端化后 UI 偏好归 `desktop.ui.*`；**不得**使用 `localStorage["adm_stats_sort"]`（`localStorage` 白名单仅 `adm-theme` / `adm_lang` / `adm_skip_update_version`） |
| D7 服务端不可用 | 页面显示错误态 + 「Agent 服务不可用」横幅/重试；**不得回退读写本地 `config.json`** | 统计依赖常驻 daemon（`config-server-centralization-plan.md` 4.6 租约常驻）；本页在 P0–P1 之后实施 |
| D8 附加可视化 | 保留 Token 构成条 / 近 30 天趋势 / 常用工具 Top / 项目展开详情 | 纯展示层，不影响 API 契约 |

## 2. 指标口径（服务端计算）

### 2.1 数据范围

- **工作目录来源**：服务端 `desktop.workdirs` 生效视图（`ReadDesktopSettingsView()` / `GET /v1/settings/workdirs`：缺失或为空时返回生效默认 `[{path: os.UserHomeDir(), is_default: true}]`，不写盘；非空时恰有一项 `is_default=true`）。
- **每个工作目录 → 一个项目**，读取其数据目录下的 `admAgent.db`。数据目录定位顺序（与 `admAgent` 默认解析保持一致，尽量靠拢）：

  1. 工作目录本身不存在 → `missing`（保留在列表并标原因，不计入合计）。
  2. `<workdir>/.admAgent/admAgent.db` 存在 → 用它（默认路径，覆盖绝大多数情况）。
  3. 否则查 admAgent 全局配置目录下的 `projects.json`（`filepath.Dir(config.GlobalConfigData())/projects.json`，用 `internal/projects.Load()` 读取）：存在 `path == workdir` 的登记且其 `data_dir/admAgent.db` 存在 → 用它（覆盖自定义 `data_directory` 的 CLI/TUI 项目）。
  4. 否则从 `workdir` 向上到 git 工作树根（最近的含 `.git` 的祖先目录，含自身；无 git 则只看自身）逐级找 `.admAgent/admAgent.db`（monorepo 子目录复用父级 `.admAgent` 的情况），先命中先用。
  5. 都没有 → `no_data`。

  > 已知限制：工作目录配置文件（`<workdir>/admAgent.json` / `<workdir>/.admAgent/admAgent.json`）里显式写的 `options.data_directory` 不解析；这类项目只有在 `projects.json` 有登记时才能识别。实际极少见，后续有需要再补。

- **同一数据目录被多个工作目录共享**（例如 monorepo 里的两个子目录都解析到父级 `.admAgent`）：**按数据目录归并成一个项目**，`paths` 列出全部映射的工作目录（默认目录优先作为主路径），避免同一批会话被重复累计；工作目录列表里各自有独立 `.admAgent` 的仍算不同项目。

### 2.2 指标定义

数据库结构（只用初始 schema 就有的字段，不依赖后续迁移列，旧库也能统计）：

- `sessions(id, parent_session_id, created_at, updated_at, …)`
- `messages(id, session_id, role, parts, created_at, updated_at, finished_at, …)`
- **时间单位是 Unix 秒**（`strftime('%s','now')`；初始迁移注释写的「milliseconds」已过时，以实际数据为准）。
- 顶层会话：`parent_session_id IS NULL`（对话列表里看到的会话）；子代理会话：`parent_session_id` 非空（`CreateTaskSession` 生成，ID 形如 `<父会话ID>$$<toolCallID>`，是真实执行工具/消耗 token 的嵌套会话）。

| 指标 | 定义 | 口径细节 / 为什么 |
| --- | --- | --- |
| **对话轮次** `rounds` | 顶层会话中 `role='user'` 的消息数 | 与对话页 `groupMessagesByRound`「每条 user 消息作为一轮起点」一致；子代理会话里的「用户提示」是子任务输入，不计入轮次。带图片的 user 消息（text + binary 多 part）仍只算 1 轮 |
| **累计用时** `active_seconds` | 每轮「该轮 user 消息 `created_at` → 本轮最后一条消息结束时刻」耗时之和；无回复的轮记 0；不含轮间闲置时间 | 结束时刻取 `finished_at`（若 `finished_at > created_at`，assistant 消息有值）否则 `created_at`。**禁止用 `updated_at`**：`MarkMessageCompressed` 在压缩时会把大批旧消息的 `updated_at` 刷成当前时间，实测某项目库会把累计用时从 35.7 小时虚增到 196.6 小时（单轮最长从 1.2 小时变成 23.9 小时）。子代理会话的耗时已落在父轮时间窗内，不重复计 |
| **工具调用** `tool_calls` | 所有会话（含子代理）消息 `parts` 中 `type='tool_call'` 的数量 | 与 Agent 页底部状态栏 `updateSessionStats`「工具调用 = tool_call part 数」同口径；不含 `shell_command`（用户 `!` 命令）与 `decision`（决策结果） |
| **模型步数** `steps`（辅助） | 所有会话（含子代理、含摘要消息）`role='assistant'` 的消息数 | 对应 Agent 页状态栏「交互轮次」的算法（每个 step 落库一条 assistant 消息）；在统计页统一叫「模型步数 / 交互步数」，避免与「对话轮次」混淆 |
| **估算 Token** `tokens.*` | 见 2.3，五类之和为 `tokens.total` | 页面一律显示 `≈` 与口径提示，不等同于计费 token |
| **会话数** `sessions` / `top_sessions`（辅助） | 全部会话数 / 顶层会话数；差值即子代理会话数 | 解释「为什么步数/工具数比轮次大很多」 |
| **时间范围** `first_active_at` / `last_active_at`（辅助） | 库内全部消息的最早 `created_at` 与最新结束时刻 | 项目卡片上显示「最近活跃」 |

### 2.3 Token 估算规则（按字符折算）

沿用 `admAgent/internal/tokencount` 的估算思想：**ASCII 约 4 字符 = 1 token，非 ASCII（中文/CJK 等）1 字符 = 1 token**，向上取整。为了让 SQLite 在 C 层直接算（不把几十 MB 的 `parts` JSON 搬到宿主语言里逐条解析），用字节数与字符数推导：

```text
chars = length(x)                       -- Unicode 码点数
bytes = length(CAST(x AS BLOB))         -- UTF-8 字节数
wide  = (bytes - chars) / 2             -- 近似非 ASCII 字符数（整数除法；3 字节 CJK 精确 = 字符数）
ascii = chars - wide
tokens(x) = (ascii + 3) / 4 + wide      -- ASCII 向上取整到 4 字符 1 token，再加 wide
```

- 对纯 ASCII 文本和 3 字节 CJK 文本与 `tokencount.Count` **完全一致**；2 字节字符（带重音的拉丁字母、西里尔等）会按 ASCII 低估，4 字节 emoji 近似 1 token——作为估算可接受，写进 tooltip 的口径说明。
- 统计的字段（按 part 类型）：

  | 桶（JSON 字段） | 来源 | 页面标签 |
  | --- | --- | --- |
  | `user_text` | `role='user'` 消息的 `text` part 的 `data.text`（**含子代理会话的 user 提示**） | 用户输入 |
  | `assistant_text` | `role='assistant'` 消息的 `text` part 的 `data.text` | 模型正文 |
  | `reasoning` | `reasoning` part 的 `data.thinking` | 模型推理 |
  | `tool_input` | `tool_call` part 的 `data.input` | 工具入参 |
  | `tool_result` | `tool_result` part 的 `data.content`（不含 `data.data` 里的 base64） | 工具返回 |

- **不统计**：`binary` / 图片 base64、`finish`、`shell_command`、`decision`、tool_result 的 `data.data` 二进制字段、摘要消息拼进去的固定事实块以外的元数据（摘要消息的正文本身就是 `text` part，按普通 assistant 文本计入）。
- **为什么不是「计费 token」**：内容折算只算「落库内容本身」，不含系统提示词、工具 schema、每一步把历史上下文重新发送的重复输入、图片 token、缓存命中差异。实测本机保留的两份 `admAgent.jsonl`（约 2 天）里 `llm.step.response` 的计费输入 token 合计约 4.7 亿，而按字符折算的内容体量比它低 1–2 个数量级。长会话的 `prompt_tokens` 会被反复重发放大，这是两种不同口径，页面文案必须写明。
- **为什么不用 `sessions.prompt_tokens` / `completion_tokens`**：服务端 `updateSessionTokenCounters` 对每一步是**赋值**不是累加，字段只代表「最近一次请求的上下文大小」和「最后一步的输出」，不是会话累计消耗；`cost` 只在模型配置了单价时累加，本地/包月模型恒为 0。
- **为什么不用日志**：`admAgent.jsonl` 是 `20MB + 3` 轮转，只覆盖近期；且路径默认 hash、`trace.ws` 是服务端工作区 UUID 不是路径，无法按项目做全时段统计。

### 2.4 边界情况

| 情况 | 处理 |
| --- | --- |
| 子代理会话 | 步数 / 工具调用 / Token / 时间范围计入；对话轮次不计入 |
| 被压缩的历史消息（`is_compressed=1`）与摘要消息 | 仍保留在 `messages` 表里，照常计入（历史完整） |
| 正在运行的 Agent | 每条库的统计在**同一个只读事务**里完成（WAL 快照隔离），数字自洽；允许读到「当前进行中这一轮」的中间态；手动刷新得到最新快照 |
| 工作目录路径不存在 | 状态 `missing`，在列表底部显示，不计入合计 |
| 目录存在但没有 `.admAgent/admAgent.db` | 状态 `no_data`，不计入合计 |
| DB 可读但没有会话 | 状态 `empty`，显示 0，不计入「有数据」计数 |
| DB 损坏 / 被锁超时 / 旧 schema 缺表 | 状态 `error`（带可读错误原因），不影响其它项目；单条 `parts` JSON 非法时用 `json_valid` 过滤，不让一行脏数据中断整库统计 |
| 两个工作目录映射到同一数据目录 | 归并为一个项目，`paths` 列出多个路径，只累计一次 |
| 工作目录指向的是文件或不可读 | 归入 `missing` / `error` |

## 3. API 契约：`GET /v1/stats/overview`

### 3.1 请求

- `GET /v1/stats/overview`（进入页面，允许命中缓存）/ `GET /v1/stats/overview?force=true`（刷新按钮）。`force` 接受 `true` / `1`，缺省或其它值为 false；`force=true` 忽略缓存强制重算。
- 仅本地访问：复用 `requireLocalConfigRequest`（与 `/v1/config/*`、`/v1/settings` 相同；本地 socket/pipe 允许，TCP 仅 loopback）。
- 前端经 `window.__adm_invoke("agent_http_request", { method: "GET", path: "/v1/stats/overview?force=1", body: null })` 调用（与 `skills.js` / `cloud_models.js` 同构，不新增桌面 IPC）。

### 3.2 响应

JSON，字段统一 snake_case，时间戳为 Unix 秒；示例数值仅示意（`200 OK`）：

```json
{
  "generated_at": 1797758290,
  "total": {
    "projects": 5,
    "projects_with_data": 4,
    "projects_empty": 0,
    "projects_unavailable": 1,
    "sessions": 390,
    "top_sessions": 96,
    "rounds": 1134,
    "steps": 8772,
    "tool_calls": 16852,
    "active_seconds": 128520,
    "avg_round_seconds": 113,
    "first_active_at": 1780000000,
    "last_active_at": 1797758290,
    "tokens": {
      "total": 26400000,
      "user_text": 210000,
      "assistant_text": 550000,
      "reasoning": 6100000,
      "tool_input": 3100000,
      "tool_result": 16440000
    }
  },
  "projects": [
    {
      "path": "F:\\trae\\adm",
      "paths": ["F:\\trae\\adm"],
      "name": "adm",
      "is_default": true,
      "data_dir": "F:\\trae\\adm\\.admAgent",
      "status": "ok",
      "error": "",
      "sessions": 95,
      "top_sessions": 5,
      "rounds": 13,
      "steps": 1639,
      "tool_calls": 3373,
      "active_seconds": 5400,
      "avg_round_seconds": 415,
      "first_active_at": 1780000000,
      "last_active_at": 1797758290,
      "tokens": {
        "total": 6247666,
        "user_text": 176593,
        "assistant_text": 253440,
        "reasoning": 788397,
        "tool_input": 144211,
        "tool_result": 4885025
      },
      "tools": [
        { "name": "view", "count": 1243 },
        { "name": "grep", "count": 838 }
      ]
    }
  ],
  "tool_usage": [
    { "name": "bash", "count": 5724 },
    { "name": "view", "count": 2822 }
  ],
  "daily": [
    { "day": "2026-11-21", "rounds": 0, "steps": 0, "tool_calls": 0, "tokens": 0 }
  ]
}
```

字段约定：

- `projects[].status` ∈ `ok | empty | no_data | missing | error`；`status != "ok"` 时所有计数与 `tokens` 一律为 0、`tools` 为空数组；`error` 仅在 `status="error"` 时给出可读原因，其余为空串。汇总计数满足 `projects = projects_with_data + projects_empty + projects_unavailable`，其中 `projects_unavailable` 为 `missing + no_data + error` 之和。
- `projects[].paths` 至少含 `path`；`path` 取默认工作目录（若在组内）否则工作目录列表中靠前的一个；`name` 为 `path` 的末级目录名（根目录保留盘符/分隔符）；`is_default` 来自 `desktop.workdirs`。
- `projects[].tools`：项目内工具调用次数 Top 8，按 `count DESC, name ASC`；`tool_usage`：全项目合并 Top 8，同一排序。
- `total.*` 只汇总 `ok` 项目；`avg_round_seconds` 始终由对应层面的 `active_seconds / rounds` 四舍五入得出（`rounds=0` 时为 0），不用各项目平均值再平均。
- `daily` 固定 30 条，按日期升序，最后一条为今天；日期按**服务端本地时区**；`tokens` 为五类之和。
- 响应顺序不代表展示顺序：`projects` 保持工作目录顺序（归并组取首个出现位置），排序由前端完成。
- 整体错误（配置读取失败 / 内部错误）返回 500 现有错误体 `{"message": "..."}`；单项目失败不使整体失败（用 `status=error` 表达）。

## 4. 服务端实施（`admAgent/`）

数据流：

```text
src/views/stats.js
    │ window.__adm_invoke("agent_http_request", { method: "GET", path: "/v1/stats/overview?force=1", body: null })
    ▼
internal/server/stats.go handleGetStatsOverview
    ├─ c.backend.Config().ReadDesktopSettingsView().Workdirs（与 /v1/settings/workdirs 同源）
    ├─ internal/stats.Service.Overview：解析每个 workdir 的 data_dir 并按 data_dir 归并
    ├─ 每个 DB：只读连接 + 只读事务 + SQL 聚合（命中进程内缓存则跳过）
    └─ 合并 total / projects / tool_usage / daily → JSON
```

### 4.1 文件改动

| 文件 | 内容 |
| --- | --- |
| `internal/db/readonly*.go`（新） | 按现有 `connect_modernc.go` / `connect_ncruces.go` 同款 build tag 分平台实现 `OpenReadOnly(dbPath string) (*sql.DB, error)`：`mode=ro` + `busy_timeout=2000ms`；WAL 只读打开受限时退回普通连接 + `PRAGMA query_only = ON`（不写数据）；不跑迁移、不建目录、不取 datadir 锁；复用现有驱动，不新增依赖 |
| `internal/stats/stats.go`（新） | DTO 类型 `StatsOverview` / `StatsTotal` / `ProjectStats` / `TokenBuckets` / `ToolCount` / `DailyPoint`（JSON tag 同 3.2）；`Service`（构造函数 + 进程内缓存）；`Service.Overview(ctx, workdirs []config.DesktopWorkdir, opts Options) (StatsOverview, error)`（`Options{Force bool; Now time.Time}`，`Now` 可注入用于 30 天窗口测试，零值取当前时间）；数据目录定位 / 归并；只读事务查询 Q1–Q4 与聚合；`tokens` 公式 |
| `internal/stats/stats_test.go`（新） | 夹具 + 期望值（§4.5）、目录归并、状态、日期窗口、缓存 / force |
| `internal/server/stats.go`（新） | `handleGetStatsOverview`：解析 `force`；`ReadDesktopSettingsView()` 取 workdirs；调用 `stats.Service`；`jsonEncode`；复用 `requireLocalConfigRequest` |
| `internal/server/server.go` | `Server` / `controllerV1` 持有单例 `stats.Service`；注册 `mux.HandleFunc("GET /v1/stats/overview", c.handleGetStatsOverview)` |
| `internal/server/stats_test.go`（新，或并入现有 server 测试） | handler 契约、`force`、非本地 403、workdirs 与 `/v1/settings/workdirs` 同源 |

- 不新增依赖（`modernc.org/sqlite` / `github.com/ncruces/go-sqlite3` 已在 `admAgent/go.mod`）；不改 `admAgent.db` schema；不改 `internal/db` 现有读写连接逻辑（`Connect` 仍负责迁移与连接池）。
- 不改桌面端 Rust / ADM-Go Go、不改 TUI、不加 `admAgent stats` CLI。

### 4.2 SQL 与计算步骤（每个 DB 一个只读事务）

**准备**：只读打开 `admAgent.db`（`OpenReadOnly`，`mode=ro` + `busy_timeout=2000ms`），开始只读事务保证多条查询同一快照。打开失败直接归为 `error`。

**Q1 会话表**（顶层/子代理判定）：

```sql
SELECT id, parent_session_id FROM sessions;
```

**Q2 消息轻量行**（顺序与时间，不读 parts）：

```sql
SELECT id, session_id, role, created_at, finished_at
FROM messages
ORDER BY session_id, created_at ASC, rowid ASC;
```

用 Q1 得到 `top_ids`；Q2 计算：

- `top_sessions` / `sessions`；
- `first_active_at = min(created_at)`，`last_active_at = max(finish_ts)`（`finish_ts = finished_at > created_at ? finished_at : created_at`，`0/NULL` 取 `created_at`）；
- **轮次与用时**（只遍历 `session_id ∈ top_ids` 的消息，保持 Q2 顺序）：

```text
start = null; end = 0
对每条消息 m:
  如果 m.role == 'user':
      结算上一轮（如有）：rounds += 1; active_seconds += max(0, end - start)
      start = m.created_at; end = m.created_at
  否则如果 start != null:
      end = max(end, finish_ts(m))
会话结束结算最后一轮
```

**Q3 每条消息的 Token 与工具调用聚合**（`tokens(x)` 见 2.3；`valid_msgs` 用 `MATERIALIZED` 先过滤非法 JSON，避免单行脏数据让 `json_each` 抛错）：

```sql
WITH valid_msgs AS MATERIALIZED (
  SELECT id, role, parts FROM messages WHERE json_valid(parts)
),
parts AS (
  SELECT m.id AS mid, m.role AS role,
         json_extract(j.value, '$.type') AS t,
         COALESCE(json_extract(j.value, '$.data.text'), '')     AS text,
         COALESCE(json_extract(j.value, '$.data.thinking'), '') AS thinking,
         COALESCE(json_extract(j.value, '$.data.input'), '')    AS input,
         COALESCE(json_extract(j.value, '$.data.content'), '')  AS content
  FROM valid_msgs m, json_each(m.parts) j
)
SELECT mid,
  SUM(CASE WHEN t = 'tool_call' THEN 1 ELSE 0 END) AS tool_calls,
  SUM(CASE WHEN t = 'text' AND role = 'user'      THEN tokens(text)     ELSE 0 END) AS user_text,
  SUM(CASE WHEN t = 'text' AND role = 'assistant' THEN tokens(text)     ELSE 0 END) AS assistant_text,
  SUM(CASE WHEN t = 'reasoning' THEN tokens(thinking) ELSE 0 END)                    AS reasoning,
  SUM(CASE WHEN t = 'tool_call' THEN tokens(input)    ELSE 0 END)                    AS tool_input,
  SUM(CASE WHEN t = 'tool_result' THEN tokens(content) ELSE 0 END)                   AS tool_result
FROM parts
GROUP BY mid;
```

其中 `tokens(x)` 展开为：

```sql
CASE WHEN x IS NULL OR x = '' THEN 0 ELSE
  ((length(CAST(x AS BLOB)) - length(x)) / 2)
  + ((length(x) - ((length(CAST(x AS BLOB)) - length(x)) / 2) + 3) / 4)
END
```

在代码里按 `id` 关联 Q2（Q3 不含没有 part 的消息，按缺失取 0），累加：

- `steps` = `role == 'assistant'` 的消息数（含子代理、含摘要消息）；
- `tool_calls`、五类 token、`tokens.total`（全部会话）；
- 全局 `daily`：对每条消息 `day = local_date(created_at)`，累加 `rounds`（仅顶层会话的 user 消息）、`steps`、`tool_calls`、`tokens`；最后裁剪并零填充为 `[today-29, today]` 共 30 天（服务端本地时区）。

**Q4 工具使用分布**：

```sql
WITH valid_msgs AS MATERIALIZED (
  SELECT id, parts FROM messages WHERE json_valid(parts)
)
SELECT COALESCE(json_extract(j.value, '$.data.name'), 'unknown') AS name, COUNT(*) AS count
FROM valid_msgs m, json_each(m.parts) j
WHERE json_extract(j.value, '$.type') = 'tool_call'
GROUP BY name
ORDER BY count DESC, name ASC;
```

取前 8 进项目 `tools`，跨项目合并同名计数后再取前 8 进 `tool_usage`。

> 性能优化（可选）：Q3 与 Q4 都会展开 `parts`（JSON 解析两次）。若实测偏慢，可在同一次 `json_each` 展开后由宿主语言聚合，但须保持结果逐字段一致并用 §4.5 夹具回归。

### 4.3 工作目录枚举与项目归并

- 入口：`c.backend.Config().ReadDesktopSettingsView().Workdirs`（与 `GET /v1/settings/workdirs` 同源，含 `desktop.workdirs` 缺失时的 home 生效默认与 `is_default` 标记）。
- `projects.json` 回退：`internal/projects.Load()`（`filepath.Dir(config.GlobalConfigData())/projects.json`）；文件缺失/解析失败时静默跳过该回退步骤。
- 归并键：规范化后的 `data_dir`（优先 `canonicalize`，失败回退词法清理；Windows 下大小写不敏感比较）。无数据目录的项目各自独立成项。
- 主路径：归并组内若含默认工作目录取它（`is_default=true`），否则取工作目录列表中靠前的一个。

### 4.4 缓存、性能与并发

- **实测基准**（本机，SQLite 同款 C 引擎，全量扫描 `parts` 的聚合语句）：207MB 库 / 21.8k 条消息 / 72MB `parts` 约 1.2–1.6 秒；601MB 库（实际 `parts` 约 25MB）/ 5.1k 条消息约 0.4–0.6 秒；265MB 库 / 1.8k 条消息约 0.13 秒。服务端主平台使用 `modernc.org/sqlite`（纯 Go 实现可能更慢），实现后需实测首开耗时。
- **进程内缓存**：`stats.Service` 按 `data_dir` 缓存「文件戳 → 项目聚合结果」。文件戳 = `admAgent.db` 与 `admAgent.db-wal`（若存在）的 `size + mtime`，外加缓存结构版本号；命中则跳过扫描。`force=true` 忽略文件戳强制重算并写回缓存；工作目录增删 / 路径变化自然产生新键。缓存只存聚合结果（几 KB），不落盘。
- **合并与 30 天裁剪**：每次响应都基于当前缓存内容重新合并 `total`、`tool_usage`、`daily`（只在最终响应上应用服务端本地日期窗口），确保跨天后「今天」窗口正确滚动。
- **并发**：`Service` 用互斥锁保护缓存表；并发请求允许重复扫描同一 DB 或串行化，结果一致。
- **只读与一致性**：不写任何工作目录内的文件；Agent server 正在写库时通过 WAL 快照读取，可能读到进行中轮次的中间态，刷新即更新。

### 4.5 测试与夹具（`internal/stats`）

在临时目录创建 SQLite 库（`sessions` + `messages` 最小表结构）并断言输出。夹具内容：

- 顶层会话 `S1`，子代理会话 `S2`（`parent_session_id = "S1$$call_1"`）。
- `S1` 消息（按 `created_at`、`rowid` 升序）：
  1. `user` `created_at=1700000000`，parts：`text("你好abc")`
  2. `assistant` `created_at=1700000030, finished_at=1700000040`，parts：`reasoning("think")` + `text("ok")` + `tool_call(name="bash", input="{\"cmd\":\"ls\"}")`
  3. `tool` `created_at=1700000045`，parts：`tool_result(content="file1.txt\nabc")`
  4. `assistant` `created_at=1700000050, finished_at=1700000060`，parts：`text("done")`
  5. `user` `created_at=1700001000`，parts：`text("第二轮")` + `binary(大段 base64)`
  6. `assistant` `created_at=1700001010, finished_at=1700001025`，parts：`text("好")`
  7. `assistant` `created_at=1700001030, finished_at=1700001040`，parts：`text("摘要")`（模拟压缩摘要消息；统计不区分摘要标记，普通 assistant 消息即可）
- `S2` 消息：
  8. `user` `created_at=1700000020`，parts：`text("sub prompt")`
  9. `assistant` `created_at=1700000025, finished_at=1700000030`，parts：`text("sub")` + `tool_call(name="read", input="{}")`
- 额外执行 `UPDATE messages SET updated_at = 1700099999 WHERE id IN (S1 前 4 条)`，模拟压缩刷新 `updated_at`。

期望值：

| 字段 | 期望 | 说明 |
| --- | --- | --- |
| `top_sessions` / `sessions` | 1 / 2 | `S2` 是子代理 |
| `rounds` | 2 | `S1` 的两条 user 消息；`S2` 的 user 提示不计 |
| `active_seconds` | 100 | 第 1 轮 `1700000000→1700000060` = 60s；第 2 轮 `1700001000→1700001040` = 40s（摘要消息 #7 落在本轮时间窗内）；不受 `updated_at=1700099999` 影响 |
| `steps` | 5 | `S1` #2 #4 #6 #7，`S2` #9 |
| `tool_calls` | 2 | `bash`、`read` 各 1 |
| `tokens.user_text` | 9 | `"你好abc"`=3、`"第二轮"`=3、`"sub prompt"`=3 |
| `tokens.assistant_text` | 6 | `"ok"`=1、`"done"`=1、`"好"`=1、`"sub"`=1、`"摘要"`=2 |
| `tokens.reasoning` | 2 | `"think"`=ceil(5/4)=2 |
| `tokens.tool_input` | 4 | `"{\"cmd\":\"ls\"}"`=3、`"{}"`=ceil(2/4)=1 |
| `tokens.tool_result` | 4 | `"file1.txt\nabc"`=ceil(13/4)=4 |
| `tokens.total` | 25 | 9+6+2+4+4；`binary` 不计 |
| `first_active_at` / `last_active_at` | 1700000000 / 1700001040 | 最早创建、最晚结束 |
| `tools` / `tool_usage` | `[{"name":"bash","count":1},{"name":"read","count":1}]` | 按 `count DESC, name ASC` 的确定顺序 |
| `daily` 对应日 | `rounds=2, steps=5, tool_calls=2, tokens=25`（若测试日期窗口覆盖；否则用注入的「今天」参数或只断言分组函数） | 日期窗口逻辑单独做纯函数测试 |

另加：数据目录归并测试（两个 workdir 指向同一 data_dir → 一个项目、`paths` 两项、不重复累计）；状态测试（缺目录 / 无 DB / 空 DB / 锁超时或坏库）；30 天窗口纯函数测试（注入 `Now`）；缓存命中与 `force` 失效测试；`tokens(x)` 纯函数测试。

### 4.6 验证命令

| 范围 | 命令 |
| --- | --- |
| 服务端 | `admAgent/` 内 `go build ./...`、`go test ./internal/stats/ ./internal/server/ -count=1`（收尾跑 `go test ./internal/... -count=1`） |

## 5. 前端实施（共享 `src/` + ADM-Go 镜像）

### 5.1 入口与路由

- `src/index.html` 底部栏 `#skills-btn` 之后新增：

  ```html
  <div id="stats-btn" onclick="navigateTo('/stats')">
    <span class="btn-icon">&#128202;</span>
    <span class="btn-text" data-i18n="统计">统计</span>
  </div>
  ```

- 同步修改壳层内的三处清单：按钮基础 / hover / active / active 图标的 CSS 选择器列表；`setActiveNav` 的按钮 id 数组；`routes` 增加 `"/stats": { load: () => import("./views/stats.js"), nav: "stats-btn" }`。
- Agent 运行中禁止离开 Agent 页的拦截（`navigateTo` 与 `renderRoute` 里的 `agentBusy` 检查）按 `routes[path].nav !== "agent-btn"` 生效，`/stats` 自动受保护，无需额外改动。
- 视图模块 `src/views/stats.js` 默认导出 `{ template, mount(root), unmount() }`。样式前缀 `stats-`，元素 id 统一 `stats-*`（不与壳层 id 冲突）；新文件不加 `@ts-nocheck`，用 JSDoc 通过 `pnpm typecheck`。

### 5.2 布局线框（示意数据取自本机真实口径）

```text
┌────────────────────────────────────────────────────────────────────────────────────────────┐
│ ▎统计                                                   全部时间 · 更新于 17:42:10  [↻ 刷新] │
│ 统计 Agent 页全部工作目录的对话轮次、用时、工具调用与 Token 估算                               │
│                                                                                            │
│ ┌─ 综合总汇 ─────────────────────────────────────────────────────────────────────────────┐ │
│ │  对话轮次            累计用时             工具调用             估算 Token ≈               │ │
│ │  1,134              35 小时 42 分        16,852              26.40M                      │ │
│ │  用户消息 = 1 轮      各轮发送→完成        含子代理会话         按字符换算 · 查看口径       │ │
│ │                                                                                         │ │
│ │  Token 构成  [████████████ 工具返回 62% ████ 推理 23% ███ 工具入参 12% █ 正文/输入]        │ │
│ │  ● 用户输入 0.21M  ● 模型正文 0.55M  ● 模型推理 6.10M  ● 工具入参 3.10M  ● 工具返回 16.44M │ │
│ │  ─────────────────────────────────────────────────────────────────────────────────────  │ │
│ │  时间范围 2026-07-10 ~ 2026-12-20 · 5 个工作目录（4 个有数据）· 390 个会话 · 8,772 模型步数  │ │
│ └─────────────────────────────────────────────────────────────────────────────────────────┘ │
│                                                                                            │
│ ┌─ 近 30 天趋势（估算 Token）────────────────────────────┐ ┌─ 常用工具 Top 6 ──────────────┐ │
│ │      ▁ ▃ █ ▅ ▂   ▁ ▁ ▇ ▆ ▃ ▁   ▂ ▅ █ ▇ ▄ ▂   ▃ ▅ ▆ █   │ │ bash      █████████████ 5,724 │ │
│ │  11-21                                       12-20 今天 │ │ view      ███████ 2,822       │ │
│ │  悬停柱子：日期 / 轮次 / 工具调用 / 估算 Token            │ │ edit      ████ 1,510          │ │
│ └────────────────────────────────────────────────────────┘ └───────────────────────────────┘ │
│                                                                                            │
│ 按项目（5）                                                              排序 [估算 Token ▾] │
│ ┌─────────────────────────────────────────────────────────────────────────────────────────┐ │
│ │ ▾ adm  [默认]  F:\trae\adm                                          最近活跃 12-20 17:42  │ │
│ │   对话轮次 13    累计用时 1 小时 30 分    工具调用 3,373    估算 Token 6.25M  [██████░░]  │ │
│ │   ├ Token：用户输入 0.18M · 正文 0.25M · 推理 0.79M · 工具入参 0.14M · 工具返回 4.89M │ │
│ │   ├ 会话 95（顶层 5 / 子代理 90）· 模型步数 1,639 · 平均每轮 6.9 分钟              │ │
│ │   │ 数据目录 F:\trae\adm\.admAgent                                                      │ │
│ │   └ 工具 Top：view 1,243 · grep 838 · web_fetch 418 · bash 412 · web_search 130      │ │
│ ├─────────────────────────────────────────────────────────────────────────────────────────┤ │
│ │ ▸ football     F:\program\football                                  最近活跃 12-20 16:59  │ │
│ │   对话轮次 392   累计用时 35 小时 42 分   工具调用 12,327   估算 Token 18.61M  [██████████]│ │
│ ├─────────────────────────────────────────────────────────────────────────────────────────┤ │
│ │ ▸ notes        D:\notes              暂无对话记录（未找到 .admAgent/admAgent.db）          │ │
│ └─────────────────────────────────────────────────────────────────────────────────────────┘ │
│  统计基于各工作目录下的 .admAgent/admAgent.db 本地会话数据；Token 为按字符估算值，不等同于计费 Token。  │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

### 5.3 各区域说明

1. **页头**
   - 左侧：强调色竖条 + 标题「统计」（沿用 `skills-title` 风格）+ 一行副标题；右侧：范围徽标「全部时间」、`更新于 HH:mm:ss`、`↻ 刷新` 按钮（加载中旋转并禁用）。
   - 刷新 = 请求 `GET /v1/stats/overview?force=1`（服务端忽略缓存重算）；进入页面默认请求 `GET /v1/stats/overview`（走服务端缓存，见 4.4）。

2. **综合总汇（总）**
   - 4 个主指标大数字（等宽数字 `tabular-nums`）：对话轮次 / 累计用时 / 工具调用 / 估算 Token；每张卡下方一行灰色口径提示，悬停显示完整 tooltip 定义。
   - Token 构成：一条横向堆叠条（五段：用户输入 / 模型正文 / 模型推理 / 工具入参 / 工具返回，按占总量百分比分宽），下方图例含色点、名称、数值与百分比；总量为 0 时显示空条占位。
   - 底栏：时间范围、有数据目录数 / 总目录数、全部会话数、模型步数。

3. **近 30 天趋势 + 常用工具 Top 6**
   - 趋势图：30 根柱（本地自然日，含今天；服务端返回连续 30 天零填充数据），柱高按 `估算 Token` 线性缩放（全 0 时显示「近 30 天暂无活动」小字）；悬停柱显示浮层：日期、对话轮次、工具调用、估算 Token。纯 DOM/CSS 实现，不引第三方图表库。
   - 常用工具：全项目合并后的工具调用次数 Top 6（`name` + 横条 + 次数），次数按第一名归一化；无工具调用时显示「暂无工具调用」。

4. **按项目**
   - 头部：`按项目（N）` + 排序下拉，选项与 `desktop.ui.stats_sort` 枚举一一对应：估算 Token（`tokens`，默认，降序）/ 对话轮次（`rounds`）/ 模型步数（`steps`）/ 工具调用（`tool_calls`）/ 累计用时（`active_seconds`）/ 最近活跃（`last_active`）/ 名称（`name`）。
   - 排序偏好读取 / 写入 `desktop.ui.stats_sort`：初始值来自 `loadSettings()` 快照（非法/缺省回退 `tokens`）；选择后立即重排，并 `patchSettings({ ui: { stats_sort } })`（失败提示重试，下次加载以服务端值为准）。不使用 `localStorage`。
   - 排序规则：有数据的项目按所选字段排前；`empty` / `no_data` / `missing` / `error` 一律排在最后（内部保持工作目录顺序）并显示状态说明。
   - 项目卡片头部：展开箭头、项目名（目录 basename）、徽标（`默认` / 多目录共享时 `+N 个目录`，悬停列出全部 `paths`）、完整路径（等宽字体、单行省略、`title` 显示全路径）、右侧「最近活跃 相对/日期」。
   - 指标行：与总览同名的 4 项 + 估算 Token 占全体的比例条与百分比。
   - 展开详情（点击卡片头部切换，`aria-expanded`；默认只展开默认工作目录；不可用项目不可展开）：
     - Token 五类明细（色点 + 名称 + 数值）。
     - 元信息：会话数（顶层 / 子代理）、模型步数、平均每轮用时、数据目录路径（`data_dir`）。
     - 工具 Top 8（项目内）：名称 + 次数。
   - 状态展示：
     - `empty`：显示 0 值 + 徽标「暂无对话记录」。
     - `no_data`：徽标「未找到 .admAgent/admAgent.db」+ 灰色提示。
     - `missing`：徽标「路径不存在」。
     - `error`：徽标「读取失败」+ 可读原因（如「database is locked」）。

5. **加载态 / 空态 / 错误态**
   - 加载中：总览 4 个 KPI 与项目列表显示骨架块（避免布局跳动），文字提示「正在统计全部工作目录…（首次统计大项目可能需要几秒）」；已有旧数据时保留旧数据并把刷新按钮置为加载中（不闪骨架）。
   - 没有任何工作目录 / 全部无数据：总览显示 0 与提示，项目列表照常列出状态；若返回项目列表为空，显示空态卡片「还没有可统计的对话数据」+「前往 Agent」按钮（`navigateTo('/agent')`）。
   - 请求整体失败（服务端不可用 / 500）：错误卡片显示原因 +「重试」按钮；沿用现有「Agent 服务不可用」横幅；**不得回退读写本地 `config.json`**。

6. **页脚说明**：一行灰色小字说明数据来源与估算口径（见线框底部）。

### 5.4 视觉与交互规范

- **只用主题变量**：背景/卡片/边框/文字/强调色全部走 `--c-bg` / `--c-panel` / `--c-border` / `--c-text-*` / `--c-accent` / `--c-accent-rgb`，保证暗夜紫、VS Code、One Dark、GitHub、Dracula、白色亮色、淡黄护眼 7 套主题一致可读；不引入只适配深色的硬编码背景。
- **固定语义色（五类 Token / 图表）**：用户输入 `var(--c-accent)`、模型正文 `#43a047`、模型推理 `#f0ad4e`、工具入参 `#e06c9f`、工具返回 `#4a9eff`（均为现有界面已在用的色系，深浅主题下都可辨）。
- **卡片**：`background: var(--c-panel)`、`1px solid var(--c-border)`、圆角 12px、内边距 16–18px；总汇卡片可加一层极淡的强调色径向渐变（`rgba(var(--c-accent-rgb), .08)`）作视觉焦点；hover 不改变布局。
- **数字**：`font-variant-numeric: tabular-nums`；KPI 数字 28–30px / 700；单位（K/M/小时/分）用 13–14px 次要文字紧随其后。
- **布局**：内容区最大宽度 1280px 居中，左右 24px；最小窗口 1440×800 下：4 个 KPI 一行，趋势（约 2/3）与工具（约 1/3）一行；`@media (max-width: 1100px)` 时 KPI 2×2、趋势与工具上下堆叠。
- **滚动**：整页单一纵向滚动容器（`#stats-body`，`overflow-y: auto`），自定义细滚动条与技能页一致。
- **交互**：刷新按钮、排序下拉、卡片展开、图表悬停浮层；全部 `title` / tooltip 文案走 `_t`。
- **HTML 安全**：项目名、路径、错误文本、工具名都来自本地配置/数据库，拼 `innerHTML` 前必须经本地 `esc()` 转义（或使用 `textContent`/DOM API）。

### 5.5 文案与 i18n

- 所有可见文案用 `t` / `tV`（`src/i18n.js`），在 `src/i18n.js` 的 `EN` 词典新增 `// ===== stats.js（统计）=====` 分组（至少含 `"统计": "Statistics"` 与下列词条）：

  | 中文 | English |
  | --- | --- |
  | 统计 | Statistics |
  | 综合总汇 | Overview |
  | 对话轮次 | Conversation rounds |
  | 模型步数 | Model steps |
  | 累计用时 | Total time |
  | 工具调用 | Tool calls |
  | 估算 Token | Est. tokens |
  | 按项目 | By project |
  | 近 30 天趋势 | Last 30 days |
  | 常用工具 | Top tools |
  | 最近活跃 | Last active |
  | 刷新 / 更新于 {time} | Refresh / Updated {time} |
  | 用户输入 / 模型正文 / 模型推理 / 工具入参 / 工具返回 | User input / Model text / Reasoning / Tool input / Tool output |
  | 全部时间 | All time |
  | 暂无对话记录 | No conversations yet |
  | 路径不存在 / 读取失败 | Path not found / Failed to read |

- 口径 tooltip 示例（对话轮次）：「你在 Agent 页发出的每条消息记 1 轮（对应对话页的一轮）；子代理会话的提示不计入。」
- 口径 tooltip 示例（估算 Token）：「按字符折算：英文等 ASCII 约 4 字符 = 1 token，中文等非 ASCII 1 字符 = 1 token；统计用户输入、模型正文、推理、工具入参和工具返回，不含图片二进制、系统提示词与上下文重发。仅用于比较各项目体量，不等同于服务商计费 token。」
- 时间/数字格式化：`fmtTokens`（`<1000` 原样、`<1e6` 一位小数 K、`>=1e6` 两位小数 M；`title` 给千分位完整数字）、`fmtDuration`（秒 → `X 天 Y 小时` / `X 小时 Y 分` / `X 分 Y 秒` / `X 秒`）、`fmtAgo`（近期显示相对时间，超过 7 天显示日期）。英文界面用 `tV` 模板切换单位。

### 5.6 数据加载与排序持久化

- 引入 `src/settings.js`（配置服务端化产物）：
  - 挂载时 `await loadSettings()`（缓存快照）→ 读 `ui.stats_sort` 作为排序键；缺省或非法回退 `tokens`。
  - 加载数据：`window.__adm_invoke("agent_http_request", { method: "GET", path: "/v1/stats/overview", body: null })`；刷新按钮用 `path: "/v1/stats/overview?force=1"`。
  - 排序变更：更新本地状态并重排 → `patchSettings({ ui: { stats_sort: key } })`；失败提示重试，下次加载以服务端值为准。**不写 `localStorage`**。
- 错误处理：`settings.js` 的 `ensureServer` / 加载失败或统计请求失败 → 现有「Agent 服务不可用」错误态 + 重试（见 5.3-5）；`friendlyError` 映射沿用 `[settings:*]` 规则。
- ADM-Go 镜像：只改 `src/`，由 `node scripts/sync-frontend.mjs` 生成 `adm-go/frontend/dist`，并跑 `node scripts/verify-frontend.mjs`；`web/tauri-compat.js` / `bridge-commands.js` 不需要改。

### 5.7 前端改动清单与验证

| 落点 | 改动 |
| --- | --- |
| `src/index.html` | 底部栏 `#stats-btn`；CSS 选择器列表；`setActiveNav`；`routes["/stats"]` |
| `src/views/stats.js`（新） | 统计视图：模板 + 渲染 + 排序/展开/刷新/浮层；JSDoc 类型，无 `@ts-nocheck` |
| `src/i18n.js` | `stats.js` 词条（含 `"统计": "Statistics"`、`"模型步数": "Model steps"`） |
| `src/types.d.ts`（建议） | `AgentStats` / `AgentStatsTotal` / `AgentProjectStats` / `AgentStatsTokenBuckets` 等接口，供视图与 `__adm_invoke` 返回值标注 |
| `adm-go/frontend/dist/**` | 只由 `node scripts/sync-frontend.mjs` 生成，不手改 |

| 范围 | 命令 |
| --- | --- |
| 前端 | `pnpm typecheck` |
| ADM-Go 镜像 | `node scripts/sync-frontend.mjs`、`node scripts/verify-frontend.mjs`（`adm-go/` 内） |
| 服务端 | 见 4.6 |

## 6. 手工验收清单（ADM 与 ADM-Go 各跑一遍）

- [ ] 底部栏「技能管理」右侧出现「统计」，点击进入 `#/stats`，激活态与其它入口一致；Agent 运行中点击被拦截并提示。
- [ ] 综合总汇 4 个主指标与各项目卡片的数字相加一致；Token 五类之和等于估算 Token 总量。
- [ ] 逐个项目对照：`admAgent.db` 里顶层会话 user 消息数 = 对话轮次；tool_call part 数（含子代理）= 工具调用；assistant 消息数 = 模型步数。
- [ ] 有 DB 且做过对话的工作目录显示数据；无 `.admAgent` 的目录显示「未找到 .admAgent/admAgent.db」；已删除目录显示「路径不存在」；不存在的目录不计入合计。
- [ ] 工作目录来源为服务端 `desktop.workdirs`：在 Agent 页 / 设置里新增或删除工作目录后刷新统计页，列表同步变化；ADM 添加的目录在 ADM-Go 统计页可见。
- [ ] 切换排序（估算 Token / 对话轮次 / 模型步数 / 工具调用 / 累计用时 / 最近活跃 / 名称）顺序正确；选择写入 `desktop.ui.stats_sort`（`admAgent.json` 可见），刷新页面与另一端（ADM-Go）打开排序一致；不可用项目始终在底部。
- [ ] 展开项目：Token 构成、会话（顶层/子代理）、模型步数、平均每轮用时、数据目录、工具 Top 与卡片数字一致。
- [ ] 刷新按钮强制重算（`force=1`；Agent 页新聊一轮后回来刷新，轮次 / Token 增加）；进入页面二次打开走服务端缓存秒开。
- [ ] 7 套主题 + 中/英文下布局不破版、文字不溢出；1440×800 最小窗口下 4 个 KPI 一行、趋势与工具并排；窄窗口（若允许）自动堆叠。
- [ ] 无工作目录 / 全无数据 / 请求报错三种降级状态显示正确且可恢复；路径、项目名、工具名含 `<`、`&` 等字符不会注入 HTML。
- [ ] 服务端不可用（停掉 sidecar）：页面显示错误态 + 重试，不读写本地 `config.json`，不崩页面。
- [ ] ADM 与 ADM-Go 两端的页面、数字与交互一致（同一份工作目录与同一服务端）。

## 7. 风险、限制与可选增强

- **Token 不是账单**：已在页面与 tooltip 说明；若将来需要精确累计，可在 `admAgent` 侧为每条 assistant 消息落库 provider usage（跨边界改动，另立计划）。
- **统计依赖服务端**：`GET /v1/stats/overview` 由常驻 daemon 提供（配置服务端化 P0–P1 的租约常驻）；daemon 不可用时页面只显示错误态，不保留桌面本地统计回退（避免回到两份实现）。
- **`modernc.org/sqlite` 性能**：服务端主平台为纯 Go 实现，解析大 `parts` 可能比 C 版慢；首开若超过 3 秒再考虑合并 Q3/Q4 扫描或放宽缓存粒度。
- **只统计当前工作目录列表**：已移除的工作目录、仅在 TUI/CLI 用过的项目（`projects.json`）默认不计入；后续可加「包含历史项目」开关（需过滤 eval 临时目录与不存在的路径）。
- **`options.data_directory` 自定义数据目录**：未在 `projects.json` 登记时识别不到（见 2.1 限制）。
- **耗时口径**：累计用时是各轮 wall time 之和，超长/后台等待轮次会真实计入；不包含用户阅读与轮间闲置时间。
- **可选增强**（本期不做）：按日/周/模型维度的明细页、费用估算（需要模型单价）、导出 CSV/JSON、统计区间筛选（近 7 天 / 30 天 / 全部）、与上一周期对比。

## 8. 实施顺序

1. **前置确认**：`config-server-centralization-plan.md` 的 P0–P1 已落地（服务端常驻 / 租约、`desktop.workdirs` + `/v1/settings`、`src/settings.js` 雏形）。
2. **契约与夹具先行**：在 `admAgent/internal/stats` 写夹具与期望值测试（先红后绿），并固定 §3 的 JSON 契约。
3. **服务端实现**：`internal/db` 只读打开 → `internal/stats`（目录解析 / 归并、SQL、聚合、缓存）→ `internal/server/stats.go` + 路由 + handler 测试；`go build ./...`、`go test ./internal/... -count=1`。
4. **共享前端**：`index.html` 入口与路由 → `stats.js` 视图与样式 → `i18n.js` 词条 → `types.d.ts` 类型；`pnpm typecheck`。
5. **ADM-Go 镜像**：`node scripts/sync-frontend.mjs` + `verify-frontend.mjs`。
6. **回归与验收**：按 §6 逐项手工验收（ADM 与 ADM-Go）。
7. **同步文档**：`doc/desktop/frontend-architecture.md`（视图清单 5 → 6，补 stats 视图与 `#/stats` 说明）、`doc/server/server-api.md`（新增 `GET /v1/stats/overview`）、`doc/server/admAgent-server.md`（统计 API / 缓存 / 只读 SQLite）、`adm-go/docs/DEVELOPMENT_PLAN.md`（页面清单补 `#/stats`、命令映射与底部导航 5 → 6 个入口）；Rust 无改动，`doc/desktop/rust-backend.md` 无需更新。按 `AGENTS.md` 约定提交时检查 `adm` / `adm-go` / `admAgent` 三仓库，只提交本次涉及的端。
