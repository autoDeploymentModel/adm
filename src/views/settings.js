// @ts-nocheck
import { t as _t, setLanguage, getLanguage } from "../i18n.js";
import { icon } from "../icons.js";
import { friendlyError } from "./agent/error.js";
import { invoke } from "./agent/api.js";
import { escapeHtml as escHtml, formatTokens, MIN_CONTEXT_WINDOW } from "./agent/utils.js";
import { loadSettings, patchSettings, loadDesktopSettings, patchDesktopSettings } from "../settings.js";
const template = `
<style>



  #settings-app { display: flex; flex-direction: column; height: 100%; }

  #settings-header {
    display: flex;
    align-items: center;
    padding: 10px 16px;
    background: var(--c-panel-2);
    border-bottom: 1px solid var(--c-border-soft);
    flex-shrink: 0;
    gap: 12px;
  }

  .back-btn {
    background: var(--c-overlay);
    border: none;
    color: var(--c-text);
    padding: 6px 14px;
    border-radius: 6px;
    cursor: pointer;
    font-size: 13px;
    transition: background 0.2s;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .back-btn:hover { background: var(--c-overlay-strong); }

  #settings-header .title { font-size: 16px; font-weight: 600; color: var(--c-text-hi); }

  #settings-layout { display: flex; flex: 1; overflow: hidden; }

  #settings-nav {
    width: 180px;
    background: var(--c-panel);
    border-right: 1px solid var(--c-border-soft);
    padding: 12px 0;
    flex-shrink: 0;
    overflow-y: auto;
  }

  .nav-item {
    padding: 10px 20px;
    cursor: pointer;
    font-size: 14px;
    color: var(--c-text-2);
    transition: all 0.2s;
    border-left: 3px solid transparent;
  }
  .nav-item:hover { background: rgba(var(--c-accent-rgb), 0.08); color: var(--c-text); }
  .nav-item.active {
    background: rgba(var(--c-accent-rgb), 0.12);
    color: var(--c-accent);
    border-left-color: var(--c-accent);
    font-weight: 500;
  }

  #settings-content { flex: 1; overflow-y: auto; padding: 20px 24px; }

  .panel { display: none; }
  .panel.active { display: block; }

  .panel-title {
    font-size: 16px;
    font-weight: 600;
    color: var(--c-text-hi);
    margin-bottom: 20px;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .panel-title::before {
    content: "";
    display: inline-block;
    width: 4px;
    height: 16px;
    background: var(--c-accent);
    border-radius: 2px;
  }

  .param-group { margin-bottom: 24px; }

  .param-group-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--c-accent);
    text-transform: uppercase;
    letter-spacing: 0.5px;
    margin-bottom: 12px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--c-border);
  }

  .param-row { display: flex; align-items: center; margin-bottom: 10px; gap: 12px; }

  .param-label { width: 160px; font-size: 13px; color: var(--c-text-2); flex-shrink: 0; }
  .param-label .param-key { font-size: 11px; color: var(--c-text-4); margin-top: 2px; }

  .param-input { flex: 1; max-width: 300px; }
  .param-input input, .param-input select {
    width: 100%;
    padding: 7px 12px;
    background: var(--c-panel-2);
    border: 1px solid var(--c-border);
    border-radius: 6px;
    color: var(--c-text);
    font-size: 13px;
    outline: none;
    transition: border-color 0.2s;
  }
  .param-input input:focus, .param-input select:focus { border-color: var(--c-accent); }
  .param-input select { cursor: pointer; }
  .param-input select option { background: var(--c-panel-2); color: var(--c-text); }
  .param-input .checkbox-wrap { display: flex; align-items: center; gap: 8px; }
  .param-input input[type="checkbox"] { width: 16px; height: 16px; cursor: pointer; accent-color: var(--c-accent); }

  .param-desc { font-size: 11px; color: var(--c-text-4); margin-top: 2px; }


  .theme-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px; max-width: 660px; }
  .theme-card {
    border: 2px solid var(--c-border);
    border-radius: 10px;
    padding: 10px;
    cursor: pointer;
    background: var(--c-panel);
    transition: border-color 0.2s, transform 0.1s;
  }
  .theme-card:hover { border-color: var(--c-accent); transform: translateY(-2px); }
  .theme-card.active { border-color: var(--c-accent); box-shadow: 0 0 0 1px var(--c-accent); }
  .theme-card .theme-preview { display: flex; height: 46px; border-radius: 6px; overflow: hidden; border: 1px solid var(--c-border-soft); }
  .theme-card .theme-preview span { flex: 1; }
  .theme-card .theme-name { font-size: 13px; color: var(--c-text); margin-top: 8px; display: flex; align-items: center; gap: 6px; }
  .theme-card .theme-check { color: var(--c-accent); font-weight: 700; visibility: hidden; display: inline-flex; align-items: center; }
  .theme-card.active .theme-check { visibility: visible; }

  .btn-reset {
    background: var(--c-overlay);
    color: var(--c-text);
    border: none;
    padding: 10px 28px;
    border-radius: 8px;
    font-size: 14px;
    cursor: pointer;
    transition: background 0.2s;
    margin-top: 16px;
    margin-left: 12px;
  }
  .btn-reset:hover { background: var(--c-overlay-strong); }

  .btn-delete-llamacpp {
    background: #d32f2f;
    color: #fff;
    border: none;
    padding: 3px 12px;
    border-radius: 4px;
    font-size: 12px;
    cursor: pointer;
    transition: background 0.2s;
    vertical-align: middle;
  }
  .btn-delete-llamacpp:hover { background: #b71c1c; }

  .version-table { width: 100%; max-width: 500px; }
  .version-table tr { border-bottom: 1px solid var(--c-border-soft); }
  .version-table td { padding: 12px 0; font-size: 14px; }
  .version-table td:first-child { color: var(--c-text-2); width: 140px; }
  .version-table td:last-child { color: var(--c-text); font-weight: 500; }

  .about-content { max-width: 500px; }
  .about-content h3 { font-size: 20px; color: var(--c-text-hi); margin-bottom: 8px; }
  .about-content .about-subtitle { font-size: 13px; color: var(--c-accent); margin-bottom: 20px; }
  .about-content p { font-size: 14px; color: var(--c-text-2); line-height: 1.8; margin-bottom: 12px; }
  .about-content a { color: var(--c-accent); text-decoration: none; }
  .about-content a:hover { text-decoration: underline; }

  .save-toast {
    position: fixed;
    top: 20px;
    right: 20px;
    background: #2e7d32;
    color: #fff;
    padding: 12px 20px;
    border-radius: 8px;
    font-size: 13px;
    z-index: 1000;
    animation: slideIn 0.3s ease;
  }

  .error-toast {
    position: fixed;
    top: 20px;
    right: 20px;
    background: #c62828;
    color: #fff;
    padding: 12px 20px;
    border-radius: 8px;
    font-size: 13px;
    z-index: 1000;
    animation: slideIn 0.3s ease;
  }

  @keyframes slideIn {
    from { transform: translateX(100%); opacity: 0; }
    to { transform: translateX(0); opacity: 1; }
  }

  .confirm-overlay {
    display: none;
    position: fixed;
    top: 0; left: 0; right: 0; bottom: 0;
    background: rgba(0, 0, 0, 0.6);
    z-index: 9999;
    justify-content: center;
    align-items: center;
  }
  .confirm-overlay.show { display: flex; }
  .confirm-dialog {
    background: var(--c-panel);
    border: 1px solid var(--c-border);
    border-radius: 12px;
    padding: 28px 32px;
    max-width: 400px;
    width: 90%;
    box-shadow: 0 8px 32px rgba(0,0,0,0.5);
    text-align: center;
  }
  .confirm-dialog .confirm-title { font-size: 18px; font-weight: 600; color: var(--c-text-hi); margin-bottom: 12px; }
  .confirm-dialog .confirm-message { font-size: 14px; color: var(--c-text-2); line-height: 1.6; margin-bottom: 24px; white-space: pre-line; }
  .confirm-dialog .confirm-buttons { display: flex; gap: 12px; justify-content: center; }
  .confirm-dialog .btn-confirm { background: #d32f2f; color: #fff; border: none; padding: 8px 28px; border-radius: 8px; font-size: 14px; cursor: pointer; transition: background 0.2s; }
  .confirm-dialog .btn-confirm:hover { background: #b71c1c; }
  .confirm-dialog .btn-cancel { background: var(--c-overlay); color: var(--c-text); border: none; padding: 8px 28px; border-radius: 8px; font-size: 14px; cursor: pointer; transition: background 0.2s; }
  .confirm-dialog .btn-cancel:hover { background: var(--c-overlay-strong); }
</style>
<div id="settings-app">
  <div id="settings-header">
    <button class="back-btn" id="back-btn">${icon("arrow-left", 14)} ${_t("返回")}</button>
    <span class="title">${_t("设置")}</span>
  </div>
  <div id="settings-layout">
    <nav id="settings-nav">
      <div class="nav-item active" data-panel="launch-params" id="nav-launch-params">${_t("模型启动参数")}</div>
      <div class="nav-item" data-panel="appearance" id="nav-appearance">${_t("外观主题")}</div>
      <div class="nav-item" data-panel="wxbot" id="nav-wxbot">${_t("微信 Bot")}</div>
      <div class="nav-item" data-panel="proxy" id="nav-proxy">${_t("网络代理")}</div>
      <div class="nav-item" data-panel="version" id="nav-version">${_t("系统版本号")}</div>
      <div class="nav-item" data-panel="about" id="nav-about">${_t("关于")}</div>
    </nav>
    <div id="settings-content">
      <div id="panel-launch-params" class="panel active">
        <div class="panel-title">${_t("模型启动参数")}</div>

        <div class="param-group">
          <div class="param-group-title">${_t("基础参数")}</div>
          <div class="param-row">
            <div class="param-label">${_t("上下文大小")}<div class="param-key">-c, --ctx-size</div></div>
            <div class="param-input"><select id="ctx_size"><option value="128000" selected>${_t("128K（默认）")}</option><option value="256000">256K</option><option value="512000">512K</option><option value="1000000">1M</option></select><div class="param-desc">${_t("仅修改此参数；其它参数已固定为 llama-server 默认值，最低 128K，修改后需重启模型生效")}</div></div>
          </div>
          <div class="param-row">
            <div class="param-label">${_t("思考模式")}<div class="param-key">-rea, --reasoning</div></div>
            <div class="param-input">
              <select id="reasoning">
                <option value="auto">auto — ${_t("按模型模板自动检测（默认）")}</option>
                <option value="on">on — ${_t("强制开启思考")}</option>
                <option value="off">off — ${_t("关闭思考")}</option>
              </select>
              <div class="param-desc">${_t("控制模型是否输出思考/推理内容；关闭后可加快响应速度")}</div>
            </div>
          </div>
          <div class="param-row">
            <div class="param-label">${_t("采样温度")}<div class="param-key">--temp, --temperature</div></div>
            <div class="param-input"><input type="number" id="temperature" step="0.05" min="0" max="2" placeholder="${_t("留空为默认 (0.80)")}"><div class="param-desc">${_t("取值范围 0 ~ 2，越低输出越稳定、越高越随机；留空不传参，使用 llama-server 默认值")}</div></div>
          </div>
        </div>

        <div class="param-group">
          <div class="param-group-title">${_t("服务参数")}</div>
          <div class="param-row">
            <div class="param-label">${_t("监听端口")}<div class="param-key">--port</div></div>
            <div class="param-input"><input type="number" id="port" value="5678" min="1" max="65535"></div>
          </div>
          <div class="param-row">
            <div class="param-label">${_t("监听地址")}<div class="param-key">--host</div></div>
            <div class="param-input">
              <select id="host">
                <option value="127.0.0.1">${_t("127.0.0.1 (本地)")}</option>
                <option value="0.0.0.0">${_t("0.0.0.0 (所有接口)")}</option>
              </select>
            </div>
          </div>
        </div>

        <div class="param-group">
          <div class="param-group-title">${_t("多卡模式")}</div>
          <div class="param-row">
            <div class="param-label">${_t("启用多卡")}<div class="param-key">--split-mode</div></div>
            <div class="param-input">
              <div class="checkbox-wrap"><input type="checkbox" id="multi_gpu"><span>${_t("将模型分载到多张 GPU")}</span></div>
              <div class="param-desc">${_t("开启后按下方设置把模型权重/KV 分载到多张显卡；单卡机器无需开启")}</div>
            </div>
          </div>
          <div class="param-row">
            <div class="param-label">${_t("分片方式")}<div class="param-key">-sm, --split-mode</div></div>
            <div class="param-input">
              <select id="split_mode">
                <option value="layer">layer — ${_t("按层流水线分载（默认）")}</option>
                <option value="row">row — ${_t("按行并行分载")}</option>
                <option value="tensor">tensor — ${_t("按张量并行分载（实验性）")}</option>
                <option value="none">none — ${_t("仅使用单卡")}</option>
              </select>
            </div>
          </div>
          <div class="param-row">
            <div class="param-label">${_t("各卡分配比例")}<div class="param-key">-ts, --tensor-split</div></div>
            <div class="param-input"><input type="text" id="tensor_split" placeholder="3,1"><div class="param-desc">${_t("各 GPU 分配比例，逗号分隔，留空按显存自动分配")}</div></div>
          </div>
          <div class="param-row">
            <div class="param-label">${_t("主卡索引")}<div class="param-key">-mg, --main-gpu</div></div>
            <div class="param-input"><input type="number" id="main_gpu" value="0" min="0"><div class="param-desc">${_t("主 GPU 编号，默认 0；仅分片方式为 none / row 时生效")}</div></div>
          </div>
          <div class="param-row">
            <div class="param-label">${_t("设备列表")}<div class="param-key">-dev, --device</div></div>
            <div class="param-input"><input type="text" id="device" placeholder="CUDA0,CUDA1"><div class="param-desc">${_t("参与分载的设备名，逗号分隔；名称以 llama-server --list-devices 的输出为准（CUDA 构建形如 CUDA0/CUDA1，Vulkan 构建形如 Vulkan0/Vulkan1），留空为全部可用设备")}</div></div>
          </div>
          <div class="param-row">
            <div class="param-label">${_t("排除集成显卡")}<div class="param-key">--device</div></div>
            <div class="param-input">
              <div class="checkbox-wrap"><input type="checkbox" id="exclude_integrated"><span>${_t("只把模型放到独立显卡")}</span></div>
              <div class="param-desc">${_t("机器同时有核显与独显时自动把 --device 限定为独显（上方设备列表留空时生效），避免核显被分到层拖慢推理；未开启多卡时同样生效。由于自动填入的是系统报告的设备名，可能与 llama-server --list-devices 的名称不一致，默认关闭，请核对后再开启")}</div>
            </div>
          </div>
        </div>

        <div class="param-row" style="margin-top:16px;">
          <div class="param-label"></div>
          <div class="param-input"><span style="font-size:12px;color:var(--c-text-3);">${_t("其余启动参数（GPU 层数自动、线程、KV 缓存、推理等）已固定为 llama-server 默认值，如需调整请直接修改 doc/reference/llamacpp.txt 列出的参数。")}</span></div>
        </div>

        <button class="btn-reset" id="reset-btn">${_t("恢复默认")}</button>
      </div>

      <div id="panel-appearance" class="panel">
        <div class="panel-title">${_t("外观主题")}</div>
        <div class="param-group">
          <div class="param-group-title">${_t("语言 / Language")}</div>
          <div class="param-row">
            <div class="param-label">${_t("界面语言")}<div class="param-key">language</div></div>
            <div class="param-input">
              <select id="ui-lang-select">
                <option value="zh">中文</option>
                <option value="en">English</option>
              </select>
              <div class="param-desc">${_t("切换后立即生效")}</div>
            </div>
          </div>
          <div class="param-group-title">${_t("主题配色")}</div>
          <div class="param-desc" style="margin-bottom:14px;">${_t("选择界面配色，风格参考主流 VS Code 主题，点击即可一键切换（立即生效）")}</div>
          <div id="theme-grid" class="theme-grid"></div>
        </div>
      </div>

      <div id="panel-wxbot" class="panel">
        <div class="panel-title">${_t("微信 Bot（iLink）")}</div>

        <div class="param-group">
          <div class="param-group-title">${_t("绑定状态")}</div>
          <div class="param-row">
            <div class="param-label">${_t("状态")}</div>
            <div class="param-input"><span id="wxbot-state" style="font-size:13px;color:var(--c-text-2);">${_t("加载中…")}</span></div>
          </div>
          <div class="param-row">
            <div class="param-label">Bot ID</div>
            <div class="param-input"><span id="wxbot-botid" style="font-size:13px;color:var(--c-text-2);">-</span></div>
          </div>
          <div class="param-row">
            <div class="param-label">${_t("主人微信")}</div>
            <div class="param-input">
              <span id="wxbot-owner" style="font-size:13px;color:var(--c-text-2);">-</span>
              <div class="param-desc">${_t("首个给 Bot 发消息的微信号自动成为主人，其余人消息忽略")}</div>
            </div>
          </div>
          <div class="param-row">
            <div class="param-label">${_t("消息统计")}</div>
            <div class="param-input"><span id="wxbot-stats" style="font-size:13px;color:var(--c-text-2);">${_t("收 ")}0 ${_t(" / 发 ")}0</span></div>
          </div>
          <div class="param-row">
            <div class="param-label"></div>
            <div class="param-input" style="display:flex;gap:10px;max-width:none;">
              <button id="wxbot-bind-btn" style="background:var(--c-accent);color:#fff;border:none;padding:8px 20px;border-radius:8px;font-size:13px;cursor:pointer;">${_t("绑定微信")}</button>
              <button id="wxbot-toggle-btn" style="display:none;background:var(--c-overlay);color:var(--c-text);border:none;padding:8px 20px;border-radius:8px;font-size:13px;cursor:pointer;">${_t("暂停")}</button>
              <button id="wxbot-unbind-btn" class="btn-delete-llamacpp" style="display:none;padding:8px 20px;border-radius:8px;font-size:13px;">${_t("解绑")}</button>
            </div>
          </div>
        </div>

        <div class="param-group">
          <div class="param-group-title">${_t("Bot 行为")}</div>
          <div class="param-row">
            <div class="param-label">${_t("工作目录")}</div>
            <div class="param-input"><span style="font-size:13px;color:var(--c-text-2);">${_t("跟随 Agent 页工作目录")}</span><div class="param-desc">${_t("微信 Bot 与 Agent 页使用同一工作目录，在 Agent 页修改")}</div></div>
          </div>
        </div>

        <div class="param-group">
          <div class="param-group-title">${_t("最近活动")}</div>
          <div id="wxbot-activity" style="font-size:12px;color:var(--c-text-3);line-height:1.8;max-height:200px;overflow-y:auto;background:var(--c-panel-2);border:1px solid var(--c-border);border-radius:6px;padding:10px 12px;">${_t("暂无活动")}</div>
        </div>
      </div>

      <div id="panel-proxy" class="panel">
        <div class="panel-title">${_t("网络代理")}</div>
        <div class="param-group">
          <div class="param-group-title">${_t("代理设置")}</div>
          <div class="param-row">
            <div class="param-label">${_t("启用代理")}<div class="param-key">agent_proxy.enabled</div></div>
            <div class="param-input">
              <div class="checkbox-wrap"><input type="checkbox" id="proxy_enabled"><span>${_t("为 admAgent 的 LLM 请求启用代理")}</span></div>
              <div class="param-desc">${_t("仅影响 admAgent 跟大模型交互的请求，桌面端下载等不走代理")}</div>
            </div>
          </div>
          <div class="param-row">
            <div class="param-label">${_t("代理地址")}<div class="param-key">agent_proxy.url</div></div>
            <div class="param-input">
              <input type="text" id="proxy_url" placeholder="http://127.0.0.1:7890" style="max-width:400px;">
              <div class="param-desc">${_t("支持 http / https / socks5 协议，如 http://127.0.0.1:7890")}</div>
            </div>
          </div>
        </div>
      </div>

      <div id="panel-version" class="panel">
        <div class="panel-title">${_t("系统版本号")}</div>
        <table class="version-table">
          <tr><td>${_t("ADM 版本")}</td><td id="v-adm">${_t("检测中...")} <span id="update-badge" style="display:none;color:#4caf50;font-size:12px;margin-left:6px;">${icon("check", 12)} ${_t("最新")}</span></td></tr>
          <tr>
            <td style="padding-top:20px;" colspan="2">
              <button class="btn-save" id="check-update-btn" style="margin-top:0;font-size:13px;padding:8px 20px;">${_t("检查新版本")}</button>
              <span id="update-status" style="font-size:12px;color:var(--c-text-3);margin-left:12px;"></span>
            </td>
          </tr>
          <tr><td>${_t("Tauri 版本").replace("Tauri", window.__adm_runtimeName || "Tauri")}</td><td id="v-tauri">${_t("检测中...")}</td></tr>
          <tr>
            <td>${_t("llama.cpp 版本")}</td>
            <td><span id="v-llamacpp" style="margin-right:8px;">${_t("检测中...")}</span><button class="btn-delete-llamacpp" id="reinstall-llamacpp-btn">${_t("重新安装")}</button></td>
          </tr>
          <tr><td>${_t("admAgent 版本")}</td><td id="v-admagent">${_t("检测中...")}</td></tr>
          <tr><td>${_t("操作系统")}</td><td id="v-os">${_t("检测中...")}</td></tr>
        </table>
      </div>

      <div id="panel-about" class="panel">
        <div class="panel-title">${_t("关于")}</div>
        <div class="about-content">
          <h3>ADM</h3>
          <div class="about-subtitle">Automatic Deployment Model</div>
          <p>${_t("ADM 是一个大模型部署图形化管理工具，让用户能够便捷地在本地部署和运行大语言模型。")}</p>
          <p>${_t("如需定制服务 联系方式：微信: litai686")}</p>
          <p>${_t("项目官网：")}<a href="https://adm.tuduoduo.top/" target="_blank">https://adm.tuduoduo.top/</a></p>
        </div>
      </div>
    </div>
  </div>
</div>

<div class="confirm-overlay" id="confirm-overlay">
  <div class="confirm-dialog">
    <div class="confirm-title" id="confirm-title">${_t("删除提示")}</div>
    <div class="confirm-message" id="confirm-message"></div>
    <div class="confirm-buttons">
      <button class="btn-cancel" id="confirm-cancel-btn">${_t("取消")}</button>
      <button class="btn-confirm" id="confirm-ok-btn">${_t("确定")}</button>
    </div>
  </div>
</div>

<div class="confirm-overlay" id="wxbot-qr-overlay">
  <div class="confirm-dialog">
    <div class="confirm-title">${_t("微信扫码绑定")}</div>
    <div id="wxbot-qr-box" style="display:flex;justify-content:center;align-items:center;min-height:220px;width:220px;background:#fff;border-radius:8px;margin:0 auto 16px;">
      <span style="color:#333;font-size:13px;">${_t("二维码加载中…")}</span>
    </div>
    <div class="confirm-message">${_t("使用微信「扫一扫」确认开启 Bot 功能")}</div>
    <div class="confirm-buttons">
      <button class="btn-cancel" id="wxbot-qr-cancel-btn">${_t("取消")}</button>
    </div>
  </div>
</div>

<div class="confirm-overlay" id="wxbot-code-overlay">
  <div class="confirm-dialog">
    <div class="confirm-title">${_t("输入配对码")}</div>
    <div class="confirm-message" id="wxbot-code-hint">${_t("请输入微信手机端显示的配对数字：")}</div>
    <input id="wxbot-code-input" type="text" inputmode="numeric" autocomplete="off" style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid var(--c-overlay-strong);background:rgba(255,255,255,0.06);color:#fff;font-size:16px;letter-spacing:2px;text-align:center;margin-bottom:16px;">
    <div class="confirm-buttons">
      <button class="btn-cancel" id="wxbot-code-cancel-btn">${_t("取消")}</button>
      <button class="btn-confirm" id="wxbot-code-ok-btn">${_t("确定")}</button>
    </div>
  </div>
</div>
`;

