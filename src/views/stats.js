import { t as _t, tV as _tV } from "../i18n.js";
import { icon } from "../icons.js";
import { friendlyError } from "./agent/error.js";
import { escapeHtml as esc } from "./agent/utils.js";
import { ensureServer, loadSettings, patchSettings } from "../settings.js";

const SORT_OPTIONS = [
  { key: "tokens", label: "估算 Token" },
  { key: "rounds", label: "对话轮次" },
  { key: "steps", label: "模型步数" },
  { key: "tool_calls", label: "工具调用" },
  { key: "active_seconds", label: "累计用时" },
  { key: "last_active", label: "最近活跃" },
  { key: "name", label: "名称" },
];

const SORT_KEYS = SORT_OPTIONS.map(function (o) { return o.key; });

const TOKEN_BUCKETS = [
  { key: "user_text", label: "用户输入" },
  { key: "assistant_text", label: "模型正文" },
  { key: "reasoning", label: "模型推理" },
  { key: "tool_input", label: "工具入参" },
  { key: "tool_result", label: "工具返回" },
];

const ROUNDS_TIP = "你在 Agent 页发出的每条消息记 1 轮（对应对话页的一轮）；子代理会话的提示不计入。";
const ACTIVE_TIP = "每轮从用户消息创建到本轮最后一条消息结束的时间之和；无回复轮记 0，不含轮间闲置；子代理耗时已包含在父轮时间窗内。";
const TOOLS_TIP = "统计全部会话（含子代理）中的工具调用次数；不含 shell 命令与决策轮。";
const TOKENS_TIP = "按字符折算：英文等 ASCII 约 4 字符 = 1 token，中文等非 ASCII 1 字符 = 1 token；统计用户输入、模型正文、推理、工具入参和工具返回，不含图片二进制、系统提示词与上下文重发。仅用于比较各项目体量，不等同于服务商计费 token。";

/**
 * @typedef {{
 *   loading: boolean,
 *   error: string,
 *   overview: any,
 *   sort: string,
 *   expanded: Set<string>,
 *   expandedReady: boolean,
 *   seq: number,
 *   mounted: boolean
 * }} StatsState
 */

/** @type {StatsState} */
const state = {
  loading: false,
  error: "",
  overview: null,
  sort: "tokens",
  expanded: new Set(),
  expandedReady: false,
  seq: 0,
  mounted: false,
};

let toastTimer = null;

