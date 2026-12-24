# Agent 统计页实施规格（面向 AI 开发）

> **状态：已落地（2026-12-23）**；现行契约与实现说明见 `doc/server/server-api.md`「1.9 统计总览」与 `doc/server/admAgent-server.md`「工作目录统计」。本文件保留为实施规格与历史记录（已按 `config-server-centralization-plan.md` 同步：前置 P0–P3 已落地——服务端常驻租约、`admAgent.json.desktop.workdirs`、`/v1/settings`、`src/settings.js`）。
>
> **范围**：`admAgent/`（新增 `GET /v1/stats/overview` + 聚合）与 `src/`（共享前端）；`src-tauri/` 与 `adm-go/internal/` 不改，ADM-Go 前端由 `adm-go/scripts/sync-frontend.mjs` 镜像。
>
> **需求**：底部栏「技能管理」旁新增「统计」，统计 Agent 页所有工作目录的对话轮次、全部时间、工具调用次数、每项目 Token 估算（按字符折算）并给出综合总汇；页面美观清晰。
>
> **关键词协议**：本文档遵循 RFC 2119 / RFC 8174：规范关键词 `MUST`、`MUST NOT`、`SHOULD`、`SHOULD NOT`、`MAY` 仅在大写出现时生效，其余文字为说明性内容。契约字符串（字段名、端点、状态 token、SQL、夹具、i18n key）MUST 与实现逐字一致。

## 1. 硬约束

| 主题 | 规定 |
| --- | --- |
| 聚合位置 | 服务端 MUST 单点实现 `GET /v1/stats/overview` 并聚合；桌面端 MUST 只做展示 |
| 工作目录 | MUST 取服务端 `desktop.workdirs` 生效视图（`ReadDesktopSettingsView()`，与 `GET /v1/settings/workdirs` 同源）；`projects.json` MUST 仅作数据目录回退线索 |
| 数据源 | MUST 为各工作目录的 `.admAgent/admAgent.db`（SQLite 只读聚合）；MUST NOT 依赖日志文件 |
| 调用方式 | 前端 MUST 经 `window.__adm_invoke("agent_http_request", …)` 调用；MUST NOT 新增桌面 IPC |
| 入口 | MUST 为底部栏 `#skills-btn` 右侧 `#stats-btn`（📊 `&#128202;`、路由 `#/stats`、视图 `src/views/stats.js`）；ADM 与 ADM-Go 共享 `src/` |
| 轮次命名 | 主指标「对话轮次」`rounds` = 顶层会话 user 消息数；辅助「模型步数」`steps` = assistant 消息数；MUST 与 Agent 页状态栏「交互轮次」区分 |
| 时间范围 | MUST 同时给出累计用时 `active_seconds`（各轮耗时之和）与全部时间范围 `first_active_at` ~ `last_active_at`（不按日期过滤） |
| 排序偏好 | MUST 存 `desktop.ui.stats_sort`（`loadSettings()` / `patchSettings({ ui: { stats_sort } })`）；MUST NOT 使用 `localStorage`（白名单仅 `adm-theme` / `adm_lang` / `adm_skip_update_version`） |
| 不可用降级 | 服务端不可用时页面 MUST 显示错误态 + 重试；MUST NOT 回退读写本地 `config.json` |
| 可视化 | MUST 保留 Token 构成条、近 30 天趋势、常用工具 Top、项目展开详情（纯展示层，不影响 API 契约） |

**MUST NOT**：

- MUST NOT 在桌面端读 SQLite：ADM MUST NOT 加 `rusqlite`、ADM-Go MUST NOT 加 `modernc.org/sqlite`；MUST NOT 新增桌面统计 IPC / 后端或改桌面 Rust 与 ADM-Go Go。
- MUST NOT 修改 `admAgent.db` schema 或新增表；MUST NOT 新增 `admAgent stats` CLI。
- MUST NOT 统计已移除的工作目录或 TUI/CLI 历史项目（MUST NOT 把 `projects.json` 当作工作目录来源）。
- MUST NOT 在本期实现区间筛选、费用估算、导出、模型维度明细页。
- MUST NOT 依赖后续迁移列（MUST 只用初始 schema 字段，旧库可统计）。

## 2. 指标口径（服务端计算）

### 2.1 工作目录 → 数据目录

工作目录 MUST 取 `ReadDesktopSettingsView().Workdirs`：`desktop.workdirs` 缺失/为空时返回生效默认 `[{path: os.UserHomeDir(), is_default: true}]`（不写盘）；非空时恰有一项 `is_default=true`。每个工作目录对应一个项目；数据目录 MUST 按以下顺序定位（首个命中生效，结果列即 MUST 行为）：

| # | 条件 | 结果（MUST） |
| --- | --- | --- |
| 1 | workdir 不存在（或为文件 / 不可读） | `missing`（保留在列表并标原因，不计入合计） |
| 2 | `<workdir>/.admAgent/admAgent.db` 存在 | 使用它（默认路径） |
| 3 | `filepath.Dir(config.GlobalConfigData())/projects.json`（`internal/projects.Load()`）有 `path == workdir` 的登记且 `data_dir/admAgent.db` 存在 | 使用它（覆盖自定义 `data_directory` 的 CLI/TUI 项目） |
| 4 | 从 workdir 向上到最近含 `.git` 的祖先目录（含自身；无 git 只查自身），逐级找 `.admAgent/admAgent.db` | 先命中先用（monorepo 子目录复用父级 `.admAgent`） |
| 5 | 以上皆无 | `no_data` |

