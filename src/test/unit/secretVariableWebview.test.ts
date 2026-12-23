import * as assert from 'assert';
import * as vm from 'vm';
import { mergeVariables } from '../../services/variableMerge';
import { getRequestPanelEnvironmentClientScript, getRequestPanelEnvironmentBindingsScript } from '../../panels/requestPanel/requestPanelEnvironmentClientScript';

const SYNTHETIC_SECRET = 'synthetic-ui-secret-NEVER-PERSIST-7345';
const VARIABLE_ID = 'c14cc058-debf-40aa-b1fe-d41aaf34e091';
const REFERENCE_ID = '97f50b6c-dc91-4e7f-b87c-df0db41e1aef';

function row(protectedRow = true, pending = false) {
  const value = { value: protectedRow ? SYNTHETIC_SECRET : 'ordinary-value', type: protectedRow ? 'text' : 'text' };
  const key = { value: 'renamed-variable' };
  const button = { dataset: { secretAction: 'reveal' }, textContent: '', setAttribute() {} };
  const metadata = { id: VARIABLE_ID, ...(protectedRow ? pending ? { secretPendingRef: { id: REFERENCE_ID } } : { secretRef: { id: REFERENCE_ID } } : {}) };
  const result = { _variableMetadata: metadata, _secretState: pending ? 'pending' : 'set',
    dataset: { variableId: VARIABLE_ID, protected: protectedRow ? '1' : '0' },
    querySelector(selector: string) {
      if (selector === '.js-env-key') return key;
      if (selector === '.js-env-value') return value;
      if (selector === 'input[type="checkbox"]') return { checked: true };
      if (selector === '[data-secret-action="reveal"]') return button;
      if (selector === '[data-secret-action="hide"]') return button.dataset.secretAction === 'hide' ? button : null;
      return null;
    }, remove() {} };
  return { result, value, key, button };
}