const DEFAULT_CTX_SIZE = MIN_CONTEXT_WINDOW;
const CTX_SIZE_OPTIONS = [MIN_CONTEXT_WINDOW, 256000, 512000, 1000000];


function switchPanel(panelId) {
  console.log("[settings] 切换面板:", panelId);
  document.querySelectorAll(".nav-item").forEach((el) => el.classList.remove("active"));
  document.querySelectorAll(".panel").forEach((el) => el.classList.remove("active"));
  document.querySelector('[data-panel="' + panelId + '"]').classList.add("active");
  document.getElementById("panel-" + panelId).classList.add("active");
}

function showToast(message, isError) {
  const existing = document.querySelector(".save-toast, .error-toast");
  if (existing) existing.remove();
  const toast = document.createElement("div");
  toast.className = isError ? "error-toast" : "save-toast";
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
}



function readListField(id, re, label) {
  const el = document.getElementById(id);
  if (!el) return null;
  const v = el.value.trim();
  if (!v) return null;
  if (!re.test(v)) {
    showToast(_t(label) + _t("格式不正确，已忽略"), true);
    el.value = "";
    return null;
  }
  return v;
}

const RE_NUM_LIST = /^\d+(?:\s*,\s*\d+)*$/;
const RE_DEVICE_LIST = /^[\w. -]+(?:\s*,\s*[\w. -]+)*$/;