const template = `
<style>
  #stats-root {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background: var(--c-bg);
    position: relative;
  }
  .stats-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
  }
  .stats-body::-webkit-scrollbar { width: 6px; }
  .stats-body::-webkit-scrollbar-track { background: transparent; }
  .stats-body::-webkit-scrollbar-thumb { background: var(--c-border); border-radius: 3px; }
  .stats-inner {
    max-width: 1280px;
    margin: 0 auto;
    padding: 22px 24px 28px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    box-sizing: border-box;
  }
  .stats-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
  }
  .stats-title {
    font-size: 18px;
    font-weight: 600;
    color: var(--c-text-hi);
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .stats-title::before {
    content: "";
    display: inline-block;
    width: 4px;
    height: 18px;
    background: var(--c-accent);
    border-radius: 2px;
  }
  .stats-subtitle {
    margin-top: 8px;
    font-size: 12px;
    color: var(--c-text-3);
    line-height: 1.6;
  }
  .stats-header-right {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    padding-top: 2px;
  }
  .stats-scope {
    font-size: 11px;
    padding: 2px 10px;
    border-radius: 10px;
    border: 1px solid var(--c-border);
    background: var(--c-overlay);
    color: var(--c-text-2);
  }
  .stats-updated {
    font-size: 12px;
    color: var(--c-text-3);
    font-variant-numeric: tabular-nums;
  }
  .stats-refresh-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: var(--c-overlay);
    color: var(--c-text);
    border: 1px solid var(--c-border);
    border-radius: 8px;
    padding: 5px 12px;
    font-size: 12px;
    cursor: pointer;
    transition: border-color 0.15s, color 0.15s;
  }
  .stats-refresh-btn:hover:not(:disabled) {
    border-color: var(--c-accent);
    color: var(--c-accent);
  }
  .stats-refresh-btn:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .stats-refresh-icon {
    display: inline-flex;
    align-items: center;
    line-height: 1;
  }
  .stats-refresh-btn.loading .stats-refresh-icon {
    animation: stats-spin 1s linear infinite;
  }
  @keyframes stats-spin {
    to { transform: rotate(360deg); }
  }
  .stats-card {
    background: var(--c-panel);
    border: 1px solid var(--c-border);
    border-radius: 12px;
    padding: 16px 18px;
  }
  .stats-overview {
    background-image: radial-gradient(ellipse at top left, rgba(var(--c-accent-rgb), 0.08), transparent 62%);
  }
  .stats-card-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--c-text-2);
    margin-bottom: 12px;
  }
  .stats-kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 14px;
  }
  .stats-kpi { min-width: 0; }
  .stats-kpi-label {
    font-size: 12px;
    color: var(--c-text-3);
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .stats-info-dot {
    color: var(--c-text-4);
    cursor: help;
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    line-height: 1;
  }
  .stats-kpi-value {
    margin-top: 4px;
    font-size: 12px;
    color: var(--c-text-hi);
    line-height: 1.2;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .stats-kpi-num {
    font-size: 29px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .stats-kpi-unit {
    font-size: 13px;
    font-weight: 500;
    color: var(--c-text-3);
    margin-left: 3px;
    margin-right: 4px;
  }
  .stats-kpi-hint {
    margin-top: 4px;
    font-size: 11px;
    color: var(--c-text-4);
    line-height: 1.5;
  }
  .stats-token-section { margin-top: 16px; }
  .stats-overview-subtitle {
    font-size: 12px;
    color: var(--c-text-3);
    margin-bottom: 8px;
  }
  .stats-token-bar {
    display: flex;
    height: 12px;
    border-radius: 6px;
    overflow: hidden;
    background: var(--c-overlay);
    gap: 1px;
  }
  .stats-token-seg { height: 100%; min-width: 2px; }
  .stats-token-legend {
    margin-top: 10px;
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
  }
  .stats-legend-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--c-text-2);
    white-space: nowrap;
  }
  .stats-legend-val {
    color: var(--c-text-3);
    font-variant-numeric: tabular-nums;
  }
  .stats-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
    display: inline-block;
  }
  .stats-color-user_text { background: var(--c-accent); }
  .stats-color-assistant_text { background: #43a047; }
  .stats-color-reasoning { background: #f0ad4e; }
  .stats-color-tool_input { background: #e06c9f; }
  .stats-color-tool_result { background: #4a9eff; }
  .stats-overview-foot {
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px solid var(--c-border-soft);
    font-size: 12px;
    color: var(--c-text-3);
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    font-variant-numeric: tabular-nums;
  }
  .stats-mid-grid {
    display: grid;
    grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
    gap: 16px;
  }
  .stats-trend {
    display: flex;
    align-items: flex-end;
    gap: 3px;
    height: 120px;
    padding-top: 6px;
  }
  .stats-trend-col {
    flex: 1;
    min-width: 0;
    height: 100%;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: stretch;
  }
  .stats-trend-bar {
    width: 100%;
    border-radius: 2px 2px 0 0;
    background: var(--c-accent);
    opacity: 0.82;
  }
  .stats-trend-col:hover .stats-trend-bar { opacity: 1; }
  .stats-trend-axis {
    margin-top: 6px;
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    color: var(--c-text-4);
    font-variant-numeric: tabular-nums;
  }
  .stats-trend-empty,
  .stats-empty-note {
    height: 120px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--c-text-4);
    font-size: 12px;
  }
  .stats-empty-note { height: 80px; }
  .stats-tool-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .stats-tool-row {
    display: grid;
    grid-template-columns: 74px minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
    font-size: 12px;
  }
  .stats-tool-name {
    color: var(--c-text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .stats-tool-track {
    display: block;
    height: 8px;
    border-radius: 4px;
    background: var(--c-overlay);
    overflow: hidden;
  }
  .stats-tool-fill {
    display: block;
    height: 100%;
    border-radius: 4px;
    background: var(--c-accent);
    opacity: 0.85;
  }
  .stats-tool-count {
    color: var(--c-text-3);
    font-variant-numeric: tabular-nums;
  }
  .stats-projects-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    margin-top: 2px;
  }
  .stats-projects-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--c-text-hi);
  }
  .stats-sort-wrap {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--c-text-3);
  }
  .stats-sort-select {
    background: var(--c-panel);
    color: var(--c-text);
    border: 1px solid var(--c-border);
    border-radius: 8px;
    padding: 5px 10px;
    font-size: 12px;
    outline: none;
    cursor: pointer;
  }
  .stats-sort-select:focus { border-color: var(--c-accent); }
  .stats-project-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .stats-project {
    background: var(--c-panel);
    border: 1px solid var(--c-border);
    border-radius: 12px;
    overflow: hidden;
  }
  .stats-project-head {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 16px;
    min-width: 0;
  }
  .stats-project.expandable .stats-project-head {
    cursor: pointer;
  }
  .stats-project.expandable .stats-project-head:hover {
    background: var(--c-overlay);
  }
  .stats-project-arrow {
    width: 14px;
    color: var(--c-text-3);
    flex-shrink: 0;
    transition: transform 0.15s;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .stats-project.expanded .stats-project-arrow { transform: rotate(90deg); }
  .stats-project-name {
    font-size: 14px;
    font-weight: 600;
    color: var(--c-text-hi);
    flex-shrink: 0;
    max-width: 220px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .stats-badge {
    font-size: 11px;
    padding: 1px 8px;
    border-radius: 10px;
    border: 1px solid var(--c-border);
    background: var(--c-overlay);
    color: var(--c-text-2);
    flex-shrink: 0;
    white-space: nowrap;
  }
  .stats-badge.default {
    color: var(--c-accent);
    border-color: rgba(var(--c-accent-rgb), 0.4);
  }
  .stats-badge.status { color: var(--c-text-3); }
  .stats-project-path {
    flex: 1;
    min-width: 0;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px;
    color: var(--c-text-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .stats-project-active {
    font-size: 12px;
    color: var(--c-text-3);
    flex-shrink: 0;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .stats-pm-row {
    display: flex;
    align-items: center;
    gap: 8px 18px;
    flex-wrap: wrap;
    padding: 0 16px 12px 38px;
  }
  .stats-pm {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    font-size: 12px;
    white-space: nowrap;
  }
  .stats-pm-label { color: var(--c-text-3); }
  .stats-pm-value {
    color: var(--c-text-hi);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .stats-share {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 0 1 200px;
    min-width: 120px;
  }
  .stats-share-track {
    display: block;
    flex: 1;
    height: 6px;
    border-radius: 3px;
    background: var(--c-overlay);
    overflow: hidden;
  }
  .stats-share-fill {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--c-accent);
  }
  .stats-share-pct {
    font-size: 12px;
    color: var(--c-text-3);
    font-variant-numeric: tabular-nums;
    min-width: 42px;
    text-align: right;
  }
  .stats-detail {
    border-top: 1px solid var(--c-border-soft);
    margin: 0 16px 0 38px;
    padding: 12px 0 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    font-size: 12px;
    color: var(--c-text-2);
  }
  .stats-detail-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
    align-items: center;
  }
  .stats-detail-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
  }
  .stats-detail-mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    color: var(--c-text-3);
    word-break: break-all;
  }
  .stats-project-note {
    padding: 0 16px 12px 38px;
    font-size: 12px;
    color: var(--c-text-4);
    line-height: 1.6;
    word-break: break-word;
  }
  .stats-error {
    border-color: rgba(239, 68, 68, 0.35);
    background: rgba(239, 68, 68, 0.08);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .stats-error-text {
    font-size: 13px;
    color: #ff6b6b;
    line-height: 1.6;
    word-break: break-all;
  }
  .stats-btn {
    background: var(--c-overlay);
    color: var(--c-text);
    border: 1px solid var(--c-border);
    border-radius: 8px;
    padding: 6px 14px;
    font-size: 12px;
    cursor: pointer;
    transition: border-color 0.15s, color 0.15s;
  }
  .stats-btn:hover {
    border-color: var(--c-accent);
    color: var(--c-accent);
  }
  .stats-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding: 34px 18px;
  }
  .stats-empty-text {
    font-size: 13px;
    color: var(--c-text-3);
  }
  .stats-loading-note {
    font-size: 12px;
    color: var(--c-text-3);
    line-height: 1.6;
  }
  .stats-skel {
    background: var(--c-overlay);
    border-radius: 8px;
    animation: stats-pulse 1.4s ease-in-out infinite;
  }
  .stats-skel-kpi { height: 72px; }
  .stats-skel-bar { height: 12px; margin-top: 16px; }
  .stats-skel-row { height: 46px; margin-top: 10px; }
  @keyframes stats-pulse {
    0%, 100% { opacity: 0.45; }
    50% { opacity: 0.85; }
  }
  .stats-footer {
    font-size: 11px;
    color: var(--c-text-4);
    line-height: 1.6;
  }
  .stats-tooltip {
    display: none;
    position: fixed;
    z-index: 1000;
    pointer-events: none;
    background: var(--c-panel);
    border: 1px solid var(--c-border-hi);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 12px;
    color: var(--c-text);
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
    min-width: 150px;
  }
  .stats-tip-day {
    font-weight: 600;
    color: var(--c-text-hi);
    margin-bottom: 4px;
    font-variant-numeric: tabular-nums;
  }
  .stats-tip-row {
    display: flex;
    justify-content: space-between;
    gap: 14px;
    line-height: 1.7;
    color: var(--c-text-2);
  }
  .stats-tip-row b {
    color: var(--c-text-hi);
    font-variant-numeric: tabular-nums;
  }
  .stats-toast {
    position: absolute;
    left: 50%;
    bottom: 24px;
    transform: translateX(-50%);
    background: var(--c-panel);
    border: 1px solid var(--c-border);
    color: var(--c-text);
    padding: 8px 14px;
    border-radius: 8px;
    font-size: 12px;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.15s;
    z-index: 20;
  }
  .stats-toast.show { opacity: 1; }
  .stats-toast.error { color: #ff6b6b; border-color: rgba(239, 68, 68, 0.4); }
  @media (max-width: 1100px) {
    .stats-kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .stats-mid-grid { grid-template-columns: minmax(0, 1fr); }
  }
</style>
<div id="stats-root">
  <div class="stats-body" id="stats-body">
    <div class="stats-inner" id="stats-content"></div>
  </div>
  <div class="stats-tooltip" id="stats-tooltip"></div>
</div>
`;

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function pad2(n) {
  return n < 10 ? "0" + n : String(n);
}