- MUST NOT 解析 `<workdir>/admAgent.json` / `<workdir>/.admAgent/admAgent.json` 的 `options.data_directory`（仅 `projects.json` 登记可识别；已知限制，后续按需补）。
- 多个 workdir 解析到同一 data_dir（如 monorepo 子目录共享父级 `.admAgent`）MUST 按 data_dir 归并为一个项目：`paths` MUST 列出全部 workdir，只累计一次；各自有独立 `.admAgent` 的 MUST 仍算不同项目。归并键 MUST 为规范化后的 `data_dir`（优先 `canonicalize`，失败回退词法清理；Windows 大小写不敏感）；主路径 `path` MUST 取组内默认工作目录，否则取列表中靠前的一个；`projects.json` 缺失 / 解析失败 MUST 静默跳过。

### 2.2 指标定义

MUST 只用初始 schema 字段：`sessions(id, parent_session_id, created_at, updated_at, …)`、`messages(id, session_id, role, parts, created_at, updated_at, finished_at, …)`。时间 MUST 按 Unix 秒（`strftime('%s','now')`；迁移注释写的 milliseconds 已过时）。顶层会话 `parent_session_id IS NULL`；子代理会话 `parent_session_id` 非空（`CreateTaskSession`，ID 形如 `<父会话ID>$$<toolCallID>`）。

| 指标（JSON） | MUST 定义 |
| --- | --- |
| `rounds` 对话轮次 | 顶层会话 `role='user'` 消息数；子代理 user 提示不计；带图片多 part 的 user 消息仍记 1 轮 |
| `active_seconds` 累计用时 | 每轮「user 消息 `created_at` → 本轮最后一条消息结束时刻」之和；无回复轮记 0；不含轮间闲置。结束时刻 = `finished_at > created_at ? finished_at : created_at`（`0/NULL` 取 `created_at`）。MUST NOT 使用 `updated_at`：`MarkMessageCompressed` 压缩时刷新旧消息 `updated_at`，实测把累计用时从 35.7 小时虚增到 196.6 小时。子代理耗时已落在父轮时间窗内，不重复计 |
| `tool_calls` 工具调用 | 全部会话（含子代理）`parts` 中 `type='tool_call'` 数；不含 `shell_command`、`decision` |
| `steps` 模型步数（辅助） | 全部会话（含子代理、摘要消息）`role='assistant'` 消息数 |
| `sessions` / `top_sessions` | 全部会话数 / 顶层会话数（差值 = 子代理会话数，用于解释步数/工具数为何大于轮次） |
| `first_active_at` / `last_active_at` | 库内全部消息最早 `created_at` / 最晚结束时刻 |
| `tokens.*` 估算 Token | 见 2.3；`tokens.total` = 五类之和 |

### 2.3 Token 估算（按字符折算）

口径沿用 `admAgent/internal/tokencount`：ASCII 约 4 字符 = 1 token，非 ASCII 1 字符 = 1 token，向上取整。`tokens(x)` MUST 按下列公式在 SQLite 内计算（不把 `parts` JSON 搬回宿主逐条解析）：

```text
chars = length(x)                  -- Unicode 码点数
bytes = length(CAST(x AS BLOB))    -- UTF-8 字节数
wide  = (bytes - chars) / 2        -- 近似非 ASCII 字符数（整数除法；3 字节 CJK 精确）
ascii = chars - wide
tokens(x) = (ascii + 3) / 4 + wide
```

- 对纯 ASCII 与 3 字节 CJK，结果 MUST 与 `tokencount.Count` 完全一致；2 字节字符（拉丁重音、西里尔等）会低估，4 字节 emoji 近似 1 token——上述口径 MUST 写进 tooltip 说明。

Token 桶 MUST 按下表切分：

| 桶（JSON 字段） | 来源（part，MUST） | 页面标签 |
| --- | --- | --- |
| `user_text` | `role='user'` 消息的 `text` part `data.text`（含子代理会话的 user 提示） | 用户输入 |
| `assistant_text` | `role='assistant'` 消息的 `text` part `data.text` | 模型正文 |
| `reasoning` | `reasoning` part `data.thinking` | 模型推理 |
| `tool_input` | `tool_call` part `data.input` | 工具入参 |
| `tool_result` | `tool_result` part `data.content`（不含 `data.data` base64） | 工具返回 |

- MUST NOT 统计：`binary` / 图片 base64、`finish`、`shell_command`、`decision`、tool_result 的 `data.data` 二进制字段。摘要消息正文是 `text` part，按普通 assistant 文本计入。
- MUST NOT 用 `sessions.prompt_tokens` / `completion_tokens` / `cost`：`updateSessionTokenCounters` 逐步赋值而非累加（只代表最近一次请求的上下文大小与最后一步输出），`cost` 在本地/包月模型恒为 0。
- MUST NOT 用日志：`admAgent.jsonl` 为 `20MB + 3` 轮转只覆盖近期；路径默认 hash、`trace.ws` 是服务端工作区 UUID 而非路径。
- 页面 MUST 一律标 `≈ 估算 Token` 并说明不等同于服务商计费 token：内容折算不含系统提示词、工具 schema、每一步重发的历史上下文、图片 token、缓存差异；实测日志计费输入比内容体量大 1–2 个数量级。

### 2.4 边界情况

