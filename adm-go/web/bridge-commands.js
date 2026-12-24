import { Invoke } from "/bindings/admgo/internal/service/bridgeservice.js";

export function dispatch(command, args) {
  return Invoke(command, args || {});
}