function getParamsFromForm() {
  const ctxEl = document.getElementById("ctx_size");
  let ctxVal = ctxEl ? (parseInt(ctxEl.value) || DEFAULT_CTX_SIZE) : DEFAULT_CTX_SIZE;
  if (ctxVal < MIN_CONTEXT_WINDOW) {
    ctxVal = DEFAULT_CTX_SIZE;
    if (ctxEl) ctxEl.value = String(ctxVal);
    showToast(_t("上下文大小最低 128K，已改为 128K"), true);
  }
  if (ctxEl) {
    const legacy = ctxEl.querySelector('option[data-legacy="1"]');
    if (legacy && Number(legacy.value) !== ctxVal) legacy.remove();
  }
  const portEl = document.getElementById("port");
  const hostEl = document.getElementById("host");
  const mgEl = document.getElementById("main_gpu");
  let mgVal = parseInt(mgEl.value);

  if (Number.isFinite(mgVal) && mgVal < 0) {
    showToast(_t("主卡索引不能为负数，已重置为 0"), true);
    mgEl.value = "0";
    mgVal = 0;
  }
  return {
    ctx_size: ctxVal,
    port: portEl ? (parseInt(portEl.value) || 5678) : 5678,
    host: hostEl ? hostEl.value : "127.0.0.1",
    multi_gpu: document.getElementById("multi_gpu").checked,
    split_mode: document.getElementById("split_mode").value,
    tensor_split: readListField("tensor_split", RE_NUM_LIST, "各卡分配比例"),
    main_gpu: Number.isFinite(mgVal) ? mgVal : null,
    device: readListField("device", RE_DEVICE_LIST, "设备列表"),
    exclude_integrated: document.getElementById("exclude_integrated").checked,
    reasoning: (document.getElementById("reasoning") || {}).value || "auto",
    temperature: readTemperatureField(),
  };
}