| 情况 | MUST 处理 |
| --- | --- |
| 子代理会话 | 步数 / 工具 / Token / 时间范围计入；对话轮次不计 |
| 被压缩历史消息（`is_compressed=1`）与摘要消息 | 照常计入 |
| 正在运行的 Agent | 每个 DB 的统计 MUST 在同一只读事务内完成（WAL 快照自洽）；允许读到当前轮中间态，刷新取最新 |
| 路径不存在 / 指向文件 / 不可读 | `missing`，列表底部显示，不计入合计 |
| 无 `.admAgent/admAgent.db` | `no_data`，不计入合计 |
| DB 可读但无会话 | `empty`，显示 0，不计入 `projects_with_data` |
| DB 损坏 / 锁超时 / 旧 schema 缺表 | `error` + 可读原因，不影响其它项目；单行 `parts` JSON 非法 MUST 用 `json_valid` 过滤，MUST NOT 中断整库统计 |
| 多个 workdir → 同一 data_dir | 归并为一个项目，`paths` 多项，只累计一次 |

## 3. API 契约：`GET /v1/stats/overview`

### 3.1 请求

- 端点 MUST 为 `GET /v1/stats/overview`（进页，允许缓存）与 `GET /v1/stats/overview?force=true`（刷新，强制重算）。`force` 参数 MUST 仅在 `true` / `1` 时为真，缺省或其它值为 false。
- MUST 仅本地访问：复用 `requireLocalConfigRequest`（本地 socket/pipe 或 TCP loopback）。
- 前端 MUST 如此调用：

```js
window.__adm_invoke("agent_http_request", { method: "GET", path: "/v1/stats/overview", body: null })
// 刷新：path 为 "/v1/stats/overview?force=1"
```

### 3.2 响应

响应 MUST 为 JSON：字段 snake_case，时间戳 Unix 秒。示例（`200 OK`，数值仅示意）：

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
    "tokens": { "total": 26400000, "user_text": 210000, "assistant_text": 550000, "reasoning": 6100000, "tool_input": 3100000, "tool_result": 16440000 }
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
      "tokens": { "total": 6247666, "user_text": 176593, "assistant_text": 253440, "reasoning": 788397, "tool_input": 144211, "tool_result": 4885025 },
      "tools": [{ "name": "view", "count": 1243 }, { "name": "grep", "count": 838 }]
    }
  ],
  "tool_usage": [{ "name": "bash", "count": 5724 }, { "name": "view", "count": 2822 }],
  "daily": [
    { "day": "2026-11-21", "rounds": 0, "steps": 0, "tool_calls": 0, "tokens": 0 }
  ]
}
```

字段规则（逐条 MUST）：

- `projects[].status` MUST 取 `ok | empty | no_data | missing | error` 之一；`status != "ok"` 时所有计数与 `tokens` MUST 为 0、`tools` MUST 为 `[]`；`error` MUST 仅在 `status="error"` 时给出可读原因，其余为空串。
- `total.projects` MUST 等于 `projects_with_data + projects_empty + projects_unavailable`，`projects_unavailable` MUST 等于 `missing + no_data + error`。
- `projects[].paths` MUST 至少含 `path`；`path` MUST 取组内默认工作目录，否则取工作目录列表中靠前的一个；`name` MUST 为 `path` 末级目录名（根目录保留盘符/分隔符）；`is_default` MUST 来自 `desktop.workdirs`。
- `projects[].tools` MUST 为项目内工具调用 Top 8（`count DESC, name ASC`）；`tool_usage` MUST 为全项目合并 Top 8（同排序）。
- `total.*` MUST 只汇总 `ok` 项目；`avg_round_seconds` MUST 始终等于对应层面 `active_seconds / rounds` 四舍五入（`rounds=0` 时为 0），MUST NOT 用各项目平均值再平均。
- `daily` MUST 固定 30 条、日期升序、最后一条为今天；日期按服务端本地时区；`tokens` MUST 为五类之和。
- `projects` MUST 保持工作目录顺序（归并组取首个出现位置）；排序由前端完成，响应顺序不代表展示顺序。
- 整体错误（配置读取失败 / 内部错误）MUST 返回 500 现有错误体 `{"message": "..."}`；单项目失败 MUST NOT 使整体失败（用 `status="error"` 表达）。

## 4. 服务端实施（`admAgent/`）

```text
src/views/stats.js --agent_http_request--> internal/server/stats.go handleGetStatsOverview
  ├─ c.backend.Config().ReadDesktopSettingsView().Workdirs
  ├─ internal/stats.Service.Overview：解析 data_dir 并按 data_dir 归并
  ├─ 每 DB：OpenReadOnly + 只读事务 + SQL 聚合（进程内缓存命中则跳过）
  └─ 合并 total / projects / tool_usage / daily → JSON