function fmtInt(v) {
  return num(v).toLocaleString("en-US");
}

function fmtTokensParts(v) {
  const n = Math.max(0, Math.round(num(v)));
  if (n < 1000) return { num: String(n), unit: "" };
  if (n < 1000000) return { num: (n / 1000).toFixed(1), unit: "K" };
  return { num: (n / 1000000).toFixed(2), unit: "M" };
}

function fmtTokens(v) {
  const parts = fmtTokensParts(v);
  return parts.num + parts.unit;
}

function fmtDurationParts(sec) {
  const s = Math.max(0, Math.round(num(sec)));
  if (s < 60) return [{ n: s, unit: _t("秒") }];
  if (s < 3600) {
    return [
      { n: Math.floor(s / 60), unit: _t("分") },
      { n: s % 60, unit: _t("秒") },
    ];
  }
  if (s < 86400) {
    return [
      { n: Math.floor(s / 3600), unit: _t("小时") },
      { n: Math.floor((s % 3600) / 60), unit: _t("分") },
    ];
  }
  return [
    { n: Math.floor(s / 86400), unit: _t("天") },
    { n: Math.floor((s % 86400) / 3600), unit: _t("小时") },
  ];
}

function fmtDuration(sec) {
  return fmtDurationParts(sec)
    .map(function (p) { return p.n + " " + p.unit; })
    .join(" ");
}