function setup(rows = [row().result]) {
  const messages: unknown[] = [];
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const envVarRows = {
    querySelectorAll: (selector: string) => selector.includes('[data-protected="1"]') ? rows.filter(r => r.dataset.protected === '1') : rows,
    children: rows, replaceChildren() {}, appendChild() {}, insertBefore() {},
  };
  const context = vm.createContext({ envVarRows, TessraClientRuntime: { mergeVariables },
    envEditor: { classList: { contains: () => false, add() {}, remove() {} } },
    envDirtyDot: { classList: { remove() {}, add() {} } }, envAutoSaved: { classList: { remove() {}, add() {} } },
    envEditorName: null, envEditorVarCount: null, addEnvVarBtn: null,
    mainContent: null, requestAnimationFrame() {}, refreshStatusStrip() {}, syncEnvironmentStripDisclosureState() {},
    tr: (key: string) => key, tfCount: (_key: string, count: number) => String(count),
    escapeHtml: (value: string) => String(value).replace(/</g, '&lt;'),
    escapeAttr: (value: string) => String(value).replace(/"/g, '&quot;'),
    crypto: { randomUUID: () => VARIABLE_ID },
    isSensitiveKeyName: (key: string) => /token|password/i.test(key),
    document: { createElement: () => ({ dataset: {}, style: {} }), getElementById: () => null },
    setTimeout: (callback: () => void, _delay: number) => { timers.set(nextTimer, callback); return nextTimer++; },
    clearTimeout: (id: number) => timers.delete(id),
    vscode: { postMessage: (message: unknown) => messages.push(message) },
  });
  vm.runInContext(getRequestPanelEnvironmentClientScript(), context);
  vm.runInContext("editingEnvId = 'env-a'; envEditorScopeToken = 'profile-a-view-1';", context);
  return { context, messages, timers, rows };
}

describe('Secret variable Webview boundary', () => {
  it('never serializes a revealed value or mask; preserves IDs, refs, renamed keys and enabled metadata', () => {
    const secret = row();
    const { context, messages } = setup([secret.result]);
    vm.runInContext('envAutoSave()', context);
    const serialized = JSON.stringify(messages);
    assert.ok(!serialized.includes(SYNTHETIC_SECRET));
    const variable = (messages[0] as { variables: Array<{ id: string; key: string; value: string; secretRef: { id: string } }> }).variables[0];
    assert.strictEqual(variable.id, VARIABLE_ID);
    assert.strictEqual(variable.secretRef.id, REFERENCE_ID);
    assert.strictEqual(variable.key, 'renamed-variable');
    assert.strictEqual(variable.value, '');
  });

  it('preserves a pending ref without sending its retained plaintext as a fallback', () => {
    const { context, messages } = setup([row(true, true).result]);
    vm.runInContext('envAutoSave()', context);
    assert.ok(!JSON.stringify(messages).includes(SYNTHETIC_SECRET));
    assert.strictEqual((messages[0] as { variables: Array<{ secretPendingRef: { id: string } }> }).variables[0].secretPendingRef.id, REFERENCE_ID);
  });

  it('routes workspace saves explicitly without treating null environment as request fallback', () => {
    const { context, messages } = setup([row(false).result]);
    vm.runInContext("editingEnvId = null; envEditorScope = 'workspace'; envAutoSave()", context);
    assert.strictEqual((messages[0] as { type: string }).type, 'saveWorkspaceVariables');
    assert.strictEqual((messages[0] as { envId: string | null }).envId, null);
    assert.strictEqual((messages[0] as { scopeToken: string }).scopeToken, 'profile-a-view-1');
  });

  it('renders secret and interrupted-conversion rows without plaintext and with readonly native controls', () => {
    const { context } = setup();
    const html = vm.runInContext('createEnvironmentVariableRow(' + JSON.stringify({ id: VARIABLE_ID, key: '<unsafe>', value: SYNTHETIC_SECRET,
      enabled: true, secretPendingRef: { id: REFERENCE_ID }, secretState: 'pending' }) + ').innerHTML', context) as string;
    assert.ok(!html.includes(SYNTHETIC_SECRET));
    assert.match(html, /readonly autocomplete="off"/);
    assert.match(html, /data-secret-action="resume"/);
    assert.match(html, /data-secret-action="cancel"/);
    assert.doesNotMatch(html, /data-secret-action="protect"/);
  });

  it('preserves ordinary sensitive-name visual masking without automatically converting the variable', () => {
    const { context } = setup();
    const created = vm.runInContext('createEnvironmentVariableRow(' + JSON.stringify({ id: VARIABLE_ID, key: 'apiToken', value: 'ordinary-existing-token', enabled: true }) + ')', context) as { innerHTML: string; _variableMetadata: { secretRef?: unknown }; dataset: { protected: string } };
    assert.match(created.innerHTML, /input type="password" class="js-env-value/);
    assert.match(created.innerHTML, /data-secret-action="protect"/);
    assert.match(created.innerHTML, /data-secret-action="toggle-plain"/);
    assert.strictEqual(created._variableMetadata.secretRef, undefined);
    assert.strictEqual(created.dataset.protected, '0');
  });

  it('requires a matching requested reveal and clears DOM values on expiry, close and scope replacement', () => {
    const secret = row(); secret.value.value = '';
    const { context, timers } = setup([secret.result]);
    vm.runInContext("pendingSecretReveal = { variableId: '" + VARIABLE_ID + "', revealRequestId: 'user-click-1' }", context);
    const message = { envId: 'env-a', variableId: VARIABLE_ID, scopeToken: 'profile-a-view-1', revealRequestId: 'user-click-1', value: SYNTHETIC_SECRET };
    vm.runInContext('receiveSecretVariableReveal(' + JSON.stringify({ ...message, scopeToken: 'different-profile' }) + ')', context);
    assert.strictEqual(secret.value.value, '');
    vm.runInContext('receiveSecretVariableReveal(' + JSON.stringify({ ...message, revealRequestId: 'older-click' }) + ')', context);
    assert.strictEqual(secret.value.value, '');
    vm.runInContext('receiveSecretVariableReveal(' + JSON.stringify(message) + ')', context);
    assert.strictEqual(secret.value.value, SYNTHETIC_SECRET);
    assert.strictEqual(secret.button.dataset.secretAction, 'hide');
    Array.from(timers.values())[0]();
    assert.strictEqual(secret.value.value, '');
    assert.strictEqual(secret.value.type, 'password');
    secret.value.value = SYNTHETIC_SECRET;
    vm.runInContext('hideEnvironmentEditor()', context);
    assert.strictEqual(secret.value.value, '');
    vm.runInContext('receiveSecretVariableReveal(' + JSON.stringify(message) + ')', context);
    assert.strictEqual(secret.value.value, '', 'late reply after close is ignored');
  });

  it('uses bespoke environment events, explicit protected deletion and unload clearing', () => {
    const source = getRequestPanelEnvironmentBindingsScript();
    assert.ok(!source.includes('bindKvRow(envVarRows'));
    assert.match(source, /action === 'remove' && row\.dataset\.protected !== '1'/);
    assert.match(source, /envAutoSave\(\);[\s\S]*type: 'secretVariableAction'/);
    assert.match(source, /window\.addEventListener\('beforeunload', clearSecretReveals\)/);
    assert.match(source, /window\.addEventListener\('pagehide', clearSecretReveals\)/);
    assert.doesNotThrow(() => new vm.Script(getRequestPanelEnvironmentClientScript() + source));
  });

  it('keeps the Auto-saved cue across the post-save refresh of the same editor target only', () => {
    const { context } = setup([row(false).result]);
    const cue = new Set<string>();
    vm.runInContext(`
      envAutoSaved = { classList: { add: (name) => cueAdd(name), remove: (name) => cueRemove(name) } };
      renderEnvironmentVariableRows = function() {};
      refreshEnvironmentEditorSummary = function() {};
      syncEnvironmentEditorControls = function() {};
      refreshEnvironmentEditorLayout = function() {};
      hideEnvironmentEditor = function() {};
      canEditEnvironmentVariables = function() { return true; };
    `, Object.assign(context, { cueAdd: (name: string) => cue.add(name), cueRemove: (name: string) => cue.delete(name) }));
    vm.runInContext('envAutoSave()', context);
    assert.ok(cue.has('show'));
    // 저장 후 host가 같은 환경 데이터를 다시 보내도 표시는 유지된다.
    vm.runInContext("setEnvironmentEditorData('env-a', 'Env A', [], 'profile-a-view-2', 'environment')", context);
    assert.ok(cue.has('show'), 'same-target refresh keeps the cue');
    // 다른 환경으로 바뀌면 이전 저장 표시는 지운다.
    vm.runInContext("setEnvironmentEditorData('env-b', 'Env B', [], 'profile-a-view-3', 'environment')", context);
    assert.ok(!cue.has('show'), 'switching environments clears the cue');
    vm.runInContext('envAutoSave()', context);
    vm.runInContext("setEnvironmentEditorData(null, null, [], 'profile-a-view-4', 'workspace')", context);
    assert.ok(!cue.has('show'), 'switching to workspace variables clears the cue');
  });

  it('keeps edited rows on a save echo and never saves the half-replaced list', () => {
    const fakeRow = (id: string, key: string, value: string) => {
      const inputs: Record<string, { value?: string; checked?: boolean }> = {
        '.js-env-key': { value: key }, '.js-env-value': { value }, 'input[type="checkbox"]': { checked: true },
      };
      const node = { dataset: { variableId: id, protected: '0' }, _variableMetadata: { id }, _secretState: 'missing', inputs,
        querySelector: (selector: string) => inputs[selector] ?? null,
        // Chromium은 포커스가 있는 행을 제거하는 순간 focusout을 발생시킨다.
        remove() { focusout(); rows.splice(rows.indexOf(node), 1); } };
      return node;
    };
    type FakeRow = ReturnType<typeof fakeRow>;
    const rows: FakeRow[] = [];
    const { context, messages } = setup(rows as never);
    const focusout = () => vm.runInContext('if (!refreshingEnvironmentRows) envAutoSave()', context);
    vm.runInContext(`
      refreshEnvironmentEditorSummary = syncEnvironmentEditorControls = refreshEnvironmentEditorLayout = function() {};
      canEditEnvironmentVariables = function() { return true; };
      createEnvironmentVariableRow = createRow;
      envVarRows.insertBefore = insertBefore;
    `, Object.assign(context, {
      createRow: (variable: { id: string; key: string; value: string }) => fakeRow(variable.id, variable.key, variable.value),
      insertBefore: (node: FakeRow, before: FakeRow | null) => {
        if (rows.includes(node)) rows.splice(rows.indexOf(node), 1);
        rows.splice(before ? rows.indexOf(before) : rows.length, 0, node);
      },
    }));
    const [host, stale, draft] = [fakeRow('v1', 'host', 'a'), fakeRow('v2', 'old', 'b'), fakeRow('v3', '', 'typing')];
    rows.push(host, stale, draft);
    const load = (variables: unknown[], token: string) => vm.runInContext(
      `setEnvironmentEditorData('env-a', 'Env A', ${JSON.stringify(variables)}, '${token}', 'environment')`, context);

    // 다른 곳에서 바뀐 행만 교체하고, 같은 행과 키를 아직 입력하지 않은 행은 그대로 둔다.
    load([{ id: 'v4', key: 'added', value: 'n' }, { id: 'v1', key: 'host', value: 'a' }], 'view-2');
    assert.deepStrictEqual(rows.map((item) => item.dataset.variableId), ['v4', 'v1', 'v3']);
    assert.strictEqual(rows[1], host);
    assert.strictEqual(rows[2], draft);
    assert.deepStrictEqual(messages, [], 'refresh must not save an intermediate list');

    // 저장을 기다리는 입력은 되돌아온 이전 값으로 덮지 않고 새 권한 토큰으로 저장한다.
    host.inputs['.js-env-value'].value = 'a-typed';
    vm.runInContext('envSaveTimer = 99', context);
    load([{ id: 'v4', key: 'added', value: 'n' }, { id: 'v1', key: 'host', value: 'a' }], 'view-3');
    assert.strictEqual(rows[1].inputs['.js-env-value'].value, 'a-typed');
    vm.runInContext('envAutoSave()', context);
    assert.strictEqual((messages[0] as { scopeToken: string }).scopeToken, 'view-3');

    // 저장 대기 중에도 고치지 않은 행의 외부 변경·추가·삭제는 반영하고, 양쪽에서 고친 행은 이전 기준과 함께 보낸다.
    host.inputs['.js-env-value'].value = 'mine';
    vm.runInContext('envSaveTimer = 99', context);
    load([{ id: 'v1', key: 'host', value: 'theirs' }, { id: 'v5', key: 'new', value: '1' }], 'view-3b');
    assert.deepStrictEqual(rows.map((item) => item.inputs['.js-env-value'].value), ['mine', '1', 'typing']);
    assert.strictEqual(rows[0], host);
    vm.runInContext('envAutoSave()', context);
    const sent = messages[messages.length - 1] as unknown as { variables: Array<{ value: string }>; baseVariables: Array<{ id: string; value: string }> };
    assert.deepStrictEqual(Array.from(sent.variables, ({ value }) => value), ['mine', '1']);
    assert.strictEqual(sent.baseVariables.find(({ id }) => id === 'v1')?.value, 'a-typed');

    // 삭제한 행은 기준 목록에 남겨 보내 host가 다른 창에서 추가한 행으로 보지 않게 한다.
    rows.splice(1, 1);
    vm.runInContext('envAutoSave()', context);
    const deleted = messages[messages.length - 1] as unknown as typeof sent;
    assert.strictEqual(deleted.variables.length, 1);
    assert.ok(deleted.baseVariables.some(({ id }) => id === 'v5'));

    // 저장 대기 중이 아니면 외부 변경을 반영한다.
    load([{ id: 'v1', key: 'host', value: 'external' }], 'view-4');
    assert.strictEqual(rows[0].inputs['.js-env-value'].value, 'external');

    // 저장을 기다리는 중에 다른 환경이나 workspace 변수로 바뀌면 이전 환경에 저장하고 새 목록과 섞지 않는다.
    vm.runInContext("renderEnvironmentVariableRows = replaceRows", Object.assign(context, {
      replaceRows: (variables: Array<{ id: string; key: string; value: string }>) => {
        rows.splice(0, rows.length, ...variables.map((variable) => fakeRow(variable.id, variable.key, variable.value)));
      },
    }));
    for (const [envId, scope] of [['env-b', 'environment'], [null, 'workspace']] as const) {
      const previous = vm.runInContext('editingEnvId', context) as string;
      rows[0].inputs['.js-env-value'].value = 'pending edit';
      vm.runInContext('envSaveTimer = 99', context);
      const list = [{ id: `row-${scope}`, key: 'only', value: scope }];
      vm.runInContext(`setEnvironmentEditorData(${JSON.stringify(envId)}, 'Next', ${JSON.stringify(list)}, 'next-${scope}', '${scope}')`, context);
      const flushed = messages[messages.length - 1] as unknown as typeof sent & { envId: string };
      assert.strictEqual(flushed.envId, previous);
      assert.strictEqual(flushed.variables[0].value, 'pending edit');
      assert.deepStrictEqual(rows.map((item) => item.inputs['.js-env-value'].value), [scope]);
      vm.runInContext('envAutoSave()', context);
      const next = messages[messages.length - 1] as unknown as typeof sent;
      assert.deepStrictEqual(Array.from(next.baseVariables, ({ id }) => id), [`row-${scope}`]);
    }
  });
});