```

### 4.1 文件改动

| 文件 | MUST 内容 |
| --- | --- |
| `internal/db/readonly*.go`（新） | 按 `connect_modernc.go` / `connect_ncruces.go` 同款 build tag 分平台实现 `OpenReadOnly(dbPath string) (*sql.DB, error)`：`mode=ro` + `busy_timeout=2000ms`；WAL 只读打开受限时退回普通连接 + `PRAGMA query_only = ON`；不跑迁移、不建目录、不取 datadir 锁；复用现有驱动，不新增依赖 |
| `internal/stats/stats.go`（新） | DTO：`StatsOverview` / `StatsTotal` / `ProjectStats` / `TokenBuckets` / `ToolCount` / `DailyPoint`（JSON tag 同 §3.2）；`Service`（构造函数 + 进程内缓存）；`Service.Overview(ctx, workdirs []config.DesktopWorkdir, opts Options) (StatsOverview, error)`，`Options{Force bool; Now time.Time}`（`Now` 可注入用于 30 天窗口测试，零值取当前时间）；目录定位 / 归并、只读事务 Q1–Q4、`tokens` 公式 |
| `internal/stats/stats_test.go`（新） | §4.4 夹具与期望值、归并、状态、日期窗口、缓存 / force、`tokens(x)` 纯函数 |
| `internal/server/stats.go`（新） | `handleGetStatsOverview`：解析 `force`、取 `ReadDesktopSettingsView()` workdirs、调 `stats.Service`、`jsonEncode`、复用 `requireLocalConfigRequest` |
| `internal/server/server.go` | `Server` / `controllerV1` 持单例 `stats.Service`；注册 `mux.HandleFunc("GET /v1/stats/overview", c.handleGetStatsOverview)` |
| `internal/server/stats_test.go`（新，或并入现有 server 测试） | handler 契约、`force`、非本地 403、workdirs 与 `/v1/settings/workdirs` 同源 |

- MUST NOT 新增依赖（`modernc.org/sqlite` / `github.com/ncruces/go-sqlite3` 已在 `admAgent/go.mod`）；MUST NOT 改 `admAgent.db` schema 与 `internal/db` 现有读写逻辑（`Connect` 仍负责迁移与连接池）；MUST NOT 改 TUI。

### 4.2 SQL 与计算（每 DB 一个只读事务）

**准备**：MUST 用 `OpenReadOnly` 打开并开启只读事务（Q1–Q4 同一快照）；打开失败 MUST 直接归为 `error`。

**Q1 会话表**：

```sql
SELECT id, parent_session_id FROM sessions;
```

**Q2 消息轻量行**（不读 parts）：

```sql
SELECT id, session_id, role, created_at, finished_at
FROM messages
ORDER BY session_id, created_at ASC, rowid ASC;
```

用 Q1 得 `top_ids`；Q2 MUST 计算：

- `top_sessions` / `sessions`；
- `first_active_at = min(created_at)`，`last_active_at = max(finish_ts)`（`finish_ts = finished_at > created_at ? finished_at : created_at`，`0/NULL` 取 `created_at`）；
- 轮次与用时（只遍历 `session_id ∈ top_ids`，保持 Q2 顺序）：

```text
start = null; end = 0
for m in messages:
  if m.role == 'user':
      if start != null: rounds += 1; active_seconds += max(0, end - start)
      start = m.created_at; end = m.created_at
  elif start != null:
      end = max(end, finish_ts(m))
if start != null: rounds += 1; active_seconds += max(0, end - start)
```

**Q3 每条消息的 Token 与工具调用**（`tokens(x)` 见 2.3；`valid_msgs` MUST 用 `MATERIALIZED` 先过滤非法 JSON，避免单行脏数据让 `json_each` 抛错）：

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

`tokens(x)` 的 SQL 展开 MUST 为：

```sql
CASE WHEN x IS NULL OR x = '' THEN 0 ELSE
  ((length(CAST(x AS BLOB)) - length(x)) / 2)
  + ((length(x) - ((length(CAST(x AS BLOB)) - length(x)) / 2) + 3) / 4)
