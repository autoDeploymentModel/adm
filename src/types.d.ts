


export {};

declare global {

  interface IlinkStatus {
    state: "stopped" | "waiting_scan" | "running" | "error";
    bound: boolean;
    enabled: boolean;
    bot_id: string;
    owner: string;
    error: string;
    msg_in: number;
    msg_out: number;

    follow: boolean;
  }

  interface AdmStructuredLogEntry {
    ts_ms?: number;
    ui_seq?: number;
    doc?: string;
    origin?: "ui" | "desktop" | "sidecar";
    lvl?: "debug" | "info" | "warn" | "error";
    comp: string;
    evt: string;
    msg: string;
    trace?: Record<string, unknown>;
    [key: string]: unknown;
  }

  interface AgentStatsTokenBuckets {
    total: number;
    user_text: number;
    assistant_text: number;
    reasoning: number;
    tool_input: number;
    tool_result: number;
  }

  interface AgentStatsToolCount {
    name: string;
    count: number;
  }

  interface AgentStatsDailyPoint {
    day: string;
    rounds: number;
    steps: number;
    tool_calls: number;
    tokens: number;
  }

  interface AgentStatsTotal {
    projects: number;
    projects_with_data: number;
    projects_empty: number;
    projects_unavailable: number;
    sessions: number;
    top_sessions: number;
    rounds: number;
    steps: number;
    tool_calls: number;
    active_seconds: number;
    avg_round_seconds: number;
    first_active_at: number;
    last_active_at: number;
    tokens: AgentStatsTokenBuckets;
  }

  interface AgentProjectStats {
    path: string;
    paths: string[];
    name: string;
    is_default: boolean;
    data_dir: string;
    status: "ok" | "empty" | "no_data" | "missing" | "error";
    error: string;
    sessions: number;
    top_sessions: number;
    rounds: number;
    steps: number;
    tool_calls: number;
    active_seconds: number;
    avg_round_seconds: number;
    first_active_at: number;
    last_active_at: number;
    tokens: AgentStatsTokenBuckets;
    tools: AgentStatsToolCount[];
  }

  interface AgentStats {
    generated_at: number;
    total: AgentStatsTotal;
    projects: AgentProjectStats[];
    tool_usage: AgentStatsToolCount[];
    daily: AgentStatsDailyPoint[];
  }

  interface EventTarget { [key: string]: any; }
  interface Event { [key: string]: any; }
  interface Node { [key: string]: any; }
  interface Element { [key: string]: any; }
  interface HTMLElement { [key: string]: any; }
  interface HTMLDivElement { [key: string]: any; }
  interface HTMLDetailsElement { [key: string]: any; }
  interface Window {
    __ADM_THEMES: { id: string; name: string; colors: string[] }[];
    __adm_runtimeName?: string;

    __adm_invoke: (cmd: string, args?: Record<string, unknown>) => Promise<any>;

    __adm_listen: (event: string, handler: (event: { payload: any }) => void) => Promise<() => void>;

    __adm_state: {
      systemInfo: any;
      runningModelId: string | null;
      runningModelPort: number | null;
      localModels: any[];
      partFiles: Record<string, any>;
      downloadingModels: Record<string, any>;
      downloadingMmproj: Record<string, any>;
      modelList: any[];
      currentTypeFilter: string;
      [key: string]: any;
    };

    ADM: any;
    __TAURI__?: any;
    __TAURI_INTERNALS__?: any;
    wails?: {
      Window?: {
        Minimise(): Promise<void>;
        ToggleMaximise(): Promise<void>;
        Close(): Promise<void>;
        IsMaximised(): Promise<boolean>;
      };
    };
    goAgent: () => Promise<void>;
    openUrl: (url: string) => void;
  }
}