function fmtDurationHTML(sec) {
  return fmtDurationParts(sec)
    .map(function (p) {
      return '<span class="stats-kpi-num">' + esc(String(p.n)) + '</span>' +
        '<span class="stats-kpi-unit">' + esc(p.unit) + '</span>';
    })
    .join(" ");
}

function fmtTokensHTML(v) {
  const parts = fmtTokensParts(v);
  return '<span class="stats-kpi-num">' + esc(parts.num) + '</span>' +
    (parts.unit ? '<span class="stats-kpi-unit">' + esc(parts.unit) + '</span>' : "");
}

function fmtPct(part, total) {
  const p = num(part);
  const t = num(total);
  if (t <= 0 || p <= 0) return "0%";
  const pct = (p / t) * 100;
  if (pct < 0.05) return "<0.1%";
  const rounded = Math.round(pct * 10) / 10;
  return (Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)) + "%";
}

function fmtDay(sec) {
  const s = num(sec);
  if (s <= 0) return "";
  const d = new Date(s * 1000);
  if (isNaN(d.getTime())) return "";
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}

function fmtDateTime(sec) {
  const s = num(sec);
  if (s <= 0) return "";
  const d = new Date(s * 1000);
  if (isNaN(d.getTime())) return "";
  return fmtDay(s) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
}

function fmtClock(sec) {
  const s = num(sec);
  if (s <= 0) return "";
  const d = new Date(s * 1000);
  if (isNaN(d.getTime())) return "";
  return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
}

function fmtAgo(sec) {
  const s = num(sec);
  if (s <= 0) return "—";
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - s);
  if (diff < 60) return _t("刚刚");
  if (diff < 3600) return _tV("{n} 分钟前", { n: Math.floor(diff / 60) });
  if (diff < 86400) return _tV("{n} 小时前", { n: Math.floor(diff / 3600) });
  if (diff < 7 * 86400) return _tV("{n} 天前", { n: Math.floor(diff / 86400) });
  return fmtDay(s);
}

function isSortKey(key) {
  return SORT_KEYS.indexOf(key) >= 0;
}

function sortValue(p, key) {
  if (!p) return 0;
  if (key === "tokens") return num(p.tokens && p.tokens.total);
  if (key === "rounds") return num(p.rounds);
  if (key === "steps") return num(p.steps);
  if (key === "tool_calls") return num(p.tool_calls);
  if (key === "active_seconds") return num(p.active_seconds);
  if (key === "last_active") return num(p.last_active_at);
  return 0;
}

function sortedProjects(overview) {
  const projects = overview && Array.isArray(overview.projects) ? overview.projects : [];
  const ranked = [];
  const tail = [];
  projects.forEach(function (p, idx) {
    if (p && p.status === "ok") ranked.push({ p: p, idx: idx });
    else tail.push(p);
  });
  const key = state.sort;
  ranked.sort(function (a, b) {
    if (key === "name") {
      const diff = String(a.p.name || "").localeCompare(String(b.p.name || ""), undefined, { sensitivity: "base" });
      if (diff !== 0) return diff;
      return a.idx - b.idx;
    }
    const av = sortValue(a.p, key);
    const bv = sortValue(b.p, key);
    if (av !== bv) return bv - av;
    return a.idx - b.idx;
  });
  return ranked.map(function (item) { return item.p; }).concat(tail);
}

function showToast(text, isError) {
  const root = document.getElementById("stats-root");
  if (!root) return;
  let el = document.getElementById("stats-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "stats-toast";
    el.className = "stats-toast";
    root.appendChild(el);
  }
  el.textContent = text;
  el.classList.toggle("error", !!isError);
  el.classList.add("show");
  if (toastTimer !== null) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () {
    if (el) el.classList.remove("show");
    toastTimer = null;
  }, 3000);
}

function statusBadge(p) {
  if (!p) return "";
  if (p.status === "empty") return _t("暂无对话记录");
  if (p.status === "no_data") return _t("未找到 .admAgent/admAgent.db");
  if (p.status === "missing") return _t("路径不存在");
  if (p.status === "error") return _t("读取失败");
  return "";
}

function statusNote(p) {
  if (!p) return "";
  if (p.status === "no_data") return _t("暂无对话记录（未找到 .admAgent/admAgent.db）");
  if (p.status === "missing") return _t("目录不存在或无法读取，未计入合计");
  if (p.status === "error") return _tV("原因：{msg}", { msg: String(p.error || "") });
  return "";
}

function renderHeader() {
  const ov = state.overview;
  const updated = ov && num(ov.generated_at) > 0 ? _tV("更新于 {time}", { time: fmtClock(ov.generated_at) }) : "";
  return (
    '<div class="stats-header">' +
      '<div>' +
        '<div class="stats-title">' + esc(_t("统计")) + '</div>' +
        '<div class="stats-subtitle">' + esc(_t("统计 Agent 页全部工作目录的对话轮次、用时、工具调用与 Token 估算")) + '</div>' +
      '</div>' +
      '<div class="stats-header-right">' +
        '<span class="stats-scope">' + esc(_t("全部时间")) + '</span>' +
        (updated ? '<span class="stats-updated">' + esc(updated) + '</span>' : '') +
        '<button type="button" id="stats-refresh-btn" class="stats-refresh-btn' + (state.loading ? " loading" : "") + '"' +
          (state.loading ? " disabled" : "") +
          ' title="' + esc(_t("刷新")) + '">' +
          '<span class="stats-refresh-icon">' + icon("refresh", 13) + '</span>' +
          '<span>' + esc(_t("刷新")) + '</span>' +
        '</button>' +
      '</div>' +
    '</div>'
  );
}