END
```

代码 MUST 按 `id` 关联 Q2（Q3 缺失的消息取 0）并累加：

- `steps` MUST 等于 `role == 'assistant'` 的消息数（含子代理与摘要消息）；
- MUST 累加 `tool_calls`、五类 token、`tokens.total`（全部会话）；
- `daily`：每条消息 `day = local_date(created_at)`，MUST 累加 `rounds`（仅顶层会话的 user 消息）、`steps`、`tool_calls`、`tokens`；最后 MUST 裁剪并零填充为 `[today-29, today]` 共 30 天（服务端本地时区）。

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

MUST 取前 8 进项目 `tools`；跨项目合并同名计数后 MUST 再取前 8 进 `tool_usage`。

> 可选优化：Q3 / Q4 各自展开 `parts`（解析两次）。若实测偏慢，MAY 在同一次 `json_each` 展开后由宿主语言聚合，但结果 MUST 与 §4.4 夹具逐字段一致。

### 4.3 缓存、性能与并发

- 实测基准（本机）：207MB 库 / 21.8k 消息 / 72MB `parts` ≈ 1.2–1.6s；601MB 库（`parts` ~25MB）/ 5.1k 消息 ≈ 0.4–0.6s；265MB 库 / 1.8k 消息 ≈ 0.13s。服务端主平台为 `modernc.org/sqlite`（纯 Go，可能更慢），实现后 MUST 实测首开耗时。
- 进程内缓存：`stats.Service` MUST 按 `data_dir` 缓存「文件戳 → 项目聚合结果」。文件戳 MUST 由 `admAgent.db` 与 `admAgent.db-wal`（若存在）的 `size + mtime` 加缓存结构版本号组成；命中则跳过扫描。`force=true` MUST 忽略文件戳强制重算并写回缓存；工作目录增删 / 路径变化自然产生新键。缓存 MUST 只存聚合结果（几 KB）、不落盘。
- 每次响应 MUST 基于当前缓存重新合并 `total` / `tool_usage` / `daily`，并在最终响应应用服务端本地日期窗口（跨天后「今天」正确滚动）。
- `Service` MUST 用互斥锁保护缓存表；并发请求 MAY 重复扫描同一 DB 或串行化，结果 MUST 一致。
- MUST NOT 写工作目录内任何文件；读取 MUST 经 WAL 快照，允许读到进行中轮次中间态。

### 4.4 测试与夹具（`internal/stats`）

测试 MUST 在临时目录创建 SQLite（`sessions` + `messages` 最小表结构）并断言输出。夹具 MUST 为：

- 顶层会话 `S1`；子代理会话 `S2`（`parent_session_id = "S1$$call_1"`）。
- `S1` 消息（按 `created_at`、`rowid` 升序）：
  1. `user` `created_at=1700000000`，parts：`text("你好abc")`
  2. `assistant` `created_at=1700000030, finished_at=1700000040`，parts：`reasoning("think")` + `text("ok")` + `tool_call(name="bash", input="{\"cmd\":\"ls\"}")`
  3. `tool` `created_at=1700000045`，parts：`tool_result(content="file1.txt\nabc")`
  4. `assistant` `created_at=1700000050, finished_at=1700000060`，parts：`text("done")`
  5. `user` `created_at=1700001000`，parts：`text("第二轮")` + `binary(大段 base64)`
  6. `assistant` `created_at=1700001010, finished_at=1700001025`，parts：`text("好")`
  7. `assistant` `created_at=1700001030, finished_at=1700001040`，parts：`text("摘要")`（模拟压缩摘要消息）
- `S2` 消息：
  8. `user` `created_at=1700000020`，parts：`text("sub prompt")`
  9. `assistant` `created_at=1700000025, finished_at=1700000030`，parts：`text("sub")` + `tool_call(name="read", input="{}")`
- 额外 `UPDATE messages SET updated_at = 1700099999 WHERE id IN (S1 前 4 条)`，模拟压缩刷新 `updated_at`。

期望值（MUST 全等）：

| 字段 | 期望 | 说明 |
| --- | --- | --- |
| `top_sessions` / `sessions` | 1 / 2 | `S2` 是子代理 |
| `rounds` | 2 | `S1` 两条 user；`S2` user 提示不计 |
| `active_seconds` | 100 | 轮 1 `1700000000→1700000060`=60s；轮 2 `1700001000→1700001040`=40s（#7 摘要落在本轮窗口内）；不受 `updated_at=1700099999` 影响 |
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
| `daily` 对应日 | `rounds=2, steps=5, tool_calls=2, tokens=25` | 窗口逻辑用注入的 `Now` 覆盖；日期窗口另做纯函数测试 |

另 MUST 覆盖：数据目录归并（两个 workdir 指向同一 data_dir → 一个项目、`paths` 两项、不重复累计）；状态（缺目录 / 无 DB / 空 DB / 锁超时或坏库）；30 天窗口纯函数（注入 `Now`）；缓存命中与 `force` 失效；`tokens(x)` 纯函数。

### 4.5 验证命令

以下命令 MUST 全部通过：

| 范围 | 命令 |
| --- | --- |
| 服务端 | `admAgent/` 内 `go build ./...`；`go test ./internal/stats/ ./internal/server/ -count=1`；收尾 `go test ./internal/... -count=1` |

## 5. 前端实施（共享 `src/` + ADM-Go 镜像）

### 5.1 入口与路由

- `src/index.html` 底部栏 `#skills-btn` 之后 MUST 新增：

  ```html
  <div id="stats-btn" onclick="navigateTo('/stats')">
    <span class="btn-icon">&#128202;</span>
    <span class="btn-text" data-i18n="统计">统计</span>
  </div>
  ```

- MUST 同步壳层三处：按钮基础 / hover / active / active 图标 CSS 选择器列表；`setActiveNav` 按钮 id 数组；`routes` 增加 `"/stats": { load: () => import("./views/stats.js"), nav: "stats-btn" }`。
- `navigateTo` / `renderRoute` 的 `agentBusy` 拦截按 `routes[path].nav !== "agent-btn"` 生效，`/stats` 自动受保护，MUST NOT 额外改动。
- `src/views/stats.js` MUST 默认导出 `{ template, mount(root), unmount() }`；样式前缀 `stats-`、元素 id 统一 `stats-*`；MUST NOT 加 `@ts-nocheck`，用 JSDoc 通过 `pnpm typecheck`。

