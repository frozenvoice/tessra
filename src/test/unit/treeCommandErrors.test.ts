import * as assert from 'assert';
import Module = require('module');
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { activate } from '../../extension';
import type { StorageService } from '../../services/StorageService';

describe('Tree command error delivery', () => {
  const commandNames = ['createCollection', 'createFolder', 'rename', 'delete', 'duplicateRequest',
    'saveRequestAs', 'createEnvironment', 'renameEnvironment', 'deleteEnvironment'];
  let commands: Map<string, (...args: unknown[]) => unknown>;
  let notices: string[];
  let directory: string;
  let failure: Error | undefined;
  let pendingMutation: Promise<void> | undefined;
  let restoreModules: () => void;
  let storage: StorageService;
  let readStorage: boolean;
  let refreshedEnvironments: Array<string | null>;

  beforeEach(() => {
    commands = new Map();
    notices = [];
    failure = undefined;
    pendingMutation = undefined;
    readStorage = false;
    refreshedEnvironments = [];
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-tree-command-'));
    const mutate = () => {
      pendingMutation = Promise.resolve().then(() => {
        if (failure) { throw failure; }
        if (readStorage) { storage.getCollections(); }
      });
      // 관찰용 rejection handler로 구버전의 미처리 Promise가 테스트 호스트를 종료하지 않게 한다.
      void pendingMutation.catch(() => undefined);
      return pendingMutation;
    };
    class CollectionProvider {
      constructor(actualStorage: StorageService) { storage = actualStorage; }
      visibleCollectionCount = 0;
      totalCollectionCount = 0;
      filterText = '';
      onDidChangeTreeData() {}
      createCollection = mutate;
      createFolder = mutate;
      rename = mutate;
      delete = mutate;
      duplicate = mutate;
      saveAs = mutate;
    }
    class EnvironmentProvider {
      getActiveEnvironmentName() { return null; }
      onDidRestoreActiveEnvironment() {}
      createEnvironment = mutate;
      renameEnvironment = mutate;
      deleteEnvironment = mutate;
    }
    const api = {
      workspace: {
        getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback, inspect: () => undefined }),
        onDidChangeConfiguration: () => ({ dispose() {} }),
      },
      window: {
        createTreeView: () => ({ dispose() {} }), onDidChangeWindowState: () => ({ dispose() {} }),
        createStatusBarItem: () => ({ show() {}, dispose() {} }),
        registerWebviewPanelSerializer: () => ({ dispose() {} }),
        showErrorMessage: (message: string) => { notices.push(message); return Promise.resolve(undefined); },
      },
      commands: {
        registerCommand: (name: string, callback: (...args: unknown[]) => unknown) => {
          commands.set(name, callback);
          return { dispose() {} };
        },
      },
      StatusBarAlignment: { Left: 1 },
    };
    const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
    const originalLoad = loader._load;
    const cached = new Map(Object.entries(require.cache));
    const extensionPath = require.resolve('../../extension');
    loader._load = function(name, ...args) {
      if (name === 'vscode') { return api; }
      if (name === './panels/RequestPanel') {
        return { RequestPanel: class { static currentPanel = {
          updateActiveEnv: (name: string | null) => refreshedEnvironments.push(name),
        }; } };
      }
      if (name === './providers/CollectionTreeProvider') { return { CollectionTreeProvider: CollectionProvider }; }
      if (name === './providers/EnvironmentTreeProvider') { return { EnvironmentTreeProvider: EnvironmentProvider }; }
      if (name === './providers/HistoryTreeProvider') {
        return { HistoryTreeProvider: class { filterText = ''; getCounts() { return { total: 0, visible: 0 }; } } };
      }
      return originalLoad.call(this, name, ...args);
    };
    for (const key of cached.keys()) {
      if (key.includes(`${path.sep}services${path.sep}`) || key === extensionPath) { delete require.cache[key]; }
    }
    restoreModules = () => {
      loader._load = originalLoad;
      for (const key of Object.keys(require.cache)) {
        if (!cached.has(key)) { delete require.cache[key]; }
      }
      for (const [key, value] of cached) { require.cache[key] = value; }
    };
    const activateExtension: typeof activate = require('../../extension').activate;
    activateExtension({ globalStorageUri: { fsPath: directory }, subscriptions: [], secrets: {}, extension: { packageJSON: {} } } as unknown as Parameters<typeof activate>[0]);
  });

  afterEach(() => {
    restoreModules();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  for (const name of commandNames) {
    it(`delivers ${name} storage failures through its registered command`, async () => {
      failure = new Error('Workspace backup recovery is locked at isolated-fixture.lock');
      const command = commands.get(`tessra.${name}`)!;
      const completion = command(name.endsWith('Environment') ? { id: 'e', name: 'Fixture', variables: [] }
        : { kind: 'collection', collection: { id: 'c', name: 'Fixture', items: [] } });
      await completion;
      await pendingMutation?.catch(() => undefined);
      assert.deepStrictEqual(notices, [failure.message]);
      assert.deepStrictEqual(refreshedEnvironments, []);
    });
  }

  it('reports a real locked recovery directory through a tree command', async () => {
    fs.mkdirSync(path.join(directory, '.workspace-import-recovery.json.lock'));
    readStorage = true;
    await commands.get('tessra.createCollection')!();
    await pendingMutation?.catch(() => undefined);
    assert.strictEqual(notices.length, 1);
    assert.match(notices[0], /Workspace backup recovery is locked at/);
  });

  it('completes an ordinary deletion and its post-delete UI refresh without showing an error', async () => {
    await commands.get('tessra.deleteEnvironment')!({ id: 'e', name: 'Fixture', variables: [] });
    await pendingMutation;
    assert.deepStrictEqual(notices, []);
    assert.deepStrictEqual(refreshedEnvironments, [null]);
  });
});
