// Embedded once in each standalone review resource. A host timeout does not
// cancel a write: callers must reconcile the original transaction afterwards.
export const WIDGET_TOOL_CALL_SCRIPT = String.raw`
function callWidgetTool(name, args, bridge) {
  return bridge("tools/call", { name:name, arguments:args });
}

function requestWidgetBridge(state, method, params) {
  return new Promise(function (resolve, reject) {
    var id = state.nextId++;
    var pending = { resolve:resolve, reject:reject, timer:null };
    state.pending.set(id, pending);
    pending.timer = window.setTimeout(function () {
      if (!state.pending.has(id)) return;
      state.pending.delete(id);
      reject(new Error("工具调用超时，结果仍未确认"));
    }, 30000);
    try {
      window.parent.postMessage({ jsonrpc:"2.0", id:id, method:method, params:params }, "*");
    } catch (error) {
      state.pending.delete(id);
      window.clearTimeout(pending.timer);
      reject(error);
    }
  });
}

function receiveWidgetMessage(state, event, accept) {
  // Same source boundary as MCP Apps' default PostMessageTransport.
  if (!event || event.source !== window.parent) return;
  var message = event.data;
  if (!message || message.jsonrpc !== "2.0") return;
  if (message.id != null && state.pending.has(message.id)) {
    var pending = state.pending.get(message.id);
    state.pending.delete(message.id);
    window.clearTimeout(pending.timer);
    if (message.error) pending.reject(new Error(message.error.message || "工具调用失败"));
    else pending.resolve(message.result);
  }
  if (message.id == null && message.method === "ui/notifications/tool-result") accept(message.params);
}
`;