### 5.2 布局线框（示意数据取自本机真实口径）

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ ▎统计                       全部时间 · 更新于 17:42:10   [↻ 刷新]           │
│ 统计 Agent 页全部工作目录的对话轮次、用时、工具调用与 Token 估算              │
│ ┌ 综合总汇 ────────────────────────────────────────────────────────────────┐ │
│ │ 对话轮次 1,134  累计用时 35 小时 42 分  工具调用 16,852  估算 Token ≈ 26.40M │ │
│ │ Token 构成 [████████ 工具返回 62% ████ 推理 23% ███ 工具入参 12% █ 正文/输入]   │ │
│ │ ● 用户输入 0.21M ● 模型正文 0.55M ● 模型推理 6.10M ● 工具入参 3.10M ● 工具返回 16.44M │ │
│ │ 时间范围 2026-07-10 ~ 2026-12-20 · 5 个目录（4 个有数据）· 390 会话 · 8,772 步 │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
│ ┌ 近 30 天趋势（估算 Token）──────────────┐ ┌ 常用工具 Top 6 ───────────────┐ │
│ │  ▁ ▃ █ ▅ ▂  ▁ ▁ ▇ ▆ ▃ ▁  ▂ ▅ █ ▇ ▄ ▂   │ │ bash  ███████████████ 5,724    │ │
│ │ 11-21                          12-20 今天│ │ view  ███████ 2,822            │ │
│ │ 悬停：日期 / 轮次 / 工具调用 / 估算 Token│ │ edit  ████ 1,510               │ │
│ └──────────────────────────────────────────┘ └───────────────────────────────┘ │
│ 按项目（5）                                              排序 [估算 Token ▾]   │
│ ┌ ▾ adm [默认] F:\trae\adm                                最近活跃 12-20 17:42┐ │
│ │ 对话轮次 13 · 累计用时 1 小时 30 分 · 工具调用 3,373 · 估算 Token 6.25M [██████░░] │ │
│ │ ├ Token：用户输入 0.18M · 正文 0.25M · 推理 0.79M · 入参 0.14M · 返回 4.89M │ │
│ │ ├ 会话 95（顶层 5 / 子代理 90）· 模型步数 1,639 · 平均每轮 6.9 分钟          │ │
│ │ ├ 数据目录 F:\trae\adm\.admAgent · 工具 Top：view 1,243 · grep 838 · …       │ │
│ ├ ▸ football F:\program\football                          最近活跃 12-20 16:59│ │
│ ├ ▸ notes D:\notes         暂无对话记录（未找到 .admAgent/admAgent.db）       │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
│ 统计基于各工作目录 .admAgent/admAgent.db；Token 为按字符估算值，不等同于计费 Token。│
└──────────────────────────────────────────────────────────────────────────────┘
```

### 5.3 区域与交互

1. **页头** MUST 包含：左侧强调色竖条 + 标题「统计」（沿用 `skills-title` 风格）+ 一行副标题；右侧范围徽标「全部时间」、`更新于 HH:mm:ss`、`↻ 刷新`（加载中旋转并禁用）。刷新 MUST 请求 `?force=1`；进页 MUST 请求无 force（走服务端缓存）。
2. **综合总汇** MUST 包含：4 个主指标大数字（`tabular-nums`）：对话轮次 / 累计用时 / 工具调用 / 估算 Token；每张卡下方 MUST 有一行灰色口径提示，悬停显示完整 tooltip。Token 构成 MUST 为一条横向堆叠条（五段按占总量百分比分宽）+ 下方图例（色点、名称、数值、百分比）；总量 0 时 MUST 显示空条占位。底栏 MUST 显示：时间范围、有数据目录数 / 总目录数、全部会话数、模型步数。
3. **近 30 天趋势 + 常用工具 Top 6** MUST 实现：趋势 30 根柱（本地自然日含今天，服务端已零填充），柱高按估算 Token 线性缩放（全 0 显示「近 30 天暂无活动」），悬停浮层显示日期、对话轮次、工具调用、估算 Token；纯 DOM/CSS，MUST NOT 引第三方图表库。工具条 MUST 取 `tool_usage` 前 6（`name` + 横条 + 次数，横条按第一名归一化）；无工具调用时 MUST 显示「暂无工具调用」。
4. **按项目** MUST 实现：
   - 头部：`按项目（N）` + 排序下拉，选项 MUST 与 `desktop.ui.stats_sort` 一一对应：估算 Token（`tokens`，默认，降序）/ 对话轮次（`rounds`）/ 模型步数（`steps`）/ 工具调用（`tool_calls`）/ 累计用时（`active_seconds`）/ 最近活跃（`last_active`）/ 名称（`name`）。
   - 排序规则：有数据项目 MUST 按所选字段排前；`empty` / `no_data` / `missing` / `error` MUST 一律排最后（内部保持工作目录顺序）并显示状态说明。排序偏好的读取与写入见 §5.6。
   - 卡片头 MUST 含：展开箭头、项目名（basename）、徽标（`默认`；多目录共享时 `+N 个目录`，悬停列出全部 `paths`）、完整路径（等宽、单行省略、`title` 全路径）、右侧「最近活跃」。
   - 指标行 MUST 显示：与总览同名 4 项 + 估算 Token 占全体比例条与百分比。
   - 展开详情 MUST 支持（点卡片头切换，`aria-expanded`；默认只展开默认工作目录；不可用项目不可展开）：Token 五类明细（色点 + 名称 + 数值）；会话数（顶层 / 子代理）、模型步数、平均每轮用时、数据目录 `data_dir`；项目工具 Top 8（名称 + 次数）。
   - 状态展示 MUST 为：`empty` → 0 值 + 徽标「暂无对话记录」；`no_data` → 徽标「未找到 .admAgent/admAgent.db」+ 灰色提示；`missing` → 徽标「路径不存在」；`error` → 徽标「读取失败」+ 可读原因。
5. **加载态 / 空态 / 错误态** MUST 按下列处理：加载中总览 4 个 KPI 与项目列表 MUST 显示骨架块（防布局跳动）+ 文字「正在统计全部工作目录…（首次统计大项目可能需要几秒）」；已有旧数据时 MUST 保留旧数据、刷新按钮置加载中（不闪骨架）。无工作目录 / 全部无数据：总览 MUST 显示 0 与提示，项目列表照常列状态；`projects` 为空时 MUST 显示空态卡片「还没有可统计的对话数据」+「前往 Agent」按钮（`navigateTo('/agent')`）。整体请求失败（服务端不可用 / 500）：MUST 显示错误卡片（原因 +「重试」）+ 沿用现有「Agent 服务不可用」横幅；MUST NOT 回退读写本地 `config.json`。
6. **页脚** MUST 显示一行灰色小字说明数据来源与估算口径（见线框底部）。

### 5.4 视觉规范

- MUST 只用主题变量：`--c-bg` / `--c-panel` / `--c-border` / `--c-text-*` / `--c-accent` / `--c-accent-rgb`，保证暗夜紫、VS Code、One Dark、GitHub、Dracula、白色亮色、淡黄护眼 7 套主题一致可读；MUST NOT 引入只适配深色的硬编码背景。
- Token 五类语义色 MUST 固定为：用户输入 `var(--c-accent)`、模型正文 `#43a047`、模型推理 `#f0ad4e`、工具入参 `#e06c9f`、工具返回 `#4a9eff`。
- 卡片 MUST 为 `background: var(--c-panel)`、`1px solid var(--c-border)`、圆角 12px、内边距 16–18px；总汇卡 MAY 加 `rgba(var(--c-accent-rgb), .08)` 径向渐变；hover MUST NOT 改变布局。
- 数字 MUST 使用 `font-variant-numeric: tabular-nums`；KPI 数字 28–30px / 700；单位（K/M/小时/分）13–14px 次要文字紧随。
- 布局 MUST：内容区最大宽度 1280px 居中、左右 24px；1440×800 下 4 个 KPI 一行、趋势（约 2/3）与工具（约 1/3）一行；`@media (max-width: 1100px)` 时 KPI 2×2、趋势与工具上下堆叠。
- 滚动 MUST：整页单一纵向滚动容器 `#stats-body`（`overflow-y: auto`），细滚动条与技能页一致。
- 交互 MUST 提供：刷新按钮、排序下拉、卡片展开、图表悬停浮层；全部 `title` / tooltip 文案 MUST 走 `_t`。
- HTML 安全 MUST：项目名、路径、错误文本、工具名拼 `innerHTML` 前 MUST 经本地 `esc()` 转义或使用 `textContent` / DOM API。

