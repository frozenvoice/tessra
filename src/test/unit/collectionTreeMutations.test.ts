import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Module = require('module');
import type { Collection, CollectionItem } from '../../models/types';
import type { CollectionTreeProvider } from '../../providers/CollectionTreeProvider';
import type { DataTransfer } from 'vscode';
import type { EnvironmentTreeProvider } from '../../providers/EnvironmentTreeProvider';
import type { StorageService } from '../../services/StorageService';
import { ImportExportService } from '../../services/ImportExportService';

describe('Collection tree mutations', () => {
  let storage: StorageService;
  let tree: CollectionTreeProvider;
  let environments: EnvironmentTreeProvider;
  let directory: string;
  let profile: string;
  let onNamePrompt: () => void;
  let pickTarget: (picks: Array<{ label: string }>) => unknown;
  const notices: string[] = [];
  const warnings: string[] = [];
  const folder: CollectionItem = { id: 'from', name: 'From', type: 'folder', children: [] };
  const initial: Collection = { id: 'c', name: 'Original', items: [folder] };
  const save = () => tree.saveRequest({ url: 'https://example.test/', method: 'GET', headers: [], params: [],
    body: '', bodyType: 'none', auth: { type: 'none' } });
  const copy = () => tree.saveAs({ kind: 'folder', item: folder, collectionId: initial.id });

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-collection-tree-'));
    profile = 'default';
    onNamePrompt = () => {};
    pickTarget = picks => picks[0];
    notices.length = 0;
    warnings.length = 0;
    const api = {
      workspace: { getConfiguration: () => ({ get: (key: string, fallback: unknown) =>
        key === 'workspaceProfile' ? profile : fallback }) },
      EventEmitter: class { private listeners: Array<() => void> = [];
        event = (listener: () => void) => { this.listeners.push(listener); return { dispose() {} }; };
        fire() { this.listeners.forEach(listener => listener()); } },
      DataTransferItem: class { constructor(readonly value: unknown) {} },
      window: {
        showQuickPick: async (picks: Array<{ label: string }>) => pickTarget(picks),
        showInputBox: async () => { onNamePrompt(); return 'Saved'; },
        showWarningMessage: (_message: string, _options?: unknown, action?: string) => {
          warnings.push(_message);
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

  function dragFolder(collectionId: string, item = folder): DataTransfer {
    const transfer = new Map() as unknown as DataTransfer;
    tree.handleDrag([{ kind: 'folder', collectionId, item }], transfer);
    return transfer;
  }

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

  for (const operation of ['renameEnvironment', 'deleteEnvironment'] as const) {
    for (const index of [0, 1]) {
      it(`${operation} changes only copy ${index} of environments that share an imported ID`, async () => {
        const copies = ['First', 'Second'].map(name => ({ id: 'shared-env', name, variables: [] }));
        storage.saveEnvironments(copies);
        environments.activeEnvId = 'shared-env';
        await environments[operation](storage.getEnvironments()[index]);
        const other = copies[1 - index];
        const saved = storage.getEnvironments();
        assert.deepStrictEqual(saved.filter(({ name }) => name === other.name), [other]);
        assert.strictEqual(saved.length, operation === 'deleteEnvironment' ? 1 : 2);
        // 첫 번째 사본이 활성 환경으로 쓰인다. 다른 사본을 지워도 활성 상태는 그대로다.
        assert.strictEqual(environments.activeEnvId, operation === 'deleteEnvironment' && index === 0 ? null : 'shared-env');
      });
    }

    it(`keeps every copy when ${operation} selected an outdated copy of a shared environment ID`, async () => {
      const copies = ['First', 'Second'].map(name => ({ id: 'shared-env', name, variables: [] }));
      storage.saveEnvironments(copies);
      await environments[operation]({ ...copies[1], name: 'Changed elsewhere' });
      assert.deepStrictEqual(storage.getEnvironments(), copies);
    });
  }

  function repeatedPostmanCollections(): Collection[] {
    const document = { info: { _postman_id: 'shared-import-id', name: 'Repeated import' },
      item: [{ name: 'Folder', item: [] }, { name: 'Request', request: { method: 'GET', url: 'https://old.example/' } }] };
    return [ImportExportService.importDocuments([document]).collections[0],
      ImportExportService.importDocuments([document]).collections[0]];
  }

  for (const operation of ['rename', 'delete', 'createFolder', 'duplicate', 'saveAs'] as const) {
    // delete는 트리에 표시한 노드만 특정할 수 있다. 표시된 중복 항목의 삭제는 concurrentWindows.test.ts에서 확인한다.
    it(`preserves both copies when ${operation} receives an unrendered node from a collection imported twice`, async () => {
      const imported = repeatedPostmanCollections();
      storage.saveCollections([...imported, initial]);
      const before = storage.getCollections();
      const selected = imported[1];
      if (operation === 'rename' || operation === 'delete') {
        await tree[operation]({ kind: 'collection', collection: selected });
      } else {
        await tree[operation]({ kind: 'folder', item: selected.items[0], collectionId: selected.id });
      }
      assert.deepStrictEqual(storage.getCollections(), before);
    });
  }

  it('does not save a new request into an ambiguous top-level collection', async () => {
    storage.saveCollections(repeatedPostmanCollections());
    const before = storage.getCollections();
    assert.strictEqual(await save(), null);
    assert.deepStrictEqual(storage.getCollections(), before);
    assert.deepStrictEqual(notices, []);
  });

  it('does not overwrite a unique request whose owning collection ID is ambiguous', async () => {
    const imported = repeatedPostmanCollections();
    storage.saveCollections(imported);
    const before = storage.getCollections();
    const request = imported[1].items[1].request!;
    const result = await tree.saveRequest({ ...request, requestId: request.id, url: 'https://new.example/' });
    assert.strictEqual(result, null);
    assert.deepStrictEqual(storage.getCollections(), before);
  });

  for (const sourceIsAmbiguous of [false, true]) {
    it(`keeps a drag unchanged when its ${sourceIsAmbiguous ? 'source' : 'destination'} collection ID is ambiguous`, () => {
      const imported = repeatedPostmanCollections();
      storage.saveCollections([...imported, initial]);
      const before = storage.getCollections();
      const source = sourceIsAmbiguous ? imported[1] : initial;
      const destination = sourceIsAmbiguous ? initial : imported[1];
      tree.handleDrop({ kind: 'collection', collection: destination }, dragFolder(source.id, source.items[0]));
      assert.deepStrictEqual(storage.getCollections(), before);
    });
  }

  it('keeps a unique collection editable alongside repeated Postman imports', async () => {
    const imported = repeatedPostmanCollections();
    storage.saveCollections([...imported, initial]);
    const before = storage.getCollections();
    await tree.createFolder({ kind: 'folder', item: folder, collectionId: initial.id });
    const after = storage.getCollections();
    assert.deepStrictEqual(after.slice(0, 2), before.slice(0, 2));
    assert.deepStrictEqual(after[2].items[0].children?.map(item => item.name), ['Saved']);
  });

  it('keeps dragged items when the drop target disappeared after the tree was rendered', () => {
    const target = { ...initial, id: 'removed' };
    tree.handleDrop({ kind: 'collection', collection: target }, dragFolder(initial.id));
    assert.deepStrictEqual(storage.getCollections()[0].items.map(i => i.id), [folder.id]);
  });

  it('never moves an item from a different profile when a drag outlives the profile switch', () => {
    const transfer = dragFolder(initial.id);
    profile = 'other';
    const target = { id: 'target', name: 'Target', items: [] };
    storage.saveCollections([initial, target]);
    tree.handleDrop({ kind: 'collection', collection: target }, transfer);
    assert.deepStrictEqual(storage.getCollections(), [initial, target]);
  });

  it('resolves source and destination against their own collections when imported IDs coincide', () => {
    const destination = { ...folder, id: 'dest' };
    const source = { ...folder, name: 'Selected source' };
    const first = { ...initial, items: [folder, destination] };
    const second = { ...initial, id: 'second', items: [source] };
    const third = { ...initial, id: 'third', items: [destination] };
    storage.saveCollections([first, second, third]);
    tree.handleDrop({ kind: 'folder', item: destination, collectionId: third.id }, dragFolder(second.id, source));
    assert.deepStrictEqual(storage.getCollections(), [
      first, { ...second, items: [] }, { ...third, items: [{ ...destination, children: [source] }] },
    ]);
  });

  for (const operation of ['createFolder', 'rename', 'delete', 'duplicate'] as const) {
    it(`keeps ${operation} inside the selected collection when imported item IDs coincide`, async () => {
      const selected = { ...folder, name: 'Selected' };
      const second = { ...initial, id: 'second', name: 'Second', items: [selected] };
      storage.saveCollections([initial, second]);
      await tree[operation]({ kind: 'folder', item: selected, collectionId: second.id });
      const [firstResult, secondResult] = storage.getCollections();
      assert.deepStrictEqual(firstResult, initial);
      if (operation === 'createFolder') {
        assert.deepStrictEqual(secondResult.items[0].children?.map(item => item.name), ['Saved']);
      } else if (operation === 'rename') {
        assert.strictEqual(secondResult.items[0].name, 'Saved');
      } else if (operation === 'delete') {
        assert.deepStrictEqual(secondResult.items, []);
      } else {
        assert.deepStrictEqual(secondResult.items.map(item => item.name), ['Selected', 'Selected Copy']);
      }
    });

    it(`does not redirect ${operation} when its selected collection disappeared`, async () => {
      const second = { ...initial, id: 'second', name: 'Second' };
      if (operation !== 'duplicate') {
        storage.saveCollections([initial, second]);
        onNamePrompt = () => storage.saveCollections([initial]);
      }
      await tree[operation]({ kind: 'folder', item: folder, collectionId: second.id });
      assert.deepStrictEqual(storage.getCollections(), [initial]);
    });
  }

  for (const nested of [false, true]) {
    it(`preserves both collections when a cross-collection drop collides with an existing ${nested ? 'descendant' : 'root'} ID`, async () => {
      const sourceItem = nested ? { ...folder, children: [{ ...folder, id: 'child' }] } : folder;
      const first = { ...initial, items: [sourceItem] };
      const collision = { ...folder, id: nested ? 'child' : folder.id, name: 'Existing' };
      const second = { id: 'second', name: 'Second', items: [collision] };
      storage.saveCollections([first, second]);
      const transfer = dragFolder(first.id, sourceItem);
      tree.handleDrop({ kind: 'collection', collection: second }, transfer);
      assert.deepStrictEqual(storage.getCollections(), [first, second]);
      assert.strictEqual(warnings.length, 1);
      await tree.delete({ kind: 'folder', item: collision, collectionId: second.id });
      assert.deepStrictEqual(storage.getCollections(), [first, { ...second, items: [] }]);
    });
  }

  it('moves a folder intact when one of its own items is dragged with it', () => {
    const child: CollectionItem = { id: 'child', name: 'Child', type: 'folder', children: [] };
    const parent = { ...folder, children: [child] };
    const target = { id: 'target', name: 'Target', items: [] };
    storage.saveCollections([{ ...initial, items: [parent] }, target]);
    const transfer = new Map() as unknown as DataTransfer;
    tree.handleDrag([{ kind: 'folder', collectionId: initial.id, item: child }, { kind: 'folder', collectionId: initial.id, item: parent }], transfer);
    tree.handleDrop({ kind: 'collection', collection: target }, transfer);
    assert.deepStrictEqual(storage.getCollections(), [{ ...initial, items: [] }, { ...target, items: [parent] }]);
  });

  it('keeps the chosen environment while its file is unreadable and applies it again once repaired', () => {
    storage.saveEnvironments([{ id: 'env', name: 'Env', variables: [] }]);
    environments.activeEnvId = 'env';
    const file = path.join(directory, 'environments.json');
    const valid = fs.readFileSync(file);
    let restored = 0;
    environments.onDidRestoreActiveEnvironment(() => { restored++; });
    fs.writeFileSync(file, '{ broken');
    environments.reloadFromStorage();
    assert.strictEqual(environments.activeEnvId, null);
    assert.strictEqual(storage.getActiveEnvironmentId(), 'env');
    environments.refresh();
    assert.strictEqual(restored, 0);
    fs.writeFileSync(file, valid);
    assert.strictEqual(environments.activeEnvId, 'env', 'the next send uses it without another command');
    environments.refresh();
    assert.strictEqual(restored, 1);
  });

  it('keeps the previous active environment when the new choice cannot be saved', () => {
    storage.saveEnvironments([{ id: 'a', name: 'A', variables: [] }, { id: 'b', name: 'B', variables: [] }]);
    environments.activeEnvId = 'a';
    storage.saveActiveEnvironmentId = () => { throw new Error('Synthetic write failure'); };
    assert.throws(() => { environments.activeEnvId = 'b'; }, /Synthetic/);
    assert.strictEqual(environments.activeEnvId, 'a');
  });

  it('does not move an ambiguous source or destination item in a collection', () => {
    const ambiguous = { ...initial, items: [folder, { ...folder, name: 'Other' }] };
    const target = { id: 'target', name: 'Target', items: [] };
    storage.saveCollections([ambiguous, target]);
    tree.handleDrop({ kind: 'collection', collection: target }, dragFolder(initial.id));
    assert.deepStrictEqual(storage.getCollections(), [ambiguous, target]);
    assert.strictEqual(warnings.length, 1);
  });

  it('keeps the source when a rendered drop destination has an ambiguous item ID', () => {
    const destination = { ...folder, id: 'dest' };
    const second = { id: 'second', name: 'Second', items: [destination, { ...destination, name: 'Other' }] };
    storage.saveCollections([initial, second]);
    tree.handleDrop({ kind: 'folder', item: destination, collectionId: second.id }, dragFolder(initial.id));
    assert.deepStrictEqual(storage.getCollections(), [initial, second]);
    assert.strictEqual(warnings.length, 1);
  });

  it('keeps ordinary same-collection reordering available', () => {
    const other = { ...folder, id: 'other' };
    const collection = { ...initial, items: [folder, other] };
    storage.saveCollections([collection]);
    tree.handleDrop({ kind: 'collection', collection }, dragFolder(initial.id));
    assert.deepStrictEqual(storage.getCollections(), [{ ...collection, items: [other, folder] }]);
    assert.deepStrictEqual(warnings, []);
  });

  it('updates an existing request when its request ID is unique', async () => {
    const request = { id: 'request', name: 'Request', method: 'GET' as const, url: 'https://old.example/',
      headers: [], params: [], body: '', bodyType: 'none' as const, auth: { type: 'none' as const } };
    const item: CollectionItem = { id: 'item', name: 'Unique', type: 'request', request };
    storage.saveCollections([{ ...initial, items: [item] }]);
    const result = await tree.saveRequest({ ...request, requestId: request.id, url: 'https://new.example/' });
    assert.deepStrictEqual(result, { requestId: request.id, name: item.name });
    assert.strictEqual(storage.getCollections()[0].items[0].request?.url, 'https://new.example/');
    assert.deepStrictEqual(warnings, []);
  });

  for (const sameCollection of [false, true]) {
    it(`does not overwrite a request ID shared by ${sameCollection ? 'two items in one collection' : 'two collections'}`, async () => {
      const request = { id: 'request', name: 'Request', method: 'GET' as const, url: 'https://old.example/',
        headers: [], params: [], body: '', bodyType: 'none' as const, auth: { type: 'none' as const } };
      const firstItem: CollectionItem = { id: 'first-item', name: 'First', type: 'request', request };
      const secondItem: CollectionItem = { id: 'second-item', name: 'Second', type: 'request', request: { ...request } };
      const first = { ...initial, items: sameCollection ? [firstItem, secondItem] : [firstItem] };
      const second = { id: 'second', name: 'Second', items: [secondItem] };
      storage.saveCollections(sameCollection ? [first] : [first, second]);
      const before = storage.getCollections();
      const result = await tree.saveRequest({ ...request, requestId: request.id, url: 'https://new.example/' });
      assert.strictEqual(result, null);
      assert.deepStrictEqual(storage.getCollections(), before);
      assert.strictEqual(warnings.length, 1);
    });
  }

  for (const [action, run] of [['save', save], ['copy', copy]] as const) {
    it(`uses the selected collection for ${action} when imported folder IDs coincide`, async () => {
      const second = { ...initial, id: 'second', name: 'Second' };
      storage.saveCollections([initial, second]);
      pickTarget = picks => picks.find(pick => pick.label.includes('Second / From'));
      await run();
      const [firstResult, secondResult] = storage.getCollections();
      assert.deepStrictEqual(firstResult, initial);
      assert.deepStrictEqual(secondResult.items[0].children?.map(item => item.name), ['Saved']);
    });

    it(`does not redirect ${action} into a matching folder in another collection after its destination disappears`, async () => {
      const second = { ...initial, id: 'second', name: 'Second' };
      storage.saveCollections([initial, second]);
      pickTarget = picks => picks.find(pick => pick.label.includes('Second / From'));
      onNamePrompt = () => storage.saveCollections([initial]);
      await run();
      assert.deepStrictEqual(storage.getCollections(), [initial]);
      assert.deepStrictEqual(notices, []);
    });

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
