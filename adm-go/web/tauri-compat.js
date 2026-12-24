import { Events } from "/wails/runtime.js";
import { dispatch } from "./bridge-commands.js";

async function invoke(cmd, args = {}) {
  try {
    return await dispatch(cmd, args || {});
  } catch (e) {
    const message = e && typeof e === "object" && "message" in e ? String(e.message) : String(e);
    throw message;
  }
}

function listen(event, handler) {
  const off = Events.On(event, (e) => handler({ event, id: 0, payload: e.data }));
  return Promise.resolve(off);
}

const api = { core: { invoke }, event: { listen } };
window.__TAURI__ = api;
window.__TAURI_INTERNALS__ = api;
window.__adm_runtimeName = "Wails";

