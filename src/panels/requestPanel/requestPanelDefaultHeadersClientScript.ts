/** Request panel Default Headers Editor client fragments (same Webview lexical scope as main client script). */

/** Reveal / hide / row sync helpers (composed after Environment functions; no immediate DOM access). */
export function getRequestPanelDefaultHeadersClientScript(): string {
  return /*js*/ `
function setDefaultHeadersEditorData(headers) {
  var items = Array.isArray(headers) ? headers : [];
  if (!defaultHeaderRows) return;
  defaultHeaderRows.innerHTML = kvRowsHtml(items);
  defaultHeaderRows.querySelectorAll('.kv-row').forEach(syncKvRowSensitivity);
}

function hideDefaultHeadersEditor() {
  if (!defaultHeadersEditor) return;
  defaultHeadersEditor.classList.remove('linked-focus-active');
  defaultHeadersEditor.classList.add('hidden');
}

function revealDefaultHeadersEditor() {
  if (!defaultHeadersEditor) return;
  defaultHeadersEditor.classList.remove('hidden');
  if (editorLinkedFocusTimer) {
    clearTimeout(editorLinkedFocusTimer);
    editorLinkedFocusTimer = null;
  }
  defaultHeadersEditor.classList.remove('linked-focus-active');
  if (typeof defaultHeadersEditor.scrollIntoView === 'function') {
    try {
      defaultHeadersEditor.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    } catch (_) {
      defaultHeadersEditor.scrollIntoView();
    }
  }
  queueLinkedFocusReveal(function(moveFocus) {
    if (!defaultHeadersEditor?.isConnected) return;
    defaultHeadersEditor.classList.add('linked-focus-active');
    var focusTarget = defaultHeaderRows?.querySelector('input[type="text"], input[type="password"]') || document.getElementById('addDefaultHeaderBtn') || defaultHeadersEditor;
    moveFocus(focusTarget);
    editorLinkedFocusTimer = setTimeout(function() {
      defaultHeadersEditor.classList.remove('linked-focus-active');
      editorLinkedFocusTimer = null;
    }, 2200);
  });
}
`;
}

/** DOM refs + event bindings (composed after Environment bindings; before message dispatcher). */
export function getRequestPanelDefaultHeadersBindingsScript(): string {
  return /*js*/ `
const defaultHeadersEditor = document.getElementById('defaultHeadersEditor');
const defaultHeaderRows = document.getElementById('defaultHeaderRows');

document.getElementById('addDefaultHeaderBtn').addEventListener('click', () => {
  addKvRow(defaultHeaderRows);
  defaultHeaderRows?.querySelectorAll('.kv-row').forEach(syncKvRowSensitivity);
  defaultHeaderRows?.lastElementChild?.scrollIntoView?.({ block: 'nearest' });
});
document.getElementById('defaultHeadersCloseBtn').addEventListener('click', () => {
  hideDefaultHeadersEditor();
});
bindKvRow(defaultHeaderRows, { onChange: function() {} });
document.getElementById('defaultHeadersSaveBtn').addEventListener('click', () => {
  // 저장이 확정되면 host가 loadDefaultHeaders로 상태 표시까지 갱신한다. 덮어쓰기를 취소하면 적용 중인 값은 그대로다.
  vscode.postMessage({ type: 'saveDefaultHeaders', headers: collectKv(defaultHeaderRows) });
});
`;
}
