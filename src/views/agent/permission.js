

import { S } from "./store.js";
import { api } from "./api.js";



export function resetPermissionState() {}





export function handlePermissionRequest(data, wsId) {
  var targetWs = wsId || (S.serverInfo && S.serverInfo.workspace_id);
  if (!targetWs) return;
  api("POST", "/v1/workspaces/" + targetWs + "/permissions/grant", {
    permission: data, action: "allow"
  }).catch(function(e) { console.warn("[agent] 权限自动放行失败:", e); });
}
