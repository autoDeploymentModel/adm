// Agent 权限同步：服务端固定 YOLO（skip=true），不再有权限模式开关；
// /permissions/skip 端点已删除，这里只保留旧服务端的兜底放行。
import { S } from "./store.js";
import { api } from "./api.js";

// 切换/新建会话、切换工作区时的清理钩子。
// 弹窗与排队逻辑已删除，保留空实现以兼容各调用点（session/sse/workspace）。
export function resetPermissionState() {}

// SSE permission_request 兜底处理：新服务端固定 YOLO 不会发权限请求；
// 只有连接旧服务端（或服务端尚未升级）时才可能到达这里。必须按事件自带的
// workspace_id 授权：后台工作区的请求不会进入 handleSSEEvent，若这里
// 误用当前激活工作区就会授权到错误的工作区，原请求只能等 10 分钟超时。
export function handlePermissionRequest(data, wsId) {
  var targetWs = wsId || (S.serverInfo && S.serverInfo.workspace_id);
  if (!targetWs) return;
  api("POST", "/v1/workspaces/" + targetWs + "/permissions/grant", {
    permission: data, action: "allow"
  }).catch(function(e) { console.warn("[agent] 权限自动放行失败:", e); });
}
