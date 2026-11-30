import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Module = require('module');
import type { Collection, CollectionItem } from '../../models/types';
import type { CollectionTreeProvider } from '../../providers/CollectionTreeProvider';
import type { EnvironmentTreeProvider } from '../../providers/EnvironmentTreeProvider';
import type { StorageService } from '../../services/StorageService';

describe('Collection tree mutations', () => {
  let storage: StorageService;
  let tree: CollectionTreeProvider;
  let environments: EnvironmentTreeProvider;
  let directory: string;
  let profile: string;
  let onNamePrompt: () => void;
  const notices: string[] = [];
  const folder: CollectionItem = { id: 'from', name: 'From', type: 'folder', children: [] };
  const initial: Collection = { id: 'c', name: 'Original', items: [folder] };
  const save = () => tree.saveRequest({ url: 'https://example.test/', method: 'GET', headers: [], params: [],
    body: '', bodyType: 'none', auth: { type: 'none' } });
  const copy = () => tree.saveAs({ kind: 'folder', item: folder, collectionId: initial.id });

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-collection-tree-'));
    profile = 'default';
    onNamePrompt = () => {};
    notices.length = 0;
    const api = {
      workspace: { getConfiguration: () => ({ get: (key: string, fallback: unknown) =>
        key === 'workspaceProfile' ? profile : fallback }) },
      EventEmitter: class { fire() {} },
      window: {
        showQuickPick: async (picks: unknown[]) => picks[0],
        showInputBox: async () => { onNamePrompt(); return 'Saved'; },
        showWarningMessage: (_message: string, _options?: unknown, action?: string) => {
          if (action) { onNamePrompt(); }
          return action;
        },
        showInformationMessage: (message: string) => notices.push(message),
      },
    };
    const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
    const original = loader._load;
    const paths = ['../../services/StorageService', '../../providers/CollectionTreeProvider',
      '../../providers/EnvironmentTreeProvider', '../../services/LocalizationService'];
    const previous = paths.map(p => require.cache[require.resolve(p)]);
    try {
      loader._load = function(name, ...args) {
        return name === 'vscode' ? api : original.call(this, name, ...args);
      };
      for (const p of paths) { delete require.cache[require.resolve(p)]; }
      storage = new (require(paths[0]).StorageService)({ globalStorageUri: { fsPath: directory } });
      tree = new (require(paths[1]).CollectionTreeProvider)(storage);
      environments = new (require(paths[2]).EnvironmentTreeProvider)(storage);
    } finally {
      loader._load = original;
      paths.forEach((p, i) => {
        if (previous[i]) { require.cache[require.resolve(p)] = previous[i]; }
        else { delete require.cache[require.resolve(p)]; }
      });
    }
    storage.saveCollections([initial]);
  });

  afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

  for (const operation of ['create', 'createFolder', 'rename', 'delete'] as const) {
    it(`cancels a collection ${operation} dialog when its profile changes`, async () => {
      const node = { kind: 'collection' as const, collection: initial };
      onNamePrompt = () => { profile = 'another'; storage.saveCollections([initial]); };
      if (operation === 'create') { await tree.createCollection(); }
      else if (operation === 'createFolder') { await tree.createFolder(node); }
      else { await tree[operation](node); }
      assert.deepStrictEqual(storage.getCollections(), [initial]);
    });
  }

  for (const operation of ['createEnvironment', 'renameEnvironment', 'deleteEnvironment'] as const) {
    it(`cancels a pending ${operation} after switching to a profile with matching IDs`, async () => {
      const environment = { id: 'e', name: 'Environment', variables: [] };
      storage.saveEnvironments([environment]);
      onNamePrompt = () => { profile = 'another'; storage.saveEnvironments([environment]); };
      await environments[operation](environment);
      assert.deepStrictEqual(storage.getEnvironments(), [environment]);
    });
  }

  it('keeps dragged items when the drop target disappeared after the tree was rendered', () => {
    const target = { ...initial, id: 'removed' };
    tree.handleDrop({ kind: 'collection', collection: target }, { get: () => ({ value: [folder.id] }) } as never);
    assert.deepStrictEqual(storage.getCollections()[0].items.map(i => i.id), [folder.id]);
  });

  for (const [action, run] of [['save', save], ['copy', copy]] as const) {
    it(`preserves other edits made while the ${action} dialog was open`, async () => {
      onNamePrompt = () => storage.saveCollections([{ ...initial, name: 'Renamed' }]);
      await run();
      const [result] = storage.getCollections();
      assert.strictEqual(result.name, 'Renamed');
      assert.deepStrictEqual(result.items.map(i => i.name), ['From', 'Saved']);
    });

    it(`does not resurrect a removed ${action} destination or announce a save`, async () => {
      onNamePrompt = () => storage.saveCollections([]);
      await run();
      assert.deepStrictEqual(storage.getCollections(), []);
      assert.deepStrictEqual(notices, []);
    });

    it(`discards a pending ${action} after a profile switch even when both have the same collection ID`, async () => {
      onNamePrompt = () => {
        profile = 'another';
        storage.saveCollections([{ ...initial, name: 'Other profile' }]);
      };
      await run();
      const [other] = storage.getCollections();
      assert.strictEqual(other.name, 'Other profile');
      assert.deepStrictEqual(other.items.map(i => i.id), [folder.id]);
      assert.deepStrictEqual(notices, []);
    });
  }
});