let lastSavedTemperature = null;


function readTemperatureField() {
  const el = document.getElementById("temperature");
  if (!el) return null;
  const raw = el.value.trim();


  if (!raw && el.validity && el.validity.badInput) {
    showToast(_t("采样温度需为 0 ~ 2 之间的数值，已忽略"), true);
    el.value = lastSavedTemperature === null ? "" : lastSavedTemperature;
    return lastSavedTemperature;
  }
  if (!raw) return null;
  const v = parseFloat(raw);
  if (!Number.isFinite(v) || v < 0 || v > 2) {
    showToast(_t("采样温度需为 0 ~ 2 之间的数值，已忽略"), true);
    el.value = "";
    return null;
  }
  return v;
}

function fillFormFromParams(params) {
  const p = params || {};
  const ctxEl = document.getElementById("ctx_size");
  if (ctxEl) {
    const rawCtx = Number(p.ctx_size ?? p.ctxSize ?? DEFAULT_CTX_SIZE);
    const ctxVal = Number.isFinite(rawCtx) && rawCtx > 0 ? rawCtx : DEFAULT_CTX_SIZE;
    const legacy = ctxEl.querySelector('option[data-legacy="1"]');
    if (legacy) legacy.remove();
    if (CTX_SIZE_OPTIONS.indexOf(ctxVal) < 0) {
      const opt = document.createElement("option");
      opt.value = String(ctxVal);
      opt.dataset.legacy = "1";
      opt.textContent = formatTokens(ctxVal) + (ctxVal < MIN_CONTEXT_WINDOW ? _t("（当前，低于 128K）") : _t("（当前）"));
      ctxEl.insertBefore(opt, ctxEl.firstChild);
    }
    ctxEl.value = String(ctxVal);
  }
  const portEl = document.getElementById("port");
  if (portEl) portEl.value = p.port ?? 5678;
  const hostEl = document.getElementById("host");
  if (hostEl) hostEl.value = p.host ?? "127.0.0.1";
  document.getElementById("multi_gpu").checked = !!p.multi_gpu;
  document.getElementById("split_mode").value = p.split_mode || "layer";
  document.getElementById("tensor_split").value = p.tensor_split || "";
  const mgEl = document.getElementById("main_gpu");
  if (mgEl) mgEl.value = p.main_gpu ?? 0;
  document.getElementById("device").value = p.device || "";


  document.getElementById("exclude_integrated").checked = p.exclude_integrated === true;
  const reaEl = document.getElementById("reasoning");
  if (reaEl) reaEl.value = p.reasoning || "auto";
  const tempEl = document.getElementById("temperature");
  if (tempEl) tempEl.value = (p.temperature === null || p.temperature === undefined) ? "" : p.temperature;
  lastSavedTemperature = typeof p.temperature === "number" ? p.temperature : null;
}

