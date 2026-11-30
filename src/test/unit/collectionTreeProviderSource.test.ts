import * as assert from 'assert';
import Module = require('module');
import type { Collection, CollectionItem } from '../../models/types';
import type { CollectionTreeProvider } from '../../providers/CollectionTreeProvider';

describe('Collection request names', () => {
  let collections: Collection[];
  let provider: CollectionTreeProvider;
  let item: CollectionItem;

  beforeEach(() => {
    item = { id: 'item', type: 'request', name: 'Original', request: {
      id: 'request', name: 'Original', method: 'GET', url: 'https://example.test',
      headers: [], params: [], body: '', bodyType: 'none', auth: { type: 'none' },
    } };
    collections = [{ id: 'collection', name: 'Collection', items: [structuredClone(item)] }];
    const storage = {
      getCollections: () => structuredClone(collections),
      saveCollections: (next: Collection[]) => { collections = structuredClone(next); },
      getWorkspaceProfileId: () => 'profile',
    };
    const vscode = { EventEmitter: class { fire() {} },
      workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) },
      window: { showInputBox: async () => 'Updated', showQuickPick: async (options: unknown[]) => options[0],
        showInformationMessage() {} } };
    const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
    const load = loader._load;
    const modules = ['../../providers/CollectionTreeProvider', '../../services/LocalizationService'].map(file => require.resolve(file));
    const previous = modules.map(file => require.cache[file]);
    try {
      loader._load = function(name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
      for (const file of modules) { delete require.cache[file]; }
      provider = new (require(modules[0]).CollectionTreeProvider)(storage);
    } finally {
      loader._load = load;
      modules.forEach((file, i) => {
        if (previous[i]) { require.cache[file] = previous[i]; } else { delete require.cache[file]; }
      });
    }
  });

  for (const action of ['rename', 'duplicate', 'saveAs'] as const) {
    it(`persists matching item and request names after ${action}`, async () => {
      await provider[action]({ kind: 'request', collectionId: 'collection', item });
      const names = collections[0].items.map(row => [row.name, row.request?.name]);
      if (action === 'rename') {
        assert.deepStrictEqual(names, [['Updated', 'Updated']]);
      } else {
        const expected = action === 'duplicate' ? 'Original Copy' : 'Updated';
        assert.deepStrictEqual(names, [['Original', 'Original'], [expected, expected]]);
        assert.notStrictEqual(collections[0].items[1].request?.id, item.request?.id);
      }
    });
  }
});
