


import { t as _t } from "../../i18n.js";
import { S } from "./store.js";
import { reasoningSettingValue, applyReasoningSetting } from "./utils.js";
import { switchModel, resolveAgentModel, updateModelBtn } from "./model.js";
import { reportError } from "./ui.js";



function closeOtherToolbarDropdowns() {
  ["agent-model-dropdown", "agent-skill-dropdown", "agent-decision-mode-dropdown"].forEach(function(id) {
    var dd = document.getElementById(id);
    if (dd) dd.classList.remove("show");
  });
}

export function updateReasoningUI() {
  var button = document.getElementById("agent-reasoning-btn");
  var name = document.getElementById("agent-reasoning-name");
  var dropdown = document.getElementById("agent-reasoning-dropdown");


  if (!S.settings || !button || !name || !dropdown) return;
  var value = reasoningSettingValue(S.settings.agent_thinking_enabled, S.settings.agent_reasoning_effort);
  name.textContent = value === "off" ? _t("关闭推理") : value;
  var items = dropdown.querySelectorAll("[data-reasoning]");
  for (var i = 0; i < items.length; i++) {
    var selected = items[i].getAttribute("data-reasoning") === value;
    items[i].classList.toggle("selected", selected);
    items[i].setAttribute("aria-selected", selected ? "true" : "false");
  }
}



async function applyReasoningToServer() {
  updateModelBtn();
  var selectedKey = S.settings.agent_default_provider || "local";
  var resolved = resolveAgentModel(selectedKey);
  if (!resolved || !resolved.model) return;


  var nameEl = document.getElementById("agent-model-name");
  var displayName = (nameEl && nameEl.textContent) || selectedKey;
  await switchModel(selectedKey, displayName, 0);
}




var pushSeq = 0;
var pushChain = Promise.resolve();

function enqueueReasoningPush() {
  var seq = ++pushSeq;
  pushChain = pushChain.then(async function() {
    if (seq !== pushSeq) return;
    try {

      await applyReasoningToServer();
    } catch (err) {
      reportError(err, { prefix: _t("保存推理强度失败: ") });
    }
  });
}

export function bindReasoningSelectorEvents() {
  var button = document.getElementById("agent-reasoning-btn");
  var dropdown = document.getElementById("agent-reasoning-dropdown");
  if (!button || !dropdown) return;
  button.addEventListener("click", function(e) {
    e.stopPropagation();
    var willShow = !dropdown.classList.contains("show");
    closeOtherToolbarDropdowns();
    dropdown.classList.toggle("show", willShow);
  });
  var items = dropdown.querySelectorAll("[data-reasoning]");
  for (var i = 0; i < items.length; i++) {
    items[i].addEventListener("click", function(e) {
      e.stopPropagation();
      var target = e.currentTarget;
      if (!(target instanceof HTMLElement)) return;
      var value = target.getAttribute("data-reasoning") || "";
      dropdown.classList.remove("show");

      if (!S.settings) return;
      var reasoning = applyReasoningSetting(value, S.settings.agent_reasoning_effort);
      S.settings.agent_thinking_enabled = reasoning.enabled;
      S.settings.agent_reasoning_effort = reasoning.effort;
      updateReasoningUI();
      enqueueReasoningPush();
    });
  }
  updateReasoningUI();
}
