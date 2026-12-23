import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Module = require('module');
import type { Collection, CollectionItem, Request, TabState } from '../../models/types';
import type { CollectionNode, CollectionTreeProvider } from '../../providers/CollectionTreeProvider';
import { assignUniqueCollectionIds } from '../../providers/importedIdentity';
import { buildRequestTreeDescription } from '../../providers/requestTreeVisuals';
import type { StorageService } from '../../services/StorageService';

const request = (id: string, url: string): Request => ({ id, name: id, method: 'GET', url, headers: [], params: [], body: '',
  bodyType: 'none', auth: { type: 'none' } });
const item = (id: string, url: string): CollectionItem => ({ id: `item-${id}`, type: 'request', name: id, request: request(id, url) });
const tab = (url: string, overrides: Partial<TabState> = {}): TabState => ({ name: 'Draft', method: 'GET', url, headers: [], params: [],
  body: '', bodyType: 'none', auth: { type: 'none' }, timeout: 0, ...overrides });

describe('Imported identities', () => {
  it('replaces only conflicting IDs, retries used replacements and leaves its input unchanged', () => {
    const existing: Collection[] = [{ id: 'c', name: 'Existing', items: [item('r', '/one')] }];
    const imported: Collection[] = [{ id: 'c', name: 'Imported', items: [item('r', '/two'), item('unique', '/three')] }];
    const before = structuredClone(imported);
    const generated = ['c', 'item-unique', 'new-collection', 'new-item', 'new-request'];
    const [result] = assignUniqueCollectionIds(existing, imported, () => generated.shift() ?? assert.fail('unexpected ID'));
    assert.deepStrictEqual(imported, before);
    assert.strictEqual(result.id, 'item-unique');
    assert.deepStrictEqual(result.items.map(entry => [entry.id, entry.request?.id]),
      [['new-collection', 'new-item'], ['item-unique', 'unique']]);
  });
});