function renderError(msg) {
  return (
    '<div class="stats-card stats-error">' +
      '<div class="stats-error-text">' + esc(_tV("加载统计失败：{msg}", { msg: msg || "" })) + '</div>' +
      '<button type="button" class="stats-btn" id="stats-retry-btn">' + esc(_t("重试")) + '</button>' +
    '</div>'
  );
}

function renderKpi(label, valueHtml, hint, tip) {
  return (
    '<div class="stats-kpi">' +
      '<div class="stats-kpi-label">' + esc(_t(label)) +
        '<span class="stats-info-dot" title="' + esc(_t(tip)) + '">' + icon("info", 12) + '</span>' +
      '</div>' +
      '<div class="stats-kpi-value">' + valueHtml + '</div>' +
      '<div class="stats-kpi-hint" title="' + esc(_t(tip)) + '">' + esc(_t(hint)) + '</div>' +
    '</div>'
  );
}

function renderTokenBar(tokens) {
  const total = num(tokens && tokens.total);
  let bar = '<div class="stats-token-bar' + (total > 0 ? "" : " empty") + '">';
  if (total > 0) {
    TOKEN_BUCKETS.forEach(function (b) {
      const v = num(tokens[b.key]);
      if (v <= 0) return;
      bar += '<div class="stats-token-seg stats-color-' + b.key + '" style="width:' + ((v / total) * 100).toFixed(3) + '%" title="' +
        esc(_t(b.label) + " " + fmtTokens(v) + " (" + fmtPct(v, total) + ")") + '"></div>';
    });
  }
  bar += '</div>';
  const legend = '<div class="stats-token-legend">' +
    TOKEN_BUCKETS.map(function (b) {
      const v = num(tokens && tokens[b.key]);
      return '<span class="stats-legend-item" title="' + esc(fmtInt(v)) + '">' +
        '<span class="stats-dot stats-color-' + b.key + '"></span>' +
        esc(_t(b.label)) +
        ' <span class="stats-legend-val">' + esc(fmtTokens(v)) + ' · ' + esc(fmtPct(v, total)) + '</span>' +
        '</span>';
    }).join("") +
    '</div>';
  return (
    '<div class="stats-token-section">' +
      '<div class="stats-overview-subtitle">' + esc(_t("Token 构成")) + '</div>' +
      bar +
      legend +
    '</div>'
  );
}

function renderOverview(ov) {
  const t = (ov && ov.total) || {};
  const tokens = t.tokens || {};
  const kpis =
    renderKpi("对话轮次", '<span class="stats-kpi-num">' + esc(fmtInt(t.rounds)) + '</span>', "顶层会话的用户消息数", ROUNDS_TIP) +
    renderKpi("累计用时", fmtDurationHTML(t.active_seconds), "各轮耗时之和，不含轮间闲置", ACTIVE_TIP) +
    renderKpi("工具调用", '<span class="stats-kpi-num">' + esc(fmtInt(t.tool_calls)) + '</span>', "含子代理的全部工具调用", TOOLS_TIP) +
    renderKpi("估算 Token", fmtTokensHTML(tokens.total), "按字符折算，仅用于比较体量", TOKENS_TIP);
  const range = num(t.first_active_at) > 0 && num(t.last_active_at) > 0
    ? fmtDay(t.first_active_at) + " ~ " + fmtDay(t.last_active_at)
    : "—";
  return (
    '<div class="stats-card stats-overview">' +
      '<div class="stats-card-title">' + esc(_t("综合总汇")) + '</div>' +
      '<div class="stats-kpi-grid">' + kpis + '</div>' +
      renderTokenBar(tokens) +
      '<div class="stats-overview-foot">' +
        '<span>' + esc(_t("时间范围") + " " + range) + '</span>' +
        '<span>' + esc(_tV("{n} 个目录（{m} 个有数据）", { n: fmtInt(t.projects), m: fmtInt(t.projects_with_data) })) + '</span>' +
        '<span>' + esc(_tV("{n} 会话", { n: fmtInt(t.sessions) })) + '</span>' +
        '<span>' + esc(_tV("{n} 步", { n: fmtInt(t.steps) })) + '</span>' +
      '</div>' +
    '</div>'
  );
}

function renderTrend(ov) {
  const daily = ov && Array.isArray(ov.daily) ? ov.daily : [];
  let max = 0;
  daily.forEach(function (d) {
    const v = num(d && d.tokens);
    if (v > max) max = v;
  });
  let body = "";
  if (daily.length === 0 || max <= 0) {
    body = '<div class="stats-trend-empty">' + esc(_t("近 30 天暂无活动")) + '</div>';
  } else {
    const cols = daily.map(function (d, i) {
      const v = num(d && d.tokens);
      const pct = v > 0 ? Math.max(3, (v / max) * 100) : 0;
      return '<div class="stats-trend-col" data-day-index="' + i + '">' +
        '<div class="stats-trend-bar" style="height:' + pct.toFixed(2) + '%"></div>' +
        '</div>';
    }).join("");
    const first = daily[0] && daily[0].day ? String(daily[0].day).slice(5) : "";
    const lastRaw = daily[daily.length - 1] && daily[daily.length - 1].day ? String(daily[daily.length - 1].day) : "";
    const last = lastRaw.slice(5);
    body =
      '<div class="stats-trend" id="stats-trend">' + cols + '</div>' +
      '<div class="stats-trend-axis">' +
        '<span>' + esc(first) + '</span>' +
        '<span>' + esc(last + " " + _t("今天")) + '</span>' +
      '</div>';
  }
  return (
    '<div class="stats-card">' +
      '<div class="stats-card-title">' + esc(_t("近 30 天趋势（估算 Token）")) + '</div>' +
      body +
    '</div>'
  );
}

