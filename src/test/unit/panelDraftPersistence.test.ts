import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Module = require('module');
import { MessageType, StoredTabState } from '../../models/types';
import type { RequestPanel } from '../../panels/RequestPanel';
import type { StorageService } from '../../services/StorageService';

interface DraftPanel {
  storageProfileName: string;
  latestTabDraft: StoredTabState | null;
  pendingRestore: StoredTabState | null;
  pendingFlushResolvers: Map<string, (error?: Error) => void>;
  webviewSessionId: string;
  flushTabStateNow(): Promise<void>;
  handleMessage(message: unknown): Promise<void>;
  dispose(): void;
  invalidateExecutions(): void;
}

describe('RequestPanel draft persistence', () => {
  let root: string;
  let profile: string;
  let storage: StorageService;
  let Panel: typeof RequestPanel;
  let panel: DraftPanel;
  let posted: Array<{ type: string; requestId: string }>;
  let errors: string[];
  let pickFile: () => Promise<unknown>;
  const draft = (url: string): StoredTabState => ({ tabs: [{ name: 'Draft', method: 'GET', url, headers: [], params: [], body: '', bodyType: 'none', auth: { type: 'none' }, timeout: 0 }], activeIndex: 0 });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-panel-draft-'));
    profile = 'default'; posted = []; errors = [];
    pickFile = async () => undefined;
    const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
    const originalLoad = loader._load;
    loader._load = function(name: unknown, ...args: unknown[]) {
      if (name === 'vscode') {
        return { workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) },
          window: { showWarningMessage() {}, showInformationMessage() {}, showErrorMessage: (message: string) => errors.push(message),
            showOpenDialog: () => pickFile() } };
      }
      return originalLoad.apply(this, [name, ...args]);
    };
    delete require.cache[require.resolve('../../panels/RequestPanel')];
    delete require.cache[require.resolve('../../services/StorageService')];
    try {
      Panel = require('../../panels/RequestPanel').RequestPanel;
      const Storage = require('../../services/StorageService').StorageService;
      storage = new Storage({ globalStorageUri: { fsPath: root } });
    } finally { loader._load = originalLoad; }
    storage.getWorkspaceProfileName = () => profile;
    Panel.storage = storage;
    panel = Object.assign(Object.create(Panel.prototype), {
      storageProfileName: profile, latestTabDraft: draft('/latest'), pendingRestore: null,
      pendingFlushResolvers: new Map(), pendingWebviewMessages: [], executionGeneration: 0,
      isDisposed: false, webviewReady: true, webviewSessionId: 'session', disposables: [],
      requestExecutor: { cancelAll() {} }, collectionRunner: { reset() {} }, webSocketManager: { disconnectAll() {} }, secretEditor: { invalidate() {} },
      reloadWebview() {}, postMessage: (message: { type: string; requestId: string }) => posted.push(message),
    });
    Panel.currentPanel = panel as unknown as RequestPanel;
  });

  afterEach(() => {
    panel.invalidateExecutions();
    Panel.currentPanel = undefined;
    fs.rmSync(root, { recursive: true, force: true });
  });

  function acknowledge(requestId: string, state = draft('/confirmed')) {
    return panel.handleMessage({ type: MessageType.FlushedTabState, requestId, sessionId: 'session', ...state });
  }

  it('saves the cached draft on disposal without waiting for any disk debounce', () => {
    panel.dispose();
    assert.strictEqual(storage.getTabState()?.tabs[0].url, '/latest');
    assert.deepStrictEqual(errors, []);
  });

  for (const originalProfile of ['default', 'custom']) {
    it(`preserves the ${originalProfile} draft on direct configuration changes without writing into the new profile`, () => {
      profile = originalProfile;
      storage.getStoragePath();
      panel.storageProfileName = profile;
      profile = 'next';
      storage.saveTabState(draft('/next').tabs, 0);
      Panel.reloadCurrentPanelForStorageChange();
      assert.strictEqual(storage.getTabState()?.tabs[0].url, '/next');
      assert.strictEqual(panel.pendingRestore?.tabs[0].url, '/next');
      profile = originalProfile;
      assert.strictEqual(storage.getTabState()?.tabs[0].url, '/latest');
      assert.deepStrictEqual(errors, []);
    });
  }

  it('saves the cached draft under the new name when the active profile is renamed', () => {
    profile = 'alpha';
    storage.saveCollections([]);
    panel.storageProfileName = profile;
    storage.renameWorkspaceProfile('alpha', 'beta');
    profile = 'beta';
    Panel.reloadCurrentPanelForStorageChange();
    assert.deepStrictEqual(storage.listProfiles(), ['default', 'beta']);
    assert.strictEqual(storage.getTabState()?.tabs[0].url, '/latest');
    assert.strictEqual(panel.pendingRestore?.tabs[0].url, '/latest');
    assert.strictEqual(panel.storageProfileName, 'beta');
    assert.deepStrictEqual(errors, []);
  });

  describe('shared profile state', () => {
    const post = (type: string, state: object = {}) => panel.handleMessage({ type, sessionId: 'session', ...state });
    const tabs = () => storage.getTabState()?.tabs.map(tab => tab.url);
    let remembered: Array<[string, string | undefined]>;

    beforeEach(() => {
      remembered = [];
      Panel.environmentProvider = { getActiveEnvironmentName: () => null, activeEnvId: null } as never;
      Panel.collectionProvider = {
        hasOpenedRequest: (id: string) => remembered.some(([known]) => known === id),
        rememberOpenedRequest: (id: string, request?: { url: string }) => { remembered.push([id, request?.url]); },
      } as never;
    });

    it('replaces tabs it restored from disk instead of keeping their previous drafts', async () => {
      fs.writeFileSync(path.join(root, 'tab-state.json'), JSON.stringify(draft('/restored')), 'utf8');
      await post('webviewReady');
      await post(MessageType.SaveTabState, draft('/edited'));
      assert.deepStrictEqual(tabs(), ['/edited']);
    });

    it('keeps unseen tabs from another window when the webview restores its own draft', async () => {
      storage.saveTabState(draft('/mine before reload').tabs, 0);
      const saved = storage.getTabState()!;
      fs.writeFileSync(path.join(root, 'tab-state.json'), JSON.stringify({ ...saved, tabs: [...saved.tabs, ...draft('/other window').tabs] }), 'utf8');
      await post('webviewReady', { webviewDraft: { profileName: 'default', ...draft('/mine') } });
      await post(MessageType.SaveTabState, draft('/mine'));
      assert.deepStrictEqual(tabs(), ['/mine', '/other window']);
    });

    it('treats the stored state as its own when a serialized draft predates ownership records', () => {
      fs.writeFileSync(path.join(root, 'tab-state.json'), JSON.stringify(draft('/older')), 'utf8');
      const event = () => ({ dispose() {} });
      const prototype = Panel.prototype as unknown as { getHtmlContent(): string };
      prototype.getHtmlContent = () => '';
      Panel.revive({ webview: { html: '', onDidReceiveMessage: event, postMessage: async () => true }, onDidDispose: event } as never,
        {} as never, { profileName: 'default', ...draft('/newer') });
      (Panel.currentPanel as unknown as DraftPanel).dispose();
      assert.deepStrictEqual(tabs(), ['/newer']);
    });

    it('records the opened request content once until its tab is closed', async () => {
      const withRequest = { ...draft('/v1'), tabs: [{ ...draft('/v1').tabs[0], requestId: 'r' }] };
      const load = (url: string) => (panel as unknown as RequestPanel).loadRequest({ ...draft(url).tabs[0], id: 'r', name: 'R' });
      Object.assign(panel, { openTabs: [] });
      load('/v1');
      await post(MessageType.UpdateTabDraft, withRequest);
      load('/v2');
      await post(MessageType.UpdateTabDraft, draft('/unrelated'));
      load('/v3');
      assert.deepStrictEqual(remembered, [['r', '/v1'], ['r', '/v3']]);
    });

    it('uses the stored request as the baseline for restored request tabs', async () => {
      storage.saveTabState([{ ...draft('/v1').tabs[0], requestId: 'r' }], 0);
      await post('webviewReady');
      await post('webviewReady');
      assert.deepStrictEqual(remembered, [['r', undefined]]);
    });
  });

  it('waits past the old 250ms deadline and resolves only after saving the matching acknowledgement', async () => {
    let resolved = false;
    const pending = panel.flushTabStateNow().then(() => { resolved = true; });
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.strictEqual(resolved, false);
    await acknowledge('unrelated');
    assert.strictEqual(resolved, false);
    await acknowledge(posted[0].requestId);
    await pending;
    assert.strictEqual(storage.getTabState()?.tabs[0].url, '/confirmed');
    assert.strictEqual(panel.pendingFlushResolvers.size, 0);
  });

  it('rejects a missing acknowledgement and ignores its late reply during a later flush', async () => {
    await assert.rejects(panel.flushTabStateNow(), /latest request edits/);
    const previousId = posted[0].requestId;
    const pending = panel.flushTabStateNow();
    await acknowledge(previousId, draft('/stale'));
    assert.strictEqual(panel.pendingFlushResolvers.size, 1);
    assert.strictEqual(storage.getTabState(), null);
    await acknowledge(posted[1].requestId);
    await pending;
    assert.strictEqual(storage.getTabState()?.tabs[0].url, '/confirmed');
  });

  it('rejects the flush when writing its validated draft fails', async () => {
    const filePath = path.join(root, 'tab-state.json');
    fs.writeFileSync(filePath, '{invalid', 'utf8');
    storage.getTabState();
    const rejected = assert.rejects(panel.flushTabStateNow(), /tab-state.json/);
    await acknowledge(posted[0].requestId);
    await rejected;
    assert.strictEqual(fs.readFileSync(filePath, 'utf8'), '{invalid');
  });

  it('rejects a pending flush on execution invalidation', async () => {
    const rejected = assert.rejects(panel.flushTabStateNow(), /latest request edits/);
    panel.invalidateExecutions();
    await rejected;
    assert.strictEqual(panel.pendingFlushResolvers.size, 0);
  });

  for (const type of [MessageType.SaveTabState, MessageType.UpdateTabDraft]) {
    it(`preserves the current draft when ${type} is missing its tabs payload`, async () => {
      storage.saveTabState(draft('/disk').tabs, 0);
      await assert.rejects(panel.handleMessage({ type, sessionId: 'session', activeIndex: 0 }), /tabs/);
      assert.strictEqual(storage.getTabState()?.tabs[0].url, '/disk');
      assert.strictEqual(panel.latestTabDraft?.tabs[0].url, '/latest');
    });
  }

  it('still persists an explicit empty tab list', async () => {
    await panel.handleMessage({ type: MessageType.SaveTabState, sessionId: 'session', tabs: [], activeIndex: 0 });
    assert.deepStrictEqual(storage.getTabState()?.tabs, []);
  });

  it('tells the tab that its save failed so a later save cannot close it', async () => {
    Panel.collectionProvider = { saveRequest: async () => { throw new Error('Synthetic save failure'); } } as never;
    await assert.rejects(panel.handleMessage({ type: MessageType.SaveRequest, sessionId: 'session', tabId: 'tab-a',
      method: 'GET', url: 'https://example.test/' }), /Synthetic/);
    assert.deepStrictEqual(posted, [{ type: MessageType.SaveRequestResult, tabId: 'tab-a', saved: false }]);
  });

  for (const type of [MessageType.SaveRequest, MessageType.SaveResponseBody, MessageType.PickFile] as const) {
    it(`delivers a completed ${type} result to the current session`, async () => {
      Panel.collectionProvider = { saveRequest: async () => ({ requestId: 'saved', name: 'Saved' }) } as never;
      Object.assign(panel, { saveResponseBody: async () => true });
      pickFile = async () => [{ fsPath: '/chosen.txt' }];
      await panel.handleMessage({ type, sessionId: 'session', target: 'binary', body: '',
        contentType: 'text/plain', method: 'GET', url: 'https://example.test/' });
      const resultTypes = {
        [MessageType.SaveRequest]: MessageType.SaveRequestResult,
        [MessageType.SaveResponseBody]: MessageType.SaveResponseBodyResult,
        [MessageType.PickFile]: MessageType.PickFileResult,
      };
      assert.strictEqual(posted.length, 1);
      assert.strictEqual(posted[0].type, resultTypes[type]);
    });

    for (const invalidate of ['session', 'profile']) {
      it(`discards a delayed ${type} result after the ${invalidate} changes`, async () => {
        let complete!: (value: unknown) => void;
        const pending = new Promise<unknown>(resolve => { complete = resolve; });
        Panel.collectionProvider = { saveRequest: () => pending } as never;
        Object.assign(panel, { saveResponseBody: () => pending });
        pickFile = () => pending;
        const handled = panel.handleMessage({ type, sessionId: 'session', target: 'binary', body: '',
          contentType: 'text/plain', method: 'GET', url: 'https://example.test/' });
        if (invalidate === 'session') { panel.webviewSessionId = 'replacement-session'; }
        else { profile = 'replacement-profile'; }
        complete(type === MessageType.SaveRequest ? { requestId: 'old-request', name: 'Old' }
          : type === MessageType.PickFile ? [{ fsPath: '/old-profile.txt' }] : true);
        await handled;
        assert.deepStrictEqual(posted, []);
      });
    }
  }
});
