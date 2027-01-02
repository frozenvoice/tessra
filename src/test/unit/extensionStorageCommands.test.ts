import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Module = require('module');
import type { activate } from '../../extension';
import type { Collection, CollectionItem, Environment, HistoryEntry } from '../../models/types';
import type { StorageService } from '../../services/StorageService';

type Notice = { kind: 'info' | 'warning' | 'error'; message: string };

// 실제 StorageService와 트리 provider를 activate()로 연결하고 VS Code 대화상자만 대체한다.
describe('Extension storage commands', () => {
  let directory: string;
  let files: string;
  let settings: { workspaceProfile: string };
  let commands: Map<string, (...args: unknown[]) => unknown>;
  let notices: Notice[];
  let storage: StorageService;
  let other: StorageService;
  let restoreModules: () => void;
  let selectedFiles: string[];
  let onConfirm: () => void;
  let beforeRead: () => void;
  let quickPicks: Array<(items: Array<{ profileName?: string; label: string }>) => unknown>;
  let inputs: string[];
  let validateInput: ((value: string) => string | undefined) | undefined;
  let configListeners: Array<(event: { affectsConfiguration(key: string): boolean }) => void>;
  let focusWindow: (state: { focused: boolean }) => void;
  let configUpdate: (key: string, value: string) => Promise<void>;
  let panel: { flushes: number; reloads: number; opened: unknown[] };

  const collectIds = (collections: Collection[]) => {
    const ids: Record<'collection' | 'item' | 'request', string[]> = { collection: [], item: [], request: [] };
    const visit = (item: CollectionItem): void => {
      ids.item.push(item.id);
      if (item.request) { ids.request.push(item.request.id); }
      (item.children ?? []).forEach(visit);
    };
    for (const collection of collections) { ids.collection.push(collection.id); collection.items.forEach(visit); }
    return ids;
  };
  const assertUniqueIds = (collections: Collection[]) => {
    for (const [kind, ids] of Object.entries(collectIds(collections))) {
      assert.strictEqual(new Set(ids).size, ids.length, `${kind} IDs must be unique: ${ids.join(', ')}`);
    }
  };
  const messages = (kind: Notice['kind']) => notices.filter(notice => notice.kind === kind).map(notice => notice.message);
  const writeInput = (name: string, contents: unknown): string => {
    const filePath = path.join(files, name);
    fs.writeFileSync(filePath, typeof contents === 'string' ? contents : JSON.stringify(contents), 'utf8');
    return filePath;
  };
  const run = async (name: string, ...args: unknown[]) => { await commands.get(`tessra.${name}`)!(...args); };

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-extension-storage-'));
    files = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-extension-input-'));
    settings = { workspaceProfile: 'default' };
    commands = new Map(); notices = []; selectedFiles = []; quickPicks = []; inputs = []; configListeners = [];
    onConfirm = () => {}; beforeRead = () => {};
    panel = { flushes: 0, reloads: 0, opened: [] };
    configUpdate = async (key, value) => {
      if (key === 'workspaceProfile') { settings.workspaceProfile = value; }
      configListeners.forEach(listener => listener({ affectsConfiguration: name => name === `tessra.${key}` }));
    };
    const notify = (kind: Notice['kind']) => (message: string, options?: unknown, ...actions: string[]) => {
      notices.push({ kind, message });
      if (options && typeof options === 'object') { onConfirm(); return Promise.resolve(actions[0]); }
      return Promise.resolve(undefined);
    };
    const treeView = () => ({ dispose() {} });
    const api = {
      workspace: {
        getConfiguration: () => ({
          get: (key: string, fallback: unknown) => key === 'workspaceProfile' ? settings.workspaceProfile : fallback,
          inspect: () => undefined,
          update: (key: string, value: string) => configUpdate(key, value),
        }),
        fs: { readFile: async (uri: { fsPath: string }) => { beforeRead(); return fs.promises.readFile(uri.fsPath); } },
        onDidChangeConfiguration: (listener: typeof configListeners[number]) => { configListeners.push(listener); return { dispose() {} }; },
      },
      window: {
        createTreeView: treeView,
        onDidChangeWindowState: (listener: typeof focusWindow) => { focusWindow = listener; return { dispose() {} }; },
        createStatusBarItem: () => ({ show() {}, dispose() {} }),
        registerWebviewPanelSerializer: () => ({ dispose() {} }),
        showErrorMessage: notify('error'), showWarningMessage: notify('warning'), showInformationMessage: notify('info'),
        showOpenDialog: async () => selectedFiles.map(fsPath => ({ fsPath })),
        showQuickPick: async (items: never[]) => quickPicks.shift()?.(items),
        showInputBox: async (options?: { validateInput?(value: string): string | undefined }) => {
          validateInput = options?.validateInput; return inputs.shift();
        },
      },
      commands: {
        registerCommand: (name: string, callback: (...args: unknown[]) => unknown) => { commands.set(name, callback); return { dispose() {} }; },
        executeCommand: async () => undefined,
      },
      env: { clipboard: { writeText() {} } },
      EventEmitter: class { private listeners: Array<(value: unknown) => void> = [];
        event = (listener: (value: unknown) => void) => { this.listeners.push(listener); return { dispose() {} }; };
        fire(value: unknown) { this.listeners.forEach(listener => listener(value)); } },
      TreeItem: class {}, ThemeIcon: class {}, ThemeColor: class {}, DataTransferItem: class {},
      TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
      ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 }, StatusBarAlignment: { Left: 1 },
    };
    const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
    const originalLoad = loader._load;
    const cached = new Map(Object.entries(require.cache));
    loader._load = function(name, ...args) {
      if (name === 'vscode') { return api; }
      if (name === './panels/RequestPanel') {
        return { RequestPanel: class {
          static show() {}
          static async flushCurrentPanelState() { panel.flushes++; }
          static reloadCurrentPanelForStorageChange() { panel.reloads++; }
          static currentPanel = { updateActiveEnv() {}, loadRequest: (request: unknown) => panel.opened.push(request),
            loadEnvironment: async (env: unknown) => { panel.opened.push(env); }, runCollection: (...input: unknown[]) => panel.opened.push(input) };
        } };
      }
      if (name === './panels/GuidePanel') { return { GuidePanel: { show() {}, refreshCurrentPanel() {} } }; }
      return originalLoad.call(this, name, ...args);
    };
    for (const key of cached.keys()) {
      if (/[\\/](services|providers)[\\/]/.test(key) || /[\\/]extension\.js$/.test(key)) { delete require.cache[key]; }
    }
    restoreModules = () => {
      loader._load = originalLoad;
      for (const key of Object.keys(require.cache)) { if (!cached.has(key)) { delete require.cache[key]; } }
      for (const [key, value] of cached) { require.cache[key] = value; }
    };
    const { activate: activateExtension } = require('../../extension') as { activate: typeof activate };
    const context = { globalStorageUri: { fsPath: directory }, subscriptions: [], secrets: {}, extension: { packageJSON: {} } };
    activateExtension(context as unknown as Parameters<typeof activate>[0]);
    const Storage = require('../../services/StorageService').StorageService as typeof StorageService;
    storage = new Storage(context as never);
    other = new Storage(context as never);
  });

  afterEach(() => {
    restoreModules();
    fs.rmSync(directory, { recursive: true, force: true });
    fs.rmSync(files, { recursive: true, force: true });
  });

  const postman = () => ({ info: { _postman_id: 'shared', name: 'Repeated' }, item: [
    { id: 'folder', name: 'Folder', item: [{ id: 'request', name: 'Nested', request: { method: 'GET', url: 'https://example.test/' } }] },
  ] });
  const tessra = () => ({ id: 'shared', name: 'Repeated', items: [
    { id: 'folder', type: 'folder', name: 'Folder', children: [
      { id: 'request', type: 'request', name: 'Nested', request: { id: 'http', name: 'Nested', method: 'GET', url: 'https://example.test/' } },
    ] },
    { id: 'request', type: 'request', name: 'Same ID in file', request: { id: 'http', name: 'Same', method: 'GET', url: 'https://example.test/two' } },
  ] });

  for (const [format, document] of [['Postman', postman], ['Tessra', tessra]] as const) {
    it(`keeps both copies editable after importing the same ${format} collection twice`, async () => {
      selectedFiles = [writeInput('collection.json', document())];
      await run('importCollection');
      const first = storage.getCollections()[0];
      await run('importCollection');
      const saved = storage.getCollections();
      assert.strictEqual(saved.length, 2);
      assertUniqueIds(saved);
      assert.strictEqual(saved[0].id, 'shared', 'the first import keeps its original ID');
      assert.deepStrictEqual(saved[0], first);
      inputs = ['Renamed'];
      await run('rename', { kind: 'collection', collection: saved[1] });
      assert.deepStrictEqual(storage.getCollections().map(collection => collection.name), ['Repeated', 'Renamed']);
      await run('delete', { kind: 'collection', collection: saved[0] });
      assert.deepStrictEqual(storage.getCollections().map(collection => collection.name), ['Renamed']);
    });
  }

  it('reports Postman authentication and container scripts that could not be imported', async () => {
    const request = (name: string) => ({ name, request: { method: 'GET', url: 'https://example.test/', auth: { type: 'awsv4' } } });
    selectedFiles = [writeInput('collection.json', { info: { name: 'Partial' },
      event: [{ listen: 'test', script: { exec: ['pm.test("x")'] } }],
      item: ['a', 'b', 'c', 'd', 'e', 'f'].map(request) })];
    await run('importCollection');
    assert.strictEqual(storage.getCollections().length, 1);
    const [auth, scripts, ...others] = messages('warning');
    assert.match(auth, /a \(awsv4\), .*e \(awsv4\) \+1$/);
    assert.match(scripts, /Partial$/);
    assert.deepStrictEqual(others, []);
  });

  it('gives a repeated Postman environment its own ID when imported with collections', async () => {
    selectedFiles = [writeInput('environment.json', { id: 'env', name: 'Shared env', values: [{ key: 'host', value: 'x', enabled: true }] })];
    await run('importCollection');
    await run('importCollection');
    const ids = storage.getEnvironments().map(environment => environment.id);
    assert.strictEqual(ids.length, 2);
    assert.strictEqual(ids[0], 'env');
    assert.notStrictEqual(ids[1], 'env');
  });

  it('keeps collections another window saved while the import file was being read', async () => {
    selectedFiles = [writeInput('collection.json', tessra())];
    beforeRead = () => other.saveCollections([{ id: 'other', name: 'Other window', items: [] }]);
    await run('importCollection');
    assert.deepStrictEqual(storage.getCollections().map(collection => collection.name), ['Other window', 'Repeated']);
  });

  it('does not import into a profile that became active while files were read', async () => {
    selectedFiles = [writeInput('collection.json', tessra())];
    beforeRead = () => { settings.workspaceProfile = 'next'; };
    await run('importCollection');
    assert.deepStrictEqual(storage.getCollections(), []);
    settings.workspaceProfile = 'default';
    assert.deepStrictEqual(storage.getCollections(), []);
    assert.strictEqual(messages('warning').length, 1);
  });

  const variableId = '11111111-1111-4111-8111-111111111111';
  const secretId = '22222222-2222-4222-8222-222222222222';
  for (const reference of ['secretRef', 'secretPendingRef'] as const) {
    it(`never restores plaintext over a ${reference} saved while the .env confirmation is open`, async () => {
      const plain: Environment = { id: 'env', name: 'Existing', variables: [{ id: variableId, key: 'token', value: 'plain-text', enabled: true }] };
      storage.saveEnvironments([plain]);
      const value = reference === 'secretPendingRef' ? 'plain-text' : '';
      onConfirm = () => other.saveEnvironments([{ ...plain, variables: [{ ...plain.variables[0], value, [reference]: { id: secretId } }] },
        { id: 'added', name: '.env', variables: [] }]);
      selectedFiles = [writeInput('.env', 'HOST=example.test\n')];
      await run('importEnvironment');
      const saved = storage.getEnvironments();
      assert.deepStrictEqual(saved[0].variables[0][reference], { id: secretId });
      if (reference === 'secretRef') {
        assert.ok(!fs.readFileSync(path.join(directory, 'environments.json'), 'utf8').includes('plain-text'));
      }
      assert.deepStrictEqual(saved.map(environment => environment.variables.map(variable => variable.key)), [['token'], [], ['HOST']]);
      assert.strictEqual(new Set(saved.map(environment => environment.name)).size, 3, 'names are resolved against the latest file');
    });
  }

  it('keeps concurrent environment edits when a Postman environment file is read', async () => {
    beforeRead = () => other.saveEnvironments([{ id: 'other', name: 'Other', variables: [] }]);
    selectedFiles = [writeInput('postman.json', { name: 'Imported', values: [{ key: 'a', value: 'b', enabled: true }] })];
    await run('importEnvironment');
    assert.deepStrictEqual(storage.getEnvironments().map(environment => environment.name), ['Other', 'Imported']);
  });

  it('aborts an environment import when the profile changes behind the confirmation', async () => {
    onConfirm = () => { settings.workspaceProfile = 'next'; };
    selectedFiles = [writeInput('.env', 'HOST=example.test\n')];
    await run('importEnvironment');
    assert.deepStrictEqual(storage.getEnvironments(), []);
    settings.workspaceProfile = 'default';
    assert.deepStrictEqual(storage.getEnvironments(), []);
    assert.strictEqual(messages('warning').length, 1);
  });

  it('does not replace a profile that became active behind the backup confirmation', async () => {
    storage.saveCollections([{ id: 'c', name: 'Backed up', items: [] }]);
    selectedFiles = [writeInput('backup.json', storage.exportWorkspaceBackup('1.3.0'))];
    settings.workspaceProfile = 'next';
    storage.saveCollections([{ id: 'n', name: 'Next', items: [] }]);
    settings.workspaceProfile = 'default';
    onConfirm = () => { settings.workspaceProfile = 'next'; };
    await run('importWorkspaceBackup');
    assert.deepStrictEqual(storage.getCollections().map(({ name }) => name), ['Next']);
    assert.deepStrictEqual([messages('info').length, messages('warning').length], [0, 2]);

    settings.workspaceProfile = 'default'; onConfirm = () => {};
    await run('importWorkspaceBackup');
    assert.strictEqual(messages('info').length, 1, 'an unchanged profile still imports');
  });

  it('follows a profile renamed in another window and lets the old name be created again', async () => {
    settings.workspaceProfile = 'team';
    storage.saveCollections([{ id: 'c', name: 'Shared', items: [] }]);
    other.renameWorkspaceProfile('team', 'platform');
    focusWindow({ focused: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(settings.workspaceProfile, 'platform');
    assert.deepStrictEqual(storage.listProfiles(), ['default', 'platform']);
    assert.strictEqual(messages('info').length, 1);
    focusWindow({ focused: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(messages('info').length, 1, 'only announced once');

    quickPicks = [items => items.find(({ profileName }) => profileName === '__create__')];
    inputs = ['team'];
    await run('changeWorkspaceProfile');
    assert.strictEqual(settings.workspaceProfile, 'team');
    assert.deepStrictEqual(storage.getCollections(), []);
    assert.deepStrictEqual(storage.listProfiles(), ['default', 'platform', 'team']);
    assert.strictEqual(validateInput!('next'), undefined);
    assert.strictEqual(validateInput!('platform'), undefined, 'an existing profile can still be opened by name');
    assert.match(validateInput!('a/b')!, /invalid characters/i);
  });

  const history = (id: string, pinned = false): HistoryEntry => ({ id, pinned, timestamp: 1, response: null,
    request: { id: '', name: id, method: 'GET', url: 'https://example.test', headers: [], params: [], body: '', bodyType: 'none', auth: { type: 'none' } } });

  it('clears only the history entries that were confirmed', async () => {
    storage.saveHistory([history('old'), history('kept', true), history('pinned-later')]);
    onConfirm = () => { other.addHistoryEntry(history('new')); other.setHistoryPin('pinned-later', true); };
    await run('clearHistory');
    assert.deepStrictEqual(storage.getHistory().map(entry => entry.id), ['new', 'kept', 'pinned-later']);
  });

  const renameProfile = async (from: string, to: string) => {
    quickPicks = [items => items.find(item => item.profileName === '__rename__'), items => items.find(item => item.label === from)];
    inputs = [to];
    await run('changeWorkspaceProfile');
  };
  const profileNames = () => fs.readdirSync(path.join(directory, 'profiles')).map(name =>
    JSON.parse(fs.readFileSync(path.join(directory, 'profiles', name, 'profile.json'), 'utf8')).name);

  it('restores the original profile when saving the renamed setting fails', async () => {
    settings.workspaceProfile = 'alpha';
    storage.saveCollections([{ id: 'c', name: 'Alpha', items: [] }]);
    configUpdate = async () => { throw new Error('Synthetic settings failure'); };
    await renameProfile('alpha', 'beta');
    assert.deepStrictEqual(messages('error'), ['Synthetic settings failure']);
    assert.deepStrictEqual(profileNames(), ['alpha']);
    assert.deepStrictEqual(storage.getCollections().map(collection => collection.name), ['Alpha']);
  });

  it('does not recreate the old folder after an active profile rename', async () => {
    settings.workspaceProfile = 'alpha';
    storage.saveCollections([{ id: 'c', name: 'Alpha', items: [] }]);
    await renameProfile('alpha', 'beta');
    assert.strictEqual(settings.workspaceProfile, 'beta');
    assert.strictEqual(panel.reloads, 1);
    assert.deepStrictEqual(profileNames(), ['beta']);
    assert.deepStrictEqual(storage.getCollections().map(collection => collection.name), ['Alpha']);
  });

  const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../package.json'), 'utf8')) as {
    contributes: { commands: Array<{ command: string }>; menus: Record<string, Array<{ command: string; when?: string }>> };
  };
  const argumentCommands = ['copyAsCurl', 'createFolder', 'delete', 'deleteEnvironment', 'deletePinnedHistory', 'duplicateRequest',
    'editEnvironment', 'pinHistory', 'rename', 'renameEnvironment', 'runCollection', 'saveRequestAs', 'setActiveEnvironment', 'unpinHistory'];

  it('hides exactly the commands that cannot run without a tree item from the Command Palette', () => {
    const hidden = (manifest.contributes.menus.commandPalette ?? []).filter(entry => entry.when === 'false').map(entry => entry.command);
    assert.deepStrictEqual([...hidden].sort(), argumentCommands.map(name => `tessra.${name}`).sort());
    // 항목 메뉴에만 있는 새 명령을 추가하면 팔레트 표시 여부를 명시적으로 결정하게 한다.
    const menus = manifest.contributes.menus;
    const itemOnly = new Set(menus['view/item/context'].map(entry => entry.command));
    for (const entry of menus['view/title']) { itemOnly.delete(entry.command); }
    const runsWithoutItem = ['tessra.exportCollection', 'tessra.exportEnvironment', 'tessra.deactivateEnvironment'];
    for (const command of itemOnly) {
      assert.ok(hidden.includes(command) || runsWithoutItem.includes(command), `${command} needs a Command Palette decision`);
    }
  });

  for (const name of [...argumentCommands, 'loadFromHistory', 'loadFromCollection', 'onEnvironmentClick']) {
    for (const [label, args] of [['no argument', []], ['an unrelated argument', [{}]]] as const) {
      it(`explains that ${name} needs a tree item when it receives ${label}`, async () => {
        await run(name, ...args);
        assert.deepStrictEqual(messages('error'), []);
        assert.strictEqual(messages('info').length, 1);
        assert.deepStrictEqual(panel.opened, []);
      });
    }
  }
});