async function saveParams() {
  const params = getParamsFromForm();
  console.log("[settings] 保存参数:", JSON.stringify(params));
  try {
    await patchDesktopSettings({ launch_params: params });
    lastSavedTemperature = params.temperature;
    console.log("[settings] 保存成功");
    showToast(_t("设置已保存，重启模型后生效"));
  } catch (e) {
    console.error("[settings] 保存失败:", e);
    showToast(friendlyError(e, { prefix: "保存失败: " }), true);
  }
}

function resetParams() {
  fillFormFromParams({ ctx_size: DEFAULT_CTX_SIZE });
  autoSave();
}

function autoSave() { saveParams(); }

function setupAutoSave() {
  ["ctx_size", "reasoning", "temperature", "port", "host", "multi_gpu", "split_mode", "tensor_split", "main_gpu", "device", "exclude_integrated"].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener("change", autoSave);
  });
}

async function saveProxy() {
  const proxy = {
    enabled: document.getElementById("proxy_enabled").checked,
    url: document.getElementById("proxy_url").value.trim(),
  };
  if (proxy.enabled) {
    if (!proxy.url) {
      showToast(_t("启用代理时请填写代理地址"), true);
      return;
    }
    if (!/^(https?|socks5):\/\//i.test(proxy.url)) {
      showToast(_t("代理地址需以 http://、https:// 或 socks5:// 开头"), true);
      return;
    }
  }
  try {
    const result = await patchSettings({ agent: { proxy: proxy } });
    if (result && result.reload_errors && result.reload_errors.length > 0) {
      showToast(friendlyError(result.reload_errors.join("; "), { prefix: "代理设置已保存但部分工作区需重启: " }), true);
    } else {
      showToast(_t("代理设置已保存"));
    }
  } catch (e) {
    console.error("[settings] 保存代理设置失败:", e);
    showToast(friendlyError(e, { prefix: "保存失败: " }), true);
  }
}

