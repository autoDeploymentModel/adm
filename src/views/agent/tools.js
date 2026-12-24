
import { t as _t } from "../../i18n.js";
import { icon } from "../../icons.js";
import { S, invoke } from "./store.js";
import { api } from "./api.js";
import { ensureFixTargets, isLspFixable, fixTarget, guideFor, runLspFix, runAiInstall, onLspStateEvent, isFixInFlight } from "./lsp_fix.js";




export async function loadTools() {
  if (!S.serverInfo) return;
  var wsId = S.serverInfo.workspace_id;
  await ensureFixTargets();


  var stateMap = {
    connected: { label: _t("已连接"), color: "green" },
    starting:  { label: _t("启动中"), color: "yellow" },
    disabled:  { label: _t("已禁用"), color: "gray" },
    error:     { label: _t("错误"),   color: "red" },
  };



  var results = await Promise.allSettled([
    api("GET", "/v1/workspaces/" + wsId + "/skills"),
    api("GET", "/v1/workspaces/" + wsId + "/mcp/states"),
    api("GET", "/v1/workspaces/" + wsId + "/lsps"),
    api("GET", "/v1/workspaces/" + wsId),
    invoke("list_installed_skills"),
    invoke("list_mcp_servers"),
  ]);


  var skillStates = {};
  if (results[3].status === "fulfilled" && results[3].value && Array.isArray(results[3].value.skills)) {
    results[3].value.skills.forEach(function(s) {
      if (s && s.name) skillStates[s.name] = s;
    });
  }


  var skillTools = [];
  if (results[0].status === "fulfilled") {
    var skills = results[0].value;
    if (Array.isArray(skills)) {

    } else if (skills && typeof skills === "object") {

      if (Array.isArray(skills.skills)) skills = skills.skills;
      else if (Array.isArray(skills.data)) skills = skills.data;
      else if (Array.isArray(skills.result)) skills = skills.result;
      else if (Array.isArray(skills.items)) skills = skills.items;
      else {

        var mapValues = Object.values(skills).filter(function(v) { return v && typeof v === "object"; });
        if (mapValues.length > 0 && mapValues.every(function(v) { return typeof v.name === "string" || typeof v.id === "string"; })) {
          skills = mapValues;
        } else {
          skills = [];
        }
      }
    } else {
      skills = [];
    }
    skills.forEach(function(s) {
      var name = s.name || s.id || "unknown";

      var snap = skillStates[name];
      var status = { label: _t("已加载"), color: "green", title: "" };
      if (snap && snap.state === 1) {
        status = { label: _t("错误"), color: "red", title: snap.error || "" };
      }
      skillTools.push({
        name: name,
        status: status.label,
        statusColor: status.color,
        title: status.title,
      });
    });
  }




  if (results[4].status === "fulfilled" && Array.isArray(results[4].value)) {
    var knownNames = {};
    skillTools.forEach(function (tool) { knownNames[tool.name] = true; });
    results[4].value.forEach(function (s) {
      if (!s || !s.name || knownNames[s.name]) return;
      knownNames[s.name] = true;
      skillTools.push({
        name: s.name,
        status: _t("已加载"),
        statusColor: "green",
        title: "",
      });
    });
  }





  var runtimeStates = {};
  if (results[1].status === "fulfilled") {
    var mcpStates = results[1].value;
    if (mcpStates && typeof mcpStates === "object" && !Array.isArray(mcpStates)) {
      Object.values(mcpStates).forEach(function(m) {
        if (m && m.name) runtimeStates[m.name] = m;
      });
    }
  }
  function runtimeStatus(m) {
    var st = stateMap[m.state] || { label: m.state || _t("未知"), color: "gray" };
    return { label: st.label, color: st.color, title: m.error || "" };
  }

  var mcpTools = [];
  var configViews = [];
  if (results[5] && results[5].status === "fulfilled" && Array.isArray(results[5].value)) {
    configViews = results[5].value;
  }
  configViews.forEach(function(view) {
    var runtime = runtimeStates[view.name];
    var status = runtime ? runtimeStatus(runtime) : (view.disabled
      ? { label: _t("已禁用"), color: "gray", title: "" }
      : { label: _t("待重启生效"), color: "gray", title: _t("新增或修改的 MCP 需重启 Agent 服务后生效") });
    mcpTools.push({
      name: view.name,
      status: status.label,
      statusColor: status.color,
      title: status.title,
      configed: true,
      view: view,
    });
  });
  Object.keys(runtimeStates).forEach(function(name) {
    var exists = mcpTools.some(function(t) { return t.name === name; });
    if (exists) return;
    var status = runtimeStatus(runtimeStates[name]);
    mcpTools.push({
      name: name,
      status: status.label,
      statusColor: status.color,
      title: status.title,
      configed: false,
    });
  });




  var lspStateMap = {
    0: { label: _t("未启动"), color: "gray" },
    1: { label: _t("启动中"), color: "yellow" },
    2: { label: _t("已连接"), color: "green" },
    3: { label: _t("错误"), color: "red" },
    4: { label: _t("已停止"), color: "gray" },
    5: { label: _t("已禁用"), color: "gray" },
  };
  var lspTools = [];
  if (results[2].status === "fulfilled") {
    var lspStates = results[2].value;
    if (lspStates && typeof lspStates === "object" && !Array.isArray(lspStates)) {
      Object.keys(lspStates).forEach(function(key) {
        var l = lspStates[key];
        var lspName = l.name || key;
        var isErr = l.state === 3;


        if (isErr) onLspStateEvent(lspName, l.state, l.error, l.error_type, l.reason, l.fix, l.guide);
        if (l.error_type === "not_installed") return;
        var st = lspStateMap[l.state] || { label: l.state || _t("未知"), color: "gray" };


        var fixable = isLspFixable(lspName, l.fix);
        var fixKind = "";



        var running = l.state === 1 || l.state === 2;
        if (fixable) {
          fixKind = (l.fix && l.fix.kind) || "";
          if (!fixKind) {
            var ft = fixTarget(lspName);
            fixKind = (ft && ft.fix && ft.fix.kind) || "";
          }
          if (running && fixKind === "install_server") {
            fixable = false;
            fixKind = "";
          }
        }
        lspTools.push({
          name: lspName,
          status: st.label,
          statusColor: st.color,
          title: l.error || "",
          errorText: l.error || "",
          fixable: fixable,
          fixKind: fixKind,
          guide: !fixable && !running && (isErr || l.reason) ? guideFor(lspName, l.guide) : null,
          aiInstall: isErr,
        });
      });
    }
  }

  S.toolsData = { skill: skillTools, lsp: lspTools, mcp: mcpTools };
  renderToolsList();
}


