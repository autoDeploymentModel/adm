
import { t as _t } from "../../i18n.js";
export const template = `
<style>


  .agent-root {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
    background: var(--c-bg-deep);
    color: var(--c-text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 14px;
  }

  .agent-body {
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }


  .agent-sidebar {
    width: 240px;
    flex-shrink: 0;
    background: var(--c-panel);
    border-right: 1px solid var(--c-border);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }


  .session-block {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .sidebar-header {
    padding: 10px 12px;
    border-bottom: 1px solid var(--c-border);
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .new-chat-btn {
    width: 100%;
    background: var(--c-accent);
    color: #fff;
    border: none;
    padding: 6px 10px;
    border-radius: 5px;
    font-size: 12px;
    cursor: pointer;
    transition: background 0.15s;
    text-align: center;
  }
  .new-chat-btn:hover { background: var(--c-accent-2); }


  .conv-list-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 12px;
    border-bottom: 1px solid var(--c-raise-2);
    flex-shrink: 0;
  }
  .conv-list-title {
    font-size: 11px;
    font-weight: 600;
    color: var(--c-text-3);
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }
  .conv-clear-btn {
    background: var(--c-overlay);
    border: none;
    border-radius: 4px;
    color: var(--c-text-3);
    font-size: 11px;
    line-height: 1;
    padding: 3px 6px;
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }
  .conv-clear-btn:hover:not(:disabled) { background: #3d1a1a; color: #ff6b6b; }
  .conv-clear-btn:disabled { opacity: 0.45; cursor: default; }


  .conv-list-section {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
  }
  .conv-list-section::-webkit-scrollbar { width: 6px; }
  .conv-list-section::-webkit-scrollbar-track { background: var(--c-panel); }
  .conv-list-section::-webkit-scrollbar-thumb { background: var(--c-border); border-radius: 3px; }

  .conv-item {
    padding: 8px 12px;
    border-bottom: 1px solid var(--c-raise-2);
    cursor: pointer;
    transition: background 0.15s;
    position: relative;
  }
  .conv-item:hover { background: var(--c-raise); }
  .conv-item.active {
    background: var(--c-raise);
    border-left: 3px solid var(--c-accent);
    padding-left: 9px;
  }

  .conv-item-title {
    font-size: 13px;
    font-weight: 500;
    color: var(--c-text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    margin-bottom: 2px;
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .conv-item-star { color: var(--c-accent); font-size: 11px; }
  .conv-item-busy {
    display: inline-block;
    width: 10px; height: 10px;
    border: 2px solid var(--c-border);
    border-top-color: var(--c-accent);
    border-radius: 50%;
    animation: agent-spin 0.8s linear infinite;
    flex-shrink: 0;
  }
  .conv-item-busy.queued {
    animation: none;
    border-color: var(--c-border);
    background: var(--c-text-3);
  }
  .conv-item-meta {
    font-size: 11px;
    color: var(--c-text-3);
    display: flex;
    gap: 6px;
  }


  .conv-load-more {
    padding: 10px 12px;
    text-align: center;
    font-size: 12px;
    color: var(--c-text-3);
    cursor: pointer;
    border-bottom: 1px solid var(--c-raise-2);
  }
  .conv-load-more:hover { color: var(--c-accent); background: var(--c-raise); }



  .conv-list-loading {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 12px 14px;
    color: var(--c-text-3);
    font-size: 12px;
  }
  .conv-list-spinner {
    width: 10px;
    height: 10px;
    border: 2px solid var(--c-border);
    border-top-color: var(--c-accent);
    border-radius: 50%;
    animation: agent-spin 0.8s linear infinite;
    flex-shrink: 0;
  }


  .conv-item-actions {
    display: none;
    position: absolute;
    right: 6px;
    top: 50%;
    transform: translateY(-50%);
    gap: 2px;
  }
  .conv-item:hover .conv-item-actions { display: flex; }
  .conv-action-btn {
    background: var(--c-overlay);
    border: none;
    color: var(--c-text-2);
    width: 22px; height: 22px;
    border-radius: 4px;
    cursor: pointer;
    font-size: 11px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .conv-action-btn:hover { background: var(--c-overlay-strong); color: #fff; }
  .conv-action-btn.delete:hover { background: #3d1a1a; color: #ff6b6b; }


  .tools-section {
    border-top: 1px solid var(--c-border);
    flex-shrink: 0;
    height: 184px;
    display: flex;
    flex-direction: column;
  }

  .tools-header {
    padding: 6px 12px;
    font-size: 11px;
    font-weight: 600;
    color: var(--c-text-3);
    text-transform: uppercase;
    letter-spacing: 0.5px;
    flex-shrink: 0;
    border-bottom: 1px solid var(--c-raise-2);
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .tools-count {
    font-size: 10px;
    color: var(--c-text-4);
    font-weight: 400;
  }
  .tools-header-right { display: flex; align-items: center; gap: 8px; }

  .tools-add-btn {
    display: none;
    background: none;
    border: 1px solid var(--c-border);
    border-radius: 4px;
    color: var(--c-text-3);
    font-size: 11px;
    line-height: 14px;
    height: 18px;
    padding: 0 8px;
    white-space: nowrap;
    cursor: pointer;
    transition: all 0.15s;
  }
  .tools-add-btn.show { display: inline-block; }
  .tools-add-btn:hover { color: var(--c-text); border-color: var(--c-accent); }


  .tools-tabs {
    display: flex;
    border-bottom: 1px solid var(--c-raise-2);
    flex-shrink: 0;
  }
  .tools-tab {
    flex: 1;
    text-align: center;
    padding: 5px 0;
    font-size: 11px;
    color: var(--c-text-4);
    cursor: pointer;
    transition: all 0.15s;
    border-bottom: 2px solid transparent;
  }
  .tools-tab:hover { color: var(--c-text-2); }
  .tools-tab.active {
    color: var(--c-text);
    border-bottom-color: var(--c-accent);
  }

  .tools-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
  }
  .tools-list::-webkit-scrollbar { width: 6px; }
  .tools-list::-webkit-scrollbar-track { background: var(--c-panel); }
  .tools-list::-webkit-scrollbar-thumb { background: var(--c-border); border-radius: 3px; }

  .tool-item {
    padding: 4px 12px 4px 18px;
    font-size: 12px;
    color: var(--c-text-2);
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    transition: background 0.15s;
  }
  .tool-item:hover { background: var(--c-raise); }
  .tool-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .tool-dot.green { background: #43a047; }
  .tool-dot.gray { background: #555; }
  .tool-dot.yellow { background: #d29922; }
  .tool-dot.red { background: #f85149; }
  .tool-name { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tool-status {
    font-size: 10px;
    padding: 1px 4px;
    border-radius: 3px;
    background: rgba(255,255,255,0.06);
    flex-shrink: 0;
  }
  .tool-status.green { color: #43a047; }
  .tool-status.gray { color: var(--c-text-4); }
  .tool-status.yellow { color: #d29922; }
  .tool-status.red { color: #f85149; }

  .tool-edit-hint { opacity: 0; font-size: 10px; color: var(--c-text-4); flex-shrink: 0; transition: opacity 0.15s; }
  .tool-item:hover .tool-edit-hint { opacity: 1; }

  .tool-fix-btn {
    font-size: 10px;
    padding: 1px 6px;
    border: 1px solid var(--c-border);
    border-radius: 3px;
    background: var(--c-raise);
    color: var(--c-text-2);
    cursor: pointer;
    flex-shrink: 0;
  }
  .tool-fix-btn:hover { color: var(--c-text); border-color: var(--c-text-4); }
  .tool-fix-btn:disabled { opacity: 0.6; cursor: default; }

  .sidebar-footer {
    flex-shrink: 0;
    border-top: 1px solid var(--c-border);
    padding: 8px 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .workspace-selector {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 8px;
    background: var(--c-bg-deep);
    border: 1px solid var(--c-border);
    border-radius: 6px;
    user-select: none;
    cursor: pointer;
    position: relative;
  }
  .workspace-icon { font-size: 14px; }
  .workspace-label {
    font-size: 12px;
    color: var(--c-text-2);
    flex-shrink: 0;
  }
  .workspace-name {
    flex: 1;
    font-size: 12px;
    color: var(--c-text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
  }

  .workdir-dropdown {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    right: 0;
    background: var(--c-bg-deep);
    border: 1px solid var(--c-border);
    border-radius: 6px;
    box-shadow: 0 4px 12px rgba(0,0,0,0.3);
    z-index: 100;
    max-height: 300px;
    overflow-y: auto;
    padding: 4px 0;
  }
  .workdir-dropdown-item {
    padding: 6px 10px;
    font-size: 12px;
    color: var(--c-text);
    cursor: pointer;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .workdir-dropdown-item:hover {
    background: var(--c-bg-hover, rgba(255,255,255,0.08));
  }
  .workdir-dropdown-item.active {
    color: var(--c-accent, #3b82f6);
  }
  .workdir-dropdown-item.add {
    color: var(--c-accent, #3b82f6);
    border-top: 1px solid var(--c-border);
    margin-top: 2px;
    padding-top: 8px;
  }
  .workdir-dropdown-sep {
    height: 1px;
    background: var(--c-border);
    margin: 2px 0;
  }
  .workdir-dropdown-del {
    flex-shrink: 0;
    cursor: pointer;
    font-size: 13px;
    line-height: 1;
    color: var(--c-text-2, #bbb);
    padding: 2px 5px;
    border-radius: 4px;
    transition: color 0.15s, background-color 0.15s;
  }
  .workdir-dropdown-del:hover {
    color: #ef4444;
    background: rgba(239, 68, 68, 0.15);
  }

  .settings-btn-sidebar {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    width: 100%;
    padding: 6px 10px;
    background: rgba(255,255,255,0.06);
    border: 1px solid var(--c-border);
    border-radius: 6px;
    color: var(--c-text-2);
    font-size: 12px;
    cursor: pointer;
    transition: all 0.15s;
  }
  .settings-btn-sidebar:hover { background: rgba(255,255,255,0.12); color: #fff; }


  .agent-main {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    overflow: hidden;
  }

  .chat-header {
    padding: 8px 16px;
    background: var(--c-panel);
    border-bottom: 1px solid var(--c-border);
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  .chat-header-status {
    width: 8px; height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
    background: #43a047;
  }
  .chat-header-status.busy { background: #f0ad4e; animation: agent-pulse 1.2s ease-in-out infinite; }
  .chat-header-status.error { background: #ff6b6b; }

  .chat-header-title {
    font-size: 14px;
    font-weight: 500;
    color: var(--c-text);
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }


  .msg-area-wrap {
    flex: 1;
    min-height: 0;
    position: relative;
    display: flex;
    flex-direction: column;
  }
  .msg-area {
    flex: 1;
    overflow-y: auto;
    padding: 12px 20px 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    user-select: text;
  }
  .msg-area::-webkit-scrollbar { width: 8px; }
  .msg-area::-webkit-scrollbar-track { background: var(--c-bg-deep); }
  .msg-area::-webkit-scrollbar-thumb { background: var(--c-border); border-radius: 4px; }


  .msg-area.has-working-indicator { padding-bottom: 58px; }




  .msg-round {
    max-height: var(--round-max-h, 100vh);
    overflow-y: auto;
    padding: 0 18px 14px;
    border: 1px solid var(--c-raise-2);
    border-radius: 8px;
    background: var(--c-panel-2, var(--c-panel));
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-right: 28px;
    flex-shrink: 0;
  }
  .msg-round:not(.msg-round-collapsed) { min-height: 200px; }
  .msg-round::-webkit-scrollbar { width: 8px; }
  .msg-round::-webkit-scrollbar-track { background: transparent; }
  .msg-round::-webkit-scrollbar-thumb { background: var(--c-border); border-radius: 4px; }

  .msg-area > .msg-round:first-child { margin-top: 0; }
  .msg-area > .msg-round:last-child { margin-bottom: 0; }


  .msg-round-header {
    direction: ltr;
    position: sticky;
    top: 0;
    z-index: 2;
    background: var(--c-panel-2, var(--c-panel));
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    margin: 0 -18px;
    border-radius: 6px;
    cursor: pointer;
    user-select: none;
  }
  .msg-round-header:hover { background: var(--c-raise); }
  .msg-round-chevron {
    color: var(--c-text-3);
    font-size: 11px;
    flex-shrink: 0;
    transition: transform 0.15s;
  }
  .msg-round:not(.msg-round-collapsed) .msg-round-chevron { transform: rotate(90deg); }
  .msg-round-title {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    font-weight: 500;
    color: var(--c-text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .msg-round-undo {
    flex-shrink: 0;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 1px solid var(--c-border);
    border-radius: 4px;
    background: transparent;
    color: var(--c-text-3);
    font-size: 12px;
    line-height: 1;
    cursor: pointer;
    opacity: 0.5;
    transition: opacity 0.15s, color 0.15s, border-color 0.15s;
  }
  .msg-round-header:hover .msg-round-undo { opacity: 1; }
  .msg-round-undo:hover:not(.msg-round-undo-blocked) { color: var(--c-text); border-color: var(--c-text-3); }


  .msg-round-undo-blocked,
  .msg-round-header:hover .msg-round-undo-blocked { opacity: 0.35; cursor: not-allowed; }

  .msg-round-body {
    direction: ltr;
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-height: 0;
  }
  .msg-round-collapsed { min-height: 0; }
  .msg-round-collapsed .msg-round-body { display: none; }


  .scroll-bottom-btn {
    position: absolute;
    bottom: 16px;
    left: 50%;
    transform: translateX(-50%);
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: #fff;
    color: #111;
    border: none;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
    display: none;
    align-items: center;
    justify-content: center;
    font-size: 18px;
    font-weight: 700;
    cursor: pointer;
    z-index: 10;
    transition: background 0.15s;
  }
  .scroll-bottom-btn.show { display: flex; }
  .scroll-bottom-btn:hover { background: #e6e6e6; }


  .agent-outline-fab {
    position: absolute;
    top: 50%;
    right: 12px;
    transform: translateY(-50%);
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: var(--c-raise-2);
    border: 1px solid var(--c-border);
    color: var(--c-text);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 16px;
    z-index: 5;
    box-shadow: 0 2px 8px rgba(0,0,0,0.35);
    transition: background 0.15s, color 0.15s, border-color 0.15s, transform 0.15s;
    user-select: none;
  }
  .agent-outline-fab:hover { background: var(--c-accent); color: #fff; border-color: var(--c-accent); }
  .agent-outline-fab.active { background: var(--c-accent); color: #fff; border-color: var(--c-accent); }
  .agent-outline-fab .outline-fab-badge {
    position: absolute;
    top: -2px;
    right: -2px;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: 8px;
    background: var(--c-accent);
    color: #fff;
    font-size: 10px;
    font-weight: 600;
    line-height: 16px;
    text-align: center;
    box-shadow: 0 0 0 2px var(--c-panel);
    pointer-events: none;
  }


  .agent-outline-panel {
    position: absolute;
    top: 16px;
    bottom: 16px;
    right: 56px;
    width: 280px;
    background: var(--c-panel);
    border: 1px solid var(--c-border);
    border-radius: 8px;
    box-shadow: 0 4px 16px rgba(0,0,0,0.4);
    display: none;
    flex-direction: column;
    overflow: hidden;
    z-index: 6;
    animation: agent-outline-in 0.15s ease-out;
  }
  .agent-outline-panel.show { display: flex; }
  @keyframes agent-outline-in {
    from { opacity: 0; transform: translateX(8px); }
    to   { opacity: 1; transform: translateX(0); }
  }

  .agent-outline-header {
    padding: 8px 10px;
    border-bottom: 1px solid var(--c-border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex-shrink: 0;
  }
  .agent-outline-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--c-text-2);
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .agent-outline-count {
    font-size: 10px;
    color: var(--c-text-4);
    background: var(--c-raise);
    border-radius: 8px;
    padding: 1px 6px;
  }
  .agent-outline-close {
    background: transparent;
    border: none;
    color: var(--c-text-3);
    font-size: 14px;
    cursor: pointer;
    padding: 0 4px;
    line-height: 1;
  }
  .agent-outline-close:hover { color: #fff; }

  .agent-outline-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 4px 0;
  }
  .agent-outline-list::-webkit-scrollbar { width: 6px; }
  .agent-outline-list::-webkit-scrollbar-track { background: var(--c-panel); }
  .agent-outline-list::-webkit-scrollbar-thumb { background: var(--c-border); border-radius: 3px; }


  .outline-item {
    display: flex;
    align-items: stretch;
    gap: 0;
    padding: 6px 10px 6px 0;
    cursor: pointer;
    border-bottom: 1px solid var(--c-raise-2);
    transition: background 0.12s;
  }
  .outline-item:hover { background: var(--c-raise); }
  .outline-item.active { background: var(--c-raise); }
  .outline-item-bar {
    width: 3px;
    flex-shrink: 0;
    border-radius: 0 2px 2px 0;
    margin-right: 8px;
    background: var(--c-accent);
  }
  .outline-item-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .outline-item-meta {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 10px;
    color: var(--c-text-4);
  }
  .outline-item-idx {
    font-weight: 600;
    color: var(--c-text-3);
  }
  .outline-item-title {
    font-size: 12px;
    color: var(--c-text-2);
    line-height: 1.4;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }

  .agent-outline-empty {
    padding: 20px 12px;
    text-align: center;
    font-size: 12px;
    color: var(--c-text-4);
  }
  .agent-outline-empty-icon {
    font-size: 28px;
    margin-bottom: 6px;
    opacity: 0.6;
  }


  .msg-round.flash-highlight {
    animation: agent-flash 1.2s ease-out;
  }
  @keyframes agent-flash {
    0%   { box-shadow: 0 0 0 0 rgba(var(--c-accent-rgb), 0.6); }
    20%  { box-shadow: 0 0 0 4px rgba(var(--c-accent-rgb), 0.45); }
    100% { box-shadow: 0 0 0 0 rgba(var(--c-accent-rgb), 0); }
  }


  .todos-panel {
    flex-shrink: 0;
    background: var(--c-panel);
    border-top: 1px solid var(--c-border);
    font-size: 12px;
  }
  .todos-panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 14px;
    cursor: pointer;
    user-select: none;
    color: var(--c-text-2);
  }
  .todos-panel-header:hover { background: rgba(255,255,255,0.04); }
  .todos-panel-progress { color: var(--c-text-3); margin-left: 6px; }
  .todos-panel-toggle { color: var(--c-text-3); font-size: 10px; transition: transform 0.15s; }
  .todos-panel.collapsed .todos-panel-toggle { transform: rotate(-90deg); }
  .todos-panel-list { max-height: 150px; overflow-y: auto; padding: 0 14px 8px; }
  .todos-panel-list::-webkit-scrollbar { width: 6px; }
  .todos-panel-list::-webkit-scrollbar-thumb { background: var(--c-border); border-radius: 3px; }
  .todos-panel.collapsed .todos-panel-list { display: none; }
  .todo-item { display: flex; align-items: flex-start; gap: 6px; padding: 2px 0; line-height: 1.5; }
  .todo-item-icon { flex-shrink: 0; width: 14px; text-align: center; }
  .todo-item.completed { color: var(--c-text-4); }
  .todo-item.completed .todo-item-text { text-decoration: line-through; }
  .todo-item.completed .todo-item-icon { color: #3fb950; }
  .todo-item.in_progress { color: #e3b341; }
  .todo-item.pending { color: var(--c-text-2); }

  .msg {
    max-width: 80%;
    padding: 10px 14px;
    border-radius: 10px;
    font-size: 14px;
    line-height: 1.6;
    white-space: pre-wrap;
    word-break: break-word;
    user-select: text;



    contain: layout style paint;
  }

  .msg.user {
    background: var(--c-accent);
    color: #fff;
    align-self: flex-end;
    border-bottom-right-radius: 2px;
  }


  .msg-reasoning-summary {
    cursor: pointer;
    font-size: 12px;
    color: var(--c-text-3);
  }
  .msg-reasoning-body {
    padding: 8px;
    color: var(--c-text-3);
    font-style: italic;
    font-size: 12px;
    white-space: pre-wrap;
  }
  .msg-reasoning.msg-reasoning-empty { display: none; }

  .msg.assistant {
    background: var(--c-raise-2);
    color: var(--c-text);
    align-self: flex-start;
    border-bottom-left-radius: 2px;
  }

  .msg.tool-use {
    background: var(--c-raise);
    color: var(--c-text-3);
    font-size: 12px;
    font-family: monospace;
    align-self: flex-start;
    border: 1px solid var(--c-border);
  }

  .msg.error {
    background: #3d1a1a;
    color: #ff6b6b;
    align-self: center;
    font-size: 13px;
  }

  .msg.warn {
    background: #3d2e1a;
    color: #f0ad4e;
    align-self: center;
    font-size: 13px;
  }

  .msg.info {
    background: #1a2d3d;
    color: #6bb6ff;
    align-self: center;
    font-size: 13px;
  }



  .msg-meta {
    font-size: 11px;
    color: var(--c-text-4);
    margin-bottom: 6px;
  }

  .msg-fold-badge {
    display: inline-block;
    font-size: 10px;
    color: #f0ad4e;
    border: 1px solid rgba(240,173,78,0.4);
    border-radius: 4px;
    padding: 0 4px;
    margin-left: 6px;
    vertical-align: middle;
    line-height: 1.5;
  }


  .agent-tbl-wrap {
    overflow-x: auto;
    margin: 8px 0;
    border: 1px solid var(--c-border);
    border-radius: 6px;
  }
  .agent-tbl {
    width: 100%;
    border-collapse: collapse;
    font-size: 12.5px;
    line-height: 1.5;
    white-space: normal;
  }
  .agent-tbl th,
  .agent-tbl td {
    padding: 6px 10px;
    border-bottom: 1px solid var(--c-border-soft);
    text-align: left;
    vertical-align: top;
  }
  .agent-tbl thead th {
    background: var(--c-raise-2);
    font-weight: 600;
    white-space: nowrap;
  }
  .agent-tbl tbody tr:last-child td { border-bottom: none; }
  .agent-tbl tbody tr:hover { background: var(--c-raise); }
  .agent-tbl code {
    background: var(--c-bg-deep);
    padding: 1px 4px;
    border-radius: 3px;
    font-size: 11px;
  }


  .input-area {
    flex-shrink: 0;
    background: var(--c-panel);
    border-top: 1px solid var(--c-border);
    display: flex;
    flex-direction: column;
  }

  .input-textarea {
    width: 100%;
    background: transparent;
    border: none;
    color: var(--c-text);
    padding: 10px 16px;
    font-size: 14px;
    font-family: inherit;
    resize: none;
    min-height: 36px;
    max-height: 200px;
    line-height: 1.5;
    transition: border-color 0.15s;
    outline: none;
  }
  .input-textarea::placeholder { color: var(--c-text-4); }


  .agent-input-toolbar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 12px 8px;
    border-top: 1px solid var(--c-raise-2);
  }


  .toolbar-wx-btn {
    background: rgba(255,255,255,0.08);
    border: none;
    color: var(--c-text-2);
    padding: 4px 10px;
    border-radius: 6px;
    font-size: 13px;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 4px;
    transition: all 0.15s;
    white-space: nowrap;
  }
  .toolbar-wx-btn:hover { background: rgba(255,255,255,0.15); }
  .toolbar-wx-btn.on { background: #07c160; color: #fff; }
  .toolbar-wx-btn.on:hover { background: #06a552; }


  .toolbar-compact-btn {
    background: rgba(255,255,255,0.08);
    border: none;
    color: var(--c-text-2);
    padding: 4px 10px;
    border-radius: 6px;
    font-size: 13px;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 4px;
    transition: all 0.15s;
    white-space: nowrap;
  }
  .toolbar-compact-btn:hover:not(:disabled) {
    background: rgba(255,255,255,0.15);
    color: var(--c-text);
  }
  .toolbar-compact-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .toolbar-compact-btn.compacting {
    background: rgba(var(--c-accent-rgb), 0.18);
    color: var(--c-accent);
    cursor: progress;
  }
  .compact-icon { font-size: 14px; }
  .compact-text { font-size: 13px; }

  .toolbar-model-selector {
    position: relative;
  }

  .model-current {
    background: rgba(255,255,255,0.08);
    border: none;
    color: var(--c-text);
    padding: 4px 10px;
    border-radius: 6px;
    font-size: 13px;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 4px;
    transition: background 0.15s;
    white-space: nowrap;
  }
  .model-current:hover { background: rgba(255,255,255,0.15); }
  .dropdown-arrow { font-size: 10px; color: var(--c-text-4); }

  .model-dropdown {
    display: none;
    position: absolute;
    bottom: 100%;
    left: 0;
    margin-bottom: 4px;
    background: var(--c-raise);
    border: 1px solid var(--c-border);
    border-radius: 8px;
    min-width: 220px;
    box-shadow: 0 -4px 16px rgba(0,0,0,0.4);
    z-index: 100;
    max-height: 320px;
    overflow-y: auto;
  }
  .model-dropdown.show { display: block; }
  .model-dropdown::-webkit-scrollbar { width: 6px; }
  .model-dropdown::-webkit-scrollbar-thumb { background: var(--c-border); border-radius: 3px; }

  #agent-model-dropdown {
    width: max-content;
    max-width: min(60vw, 460px);
  }

  .model-item {
    padding: 8px 12px;
    font-size: 13px;
    cursor: pointer;
    transition: background 0.15s;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .model-item:hover { background: var(--c-raise-2); }
  .model-item.selected::before { content: '● '; color: var(--c-accent); font-weight: 600; }
  .model-item.model-add {
    border-top: 1px solid var(--c-border);
    color: var(--c-accent);
  }

  .model-item-name {
    flex: 0 1 auto;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .model-item-ctx {
    font-size: 11px;
    color: var(--c-text-4);
    white-space: nowrap;
    margin-left: auto;
    padding-left: 12px;
  }


  .toolbar-skill-selector { position: relative; }
  .toolbar-skill-btn { gap: 4px; }
  .toolbar-skill-btn.has-skill {
    background: rgba(var(--c-accent-rgb), 0.18);
    color: var(--c-accent);
    border: 1px solid rgba(var(--c-accent-rgb), 0.4);
  }
  .toolbar-skill-icon { font-size: 12px; }

  .toolbar-decision-selector { position: relative; }
  .toolbar-decision-mode-btn.on {
    background: rgba(var(--c-accent-rgb), 0.18);
    color: var(--c-accent);
  }
  .decision-mode-icon { color: var(--c-accent); font-size: 14px; }
  .decision-mode-dropdown { min-width: 190px; }
  .decision-mode-option { justify-content: space-between; }
  .decision-mode-option.selected::before { content: '●'; color: var(--c-accent); }
  .decision-mode-hint { color: var(--c-text-4); font-size: 11px; }


  .toolbar-reasoning-selector { position: relative; }
  .reasoning-icon { font-size: 12px; }
  .reasoning-dropdown { min-width: 130px; }

  .decision-card {
    margin: 10px 0;
    border: 1px solid rgba(var(--c-accent-rgb), 0.38);
    border-radius: 10px;
    background: linear-gradient(145deg, rgba(var(--c-accent-rgb), 0.10), var(--c-raise));
    overflow: hidden;
  }
  .decision-card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 9px 12px;
    border-bottom: 1px solid var(--c-border);
    color: var(--c-accent);
    font-size: 12px;
    font-weight: 600;
  }
  .decision-badge {
    padding: 2px 7px;
    border-radius: 10px;
    background: rgba(var(--c-accent-rgb), 0.16);
    font-size: 10px;
    font-weight: 500;
  }
  .decision-card-body { padding: 10px 12px; color: var(--c-text-2); font-size: 13px; }
  .decision-row { display: grid; grid-template-columns: 72px 1fr; gap: 8px; margin-bottom: 6px; }
  .decision-label { color: var(--c-text-4); }
  .decision-value { color: var(--c-text); white-space: pre-wrap; overflow-wrap: anywhere; }
  .decision-subtitle { margin-top: 8px; color: var(--c-text-3); font-size: 12px; font-weight: 600; }
  .decision-card-body ul { margin: 5px 0 0; padding-left: 20px; }
  .decision-note { margin-top: 9px; color: var(--c-text-4); font-size: 11px; }
  .decision-card-score { border-color: rgba(80, 180, 255, 0.5); }
  .decision-card-score .decision-card-header { color: #50b4ff; }
  .decision-card-score .decision-badge { background: rgba(80, 180, 255, 0.14); }
  .decision-card-bool-true { border-color: rgba(80, 200, 120, 0.5); }
  .decision-card-bool-true .decision-card-header { color: #4fbf7b; }
  .decision-card-bool-true .decision-badge { background: rgba(80, 200, 120, 0.14); }
  .decision-card-bool-false { border-color: rgba(255, 120, 120, 0.5); }
  .decision-card-bool-false .decision-card-header { color: #ff7b7b; }
  .decision-card-bool-false .decision-badge { background: rgba(255, 120, 120, 0.14); }

  .skill-dropdown-header {
    padding: 6px 12px;
    font-size: 11px;
    font-weight: 600;
    color: var(--c-text-3);
    text-transform: uppercase;
    letter-spacing: 0.4px;
    border-bottom: 1px solid var(--c-border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    position: sticky;
    top: 0;
    background: var(--c-raise);
  }
  .skill-dropdown-refresh {
    background: transparent;
    border: none;
    color: var(--c-text-3);
    cursor: pointer;
    font-size: 13px;
    padding: 0 4px;
    border-radius: 4px;
    transition: color 0.15s, background 0.15s;
  }
  .skill-dropdown-refresh:hover { color: var(--c-accent); background: var(--c-raise-2); }
  .skill-dropdown-refresh.loading { animation: agent-spin 0.8s linear infinite; }

  .skill-item {
    padding: 8px 12px;
    font-size: 13px;
    cursor: pointer;
    transition: background 0.15s;
    display: flex;
    flex-direction: column;
    gap: 2px;
    border-bottom: 1px solid var(--c-raise-2);
  }
  .skill-item:last-child { border-bottom: none; }
  .skill-item:hover { background: var(--c-raise-2); }
  .skill-item.attached { background: rgba(var(--c-accent-rgb), 0.08); }
  .skill-item.attached:hover { background: rgba(var(--c-accent-rgb), 0.14); }

  .skill-item-top {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .skill-item-name {
    flex: 1;
    font-weight: 500;
    color: var(--c-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .skill-item-source {
    flex-shrink: 0;
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 8px;
    background: var(--c-overlay);
    color: var(--c-text-3);
  }
  .skill-item-source.global { color: #69db7c; background: rgba(105, 219, 124, 0.1); }
  .skill-item-source.project { color: #b197fc; background: rgba(177, 151, 252, 0.1); }
  .skill-item-desc {
    font-size: 11px;
    color: var(--c-text-3);
    line-height: 1.4;
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    word-break: break-word;
  }
  .skill-item-status {
    font-size: 11px;
    color: var(--c-accent);
    flex-shrink: 0;
  }
  .skill-dropdown-empty {
    padding: 14px 12px;
    text-align: center;
    font-size: 12px;
    color: var(--c-text-4);
    line-height: 1.6;
  }
  .skill-dropdown-empty-icon {
    font-size: 22px;
    opacity: 0.6;
    margin-bottom: 4px;
  }

  .toolbar-context-usage {
    font-size: 12px;
    color: var(--c-text-3);
    white-space: nowrap;
    display: flex;
    align-items: center;
    gap: 2px;
    font-family: monospace;
  }
  .toolbar-context-usage.warning { color: #f0ad4e; }
  .toolbar-context-usage.danger { color: #ff6b6b; }
  .usage-separator { color: var(--c-text-4); }

  .toolbar-actions {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .toolbar-attach-btn {
    background: rgba(255,255,255,0.08);
    border: none;
    color: var(--c-text-2);
    width: 30px; height: 28px;
    border-radius: 6px;
    cursor: pointer;
    font-size: 14px;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: all 0.15s;
  }
  .toolbar-attach-btn:hover { background: rgba(255,255,255,0.15); color: #fff; }

  .toolbar-stop-btn {
    background: rgba(232,93,58,0.1);
    border: 1px solid rgba(232,93,58,0.45);
    color: #e85d3a;
    padding: 6px 12px;
    border-radius: 6px;
    font-size: 13px;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
    transition: all 0.15s;
  }
  .toolbar-stop-btn:hover { background: rgba(232,93,58,0.2); color: #fff; }


  .attach-preview-area {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 6px 12px 0;
  }
  .attach-preview-area:empty { display: none; }
  .attach-preview-item {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: rgba(255,255,255,0.06);
    border: 1px solid var(--c-border);
    border-radius: 8px;
    padding: 4px 8px;
    font-size: 12px;
    color: var(--c-text-2);
    max-width: 220px;
  }
  .attach-preview-item img {
    width: 32px;
    height: 32px;
    object-fit: cover;
    border-radius: 4px;
    flex-shrink: 0;
  }
  .attach-preview-item .attach-file-icon {
    font-size: 18px;
    flex-shrink: 0;
  }
  .attach-preview-item .attach-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .attach-preview-item .attach-remove {
    position: absolute;
    top: -6px;
    right: -6px;
    width: 16px;
    height: 16px;
    background: #e85d3a;
    color: #fff;
    border: none;
    border-radius: 50%;
    font-size: 10px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    line-height: 1;
    padding: 0;
  }
  .attach-preview-item .attach-remove:hover { background: #c94e30; }
  .input-area.drag-over { background: rgba(var(--c-accent-rgb),0.08); }


  #agent-ctx-menu div:hover { background: var(--c-raise-2); }

  .toolbar-send-btn {
    background: var(--c-accent);
    color: #fff;
    border: none;
    padding: 6px 16px;
    border-radius: 6px;
    font-size: 13px;
    cursor: pointer;
    transition: background 0.15s;
    display: flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
  }
  .toolbar-send-btn:hover { background: var(--c-accent-2); }
  .toolbar-send-btn:disabled { background: var(--c-border-hi); cursor: not-allowed; }
  .toolbar-send-btn.cancel { background: #e85d3a; }
  .toolbar-send-btn.cancel:hover { background: #c94e30; }


  .agent-status-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 0;
    background: var(--c-panel-2);
    padding: 4px 16px;
    font-size: 11px;
    color: var(--c-text-2);
    border-top: 1px solid var(--c-border-soft);
  }
  .status-item {
    padding: 0 8px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .status-item:first-child { padding-left: 0; }
  .status-separator { color: var(--c-border); }
  .status-state-dot {
    display: inline-block;
    width: 6px; height: 6px;
    border-radius: 50%;
    margin-right: 4px;
    vertical-align: middle;
  }
  .status-state-dot.ready { background: #43a047; }
  .status-state-dot.busy { background: #f0ad4e; }
  .status-state-dot.error { background: #ff6b6b; }


  .settings-overlay {
    display: none;
    position: fixed;
    top: 0; left: 0; right: 0; bottom: 0;
    background: rgba(0,0,0,0.6);
    z-index: 9000;
    justify-content: center;
    align-items: center;
  }
  .settings-overlay.show { display: flex; }

  .settings-modal {
    background: var(--c-panel);
    border: 1px solid var(--c-border);
    border-radius: 12px;
    width: 560px;
    max-width: 90%;
    max-height: 80vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    box-shadow: 0 8px 32px rgba(0,0,0,0.5);
  }

  .settings-header {
    padding: 14px 20px;
    border-bottom: 1px solid var(--c-border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
  }

  .settings-title {
    font-size: 16px;
    font-weight: 600;
    color: var(--c-text);
  }

  .settings-close {
    background: none;
    border: none;
    color: var(--c-text-3);
    font-size: 20px;
    cursor: pointer;
    padding: 0 4px;
  }
  .settings-close:hover { color: #fff; }

  .settings-body {
    padding: 16px 20px;
    overflow-y: auto;
    flex: 1;
    min-height: 0;
  }
  .settings-body::-webkit-scrollbar { width: 6px; }
  .settings-body::-webkit-scrollbar-thumb { background: var(--c-border); border-radius: 3px; }

  .agent-settings-modal {
    width: 620px;
    max-width: 92vw;
    max-height: 86vh;
  }
  .agent-settings-body {
    padding: 16px 18px 18px;
  }
  .agent-settings-section {
    padding: 0 16px;
    border: 1px solid var(--c-border);
    border-radius: 10px;
    background: var(--c-bg-deep);
  }
  .agent-settings-section + .agent-settings-section {
    margin-top: 14px;
  }
  .agent-settings-section-title {
    padding: 13px 0 10px;
    border-bottom: 1px solid var(--c-border);
    font-size: 12px;
    font-weight: 600;
    color: var(--c-text-3);
    letter-spacing: 0.3px;
  }
  .agent-setting-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    min-height: 48px;
    padding: 9px 0;
    border-bottom: 1px solid var(--c-border-soft);
  }
  .agent-setting-row:last-child {
    border-bottom: none;
  }
  .agent-setting-label {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    line-height: 1.4;
    color: var(--c-text);
  }
  label.agent-setting-label {
    cursor: pointer;
  }
  .agent-switch {
    position: relative;
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    width: 38px;
    height: 22px;
    cursor: pointer;
  }
  .agent-switch input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }
  .agent-switch-slider {
    position: absolute;
    inset: 0;
    border-radius: 999px;
    border: 1px solid var(--c-border);
    background: var(--c-raise-2);
    pointer-events: none;
    transition: background 0.18s ease, border-color 0.18s ease;
  }
  .agent-switch-slider::after {
    content: "";
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--c-text-3);
    transition: transform 0.18s ease, background 0.18s ease;
  }
  .agent-switch input:checked + .agent-switch-slider {
    background: var(--c-accent);
    border-color: var(--c-accent);
  }
  .agent-switch input:checked + .agent-switch-slider::after {
    transform: translateX(16px);
    background: #fff;
  }
  .agent-switch input:focus-visible + .agent-switch-slider {
    box-shadow: 0 0 0 2px rgba(var(--c-accent-rgb), 0.35);
  }
  .agent-setting-row .log-actions {
    margin-top: 0;
    justify-content: flex-end;
  }
  .agent-setting-row .agent-setting-input {
    width: 160px;
    flex-shrink: 0;
  }
  .agent-setting-row .agent-setting-select {
    width: 280px;
    max-width: 64%;
    flex-shrink: 0;
  }
  .agent-settings-body .settings-input,
  .agent-settings-body .settings-select {
    background: var(--c-panel-2);
    padding: 7px 10px;
  }
  .agent-settings-body .settings-select option {
    background: var(--c-panel-2);
    color: var(--c-text);
  }
  @media (max-width: 520px) {
    .agent-setting-row {
      flex-wrap: wrap;
    }
    .agent-setting-row .log-actions {
      justify-content: flex-start;
    }
    .agent-setting-row .agent-setting-select {
      width: 100%;
      max-width: none;
    }
  }

  .param-group {
    margin-bottom: 20px;
  }
  .param-group-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--c-text-3);
    text-transform: uppercase;
    letter-spacing: 0.5px;
    margin-bottom: 10px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--c-raise-2);
  }

  .param-row {
    display: flex;
    align-items: flex-start;
    margin-bottom: 12px;
    gap: 12px;
  }
  .param-label {
    width: 100px;
    font-size: 13px;
    color: var(--c-text-2);
    flex-shrink: 0;
    padding-top: 4px;
  }
  .param-input {
    flex: 1;
  }
  .param-desc {
    font-size: 11px;
    color: var(--c-text-4);
    margin-top: 2px;
  }

  .settings-input, .settings-select {
    width: 100%;
    background: var(--c-bg-deep);
    border: 1px solid var(--c-border);
    border-radius: 6px;
    color: var(--c-text);
    padding: 6px 10px;
    font-size: 13px;
    font-family: inherit;
  }
  .settings-input:focus, .settings-select:focus {
    outline: none;
    border-color: var(--c-accent);
  }

  .browse-btn {
    background: var(--c-overlay);
    border: 1px solid var(--c-border);
    color: var(--c-text);
    padding: 6px 12px;
    border-radius: 6px;
    font-size: 12px;
    cursor: pointer;
    white-space: nowrap;
  }
  .browse-btn:hover { background: var(--c-overlay-strong); }

  .log-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 8px;
  }
  .log-clear-btn { color: #ff6b6b; border-color: rgba(255, 107, 107, 0.4); }
  .log-clear-btn:hover { background: #3d1a1a; }

  .checkbox-wrap {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .checkbox-wrap input[type="checkbox"] {
    width: 16px; height: 16px;
    cursor: pointer;
    accent-color: var(--c-accent);
  }

  .settings-btn {
    padding: 6px 16px;
    border-radius: 6px;
    font-size: 13px;
    cursor: pointer;
    border: none;
    transition: all 0.15s;
  }
  .settings-btn-primary { background: var(--c-accent); color: #fff; }
  .settings-btn-primary:hover { background: var(--c-accent-2); }
  .settings-btn-secondary { background: var(--c-overlay); color: var(--c-text); }
  .settings-btn-secondary:hover { background: var(--c-overlay-strong); }


  .memory-collapse {
    border: 1px solid var(--c-border);
    border-radius: 8px;
    background: var(--c-bg-deep);
    margin-top: 8px;
  }
  .memory-collapse-header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    cursor: pointer;
    user-select: none;
    color: var(--c-text-2);
    font-size: 13px;
  }
  .memory-collapse-header:hover { background: var(--c-raise); }
  .memory-collapse-arrow {
    transition: transform 0.15s ease;
    font-size: 10px;
    color: var(--c-text-4);
  }
  .memory-collapse.open .memory-collapse-arrow { transform: rotate(90deg); }
  .memory-count { color: var(--c-text-4); font-size: 12px; margin-left: 6px; }

  .memory-workspace {
    font-size: 12px;
    color: var(--c-text);
    word-break: break-all;
    line-height: 1.5;
  }
  .memory-collapse-body {
    display: none;
    padding: 4px 12px 10px;
    max-height: 46vh;
    overflow-y: auto;
  }
  .memory-collapse.open .memory-collapse-body { display: block; }
  .memory-empty { color: var(--c-text-4); font-size: 12px; padding: 6px 0; }
  .memory-item {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 5px 0;
    font-size: 12px;
    line-height: 1.5;
    border-bottom: 1px dashed var(--c-border);
    color: var(--c-text-2);
  }
  .memory-item:last-child { border-bottom: none; }
  .memory-tag {
    flex-shrink: 0;
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 4px;
    margin-top: 1px;
    color: #fff;
  }
  .memory-tag.constraint { background: #e67e22; }
  .memory-tag.decision { background: #3498db; }
  .memory-why { color: var(--c-text-4); }
  .memory-item-text { flex: 1; min-width: 0; word-break: break-word; }
  .memory-actions { display: flex; gap: 4px; flex-shrink: 0; margin-left: auto; }
  .memory-action {
    background: transparent;
    border: 1px solid var(--c-border);
    color: var(--c-text-2);
    width: 22px; height: 22px;
    border-radius: 4px;
    cursor: pointer;
    font-size: 12px;
    line-height: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
  }
  .memory-action:hover { background: var(--c-raise); color: var(--c-text); }
  .memory-action.del:hover { color: #e74c3c; border-color: #e74c3c; }
  .memory-textarea { resize: vertical; min-height: 56px; font-family: inherit; }

  .btn-add-cloud {
    background: rgba(var(--c-accent-rgb), 0.1);
    border: 1px dashed var(--c-accent);
    color: var(--c-accent);
    padding: 6px 12px;
    border-radius: 6px;
    font-size: 12px;
    cursor: pointer;
    width: 100%;
    text-align: center;
  }
  .btn-add-cloud:hover { background: rgba(var(--c-accent-rgb), 0.2); }


  .add-model-overlay {
    display: none;
    position: fixed;
    top: 0; left: 0; right: 0; bottom: 0;
    background: rgba(0,0,0,0.6);
    z-index: 9100;
    justify-content: center;
    align-items: center;
  }
  .add-model-overlay.show { display: flex; }


  .empty-state {
    display: flex;
    flex: 1;
    align-items: center;
    justify-content: center;
    flex-direction: column;
    gap: 8px;
    color: var(--c-text-4);
  }
  .empty-state-icon { font-size: 48px; }
  .empty-state-text { font-size: 14px; }


  .loading-spinner {
    display: inline-block;
    width: 16px; height: 16px;
    border: 2px solid var(--c-border);
    border-top-color: var(--c-accent);
    border-radius: 50%;
    animation: agent-spin 0.8s linear infinite;
  }
  @keyframes agent-spin { to { transform: rotate(360deg); } }
  @keyframes agent-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }



  .skeleton-line {
    height: 12px;
    border-radius: 4px;
    background: linear-gradient(90deg, var(--c-raise) 0%, var(--c-raise-2) 50%, var(--c-raise) 100%);
    background-size: 200% 100%;
    animation: agent-skeleton 1.4s ease-in-out infinite;
  }
  @keyframes agent-skeleton {
    0% { background-position: 200% 0; }
    100% { background-position: -200% 0; }
  }
  .skeleton-conv-item {
    padding: 10px 12px;
    border-bottom: 1px solid var(--c-raise-2);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .skeleton-conv-item .skeleton-line:first-child { width: 70%; }
  .skeleton-conv-item .skeleton-line:last-child { width: 35%; height: 10px; }
  .skeleton-tool-item {
    padding: 8px 12px;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .skeleton-tool-item .skeleton-dot {
    width: 8px; height: 8px;
    border-radius: 50%;
    background: var(--c-raise-2);
    flex-shrink: 0;
  }
  .skeleton-tool-item .skeleton-line { flex: 1; }


  .agent-loading {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    flex: 1;
    gap: 12px;
    color: var(--c-text-3);
    font-size: 13px;
  }
  .agent-loading-spinner {
    display: inline-block;
    width: 28px; height: 28px;
    border: 3px solid var(--c-border);
    border-top-color: var(--c-accent);
    border-radius: 50%;
    animation: agent-spin 0.8s linear infinite;
  }






  .agent-init-progress {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 16px;
    background: var(--c-raise);
    border-top: 1px solid var(--c-border-soft);
    font-size: 11px;
    color: var(--c-text-2);
    max-height: 0;
    opacity: 0;
    overflow: hidden;
    transition: max-height 0.2s ease, opacity 0.2s ease, padding 0.2s ease;
  }
  .agent-init-progress.show {
    max-height: 28px;
    opacity: 1;
    padding: 4px 16px;
  }
  .agent-init-progress-spinner {
    display: inline-block;
    width: 12px; height: 12px;
    border: 2px solid var(--c-border);
    border-top-color: var(--c-accent);
    border-radius: 50%;
    animation: agent-spin 0.8s linear infinite;
    flex-shrink: 0;
  }




  .working-indicator {
    position: absolute;
    left: 20px;
    bottom: 12px;
    z-index: 5;
    max-width: 80%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 14px;
    color: var(--c-text-3);
    font-size: 13px;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
    pointer-events: none;
    animation: indicator-fade-in 0.3s ease-out;
  }
  .working-indicator-dot {
    width: 8px; height: 8px;
    border-radius: 50%;
    background: var(--c-accent);
    animation: working-dot-pulse 1.4s ease-in-out infinite;
    box-shadow: 0 0 8px rgba(var(--c-accent-rgb), 0.5);
  }
  .working-indicator-text {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .working-indicator-dots span {
    display: inline-block;
    width: 4px; height: 4px;
    border-radius: 50%;
    background: var(--c-accent);
    animation: dot-bounce 1.4s ease-in-out infinite;
  }
  .working-indicator-dots span:nth-child(2) { animation-delay: 0.2s; }
  .working-indicator-dots span:nth-child(3) { animation-delay: 0.4s; }
  @keyframes indicator-fade-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
  @keyframes working-dot-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.5; transform: scale(0.85); } }
  @keyframes dot-bounce { 0%, 80%, 100% { transform: translateY(0); } 40% { transform: translateY(-6px); } }


  .permission-overlay {
    display: none;
    position: fixed;
    top: 0; left: 0; right: 0; bottom: 0;
    background: rgba(0,0,0,0.6);
    z-index: 9200;
    justify-content: center;
    align-items: center;
  }
  .permission-overlay.show { display: flex; }

  .permission-modal {
    background: var(--c-panel);
    border: 1px solid var(--c-border);
    border-radius: 12px;
    width: 440px;
    max-width: 90%;
    box-shadow: 0 8px 32px rgba(0,0,0,0.5);
  }
  .permission-header {
    padding: 14px 20px;
    border-bottom: 1px solid var(--c-border);
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .permission-icon { font-size: 20px; }
  .permission-title { font-size: 15px; font-weight: 600; color: var(--c-text); }
  .permission-body {
    padding: 16px 20px;
    font-size: 13px;
    color: var(--c-text-2);
    line-height: 1.6;


    white-space: pre-line;
  }
  .permission-detail-box {
    background: var(--c-bg-deep);
    border: 1px solid var(--c-border);
    border-radius: 6px;
    padding: 8px 12px;
    margin: 8px 0;
    font-family: monospace;
    font-size: 12px;
    color: var(--c-text);
    white-space: pre-wrap;
    word-break: break-all;
    max-height: 200px;
    overflow-y: auto;
  }
  .permission-footer {
    padding: 12px 20px;
    border-top: 1px solid var(--c-border);
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    flex-wrap: wrap;
  }
</style>

<div class="agent-root">
  <div class="agent-body">
    
    <div class="agent-sidebar">
      
      <div class="session-block">
        <div class="sidebar-header">
          <div class="workspace-selector" id="agent-workspace-selector">
            <span class="workspace-label">${_t("工作目录")}</span>
            <span class="workspace-icon"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></span>
            <span class="workspace-name" id="agent-workspace-name">${_t("默认工作区")}</span>
          </div>
          <button class="new-chat-btn" id="agent-new-chat">＋ ${_t("新建会话")}</button>
        </div>
        
        <div class="conv-list-header">
          <span class="conv-list-title">${_t("对话记录")}</span>
          <button class="conv-clear-btn" id="agent-conv-clear-all" title="${_t("清除所有对话")}" disabled><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg><span>${_t("清除全部")}</span></button>
        </div>
        
        <div class="conv-list-section" id="agent-conv-list">
          
          <div class="skeleton-conv-item"><div class="skeleton-line"></div><div class="skeleton-line"></div></div>
          <div class="skeleton-conv-item"><div class="skeleton-line"></div><div class="skeleton-line"></div></div>
          <div class="skeleton-conv-item"><div class="skeleton-line"></div><div class="skeleton-line"></div></div>
          <div class="skeleton-conv-item"><div class="skeleton-line"></div><div class="skeleton-line"></div></div>
        </div>
      </div>

      
      <div class="tools-section" id="agent-tools-section">
        <div class="tools-header">
          <span>${_t("工具")}</span>
          <span class="tools-header-right">
            <span class="tools-count" id="agent-tools-count">0</span>
            <button class="tools-add-btn" id="agent-mcp-add-btn" title="${_t("添加 MCP")}">＋ ${_t("添加 MCP")}</button>
          </span>
        </div>
        <div class="tools-tabs" id="agent-tools-tabs">
          <span class="tools-tab active" data-tab="skill">Skill</span>
          <span class="tools-tab" data-tab="lsp">LSP</span>
          <span class="tools-tab" data-tab="mcp">MCP</span>
        </div>
        <div class="tools-list" id="agent-tools-list">
          
          <div class="skeleton-tool-item"><span class="skeleton-dot"></span><div class="skeleton-line"></div></div>
          <div class="skeleton-tool-item"><span class="skeleton-dot"></span><div class="skeleton-line"></div></div>
          <div class="skeleton-tool-item"><span class="skeleton-dot"></span><div class="skeleton-line"></div></div>
        </div>
      </div>

      
      <div class="sidebar-footer">
        <button class="settings-btn-sidebar" id="agent-settings-btn">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>
          <span>${_t("设置")}</span>
        </button>
      </div>
    </div>

    
    <div class="agent-main">
      
      <div class="chat-header">
        <span class="chat-header-status" id="agent-header-status"></span>
        <span class="chat-header-title" id="agent-conv-title">${_t("选择或创建一个会话")}</span>
      </div>

      
      <div class="msg-area-wrap">
        <div class="msg-area" id="agent-msg-area">
          
          <div class="agent-loading">
            <div class="agent-loading-spinner"></div>
            <div class="agent-loading-text">${_t("正在初始化 Agent...")}</div>
          </div>
        </div>
        
        <button class="scroll-bottom-btn" id="agent-scroll-bottom-btn" title="${_t("滚动到底部")}">↓</button>
        
        <button class="agent-outline-fab" id="agent-outline-fab" title="${_t("对话记录导航")}"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg><span class="outline-fab-badge" id="agent-outline-fab-badge" style="display:none;"></span></button>
        
        <div class="agent-outline-panel" id="agent-outline-panel">
          <div class="agent-outline-header">
            <span class="agent-outline-title"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>${_t("对话记录")}<span class="agent-outline-count" id="agent-outline-count">0</span></span>
            <button class="agent-outline-close" id="agent-outline-close" title="${_t("关闭")}">✕</button>
          </div>
          <div class="agent-outline-list" id="agent-outline-list"></div>
        </div>
      </div>

      
      <div class="todos-panel" id="agent-todos-panel" style="display:none;">
        <div class="todos-panel-header" id="agent-todos-header">
          <span><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>${_t("任务清单")}<span class="todos-panel-progress" id="agent-todos-progress"></span></span>
          <span class="todos-panel-toggle">▾</span>
        </div>
        <div class="todos-panel-list" id="agent-todos-list"></div>
      </div>

      
      <div class="input-area">
        <textarea class="input-textarea" id="agent-input" placeholder="${_t("输入消息... (Enter 发送, Shift+Enter 换行)")}" rows="1"></textarea>
        
        <div class="attach-preview-area" id="agent-attach-preview"></div>
        
        <div class="agent-input-toolbar">
          
          <div class="toolbar-model-selector">
            <button class="model-current" id="agent-model-btn">
              <span id="agent-model-name">Local Model</span>
              <span class="dropdown-arrow">▾</span>
            </button>
            <div class="model-dropdown" id="agent-model-dropdown">
            </div>
          </div>
          
          <div class="toolbar-reasoning-selector">
            <button class="model-current toolbar-reasoning-btn" id="agent-reasoning-btn" title="${_t("推理强度")}：${_t("选「关闭」不启用模型思考（向支持该参数的模型发送 reasoning_effort: none）")}">
              <span class="reasoning-icon"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg></span>
              <span id="agent-reasoning-name">medium</span>
              <span class="dropdown-arrow">▾</span>
            </button>
            <div class="model-dropdown reasoning-dropdown" id="agent-reasoning-dropdown">
              <div class="model-item reasoning-option" data-reasoning="off" role="option" aria-selected="false">${_t("关闭推理")}</div>
              <div class="model-item reasoning-option" data-reasoning="low" role="option" aria-selected="false">low</div>
              <div class="model-item reasoning-option" data-reasoning="medium" role="option" aria-selected="false">medium</div>
              <div class="model-item reasoning-option" data-reasoning="high" role="option" aria-selected="false">high</div>
            </div>
          </div>
          <div class="toolbar-decision-selector">
            <button class="model-current toolbar-decision-mode-btn" id="agent-decision-mode-btn" title="${_t("选择普通对话或 Choice / Bool / Score 决策输出模式；决策轮由服务端关闭推理，不改变你设置的推理强度")}" aria-pressed="false" disabled>
              <span class="decision-mode-icon">◇</span>
              <span id="agent-decision-mode-name">${_t("普通对话")}</span>
              <span class="dropdown-arrow">▾</span>
            </button>
            <div class="model-dropdown decision-mode-dropdown" id="agent-decision-mode-dropdown">
              <div class="model-item decision-mode-option selected" data-decision-mode="text" role="option" aria-selected="true">${_t("普通对话")}</div>
              <div class="model-item decision-mode-option" data-decision-mode="auto" role="option" aria-selected="false"><span>${_t("决策·自动判断")}</span><span class="decision-mode-hint">Auto</span></div>
              <div class="model-item decision-mode-option" data-decision-mode="choice" role="option" aria-selected="false"><span>${_t("决策·选项选择")}</span><span class="decision-mode-hint">Choice</span></div>
              <div class="model-item decision-mode-option" data-decision-mode="bool" role="option" aria-selected="false"><span>${_t("决策·布尔判断")}</span><span class="decision-mode-hint">Bool</span></div>
              <div class="model-item decision-mode-option" data-decision-mode="score" role="option" aria-selected="false"><span>${_t("决策·评分")}</span><span class="decision-mode-hint">Score</span></div>
            </div>
          </div>
          
          <div class="toolbar-skill-selector">
            <button class="model-current toolbar-skill-btn" id="agent-skill-btn" title="${_t("选择技能（仅显示用户与项目技能）；选中后将随下一条消息一起发送")}">
              <span class="toolbar-skill-icon"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="14" y="3" width="7" height="7" rx="1.6"/><path d="M10 21V8a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1H3"/></svg></span>
              <span id="agent-skill-name">${_t("技能")}</span>
              <span class="dropdown-arrow">▾</span>
            </button>
            <div class="model-dropdown" id="agent-skill-dropdown">
            </div>
          </div>
          
          <button class="toolbar-compact-btn" id="agent-compact-btn" title="${_t("手动压缩上下文：将当前会话的历史消息生成摘要以释放上下文窗口")}" disabled>
            <span class="compact-icon"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg></span>
            <span class="compact-text">${_t("压缩上下文")}</span>
          </button>
          
          <button class="toolbar-compact-btn" id="agent-memory-btn" title="${_t("查看当前工作目录的项目记忆（跨会话持久约束与决策）")}">
            <span class="compact-icon"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2 2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg></span>
            <span class="compact-text">${_t("项目记忆")}</span>
          </button>
          
          <button class="toolbar-wx-btn" id="agent-wx-follow-btn" title="${_t("微信消息开关：开启后微信 Bot 消息进入当前打开的会话；关闭后不再接收微信消息")}">
            <span class="wx-icon"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg></span>
            <span class="wx-text">${_t("微信")}</span>
          </button>
          
          <div class="toolbar-context-usage" id="agent-context-usage">
            <span class="usage-current">0</span>
            <span class="usage-separator">/</span>
            <span class="usage-max">0</span>
          </div>
          
          <div class="toolbar-actions">
            <button class="toolbar-attach-btn" id="agent-attach-btn" title="${_t("添加附件")}"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg></button>
            <button class="toolbar-stop-btn" id="agent-stop-btn" style="display:none" title="${_t("停止当前会话的运行")}"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg><span>${_t("停止")}</span></button>
            <button class="toolbar-send-btn" id="agent-send-btn"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg><span>${_t("发送")}</span></button>
          </div>
        </div>
      </div>
    </div>
  </div>

  
  <div class="agent-init-progress" id="agent-init-progress">
    <span class="agent-init-progress-spinner"></span>
    <span id="agent-init-progress-text">${_t("正在加载...")}</span>
  </div>

  
  <div class="agent-status-bar">
    <span class="status-item" id="agent-status-state">
      <span class="status-state-dot ready"></span>${_t("就绪")}
    </span>
    <span class="status-separator">·</span>
    <span class="status-item" id="agent-status-workdir">${_t("工作区: --")}</span>
    <span class="status-separator">·</span>
    <span class="status-item" id="agent-status-tokens">Token: 0</span>
    <span class="status-separator">·</span>
    <span class="status-item" id="agent-status-toolcalls">${_t("工具调用: ")}0</span>
    <span class="status-separator">·</span>
    <span class="status-item" id="agent-status-rounds">${_t("交互轮次: ")}0</span>
  </div>
</div>


<div class="settings-overlay" id="agent-settings-overlay">
  <div class="settings-modal agent-settings-modal">
    <div class="settings-header">
      <span class="settings-title">${_t("Agent 设置")}</span>
      <button class="settings-close" id="agent-settings-close">✕</button>
    </div>
    <div class="settings-body agent-settings-body">

      
      <section class="agent-settings-section">
        <div class="agent-settings-section-title">${_t("基础设置")}</div>
        <div class="agent-setting-row">
          <label class="agent-setting-label" for="settings-debug-logging">${_t("调试模式")}</label>
          <label class="agent-switch">
            <input type="checkbox" id="settings-debug-logging">
            <span class="agent-switch-slider"></span>
          </label>
        </div>
        <div class="agent-setting-row">
          <div class="agent-setting-label">${_t("调试日志")}</div>
          <div class="log-actions">
            <button type="button" class="browse-btn" id="settings-open-desktop-log">${_t("打开桌面日志目录")}</button>
            <button type="button" class="browse-btn" id="settings-open-server-log">${_t("打开服务端日志")}</button>
            <button type="button" class="browse-btn log-clear-btn" id="settings-clear-logs">${_t("清空所有日志")}</button>
          </div>
        </div>
        <div class="agent-setting-row">
          <label class="agent-setting-label" for="settings-allow-all-tools">${_t("开启所有工具调用")}</label>
          <label class="agent-switch">
            <input type="checkbox" id="settings-allow-all-tools">
            <span class="agent-switch-slider"></span>
          </label>
        </div>
        <div class="agent-setting-row">
          <label class="agent-setting-label" for="settings-lsp-enabled">${_t("启用 LSP")}</label>
          <label class="agent-switch">
            <input type="checkbox" id="settings-lsp-enabled">
            <span class="agent-switch-slider"></span>
          </label>
        </div>
        <div class="agent-setting-row">
          <label class="agent-setting-label" for="settings-browser-enabled">${_t("启用浏览器工具")}</label>
          <label class="agent-switch">
            <input type="checkbox" id="settings-browser-enabled">
            <span class="agent-switch-slider"></span>
          </label>
        </div>
        <div class="agent-setting-row">
          <label class="agent-setting-label" for="settings-browser-headless">${_t("无头浏览器模式")}</label>
          <label class="agent-switch">
            <input type="checkbox" id="settings-browser-headless">
            <span class="agent-switch-slider"></span>
          </label>
        </div>
        <div class="agent-setting-row">
          <label class="agent-setting-label" for="settings-live-reasoning">${_t("实时思考")}</label>
          <label class="agent-switch">
            <input type="checkbox" id="settings-live-reasoning">
            <span class="agent-switch-slider"></span>
          </label>
        </div>
      </section>

      <section class="agent-settings-section">
        <div class="agent-settings-section-title">${_t("模型配置")}</div>
        <div class="agent-setting-row">
          <label class="agent-setting-label" for="settings-temperature">${_t("采样温度")}</label>
          <input type="number" class="settings-input agent-setting-input" id="settings-temperature" placeholder="${_t("留空使用默认")}" step="0.1" min="0" max="1">
        </div>
        <div class="agent-setting-row">
          <label class="agent-setting-label" for="settings-vision-model">${_t("多模态模型")}</label>
          <select class="settings-select agent-setting-select" id="settings-vision-model"></select>
        </div>
      </section>
    </div>
  </div>
</div>



<div class="settings-overlay" id="agent-project-memory-overlay">
  <div class="settings-modal">
    <div class="settings-header">
      <span class="settings-title">${_t("项目记忆")}</span>
      <button class="settings-close" id="agent-project-memory-close">✕</button>
    </div>
    <div class="settings-body">
      <div class="param-row">
        <div class="param-label">${_t("工作目录")}</div>
        <div class="param-input">
          <div class="memory-workspace" id="agent-memory-workspace">--</div>
          <div class="param-desc">${_t("Agent 跨会话自动沉淀的持久约束与决策，保存在该工作目录的 project_memory.json（可手动新增/修改/删除）")}</div>
        </div>
      </div>
      <div class="param-row">
        <div class="param-label">${_t("压缩时自动提取")}</div>
        <div class="param-input">
          <div class="checkbox-wrap">
            <input type="checkbox" id="agent-memory-auto-extract">
            <span>${_t("压缩上下文时自动提取记忆规则")}</span>
          </div>
          <div class="param-desc">${_t("开启后每次上下文压缩都会自动从会话中提取约束与决策并沉淀到项目记忆；关闭后压缩只生成摘要，不再自动提取新的记忆规则（已有条目保留并继续生效）")}</div>
        </div>
      </div>
      <div class="param-group">
        <div class="param-group-title">${_t("记忆条目")}<span class="memory-count" id="agent-memory-count"></span></div>
        <div class="memory-collapse open" id="agent-memory-collapse">
          <div class="memory-collapse-header" id="agent-memory-toggle">
            <span class="memory-collapse-arrow">▶</span>
            <span>${_t("查看项目记忆")}</span>
          </div>
          <div class="memory-collapse-body" id="agent-memory-body"></div>
        </div>
        <button class="btn-add-cloud" id="agent-memory-add-btn" style="margin-top:6px;">+ ${_t("添加记忆")}</button>
      </div>
    </div>
  </div>
</div>


<div class="add-model-overlay" id="agent-memory-overlay">
  <div class="settings-modal" style="width:440px;">
    <div class="settings-header">
      <span class="settings-title" id="memory-dialog-title">${_t("添加记忆")}</span>
      <button class="settings-close" id="agent-memory-dialog-close">✕</button>
    </div>
    <div class="settings-body">
      <div class="param-row" style="flex-direction:column;gap:6px;">
        <div class="param-label" style="margin-bottom:2px;">${_t("类型")}</div>
        <select class="settings-select" id="memory-dialog-kind">
          <option value="constraint">${_t("约束")}</option>
          <option value="decision">${_t("决策")}</option>
        </select>
        <div class="param-label">${_t("内容")}</div>
        <textarea class="settings-input memory-textarea" id="memory-dialog-value" rows="3"></textarea>
        <div class="param-label">${_t("原因/备注 (可选)")}</div>
        <input type="text" class="settings-input" id="memory-dialog-why">
        <div id="memory-dialog-msg" style="font-size:12px;min-height:18px;line-height:18px;"></div>
        <button class="settings-btn settings-btn-primary" id="memory-dialog-submit" style="align-self:flex-start;">${_t("添加")}</button>
      </div>
    </div>
  </div>
</div>


<div class="add-model-overlay" id="agent-mcp-overlay">
  <div class="settings-modal" style="width:480px;">
    <div class="settings-header">
      <span class="settings-title" id="mcp-dialog-title">${_t("添加 MCP")}</span>
      <button class="settings-close" id="agent-mcp-dialog-close">✕</button>
    </div>
    <div class="settings-body">
      <div class="param-row" style="flex-direction:column;gap:6px;">
        <input type="text" class="settings-input" id="mcp-dialog-name" placeholder="${_t("名称（唯一标识，如 filesystem）")}">
        <select class="settings-select" id="mcp-dialog-type">
          <option value="stdio">${_t("stdio（本地进程）")}</option>
          <option value="http">${_t("http（远程服务）")}</option>
          <option value="sse">sse</option>
        </select>
        <div id="mcp-dialog-stdio-fields" style="display:flex;flex-direction:column;gap:6px;">
          <input type="text" class="settings-input" id="mcp-dialog-command" placeholder="${_t("命令（如 npx）")}">
          <textarea class="settings-input memory-textarea" id="mcp-dialog-args" rows="2" placeholder="${_t("参数（每行一个）")}"></textarea>
          <textarea class="settings-input memory-textarea" id="mcp-dialog-env" rows="2" placeholder="${_t("环境变量（每行 KEY=VALUE）")}"></textarea>
        </div>
        <div id="mcp-dialog-net-fields" style="display:none;flex-direction:column;gap:6px;">
          <input type="text" class="settings-input" id="mcp-dialog-url" placeholder="${_t("URL（如 http://localhost:3000/mcp）")}">
          <textarea class="settings-input memory-textarea" id="mcp-dialog-headers" rows="2" placeholder="${_t("请求头（每行 KEY=VALUE）")}"></textarea>
        </div>
        <input type="text" class="settings-input" id="mcp-dialog-timeout" placeholder="${_t("超时秒数（可选，默认 10）")}">
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--c-text-2);cursor:pointer;user-select:none;">
          <input type="checkbox" id="mcp-dialog-disabled" style="cursor:pointer;"> ${_t("禁用此 MCP")}
        </label>
        <div id="mcp-dialog-msg" style="font-size:12px;min-height:18px;line-height:18px;"></div>
        <div style="display:flex;gap:8px;">
          <button class="settings-btn settings-btn-primary" id="mcp-dialog-submit">${_t("添加")}</button>
          <button class="settings-btn settings-btn-secondary" id="mcp-dialog-delete" style="display:none;">${_t("删除")}</button>
        </div>
      </div>
    </div>
  </div>
</div>
`;