function setupProxyPanel() {
  var ids = ["proxy_enabled", "proxy_url"];
  for (var i = 0; i < ids.length; i++) {
    var el = document.getElementById(ids[i]);
    if (el) el.addEventListener("change", saveProxy);
  }
}

async function loadVersionInfo() {
  try {
    const admVersion = await invoke("get_app_version");
    document.getElementById("v-adm").innerHTML = admVersion + ' <span id="update-badge" style="display:none;color:#4caf50;font-size:12px;margin-left:6px;">' + icon("check", 12) + ' ' + _t("最新") + '</span>';

    const pending = window.ADM && window.ADM.getAppUpdate ? window.ADM.getAppUpdate() : null;
    if (pending && pending.status === "ready") {
      const statusEl = document.getElementById("update-status");
      if (statusEl) {
        statusEl.textContent = _t("发现新版本 v") + pending.version + _t("（已下载，可升级）");
        statusEl.style.color = "#ff9800";
      }
    }
  } catch (e) {
    document.getElementById("v-adm").textContent = _t("未知");
  }
  try {
    const tauriVersion = await invoke("get_tauri_version");
    document.getElementById("v-tauri").textContent = tauriVersion || _t("未知");
  } catch (e) {
    document.getElementById("v-tauri").textContent = _t("未知");
  }
  try {
    const version = await invoke("get_llamacpp_version");
    document.getElementById("v-llamacpp").textContent = version || _t("未知");
  } catch (e) {
    document.getElementById("v-llamacpp").textContent = _t("未安装或无法检测");

    showToast(String(e), true);
  }
  try {
    const agentVersion = await invoke("get_adm_agent_version");
    document.getElementById("v-admagent").textContent = agentVersion || _t("未知");
  } catch (e) {
    document.getElementById("v-admagent").textContent = _t("未知");
  }
  const platform = navigator.platform || navigator.userAgent;
  let osName = _t("未知");
  if (platform.includes("Win")) osName = "Windows";
  else if (platform.includes("Mac")) osName = "macOS";
  else if (platform.includes("Linux")) osName = "Linux";
  document.getElementById("v-os").textContent = osName;
}

let _confirmResolve = null;

function showConfirmDialog(message, title) {
  const overlay = document.getElementById("confirm-overlay");
  document.getElementById("confirm-title").textContent = title || _t("删除提示");
  document.getElementById("confirm-message").textContent = message;
  overlay.classList.add("show");
  return new Promise((resolve) => { _confirmResolve = resolve; });
}

function closeConfirmDialog(result) {
  document.getElementById("confirm-overlay").classList.remove("show");
  if (_confirmResolve) { _confirmResolve(result); _confirmResolve = null; }
}

async function reinstallLlamacpp() {
  if (typeof window.ADM?.reinstallLlamacpp !== "function") {
    showToast(_t("重新安装功能不可用，请重启软件后重试"), true);
    return;
  }
  const confirmed = await showConfirmDialog(
    _t("确定要重新安装 llama.cpp 吗？\n将先删除现有 llamacpp 文件夹，再重新下载安装包（约数百 MB），期间请勿关闭软件。"),
    _t("重新安装提示")
  );
  if (!confirmed) return;

  const setVersionText = (txt) => {
    const el = document.getElementById("v-llamacpp");
    if (el) el.textContent = txt;
  };
  const ok = await window.ADM.reinstallLlamacpp();


  setVersionText(_t("检测中..."));
  try {
    const version = await invoke("get_llamacpp_version");
    setVersionText(version || _t("未知"));
    if (ok) showToast(_t("llama.cpp 已重新安装"));
  } catch (e) {
    setVersionText(_t("未安装或无法检测"));

    if (ok) showToast(String(e), true);
  }
}

async function checkUpdateNow() {
  const statusEl = document.getElementById("update-status");
  const badgeEl = document.getElementById("update-badge");
  statusEl.textContent = _t("检查中...");
  badgeEl.style.display = "none";
  try {
    const result = await invoke("check_update");
    if (result.has_update) {
      statusEl.textContent = _t("发现新版本 v") + result.remote_version;
      statusEl.style.color = "#ff9800";
      if (result.download_url && window.ADM && window.ADM.startAppUpdate) {

        window.ADM.startAppUpdate(result, { manual: true });
      } else {

        window.ADM.showUpdateDialog(`
          <div class="update-icon">${icon("download", 36)}</div>
          <div class="update-title" style="font-size:20px;font-weight:600;color:#fff;text-align:center;margin-bottom:8px;">${_t("发现新版本")}</div>
          <div class="update-desc" style="font-size:14px;color:var(--c-text-2);text-align:center;margin-bottom:20px;line-height:1.6;">${_t("有新版本可用，是否前往下载？")}</div>
          <div class="update-info-row" style="display:flex;justify-content:center;gap:24px;margin-bottom:20px;font-size:13px;">
            <div class="info-item" style="text-align:center;"><div class="info-label" style="color:var(--c-text-3);font-size:11px;">${_t("当前版本")}</div><div class="info-value" style="color:var(--c-text);font-weight:500;margin-top:2px;">v${escHtml(result.current_version)}</div></div>
            <div class="info-item" style="text-align:center;"><div class="info-label" style="color:var(--c-text-3);font-size:11px;">${_t("最新版本")}</div><div class="info-value" style="color:var(--c-text);font-weight:500;margin-top:2px;">v${escHtml(result.remote_version)}</div></div>
          </div>
          <div class="update-buttons" style="display:flex;gap:12px;justify-content:center;">
            <button class="update-btn-secondary" style="background:var(--c-overlay);color:var(--c-text);border:none;padding:10px 28px;border-radius:8px;font-size:14px;cursor:pointer;" onclick="window.ADM.hideUpdateDialog()">${_t("稍后再说")}</button>
          </div>`);
      }
    } else {
      statusEl.textContent = _t("已是最新版本");
      statusEl.style.color = "#4caf50";
      badgeEl.style.display = "inline";
    }
  } catch (e) {
    statusEl.textContent = _t("检查失败: ") + e;
    statusEl.style.color = "#f44336";
  }
  setTimeout(() => { statusEl.textContent = ""; statusEl.style.color = "var(--c-text-3)"; }, 5000);
}

