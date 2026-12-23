import * as assert from 'assert';
import { randomUUID } from 'crypto';
import Module = require('module');
import { KeyValue } from '../../models/types';
import { SecretVariableService } from '../../services/SecretVariableService';
import { SecretVariableError, SecretVariableScope } from '../../services/secretVariables';
import type { StorageService } from '../../services/StorageService';
import type { SecretVariableEditor } from '../../panels/requestPanel/SecretVariableEditor';

type EditorType = typeof import('../../panels/requestPanel/SecretVariableEditor').SecretVariableEditor;
let EditorCtor: EditorType;

describe('SecretVariableEditor authorization', () => {
  let lastInput: { value: string; password: boolean; prompt?: string; show(): void; hide(): void; dispose(): void;
    onDidAccept(handler: () => void): { dispose(): void }; onDidHide(handler: () => void): { dispose(): void }; accept(): void } | undefined;

  before(() => {
    const editorModulePath = require.resolve('../../panels/requestPanel/SecretVariableEditor');
    const cachedEditor = require.cache[editorModulePath];
    delete require.cache[editorModulePath];
    const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
    const original = loader._load;
    loader._load = function(request: unknown, ...args: unknown[]) {
      if (request !== 'vscode') { return original.apply(this, [request, ...args]); }
      return { workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) }, window: {
        createInputBox: () => {
          let accept: () => void = () => undefined; let hide: () => void = () => undefined;
          lastInput = { value: '', password: false, show() {}, hide() { hide(); }, dispose() {}, accept() { accept(); },
            onDidAccept(handler: () => void) { accept = handler; return { dispose() { accept = () => undefined; } }; },
            onDidHide(handler: () => void) { hide = handler; return { dispose() { hide = () => undefined; } }; } };
          return lastInput;
        },
      } };
    };
    try { EditorCtor = require('../../panels/requestPanel/SecretVariableEditor').SecretVariableEditor; }
    finally {
      loader._load = original;
      if (cachedEditor) { require.cache[editorModulePath] = cachedEditor; } else { delete require.cache[editorModulePath]; }
    }
  });

  function fixture(pending = false) {
    const variable: KeyValue = { id: randomUUID(), key: 'token', value: pending ? 'synthetic-pending-original' : '', enabled: true,
      ...(pending ? { secretPendingRef: { id: randomUUID() } } : { secretRef: { id: randomUUID() } }) };
    let rows: KeyValue[] = [variable]; let generation = 0; let stored = 'synthetic-secret-editor-value';
    let readGate: Promise<void> | undefined;
    const scope: SecretVariableScope = { profileName: 'default', profileId: randomUUID(), environmentId: 'env' };
    const messages: unknown[] = []; const changes: Array<string | null> = []; const conflicts: string[][] = [];
    const repository = { getVariables: () => structuredClone(rows), compareAndSave(_scope: SecretVariableScope, before: KeyValue[], next: KeyValue[]) {
      assert.deepStrictEqual(rows, before); rows = structuredClone(next);
    } };
    const service = new SecretVariableService({ async get() { if (readGate) { await readGate; } return stored; },
      async store(_key, value) { stored = value; }, async delete() { stored = ''; } }, repository);
    const storage = { getVariableScope: () => scope, ensureVariableIds: () => structuredClone(rows),
      getScopedVariables: repository.getVariables, compareAndSaveScopedVariables: repository.compareAndSave } as unknown as StorageService;
    const editor: SecretVariableEditor = new EditorCtor(storage, service, {
      captureExecutionContext: () => ({ profileName: scope.profileName, environmentId: scope.environmentId, generation, profileId: scope.profileId }),
      isExecutionContextCurrent: (context) => context.generation === generation,
      postMessage: (message) => { messages.push(message); }, variablesChanged: (id) => { changes.push(id); }, variablesConflicted: (keys) => { conflicts.push(keys); },
    });
    return { editor, scope, variable, rows: () => structuredClone(rows), replace: (next: KeyValue[]) => { rows = structuredClone(next); }, messages, changes, conflicts,
      invalidate: () => { generation++; editor.invalidate(); }, gate: (gate: Promise<void>) => { readGate = gate; } };
  }
  const code = (expected: string) => (error: unknown) => error instanceof SecretVariableError && error.code === expected;

  it('returns masked metadata and permits only exact scope tokens', async () => {
    const f = fixture(); const data = await f.editor.data('env');
    assert.strictEqual(data.variables[0].value, ''); assert.ok(!JSON.stringify(data).includes('synthetic-secret-editor-value'));
    await assert.rejects(f.editor.save({ envId: 'env', scopeToken: randomUUID(), variables: data.variables }), code('conflict'));
    await assert.rejects(f.editor.save({ envId: null, scopeToken: data.scopeToken, variables: data.variables }), code('conflict'));
    f.invalidate(); await assert.rejects(f.editor.save({ envId: 'env', scopeToken: data.scopeToken, variables: data.variables }), code('conflict'));
  });

  it('rejects secret value/ref mutation and removal through ordinary autosave', async () => {
    const f = fixture(); const data = await f.editor.data('env'); const original = f.rows();
    const save = (variables: unknown) => f.editor.save({ envId: 'env', scopeToken: data.scopeToken, variables });
    await assert.rejects(save([{ ...data.variables[0], value: '[secret]' }]), code('conflict'));
    await assert.rejects(save([{ ...data.variables[0], secretRef: { id: randomUUID() } }]), code('conflict'));
    await assert.rejects(save([]), code('conflict'));
    await assert.rejects(save([{ id: randomUUID(), key: 'foreign', value: '', enabled: true, secretRef: { id: randomUUID() } }]), code('conflict'));
    assert.deepStrictEqual(f.rows(), original);
  });

  it('renames pending row metadata while retaining its original recovery plaintext in host storage', async () => {
    const f = fixture(true); const data = await f.editor.data('env');
    assert.strictEqual(data.variables[0].value, '');
    await f.editor.save({ envId: 'env', scopeToken: data.scopeToken, variables: [{ ...data.variables[0], key: 'renamed', enabled: false }] });
    assert.strictEqual(f.rows()[0].key, 'renamed'); assert.strictEqual(f.rows()[0].enabled, false);
    assert.strictEqual(f.rows()[0].value, 'synthetic-pending-original');
    assert.deepStrictEqual(f.rows()[0].secretPendingRef, f.variable.secretPendingRef);
  });

  describe('edits made while another window saves the same list', () => {
    const plain = (key: string, value: string): KeyValue => ({ id: randomUUID(), key, value, enabled: true });
    async function shared() {
      const f = fixture(); const [host, port] = [plain('host', 'a'), plain('port', '1')];
      f.replace([f.variable, host, port]);
      const data = await f.editor.data('env');
      const [secret] = data.variables.map(({ id, key, value, enabled, secretRef }) => ({ id, key, value, enabled, secretRef }));
      const base = [secret, host, port];
      const save = (variables: KeyValue[]) => f.editor.save({ envId: 'env', scopeToken: data.scopeToken, variables, baseVariables: base });
      return { f, secret, host, port, base, save };
    }

    it('writes nothing for an untouched list and refreshes the outdated editor', async () => {
      const { f, base, port, host, save } = await shared();
      const elsewhere = [f.variable, { ...host, value: 'b' }, port, plain('added', 'x')];
      f.replace(elsewhere);
      await save(base);
      assert.deepStrictEqual(f.rows(), elsewhere);
      assert.deepStrictEqual([f.changes, f.conflicts], [['env'], []]);
    });

    it('applies only the rows changed here, including deletions and new rows', async () => {
      const { f, secret, host, port, save } = await shared();
      const [added, mine] = [plain('added', 'x'), plain('mine', 'y')];
      f.replace([f.variable, { ...host, value: 'b' }, added, port]);
      await save([{ ...secret, key: 'renamed' }, host, mine]);
      assert.deepStrictEqual(f.rows().map(({ key, value }) => [key, value]), [['renamed', ''], ['host', 'b'], ['added', 'x'], ['mine', 'y']]);
      assert.deepStrictEqual(f.rows()[0].secretRef, f.variable.secretRef);
      assert.deepStrictEqual(f.conflicts, []);
    });

    it('keeps the saved value and reports a row changed in both places', async () => {
      const { f, secret, host, port, save } = await shared();
      f.replace([f.variable, { ...host, value: 'theirs' }, port]);
      await save([secret, { ...host, value: 'mine' }, { ...port, value: '2' }]);
      assert.deepStrictEqual(f.rows().map(({ value }) => value), ['', 'theirs', '2']);
      assert.deepStrictEqual(f.conflicts, [['host']]);
    });

    it('never restores plaintext over a variable protected elsewhere, whether edited or deleted here', async () => {
      for (const edit of ['value', 'delete', 'none']) {
        const { f, secret, host, port, save } = await shared();
        const protectedHost = { id: host.id, key: 'host', value: '', enabled: true, secretRef: { id: randomUUID() } };
        f.replace([f.variable, protectedHost, port]);
        await save(edit === 'delete' ? [secret, port] : [secret, edit === 'value' ? { ...host, value: 'plain' } : host, port]);
        assert.deepStrictEqual(f.rows()[1], protectedHost);
        assert.strictEqual(f.conflicts.length, edit === 'none' ? 0 : 1);
      }
    });

    it('cannot introduce or alter a secret reference through the supplied base list', async () => {
      const { f, host, port, save, secret } = await shared(); const before = f.rows();
      const forged = { ...plain('forged', ''), secretRef: { id: randomUUID() } };
      await assert.rejects(save([secret, host, port, forged]), code('conflict'));
      await assert.rejects(save([host, port]), code('conflict'));
      const token = (await f.editor.data('env')).scopeToken;
      await f.editor.save({ envId: 'env', scopeToken: token, variables: [secret, host, port, { ...forged, key: 'x' }], baseVariables: [secret, host, port, forged] });
      assert.deepStrictEqual(f.rows(), before);
    });
  });

  it('suppresses explicit reveal completion after profile generation invalidation', async () => {
    const f = fixture(); const data = await f.editor.data('env');
    let release!: () => void; f.gate(new Promise<void>((resolve) => { release = resolve; }));
    const action = f.editor.action({ envId: 'env', scopeToken: data.scopeToken, variableId: f.variable.id!, action: 'reveal', revealRequestId: randomUUID() });
    await Promise.resolve(); f.invalidate(); release(); await action;
    assert.deepStrictEqual(f.messages, []);
  });

  it('allows reveal only for the currently displayed editor and exact reveal request ID', async () => {
    const f = fixture(); const old = await f.editor.data('env'); const current = await f.editor.data('env');
    await assert.rejects(f.editor.action({ envId: 'env', scopeToken: old.scopeToken, variableId: f.variable.id!, action: 'reveal', revealRequestId: randomUUID() }), code('conflict'));
    await assert.rejects(f.editor.action({ envId: 'env', scopeToken: current.scopeToken, variableId: f.variable.id!, action: 'reveal', revealRequestId: 'invalid' }), code('conflict'));
    const requestId = randomUUID(); await f.editor.action({ envId: 'env', scopeToken: current.scopeToken, variableId: f.variable.id!, action: 'reveal', revealRequestId: requestId });
    assert.deepStrictEqual(f.messages, [{ type: 'secretVariableRevealed', envId: 'env', variableId: f.variable.id!, value: 'synthetic-secret-editor-value',
      scopeToken: current.scopeToken, revealRequestId: requestId }]);
  });

  it('invalidates native password input on profile switch without persisting a replacement', async () => {
    const f = fixture(); const data = await f.editor.data('env'); const before = f.rows();
    const action = f.editor.action({ envId: 'env', scopeToken: data.scopeToken, variableId: f.variable.id!, action: 'set' });
    await Promise.resolve(); assert.ok(lastInput); assert.strictEqual(lastInput!.password, true);
    lastInput!.value = 'synthetic-new-input'; f.invalidate(); await action;
    assert.deepStrictEqual(f.rows(), before); assert.deepStrictEqual(f.changes, []);
  });
});