### 5.5 文案与 i18n

- 所有可见文案 MUST 用 `t` / `tV`（`src/i18n.js`）；在 `EN` 词典 MUST 新增 `// ===== stats.js（统计）=====` 分组，至少含 `"统计": "Statistics"` 与下表词条：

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

- 口径 tooltip（对话轮次）MUST 为：「你在 Agent 页发出的每条消息记 1 轮（对应对话页的一轮）；子代理会话的提示不计入。」
- 口径 tooltip（估算 Token）MUST 为：「按字符折算：英文等 ASCII 约 4 字符 = 1 token，中文等非 ASCII 1 字符 = 1 token；统计用户输入、模型正文、推理、工具入参和工具返回，不含图片二进制、系统提示词与上下文重发。仅用于比较各项目体量，不等同于服务商计费 token。」
- 格式化 MUST 提供：`fmtTokens`（`<1000` 原样、`<1e6` 一位小数 K、`>=1e6` 两位小数 M；`title` 给千分位完整数字）、`fmtDuration`（秒 → `X 天 Y 小时` / `X 小时 Y 分` / `X 分 Y 秒` / `X 秒`）、`fmtAgo`（近期相对时间，超过 7 天显示日期）；英文界面用 `tV` 模板切换单位。

### 5.6 数据加载与排序持久化

- MUST 引入 `src/settings.js`：挂载时 `await loadSettings()`（缓存快照）→ 读 `ui.stats_sort` 作为排序键；缺省或非法回退 `tokens`。
- MUST 用如下方式加载数据：`window.__adm_invoke("agent_http_request", { method: "GET", path: "/v1/stats/overview", body: null })`；刷新按钮 MUST 用 `path: "/v1/stats/overview?force=1"`。
- 排序变更 MUST：更新本地状态并重排 → `patchSettings({ ui: { stats_sort: key } })`；失败提示重试，下次加载以服务端值为准。MUST NOT 写 `localStorage`。
- 错误处理 MUST：`settings.js` 的 `ensureServer` / 加载失败或统计请求失败 → 现有「Agent 服务不可用」错误态 + 重试（见 5.3-5）；`friendlyError` MUST 沿用 `[settings:*]` 规则。
- ADM-Go 镜像 MUST：只改 `src/`，在 `adm-go/` 内跑 `node scripts/sync-frontend.mjs` 生成 `adm-go/frontend/dist`，并跑 `node scripts/verify-frontend.mjs`；`web/tauri-compat.js` / `bridge-commands.js` MUST NOT 改。

### 5.7 前端改动清单与验证

| 落点 | MUST 改动 |
| --- | --- |
| `src/index.html` | 底部栏 `#stats-btn`；CSS 选择器列表；`setActiveNav`；`routes["/stats"]` |
| `src/views/stats.js`（新） | 统计视图：模板 + 渲染 + 排序 / 展开 / 刷新 / 浮层；JSDoc 类型，无 `@ts-nocheck` |
| `src/i18n.js` | `stats.js` 词条（含 `"统计": "Statistics"`、`"模型步数": "Model steps"`） |
| `src/types.d.ts`（SHOULD） | SHOULD 新增 `AgentStats` / `AgentStatsTotal` / `AgentProjectStats` / `AgentStatsTokenBuckets` 等接口，供视图与 `__adm_invoke` 返回值标注 |
| `adm-go/frontend/dist/**` | 只由 `node scripts/sync-frontend.mjs` 生成，MUST NOT 手改 |