function goBack() { location.hash = "#/list"; }



function renderThemeGrid() {
  const grid = document.getElementById("theme-grid");
  if (!grid) return;
  const themes = window.__ADM_THEMES || [];
  const current = (typeof window.getTheme === "function" ? window.getTheme() : "default");
  grid.innerHTML = themes.map(function (t) {
    const active = t.id === current ? " active" : "";
    const sw = (t.colors || []).map(function (c) {
      return '<span style="background:' + escHtml(c) + ';"></span>';
    }).join("");
    return '<div class="theme-card' + active + '" data-theme-id="' + escHtml(t.id) + '">' +
             '<div class="theme-preview">' + sw + '</div>' +
             '<div class="theme-name"><span class="theme-check">' + icon("check", 14) + '</span>' + escHtml(_t(t.name)) + '</div>' +
           '</div>';
  }).join("");
  grid.querySelectorAll(".theme-card").forEach(function (card) {
    card.addEventListener("click", function () {
      const id = card.dataset.themeId;
      const prev = (typeof window.getTheme === "function" ? window.getTheme() : "vscode");

      if (typeof window.applyTheme === "function") window.applyTheme(id);
      grid.querySelectorAll(".theme-card").forEach(function (c) { c.classList.remove("active"); });
      card.classList.add("active");
      patchDesktopSettings({ theme: id }).then(function () {
        showToast(_t("已切换主题"));
      }).catch(function (e) {
        console.error("[settings] 保存主题设置失败:", e);
        if (typeof window.applyTheme === "function") window.applyTheme(prev);
        grid.querySelectorAll(".theme-card").forEach(function (c) {
          c.classList.toggle("active", c.dataset.themeId === prev);
        });
        showToast(friendlyError(e, { prefix: "保存失败: " }), true);
      });
    });
  });
}



let wxbotUnlistens = [];
let wxbotActivities = [];

function renderWxbotStatus(s) {
  const stateEl = document.getElementById("wxbot-state");
  if (!stateEl) return;
  const map = {
    stopped: s.bound ? _t("已暂停") : _t("未绑定"),
    waiting_scan: _t("等待扫码…"),
    running: _t("运行中"),
    error: _t("错误"),
  };
  stateEl.textContent = (map[s.state] || s.state) + (s.error ? "：" + s.error : "");
  stateEl.style.color = s.state === "running" ? "#4caf50" : (s.state === "error" ? "#f44336" : "var(--c-text-2)");
  document.getElementById("wxbot-botid").textContent = s.bot_id || "-";
  document.getElementById("wxbot-owner").textContent = s.owner || "-";
  document.getElementById("wxbot-stats").textContent = _t("收 ") + (s.msg_in || 0) + _t(" / 发 ") + (s.msg_out || 0);
  const bindBtn = document.getElementById("wxbot-bind-btn");
  const toggleBtn = document.getElementById("wxbot-toggle-btn");
  const unbindBtn = document.getElementById("wxbot-unbind-btn");
  bindBtn.textContent = s.bound ? _t("重新扫码") : _t("绑定微信");
  toggleBtn.style.display = s.bound ? "" : "none";
  toggleBtn.textContent = s.state === "running" ? _t("暂停") : _t("启动");
  toggleBtn.dataset.running = s.state === "running" ? "1" : "0";
  unbindBtn.style.display = s.bound ? "" : "none";
}

async function refreshWxbotStatus() {
  try {
    const s = await invoke("get_ilink_status");
    renderWxbotStatus(s);
  } catch (e) {
    console.error("[settings] 获取微信 Bot 状态失败:", e);
  }
}

function showWxbotQr(payload) {
  const overlay = document.getElementById("wxbot-qr-overlay");
  const box = document.getElementById("wxbot-qr-box");
  overlay.classList.add("show");
  const img = payload && payload.qrcode_img ? String(payload.qrcode_img) : "";
  const url = payload && payload.qrcode_url ? String(payload.qrcode_url) : "";
  if (img) {

    const src = img.startsWith("data:") ? img : (img.startsWith("http") ? img : "data:image/png;base64," + img);
    box.innerHTML = '<img alt="二维码" style="width:200px;height:200px;" src="' + escHtml(src) + '">';
  } else if (url) {
    box.innerHTML = '<span style="color:#333;font-size:12px;word-break:break-all;padding:8px;">' + escHtml(url) + "</span>";
  } else {
    box.innerHTML = '<span style="color:#333;font-size:13px;">' + _t("二维码加载中…") + '</span>';
  }
}

function hideWxbotQr() {
  const overlay = document.getElementById("wxbot-qr-overlay");
  if (overlay) overlay.classList.remove("show");
}

function showWxbotCode(retry) {
  hideWxbotQr();
  const overlay = document.getElementById("wxbot-code-overlay");
  if (!overlay) return;
  const hint = document.getElementById("wxbot-code-hint");
  if (hint) hint.textContent = retry ? _t("配对码错误，请重新输入微信手机端显示的数字：") : _t("请输入微信手机端显示的配对数字：");
  const input = document.getElementById("wxbot-code-input");
  if (input) input.value = "";
  overlay.classList.add("show");
  if (input) setTimeout(function () { input.focus(); }, 50);
}

function hideWxbotCode() {
  const overlay = document.getElementById("wxbot-code-overlay");
  if (overlay) overlay.classList.remove("show");
}

async function submitWxbotCode() {
  const input = document.getElementById("wxbot-code-input");
  const code = input ? String(input.value || "").trim() : "";
  if (!code) {
    showToast(_t("请先输入配对码"), true);
    return;
  }
  try {
    await invoke("submit_ilink_verify_code", { code: code });
    hideWxbotCode();
  } catch (e) {
    showToast(friendlyError(e, { prefix: "提交配对码失败: " }), true);
  }
}

function pushWxbotActivity(p) {
  wxbotActivities.unshift(p);
  if (wxbotActivities.length > 50) wxbotActivities.pop();
  const el = document.getElementById("wxbot-activity");
  if (!el) return;
  el.innerHTML = wxbotActivities.map(function (a) {
    const t = new Date(a.ts || Date.now());
    const hh = ("0" + t.getHours()).slice(-2) + ":" + ("0" + t.getMinutes()).slice(-2) + ":" + ("0" + t.getSeconds()).slice(-2);
    const dir = a.direction === "in" ? icon("arrow-left", 12) + " " + _t("收") : (a.direction === "out" ? icon("arrow-right", 12) + " " + _t("发") : icon("alert-triangle", 12, "warn"));
    return "<div>[" + hh + "] " + dir + " " + escHtml(a.summary || "") + "</div>";
  }).join("");
}