// 같은 globalStorage를 보는 두 VS Code 창을 별도 StorageService 인스턴스로 재현한다.
describe('Two windows sharing one profile', () => {
  let directory: string;
  let profile: string;
  let notices: string[];
  let warnings: string[];
  let choose: (message: string, actions: string[]) => string | undefined;
  let inputs: string[];
  let inputDefaults: Array<string | undefined>;
  let Storage: typeof StorageService;
  let Tree: typeof CollectionTreeProvider;
  let restore: () => void;
  const mementos = new Map<string, Map<string, unknown>>();
  const openWindow = (name: string): StorageService => {
    const state = mementos.get(name) ?? new Map<string, unknown>();
    mementos.set(name, state);
    return new Storage({ globalStorageUri: { fsPath: directory }, workspaceState: {
      get: (key: string) => state.get(key),
      update: async (key: string, value: unknown) => { if (value === undefined) { state.delete(key); } else { state.set(key, value); } },
    } } as never);
  };
  const urls = (storage: StorageService) => (storage.getTabState()?.tabs ?? []).map(entry => entry.url);

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-two-windows-'));
    profile = 'default'; notices = []; warnings = []; inputs = []; inputDefaults = []; mementos.clear();
    choose = () => undefined;
    const api = {
      workspace: { getConfiguration: () => ({ get: (key: string, fallback: unknown) => key === 'workspaceProfile' ? profile : fallback }) },
      EventEmitter: class { fire() {} }, DataTransferItem: class { constructor(readonly value: unknown) {} },
      window: {
        showWarningMessage: async (message: string, options?: unknown, ...actions: string[]) => {
          warnings.push(message);
          return options ? choose(message, actions) : undefined;
        },
        showInformationMessage: (message: string) => { notices.push(message); },
        showInputBox: async (options: { value?: string }) => { inputDefaults.push(options.value); return inputs.shift(); }, showQuickPick: async (picks: unknown[]) => picks[0],
      },
    };
    const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
    const original = loader._load;
    const modules = ['../../services/StorageService', '../../services/LocalizationService', '../../providers/CollectionTreeProvider'].map(file => require.resolve(file));
    const previous = modules.map(file => require.cache[file]);
    loader._load = function(name, ...args) { return name === 'vscode' ? api : original.call(this, name, ...args); };
    for (const file of modules) { delete require.cache[file]; }
    Storage = require(modules[0]).StorageService;
    Tree = require(modules[2]).CollectionTreeProvider;
    restore = () => {
      loader._load = original;
      modules.forEach((file, index) => { if (previous[index]) { require.cache[file] = previous[index]; } else { delete require.cache[file]; } });
    };
  });

  afterEach(() => { restore(); fs.rmSync(directory, { recursive: true, force: true }); });

  it('refuses to save a stale collection copy over another window', () => {
    const a = openWindow('a');
    const b = openWindow('b');
    a.saveCollections([{ id: 'c', name: 'Initial', items: [] }]);
    const stale = a.getCollections();
    b.saveCollections([...b.getCollections(), { id: 'b', name: 'From B', items: [] }]);
    stale[0].name = 'Stale edit';
    assert.throws(() => a.saveCollections(stale), /collections\.json/);
    assert.deepStrictEqual(a.getCollections().map(collection => collection.name), ['Initial', 'From B']);
    const latest = a.getCollections();
    latest[0].name = 'Applied to latest';
    a.saveCollections(latest);
    latest[0].name = 'Same copy again';
    a.saveCollections(latest);
    assert.deepStrictEqual(b.getCollections().map(collection => collection.name), ['Same copy again', 'From B']);
  });

  it('refuses stale environment, default header and workspace variable copies', () => {
    const a = openWindow('a');
    const b = openWindow('b');
    const variable = { key: 'k', value: 'v', enabled: true };
    a.saveEnvironments([{ id: 'e', name: 'E', variables: [] }]);
    const environments = a.getEnvironments(); const headers = a.getDefaultHeaders(); const variables = a.getVariables();
    b.saveEnvironments([]); b.saveDefaultHeaders([variable]); b.saveVariables([variable]);
    assert.throws(() => a.saveEnvironments(environments), /environments\.json/);
    assert.throws(() => a.saveDefaultHeaders(headers), /default-headers\.json/);
    assert.throws(() => a.saveVariables(variables), /variables\.json/);
    assert.deepStrictEqual([b.getEnvironments(), b.getDefaultHeaders(), b.getVariables()], [[], [variable], [variable]]);
  });

  describe('collection requests', () => {
    let a: StorageService; let b: StorageService; let treeA: CollectionTreeProvider; let treeB: CollectionTreeProvider;
    const save = (tree: CollectionTreeProvider, id: string, url: string) => tree.saveRequest({ ...request(id, url), requestId: id });
    const savedUrl = () => a.getCollections()[0].items[0].request?.url;

    beforeEach(() => {
      a = openWindow('a'); b = openWindow('b'); treeA = new Tree(a); treeB = new Tree(b);
      a.saveCollections([{ id: 'c', name: 'C', items: [item('r', 'https://v1.example/')] }]);
      treeA.rememberOpenedRequest('r');
      treeB.rememberOpenedRequest('r');
    });

    it('saves a request that has no URL yet and shows it in the tree', async () => {
      inputs = ['Draft without URL'];
      const saved = await treeA.saveRequest({ ...request('', ''), requestId: undefined, body: 'draft body', bodyType: 'raw' });
      assert.deepStrictEqual(inputDefaults, ['GET'], 'the suggested name has no dangling space');
      assert.strictEqual(saved?.name, 'Draft without URL');
      const stored = b.getCollections()[0].items[1];
      assert.strictEqual(stored.request?.url, '');
      assert.strictEqual(stored.request?.body, 'draft body');
      assert.strictEqual(buildRequestTreeDescription(stored.request!, stored.name), 'GET · -');
      // 저장한 뒤 URL을 채워 다시 저장해도 같은 항목을 갱신한다.
      assert.ok(await save(treeA, saved!.requestId, 'https://later.example/'));
      assert.deepStrictEqual(a.getCollections()[0].items.map(entry => entry.request?.url), ['https://v1.example/', 'https://later.example/']);
      assert.deepStrictEqual(warnings, []);
    });

    it('asks before replacing a request another window saved after it was opened', async () => {
      assert.ok(await save(treeB, 'r', 'https://b.example/'));
      assert.strictEqual(await save(treeA, 'r', 'https://a.example/'), null);
      assert.strictEqual(savedUrl(), 'https://b.example/');
      assert.strictEqual(warnings.length, 1);
      choose = (_message, actions) => actions[0];
      assert.ok(await save(treeA, 'r', 'https://a.example/'));
      assert.strictEqual(savedUrl(), 'https://a.example/');
      assert.ok(await save(treeA, 'r', 'https://a2.example/'));
      assert.strictEqual(warnings.length, 2, 'consecutive saves in the same window do not ask again');
    });

    it('can keep both versions by saving the local edit as a new request', async () => {
      await save(treeB, 'r', 'https://b.example/');
      choose = (_message, actions) => actions[1];
      inputs = ['Mine'];
      const result = await save(treeA, 'r', 'https://a.example/');
      assert.notStrictEqual(result?.requestId, 'r');
      assert.deepStrictEqual(a.getCollections()[0].items.map(entry => entry.request?.url), ['https://b.example/', 'https://a.example/']);
    });

    it('checks again when the request changes while the question is open', async () => {
      await save(treeB, 'r', 'https://b.example/');
      let asked = 0;
      choose = (_message, actions) => {
        if (++asked === 1) {
          const latest = b.getCollections(); latest[0].items[0].request!.url = 'https://b2.example/'; b.saveCollections(latest);
          return actions[0];
        }
        return undefined;
      };
      assert.strictEqual(await save(treeA, 'r', 'https://a.example/'), null);
      assert.strictEqual(asked, 2);
      assert.strictEqual(savedUrl(), 'https://b2.example/');
    });

    it('does not ask for a rename, a defaults-only rewrite, or an identical edit', async () => {
      inputs = ['Renamed'];
      await treeB.rename({ kind: 'request', item: item('r', 'https://v1.example/'), collectionId: 'c' });
      await save(treeB, 'r', 'https://v1.example/');
      assert.ok(await save(treeA, 'r', 'https://a.example/'));
      await save(treeB, 'r', 'https://a.example/');
      assert.deepStrictEqual(warnings, []);
      assert.strictEqual(a.getCollections()[0].items[0].name, 'Renamed');
    });

    it('does not mistake defaults filled in by storage for another window\'s change', async () => {
      const partial = { ...request('r', 'https://a.example/'), headers: [{ key: 'X-One', value: '1' }],
        formData: [{ id: 'f', key: 'field', value: 'v', enabled: true }], auth: { type: 'apikey', apikey: { key: 'k', value: 'v' } } };
      for (let index = 0; index < 3; index++) {
        assert.ok(await treeA.saveRequest({ ...partial, body: String(index), requestId: 'r' } as never));
      }
      inputs = ['New'];
      const created = await treeA.saveRequest(partial as never);
      assert.ok(await treeA.saveRequest({ ...partial, body: 'again', requestId: created!.requestId } as never));
      assert.deepStrictEqual(warnings, []);
    });

    it('detects a request opened from an outdated tree row', async () => {
      const stale = a.getCollections()[0].items[0].request!;
      await save(treeB, 'r', 'https://b.example/');
      const fresh = new Tree(a);
      fresh.rememberOpenedRequest('r', stale);
      assert.strictEqual(await save(fresh, 'r', 'https://a.example/'), null);
      assert.strictEqual(savedUrl(), 'https://b.example/');
    });
  });

  describe('request tabs', () => {
    // 패널이 저장된 상태를 화면에 복원하는 경로와 같다.
    const restoreTabs = (storage: StorageService) => {
      const state = storage.getTabState();
      storage.adoptTabState('default', state);
      return state?.tabs ?? [];
    };

    it('keeps the other window\'s latest tabs without accumulating old drafts', () => {
      const a = openWindow('a'); const b = openWindow('b');
      restoreTabs(a); restoreTabs(b);
      a.saveTabState([tab('/a')], 0);
      for (let index = 0; index < 5; index++) {
        b.saveTabState([tab(`/b${index}`)], 0);
        a.saveTabState([tab(`/a${index}`)], 0);
        a.saveTabState([tab(`/a${index}+`)], 0);
      }
      assert.deepStrictEqual(urls(a), ['/a4+', '/b4']);
      assert.strictEqual(a.getTabState()?.activeIndex, 0);
      assert.strictEqual(notices.length, 2, 'each window mentions the shared profile once');
    });

    it('never drops the active draft and does not revive a tab the same window closed', () => {
      const a = openWindow('a'); const b = openWindow('b');
      a.saveTabState([tab('/a1'), tab('/a2')], 1);
      b.adoptTabState('default', null);
      b.saveTabState([tab('/b')], 0);
      a.saveTabState([tab('/a2 typing')], 0);
      assert.deepStrictEqual(urls(a), ['/a2 typing', '/b']);
    });

    it('treats restored tabs as local so editing or closing them leaves no duplicate', () => {
      openWindow('a').saveTabState([tab('/one'), tab('/two')], 0);
      const b = openWindow('b');
      assert.strictEqual(restoreTabs(b).length, 2);
      b.saveTabState([tab('/one edited')], 0);
      assert.deepStrictEqual(urls(b), ['/one edited']);
      assert.deepStrictEqual(notices, []);
    });

    it('recognizes its own tabs after a window reload restored a newer draft', async () => {
      openWindow('a').saveTabState([tab('/before reload')], 0);
      openWindow('b').saveTabState([tab('/b')], 0);
      const reloaded = openWindow('a');
      assert.strictEqual(reloaded.hasTabOwnership('default'), true);
      reloaded.saveTabState([tab('/after reload')], 0);
      assert.deepStrictEqual(urls(reloaded), ['/after reload', '/b']);
    });

    it('ignores blank tabs and view-only differences', () => {
      const a = openWindow('a'); const b = openWindow('b');
      b.adoptTabState('default', null);
      a.saveTabState([tab(''), tab('/same', { requestEditorTab: 'body', pinned: true })], 0);
      b.saveTabState([tab('/same', { requestEditorTab: 'headers' })], 0);
      assert.deepStrictEqual(urls(b), ['/same']);
    });

    it('keeps other tabs when a closing panel saves to its original profile', () => {
      const a = openWindow('a'); const b = openWindow('b');
      profile = 'work';
      a.saveTabState([tab('/a')], 0);
      b.saveTabState([tab('/b')], 0);
      profile = 'default';
      a.saveTabStateForProfile('work', [tab('/a closed')], 0);
      profile = 'work';
      assert.deepStrictEqual(urls(a), ['/a closed', '/b']);
    });
  });

  describe('already duplicated collections', () => {
    let storage: StorageService; let tree: CollectionTreeProvider;
    const copy = (name: string, url = 'https://v1.example/'): Collection => ({ id: 'dup', name, items: [
      { id: 'folder', type: 'folder', name: 'Folder', children: [item('r', url)] }] });
    const rows = () => tree.getChildren() as Array<Extract<CollectionNode, { kind: 'collection' }>>;

    beforeEach(() => {
      storage = openWindow('a'); tree = new Tree(storage);
      choose = (_message, actions) => actions[0];
    });

    for (const index of [0, 1]) {
      it(`deletes only the selected copy ${index} and unlocks the remaining one`, async () => {
        storage.saveCollections([copy('First'), copy('Second')]);
        await tree.delete(rows()[index]);
        assert.deepStrictEqual(storage.getCollections().map(collection => collection.name), [index === 0 ? 'Second' : 'First']);
        inputs = ['Unlocked'];
        await tree.rename(rows()[0]);
        assert.strictEqual(storage.getCollections()[0].name, 'Unlocked');
      });
    }

    it('deletes one of two identical copies', async () => {
      storage.saveCollections([copy('Same'), copy('Same')]);
      await tree.delete(rows()[1]);
      assert.strictEqual(storage.getCollections().length, 1);
    });

    it('deletes a nested item only from the selected copy', async () => {
      storage.saveCollections([copy('First'), copy('Second')]);
      const folder = tree.getChildren(rows()[1])[0];
      await tree.delete(tree.getChildren(folder)[0]);
      assert.deepStrictEqual(storage.getCollections().map(collection => collection.items[0].children?.length), [1, 0]);
    });

    it('deletes the selected duplicate item inside a unique collection', async () => {
      storage.saveCollections([{ id: 'c', name: 'C', items: [item('r', 'https://one.example/'), item('r', 'https://two.example/')] }]);
      await tree.delete(tree.getChildren(rows()[0])[1]);
      assert.deepStrictEqual(storage.getCollections()[0].items.map(entry => entry.request?.url), ['https://one.example/']);
    });

    it('follows the selected copy when another window inserted a collection before it', async () => {
      storage.saveCollections([copy('First'), copy('Second')]);
      const selected = rows()[1];
      const other = openWindow('b');
      other.saveCollections([{ id: 'new', name: 'New', items: [] }, ...other.getCollections()]);
      await tree.delete(selected);
      assert.deepStrictEqual(storage.getCollections().map(collection => collection.name), ['New', 'First']);
    });

    it('refuses when the selected copy changed or cannot be identified', async () => {
      storage.saveCollections([copy('First'), copy('Second')]);
      const selected = rows()[1];
      storage.saveCollections([copy('First'), copy('Second', 'https://changed.example/')]);
      await tree.delete(selected);
      await tree.delete({ kind: 'collection', collection: copy('Second', 'https://changed.example/') });
      assert.strictEqual(storage.getCollections().length, 2);
    });

    it('still refuses an ambiguous rename and save', async () => {
      storage.saveCollections([copy('First'), copy('Second')]);
      inputs = ['Wrong'];
      await tree.rename(rows()[1]);
      assert.strictEqual(await tree.saveRequest({ ...request('r', 'https://wrong.example/'), requestId: 'r' }), null);
      assert.deepStrictEqual(storage.getCollections(), [copy('First'), copy('Second')].map((value, index) => ({ ...storage.getCollections()[index], name: value.name })));
    });
  });
});