function renderTools(ov) {
  const usage = ov && Array.isArray(ov.tool_usage) ? ov.tool_usage.slice(0, 6) : [];
  let body = "";
  if (usage.length === 0) {
    body = '<div class="stats-empty-note">' + esc(_t("暂无工具调用")) + '</div>';
  } else {
    const top = Math.max(1, num(usage[0] && usage[0].count));
    body = '<div class="stats-tool-list">' +
      usage.map(function (u) {
        const name = String((u && u.name) || "");
        const count = num(u && u.count);
        const width = Math.max(2, Math.round((count / top) * 100));
        return '<div class="stats-tool-row">' +
          '<span class="stats-tool-name" title="' + esc(name) + '">' + esc(name) + '</span>' +
          '<span class="stats-tool-track"><span class="stats-tool-fill" style="width:' + width + '%"></span></span>' +
          '<span class="stats-tool-count">' + esc(fmtInt(count)) + '</span>' +
          '</div>';
      }).join("") +
      '</div>';
  }
  return (
    '<div class="stats-card">' +
      '<div class="stats-card-title">' + esc(_t("常用工具")) + '</div>' +
      body +
    '</div>'
  );
}

function renderProjectMetrics(p, totalTokens) {
  const tokens = p && p.tokens ? p.tokens : {};
  const tokenTotal = num(tokens.total);
  const share = totalTokens > 0 ? Math.max(0, Math.min(1, tokenTotal / totalTokens)) : 0;
  const pct = fmtPct(tokenTotal, totalTokens);
  return (
    '<div class="stats-pm-row">' +
      '<span class="stats-pm"><span class="stats-pm-label">' + esc(_t("对话轮次")) + '</span>' +
        '<span class="stats-pm-value">' + esc(fmtInt(p && p.rounds)) + '</span></span>' +
      '<span class="stats-pm"><span class="stats-pm-label">' + esc(_t("累计用时")) + '</span>' +
        '<span class="stats-pm-value">' + esc(fmtDuration(p && p.active_seconds)) + '</span></span>' +
      '<span class="stats-pm"><span class="stats-pm-label">' + esc(_t("工具调用")) + '</span>' +
        '<span class="stats-pm-value">' + esc(fmtInt(p && p.tool_calls)) + '</span></span>' +
      '<span class="stats-pm"><span class="stats-pm-label">' + esc(_t("估算 Token")) + '</span>' +
        '<span class="stats-pm-value" title="' + esc(fmtInt(tokenTotal)) + '">' + esc(fmtTokens(tokenTotal)) + '</span></span>' +
      '<span class="stats-share" title="' + esc(_tV("占全部 {pct}", { pct: pct })) + '">' +
        '<span class="stats-share-track"><span class="stats-share-fill" style="width:' + (share * 100).toFixed(2) + '%"></span></span>' +
        '<span class="stats-share-pct">' + esc(pct) + '</span>' +
      '</span>' +
    '</div>'
  );
}

function renderProjectDetail(p) {
  const tokens = (p && p.tokens) || {};
  const tokenItems = TOKEN_BUCKETS.map(function (b) {
    const v = num(tokens[b.key]);
    return '<span class="stats-detail-item" title="' + esc(fmtInt(v)) + '">' +
      '<span class="stats-dot stats-color-' + b.key + '"></span>' +
      esc(_t(b.label)) + ' ' + esc(fmtTokens(v)) +
      '</span>';
  }).join("");
  const sessions = num(p && p.sessions);
  const topSessions = num(p && p.top_sessions);
  const subSessions = Math.max(0, sessions - topSessions);
  const tools = p && Array.isArray(p.tools) ? p.tools : [];
  let toolItems = '<span class="stats-detail-item">' + esc(_t("暂无工具调用")) + '</span>';
  if (tools.length > 0) {
    toolItems = tools.map(function (tc) {
      return '<span class="stats-detail-item" title="' + esc(String((tc && tc.name) || "")) + '">' +
        '<b>' + esc(String((tc && tc.name) || "")) + '</b> ' + esc(fmtInt(tc && tc.count)) +
        '</span>';
    }).join("");
  }
  const dataDir = p && p.data_dir ? String(p.data_dir) : "";
  return (
    '<div class="stats-detail">' +
      '<div class="stats-detail-row">' + tokenItems + '</div>' +
      '<div class="stats-detail-row">' +
        '<span class="stats-detail-item">' + esc(_tV("会话 {n}（顶层 {top} / 子代理 {sub}）", { n: fmtInt(sessions), top: fmtInt(topSessions), sub: fmtInt(subSessions) })) + '</span>' +
        '<span class="stats-detail-item">' + esc(_tV("模型步数 {n}", { n: fmtInt(p && p.steps) })) + '</span>' +
        '<span class="stats-detail-item">' + esc(_tV("平均每轮 {time}", { time: fmtDuration(p && p.avg_round_seconds) })) + '</span>' +
      '</div>' +
      (dataDir ? '<div class="stats-detail-row"><span class="stats-detail-item">' + esc(_t("数据目录")) + ' <span class="stats-detail-mono">' + esc(dataDir) + '</span></span></div>' : "") +
      '<div class="stats-detail-row"><span class="stats-detail-item">' + esc(_t("工具 Top 8")) + '</span>' + toolItems + '</div>' +
    '</div>'
  );
}