export function renderToolsList() {
  var container = document.getElementById("agent-tools-list");
  var countEl = document.getElementById("agent-tools-count");
  if (!container) return;


  var addBtn = document.getElementById("agent-mcp-add-btn");
  if (addBtn) addBtn.classList.toggle("show", S.toolsTab === "mcp");

  var tools = S.toolsData[S.toolsTab] || [];
  if (countEl) countEl.textContent = String(tools.length);
  container.innerHTML = "";

  if (tools.length === 0) {
    container.innerHTML = '<div class="tool-item"><span class="tool-dot gray"></span><span class="tool-name" style="color:var(--c-text-4);">' + _t("暂无工具") + '</span></div>';
    return;
  }

  tools.forEach(function(tool) {
    var item = document.createElement("div");
    item.className = "tool-item";
    if (tool.title) item.title = tool.title;

    if (tool.configed) item.setAttribute("data-mcp-name", tool.name);
    var dot = document.createElement("span");
    dot.className = "tool-dot " + (tool.statusColor || "gray");
    item.appendChild(dot);
    var name = document.createElement("span");
    name.className = "tool-name";
    name.textContent = tool.name;
    item.appendChild(name);
    if (tool.configed) {
      var hint = document.createElement("span");
      hint.className = "tool-edit-hint";
      hint.innerHTML = icon("pencil", 11);
      hint.title = _t("点击修改");
      item.appendChild(hint);
    }
    if (tool.fixable) {
      var fixBtn = document.createElement("button");
      fixBtn.className = "tool-fix-btn";

      fixBtn.setAttribute("data-lsp-name", tool.name);
      var fixLabel = tool.fixKind === "install_server" ? _t("安装") : _t("修复");
      fixBtn.textContent = fixLabel;


      if (isFixInFlight(tool.name)) {
        fixBtn.disabled = true;
        fixBtn.textContent = _t("修复中…");
      }
      var ft = fixTarget(tool.name);
      if (ft && ft.command) fixBtn.title = ft.command + (ft.requires ? "（需要 " + ft.requires + "）" : "");
      fixBtn.addEventListener("click", function(e) {
        e.stopPropagation();
        fixBtn.disabled = true;
        fixBtn.textContent = _t("修复中…");
        runLspFix(tool.name).then(function() {
          fixBtn.disabled = false;
          fixBtn.textContent = fixLabel;
        });
      });
      item.appendChild(fixBtn);
    } else if (tool.guide) {
      var guideBtn = document.createElement("button");
      guideBtn.className = "tool-fix-btn";
      guideBtn.textContent = _t("指引");
      if (tool.guide.hint) guideBtn.title = tool.guide.hint;
      guideBtn.addEventListener("click", function(e) {
        e.stopPropagation();
        if (tool.guide && tool.guide.url) window.openUrl(tool.guide.url);
      });
      item.appendChild(guideBtn);
    }
    if (tool.aiInstall) {
      var aiBtn = document.createElement("button");
      aiBtn.className = "tool-fix-btn";
      aiBtn.textContent = _t("AI 安装");
      aiBtn.title = _t("把安装任务发给当前会话的 AI 处理");
      aiBtn.addEventListener("click", function(e) {
        e.stopPropagation();
        runAiInstall(tool.name, tool.errorText);
      });
      item.appendChild(aiBtn);
    }
    var statusLabel = document.createElement("span");
    statusLabel.className = "tool-status " + (tool.statusColor || "gray");
    statusLabel.textContent = tool.status;
    item.appendChild(statusLabel);
    container.appendChild(item);
  });
}


export function activateToolsTab(tab) {
  S.toolsTab = tab;
  var toolsTabs = document.getElementById("agent-tools-tabs");
  if (toolsTabs) {
    toolsTabs.querySelectorAll(".tools-tab").forEach(function(t) {
      t.classList.toggle("active", t.getAttribute("data-tab") === tab);
    });
  }
  renderToolsList();
}