以下命令 MUST 全部通过：

| 范围 | 命令 |
| --- | --- |
| 前端 | `pnpm typecheck` |
| ADM-Go 镜像 | `adm-go/` 内 `node scripts/sync-frontend.mjs`、`node scripts/verify-frontend.mjs` |
| 服务端 | 见 4.5 |

## 6. 手工验收清单（ADM 与 ADM-Go 各跑一遍）

以下每项验收 MUST 通过：

- [ ] 底部栏「技能管理」右侧出现「统计」，点击进入 `#/stats`，激活态与其它入口一致；Agent 运行中点击被拦截并提示。
- [ ] 综合总汇 4 个主指标与各项目卡片数字相加一致；Token 五类之和等于估算 Token 总量。
- [ ] 逐项目对照 `admAgent.db`：顶层会话 user 消息数 = 对话轮次；tool_call part 数（含子代理）= 工具调用；assistant 消息数 = 模型步数。
- [ ] 有 DB 且有对话的工作目录显示数据；无 `.admAgent` 显示「未找到 .admAgent/admAgent.db」；已删除目录显示「路径不存在」且不计入合计。
- [ ] 工作目录来源为服务端 `desktop.workdirs`：Agent 页 / 设置中增删工作目录后刷新统计页同步变化；ADM 添加的目录在 ADM-Go 可见。
- [ ] 切换 7 种排序顺序正确；选择写入 `desktop.ui.stats_sort`（`admAgent.json` 可见），刷新页面与另一端（ADM-Go）一致；不可用项目始终在底部。
- [ ] 展开项目：Token 构成、会话（顶层 / 子代理）、模型步数、平均每轮用时、数据目录、工具 Top 与卡片数字一致。
- [ ] 刷新按钮强制重算（`force=1`；Agent 页新聊一轮后回来刷新，轮次 / Token 增加）；二次进页走服务端缓存秒开。
- [ ] 7 套主题 + 中 / 英文布局不破版、文字不溢出；1440×800 下 4 个 KPI 一行、趋势与工具并排；窄窗口自动堆叠。
- [ ] 无工作目录 / 全无数据 / 请求报错三种降级状态显示正确且可恢复；路径、项目名、工具名含 `<`、`&` 不注入 HTML。
- [ ] 服务端不可用（停掉 sidecar）：显示错误态 + 重试，不读写本地 `config.json`，不崩页面。
- [ ] ADM 与 ADM-Go 页面、数字与交互一致（同一份工作目录与同一服务端）。

## 7. 风险与限制

- **Token 非账单**：页面与 tooltip 已说明；精确累计需服务端为每条 assistant 消息落库 provider usage（另立计划）。
- **依赖常驻 daemon**：不可用时只显示错误态，MUST NOT 做桌面本地统计回退。
- **性能**：`modernc.org/sqlite` 纯 Go 解析大 `parts` 可能慢于 C 版；首开 > 3 秒再考虑合并 Q3 / Q4 或放宽缓存。
- **范围**：只统计当前工作目录列表（已移除目录、仅 TUI/CLI 项目不计入）；`options.data_directory` 未在 `projects.json` 登记时识别不到（见 2.1）。
- **耗时口径**：各轮 wall time 之和，超长 / 后台等待轮次真实计入，不含阅读与轮间闲置。
- **可选增强**（本期 MUST NOT 做，后续 MAY 实现）：日 / 周 / 模型明细页、费用估算、导出 CSV/JSON、区间筛选、环比。

## 8. 实施顺序

实施 SHOULD 按以下顺序推进；步骤 7 的文档同步 MUST 与代码同批完成。

1. **前置确认**：`config-server-centralization-plan.md` P0–P1 已落地（服务端常驻 / 租约、`desktop.workdirs` + `/v1/settings`、`src/settings.js`）。
2. **契约与夹具先行**：在 `admAgent/internal/stats` 写夹具与期望值测试（先红后绿），固定 §3 JSON 契约。
3. **服务端实现**：`internal/db` 只读打开 → `internal/stats`（目录解析 / 归并、SQL、聚合、缓存）→ `internal/server/stats.go` + 路由 + handler 测试；跑 §4.5。
4. **共享前端**：`index.html` 入口与路由 → `stats.js` 视图与样式 → `i18n.js` 词条 → `types.d.ts` 类型；跑 `pnpm typecheck`。
5. **ADM-Go 镜像**：`sync-frontend.mjs` + `verify-frontend.mjs`。
6. **回归与验收**：按 §6 逐项手工验收（ADM 与 ADM-Go）。
7. **同步文档**：`doc/desktop/frontend-architecture.md`（视图清单 5 → 6、补 stats 视图与 `#/stats`）、`doc/server/server-api.md`（新增 `GET /v1/stats/overview`）、`doc/server/admAgent-server.md`（统计 API / 缓存 / 只读 SQLite）、`adm-go/docs/DEVELOPMENT_PLAN.md`（页面清单补 `#/stats`、命令映射、底部导航 5 → 6）；Rust 无改动，`doc/desktop/rust-backend.md` 无需更新。按 `AGENTS.md` 提交时检查 `adm` / `adm-go` / `admAgent` 三仓库，只提交本次涉及的端。