function renderProject(p, totalTokens) {
  const status = p && p.status ? String(p.status) : "error";
  const ok = status === "ok";
  const isEmpty = status === "empty";
  const path = String((p && p.path) || "");
  const name = String((p && p.name) || "") || path;
  const paths = p && Array.isArray(p.paths) && p.paths.length > 0 ? p.paths : [path];
  const expanded = ok && state.expanded.has(path);
  const lastActive = num(p && p.last_active_at);
  const activeText = lastActive > 0
    ? _tV("最近活跃 {time}", { time: fmtAgo(lastActive) })
    : _t("最近活跃") + " —";
  let head = '<div class="stats-project-head"' +
    (ok ? ' role="button" tabindex="0" aria-expanded="' + (expanded ? "true" : "false") + '" data-stats-toggle="' + esc(path) + '"' : "") +
    '>';
  head += '<span class="stats-project-arrow">' + (ok ? icon("chevron-right", 14) : "") + '</span>';
  head += '<span class="stats-project-name" title="' + esc(name) + '">' + esc(name) + '</span>';
  if (p && p.is_default) head += '<span class="stats-badge default">' + esc(_t("默认")) + '</span>';
  if (paths.length > 1) {
    head += '<span class="stats-badge" title="' + esc(paths.join("\n")) + '">' + esc(_tV("+{n} 个目录", { n: paths.length - 1 })) + '</span>';
  }
  if (!ok) head += '<span class="stats-badge status">' + esc(statusBadge(p)) + '</span>';
  head += '<span class="stats-project-path" title="' + esc(path) + '">' + esc(path) + '</span>';
  head += '<span class="stats-project-active" title="' + esc(lastActive > 0 ? fmtDateTime(lastActive) : "") + '">' + esc(activeText) + '</span>';
  head += '</div>';

  let html = '<div class="stats-project' + (ok ? " expandable" : " unavailable") + (expanded ? " expanded" : "") + '">';
  html += head;
  if (ok || isEmpty) html += renderProjectMetrics(p, totalTokens);
  if (ok && expanded) html += renderProjectDetail(p);
  if (!ok && !isEmpty) html += '<div class="stats-project-note">' + esc(statusNote(p)) + '</div>';
  html += '</div>';
  return html;
}

function renderProjects(ov) {
  const projects = ov && Array.isArray(ov.projects) ? ov.projects : [];
  const list = sortedProjects(ov);
  const totalTokens = num(ov && ov.total && ov.total.tokens && ov.total.tokens.total);
  if (projects.length === 0) {
    return (
      '<div class="stats-card stats-empty">' +
        '<div class="stats-empty-text">' + esc(_t("还没有可统计的对话数据")) + '</div>' +
        '<button type="button" class="stats-btn" id="stats-go-agent">' + esc(_t("前往 Agent")) + '</button>' +
      '</div>'
    );
  }
  const options = SORT_OPTIONS.map(function (o) {
    return '<option value="' + esc(o.key) + '"' + (state.sort === o.key ? " selected" : "") + '>' + esc(_t(o.label)) + '</option>';
  }).join("");
  let html = '<div class="stats-projects-head">' +
    '<div class="stats-projects-title">' + esc(_tV("按项目（{n}）", { n: projects.length })) + '</div>' +
    '<div class="stats-sort-wrap">' +
      '<span>' + esc(_t("排序")) + '</span>' +
      '<select id="stats-sort-select" class="stats-sort-select">' + options + '</select>' +
    '</div>' +
    '</div>';
  html += '<div class="stats-project-list">' +
    list.map(function (p) { return renderProject(p, totalTokens); }).join("") +
    '</div>';
  return html;
}

function renderFooter() {
  return '<div class="stats-footer">' + esc(_t("统计基于各工作目录 .admAgent/admAgent.db；Token 为按字符估算值，不等同于计费 Token。")) + '</div>';
}

function renderSkeleton() {
  return (
    '<div class="stats-loading-note">' + esc(_t("正在统计全部工作目录…（首次统计大项目可能需要几秒）")) + '</div>' +
    '<div class="stats-card stats-overview">' +
      '<div class="stats-kpi-grid">' +
        '<div class="stats-skel stats-skel-kpi"></div>' +
        '<div class="stats-skel stats-skel-kpi"></div>' +
        '<div class="stats-skel stats-skel-kpi"></div>' +
        '<div class="stats-skel stats-skel-kpi"></div>' +
      '</div>' +
      '<div class="stats-skel stats-skel-bar"></div>' +
    '</div>' +
    '<div class="stats-card">' +
      '<div class="stats-skel stats-skel-row"></div>' +
      '<div class="stats-skel stats-skel-row"></div>' +
      '<div class="stats-skel stats-skel-row"></div>' +
    '</div>'
  );
}

function render() {
  const content = document.getElementById("stats-content");
  if (!content) return;
  let html = renderHeader();
  if (state.error) html += renderError(state.error);
  if (state.overview) {
    html += renderOverview(state.overview);
    html += '<div class="stats-mid-grid">' + renderTrend(state.overview) + renderTools(state.overview) + '</div>';
    html += renderProjects(state.overview);
    html += renderFooter();
  } else if (state.loading) {
    html += renderSkeleton();
  }
  content.innerHTML = html;
  bindEvents();
}

function hideTrendTip() {
  const tip = document.getElementById("stats-tooltip");
  if (tip) tip.style.display = "none";
}