async function setupWxbotPanel() {
  document.getElementById("wxbot-bind-btn").addEventListener("click", async function () {
    try {
      showWxbotQr(null);
      await invoke("start_ilink_login");
    } catch (e) {
      hideWxbotQr();
      showToast(friendlyError(e, { prefix: "启动绑定失败: " }), true);
    }
  });
  document.getElementById("wxbot-qr-cancel-btn").addEventListener("click", async function () {
    hideWxbotQr();
    try { await invoke("cancel_ilink_login"); } catch (_) {}
  });
  document.getElementById("wxbot-code-ok-btn").addEventListener("click", submitWxbotCode);
  document.getElementById("wxbot-code-input").addEventListener("keydown", function (e) {
    if (e.key === "Enter") submitWxbotCode();
  });
  document.getElementById("wxbot-code-cancel-btn").addEventListener("click", async function () {
    hideWxbotCode();
    try { await invoke("cancel_ilink_login"); } catch (_) {}
  });
  document.getElementById("wxbot-toggle-btn").addEventListener("click", async function () {
    const running = this.dataset.running === "1";
    try {
      if (running) {
        await invoke("stop_ilink_bridge");
        showToast(_t("微信 Bot 已暂停"));
      } else {
        await invoke("start_ilink_bridge");
        showToast(_t("微信 Bot 已启动"));
      }
    } catch (e) {
      showToast(friendlyError(e, { prefix: "操作失败: " }), true);
    }
    refreshWxbotStatus();
  });
  document.getElementById("wxbot-unbind-btn").addEventListener("click", async function () {
    const ok = await showConfirmDialog(_t("确定要解绑微信 Bot 吗？\n解绑将删除登录凭据与会话映射，需重新扫码才能使用。"));
    if (!ok) return;
    try {
      await invoke("unbind_ilink");
      showToast(_t("已解绑微信 Bot"));
    } catch (e) {
      showToast(friendlyError(e, { prefix: "解绑失败: " }), true);
    }
    refreshWxbotStatus();
  });


  try {
    const un1 = await window.__adm_listen("ilink-status", function (ev) {
      const p = ev.payload || {};
      if (p.state === "waiting_scan") {
        showWxbotQr(p);
      } else if (p.state === "waiting_verify_code") {
        showWxbotCode(!!p.retry);
      } else {
        hideWxbotQr();
        hideWxbotCode();
        if (p.state === "running") showToast(_t("微信 Bot 已连接"));
        if (p.state === "error" && p.error) showToast(friendlyError(p.error, { prefix: "微信 Bot: " }), true);
      }
      refreshWxbotStatus();
    });
    wxbotUnlistens.push(un1);
    const un2 = await window.__adm_listen("ilink-activity", function (ev) {
      pushWxbotActivity(ev.payload || {});
    });
    wxbotUnlistens.push(un2);
  } catch (e) {
    console.error("[settings] 订阅微信 Bot 事件失败:", e);
  }
  refreshWxbotStatus();
}

export default {
  template,
  mount(root) {
    console.log("[settings] mount()");
    root.innerHTML = template;


    ["settings-app", "confirm-overlay", "wxbot-qr-overlay", "wxbot-code-overlay"].forEach(function(id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener("contextmenu", function(e) { e.preventDefault(); });
    });

    document.getElementById("back-btn").addEventListener("click", goBack);
    document.querySelectorAll(".nav-item").forEach(function(el) {
      el.addEventListener("click", function() { switchPanel(el.dataset.panel); });
    });
    document.getElementById("reset-btn").addEventListener("click", resetParams);
    document.getElementById("check-update-btn").addEventListener("click", checkUpdateNow);
    document.getElementById("reinstall-llamacpp-btn").addEventListener("click", reinstallLlamacpp);
    document.getElementById("confirm-cancel-btn").addEventListener("click", function() { closeConfirmDialog(false); });
    document.getElementById("confirm-ok-btn").addEventListener("click", function() { closeConfirmDialog(true); });


    const langSelect = document.getElementById("ui-lang-select");
    if (langSelect) {
      langSelect.value = getLanguage();
      langSelect.addEventListener("change", async function () {
        const lang = this.value;
        const prev = getLanguage();
        try {
          await patchDesktopSettings({ language: lang });
        } catch (e) {
          console.error("[settings] 保存语言设置失败:", e);
          showToast(friendlyError(e, { prefix: "保存失败: " }), true);
          langSelect.value = prev;
          return;
        }
        setLanguage(lang);
        location.reload();
      });
    }

    setupAutoSave();
    setupProxyPanel();
    setupWxbotPanel();
    renderThemeGrid();

    (async function() {
      try {
        const [desktopRes, serverRes] = await Promise.allSettled([
          loadDesktopSettings({ force: true }),
          loadSettings({ force: true }),
        ]);
        if (desktopRes.status === "fulfilled" && desktopRes.value) {
          const desktop = desktopRes.value;
          console.log("[settings] 加载桌面配置成功, keys:", Object.keys(desktop));
          const params = desktop.launch_params || desktop.launchParams;
          if (params) fillFormFromParams(params);
          const langEl = document.getElementById("ui-lang-select");
          if (langEl && desktop.language) langEl.value = desktop.language === "en" ? "en" : "zh";
        } else if (desktopRes.status === "rejected") {
          console.error("[settings] 加载桌面配置失败:", desktopRes.reason);
        }
        if (serverRes.status === "fulfilled" && serverRes.value) {
          const settings = serverRes.value;
          const proxy = (settings.agent && settings.agent.proxy) || settings.agent_proxy || {};
          document.getElementById("proxy_enabled").checked = !!proxy.enabled;
          document.getElementById("proxy_url").value = proxy.url || "";
        } else if (serverRes.status === "rejected") {
          console.error("[settings] 加载服务端配置失败:", serverRes.reason);
        }
      } catch (e) {
        console.error("加载设置失败:", e);
      }
      loadVersionInfo();
    })();
  },
  unmount() {
    console.log("[settings] unmount()");

    wxbotUnlistens.forEach(function (un) {
      try { un(); } catch (_) {}
    });
    wxbotUnlistens = [];
    wxbotActivities = [];
  }
};