function showTrendTip(tip, p, ev) {
  tip.innerHTML =
    '<div class="stats-tip-day">' + esc(String((p && p.day) || "")) + '</div>' +
    '<div class="stats-tip-row"><span>' + esc(_t("对话轮次")) + '</span><b>' + esc(fmtInt(p && p.rounds)) + '</b></div>' +
    '<div class="stats-tip-row"><span>' + esc(_t("工具调用")) + '</span><b>' + esc(fmtInt(p && p.tool_calls)) + '</b></div>' +
    '<div class="stats-tip-row"><span>' + esc(_t("估算 Token")) + '</span><b>' + esc(fmtInt(p && p.tokens)) + '</b></div>';
  tip.style.display = "block";
  const pad = 14;
  let left = ev.clientX + pad;
  let top = ev.clientY + pad;
  const w = tip.offsetWidth || 170;
  const h = tip.offsetHeight || 90;
  if (left + w > window.innerWidth - 8) left = ev.clientX - w - pad;
  if (top + h > window.innerHeight - 8) top = ev.clientY - h - pad;
  if (left < 8) left = 8;
  if (top < 8) top = 8;
  tip.style.left = left + "px";
  tip.style.top = top + "px";
}

function toggleProject(path) {
  if (!path) return;
  const ov = state.overview;
  const projects = ov && Array.isArray(ov.projects) ? ov.projects : [];
  let target = null;
  projects.forEach(function (p) {
    if (p && p.path === path) target = p;
  });
  if (!target || target.status !== "ok") return;
  if (state.expanded.has(path)) state.expanded.delete(path);
  else state.expanded.add(path);
  render();
}

function bindEvents() {
  const refreshBtn = document.getElementById("stats-refresh-btn");
  if (refreshBtn) refreshBtn.addEventListener("click", function () { loadAll(true); });
  const retryBtn = document.getElementById("stats-retry-btn");
  if (retryBtn) retryBtn.addEventListener("click", function () { loadAll(false); });
  const goAgent = document.getElementById("stats-go-agent");
  if (goAgent) {
    goAgent.addEventListener("click", function () {
      const nav = (/** @type {any} */ (window)).navigateTo;
      if (typeof nav === "function") nav("/agent");
    });
  }
  const sortSelect = document.getElementById("stats-sort-select");
  if (sortSelect) {
    sortSelect.addEventListener("change", function () {
      onSortChange(/** @type {HTMLSelectElement} */ (sortSelect).value);
    });
  }
  const content = document.getElementById("stats-content");
  if (content) {
    content.querySelectorAll("[data-stats-toggle]").forEach(function (el) {
      const key = el.getAttribute("data-stats-toggle") || "";
      el.addEventListener("click", function () { toggleProject(key); });
      el.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          toggleProject(key);
        }
      });
    });
  }
  const trend = document.getElementById("stats-trend");
  const tip = document.getElementById("stats-tooltip");
  if (trend && tip) {
    const daily = state.overview && Array.isArray(state.overview.daily) ? state.overview.daily : [];
    trend.addEventListener("mousemove", function (ev) {
      const target = /** @type {Element} */ (ev.target);
      const col = target && typeof target.closest === "function" ? target.closest("[data-day-index]") : null;
      if (!col) {
        hideTrendTip();
        return;
      }
      const idx = Number(col.getAttribute("data-day-index"));
      const point = daily[idx];
      if (!point) {
        hideTrendTip();
        return;
      }
      showTrendTip(tip, point, ev);
    });
    trend.addEventListener("mouseleave", hideTrendTip);
  }
}

async function onSortChange(key) {
  if (!isSortKey(key)) return;
  state.sort = key;
  render();
  try {
    await patchSettings({ ui: { stats_sort: key } });
  } catch (e) {
    showToast(friendlyError(e, { prefix: "保存排序失败: " }), true);
  }
}

async function loadAll(forceOverview) {
  const seq = ++state.seq;
  state.loading = true;
  state.error = "";
  render();
  try {
    await ensureServer();
    if (seq !== state.seq || !state.mounted) return;
    const snap = await loadSettings();
    if (seq !== state.seq || !state.mounted) return;
    const sort = snap && snap.ui && typeof snap.ui.stats_sort === "string" ? snap.ui.stats_sort : "";
    state.sort = isSortKey(sort) ? sort : "tokens";
    const path = forceOverview ? "/v1/stats/overview?force=1" : "/v1/stats/overview";
    const res = await window.__adm_invoke("agent_http_request", { method: "GET", path: path, body: null });
    if (seq !== state.seq || !state.mounted) return;
    if (!res || typeof res !== "object") throw new Error(_t("统计接口返回无效数据"));
    state.overview = res;
    if (!state.expandedReady) {
      state.expandedReady = true;
      state.expanded = new Set();
      const projects = Array.isArray(res.projects) ? res.projects : [];
      projects.forEach(function (p) {
        if (p && p.is_default && p.path) state.expanded.add(String(p.path));
      });
    }
    state.loading = false;
    state.error = "";
    render();
  } catch (e) {
    if (seq !== state.seq || !state.mounted) return;
    state.loading = false;
    state.error = friendlyError(e);
    render();
  }
}

export default {
  template,
  mount(root) {
    root.innerHTML = template;
    state.mounted = true;
    state.loading = false;
    state.error = "";
    state.expandedReady = false;
    render();
    loadAll(false);
  },
  unmount() {
    state.mounted = false;
    state.seq++;
    state.loading = false;
    hideTrendTip();
  },
};
