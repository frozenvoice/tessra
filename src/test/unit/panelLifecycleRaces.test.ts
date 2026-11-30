import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Module = require('module');
import { MessageType, Response, SendRequestMessage, StoredTabState } from '../../models/types';
import { RequestBodyService } from '../../services/RequestBodyService';
import type { RequestPanel } from '../../panels/RequestPanel';
import type { ExecutionContext } from '../../panels/requestPanel/executionContext';
import type { RequestExecutor, RequestExecutorHost } from '../../panels/requestPanel/RequestExecutor';
import type { StorageService } from '../../services/StorageService';

interface LifecyclePanel {
  webviewSessionId: string;
  requestExecutor: RequestExecutor;
  captureExecutionContext(): ExecutionContext;
  isExecutionContextCurrent(context: ExecutionContext): boolean;
  handleMessage(message: unknown): Promise<void>;
  postMessage(message: unknown): void;
  saveToHistory: RequestExecutorHost['saveToHistory'];
  dispose(): void;
}

const draft = (url: string): StoredTabState => ({ tabs: [{ name: 'Draft', method: 'GET', url,
  headers: [], params: [], body: '', bodyType: 'none', auth: { type: 'none' }, timeout: 0 }], activeIndex: 0 });
const response: Response = { status: 200, statusText: 'OK', headers: {}, body: 'current', time: 1, size: 7 };
const orders = [
  ['cancel', 'resend', 'switch'], ['cancel', 'switch', 'resend'],
  ['resend', 'cancel', 'switch'], ['resend', 'switch', 'cancel'],
  ['switch', 'cancel', 'resend'], ['switch', 'resend', 'cancel'],
] as const;

describe('RequestPanel lifecycle races', () => {
  let root: string;
  let profile: string;
  let Panel: typeof RequestPanel;
  let storage: StorageService;
  let panel: LifecyclePanel;
  let posted: Array<{ type?: string; response?: Response }>;
  let sentUrls: string[];
  let replies: Array<(value: Response) => void>;
  let finishPreparation: Array<() => void>;
  let originalPrepare: typeof RequestBodyService.prepare;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-lifecycle-races-'));
    profile = 'default'; posted = []; sentUrls = []; replies = []; finishPreparation = [];
    const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
    const originalLoad = loader._load;
    loader._load = function(name: unknown, ...args: unknown[]) {
      if (name === 'vscode') {
        return { workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) },
          window: { showWarningMessage() {}, showErrorMessage() {}, setStatusBarMessage() {} } };
      }
      return originalLoad.apply(this, [name, ...args]);
    };
    delete require.cache[require.resolve('../../panels/RequestPanel')];
    let Executor: typeof RequestExecutor;
    try {
      Panel = require('../../panels/RequestPanel').RequestPanel;
      Executor = require('../../panels/requestPanel/RequestExecutor').RequestExecutor;
      const Storage = require('../../services/StorageService').StorageService;
      storage = new Storage({ globalStorageUri: { fsPath: root } });
    } finally { loader._load = originalLoad; }
    storage.getWorkspaceProfileName = () => profile;
    Panel.storage = storage;
    Panel.environmentProvider = { activeEnvId: null, getActiveEnvironmentName: () => '', refresh() {} } as never;
    Panel.historyProvider = { refresh() {} } as never;
    panel = Object.assign(Object.create(Panel.prototype), {
      storageProfileName: 'default', executionGeneration: 0, isDisposed: false, disposables: [],
      webviewReady: true, webviewSessionId: 'old-session', pendingWebviewMessages: [], pendingRestore: null,
      pendingFlushResolvers: new Map(), latestTabDraft: draft('/original-draft'),
      panel: { webview: { html: '', postMessage: (message: unknown) => { posted.push(message as typeof posted[number]); return Promise.resolve(true); } } },
      collectionRunner: { reset() {} }, webSocketManager: { disconnectAll() {} }, secretEditor: { invalidate() {} },
      getHtmlContent: () => '<html></html>', updateActiveEnv() {}, sendDefaultHeadersToWebview() {},
    });
    const host: RequestExecutorHost = {
      captureExecutionContext: () => panel.captureExecutionContext(),
      isExecutionContextCurrent: context => panel.isExecutionContextCurrent(context),
      postMessage: message => panel.postMessage(message),
      getActiveVariables: () => [], getDefaultHeaders: () => [], getAllowInsecureCertificates: () => false,
      getScriptTimeoutMs: () => 100, saveEnvironmentChanges() {},
      saveToHistory: (request, result, timing, context) => {
        if (panel.isExecutionContextCurrent(context)) { panel.saveToHistory(request, result, timing, context); }
      }, refreshHistory() {},
    };
    panel.requestExecutor = new Executor!({ send: (_method: string, url: string) => {
      sentUrls.push(url);
      return { promise: new Promise<Response>(resolve => { replies.push(resolve); }), abort() {} };
    } } as never, host);
    Panel.currentPanel = panel as unknown as RequestPanel;
    originalPrepare = RequestBodyService.prepare;
  });

  afterEach(() => {
    RequestBodyService.prepare = originalPrepare;
    panel.dispose();
    Panel.currentPanel = undefined;
    fs.rmSync(root, { recursive: true, force: true });
  });

  function send(sessionId: string, name: string): Promise<void> {
    const message: SendRequestMessage & { sessionId: string } = { type: MessageType.SendRequest,
      sessionId, tabId: 'same-tab', method: 'GET', url: `https://example.test/${name}`,
      headers: [], params: [], body: '', bodyType: 'none', auth: { type: 'none' } };
    return panel.handleMessage(message);
  }

  async function settleMicrotasks(): Promise<void> {
    await new Promise<void>(resolve => setImmediate(resolve));
  }

  for (const order of orders) {
    it(`keeps the new profile and recreated session isolated during ${order.join(' → ')}`, async () => {
      RequestBodyService.prepare = input => new Promise((resolve, reject) => {
        finishPreparation.push(() => { void originalPrepare.call(RequestBodyService, input).then(resolve, reject); });
      });
      const oldSession = panel.webviewSessionId;
      const pending = [send(oldSession, 'first')];
      assert.strictEqual(finishPreparation.length, 1);
      for (const operation of order) {
        if (operation === 'cancel') {
          await panel.handleMessage({ type: MessageType.CancelRequest, tabId: 'same-tab', sessionId: oldSession });
        } else if (operation === 'resend') {
          pending.push(send(oldSession, 'resend'));
        } else {
          profile = 'next';
          storage.saveTabState(draft('/new-profile-draft').tabs, 0);
          Panel.reloadCurrentPanelForStorageChange();
        }
      }
      // 새 화면의 준비 전에 늦은 파일 준비/검증 결과가 도착하는 순서를 고정한다.
      for (const finish of finishPreparation) { finish(); }
      await Promise.all(pending);
      assert.deepStrictEqual(sentUrls, []);
      assert.strictEqual(posted.length, 0);
      assert.strictEqual(storage.getTabState()?.tabs[0].url, '/new-profile-draft');
      assert.deepStrictEqual(storage.getHistory(), []);

      await panel.handleMessage({ type: MessageType.SaveTabState, sessionId: oldSession, ...draft('/stale') });
      await panel.handleMessage({ type: 'webviewReady', sessionId: panel.webviewSessionId });
      assert.strictEqual(storage.getTabState()?.tabs[0].url, '/new-profile-draft');
      RequestBodyService.prepare = originalPrepare;
      const current = send(panel.webviewSessionId, 'current');
      await settleMicrotasks();
      assert.deepStrictEqual(sentUrls, ['https://example.test/current']);
      replies[0](response);
      await current;
      assert.deepStrictEqual(posted.filter(message => message.type === MessageType.ReceiveResponse).map(message => message.response?.body), ['current']);
      assert.deepStrictEqual(storage.getHistory().map(entry => entry.request.url), ['https://example.test/current']);
      profile = 'default';
      assert.strictEqual(storage.getTabState()?.tabs[0].url, '/original-draft');
      assert.deepStrictEqual(storage.getHistory(), []);
      profile = 'next';
    });
  }

  it('drops both old network replies when cancel, resend, profile switch and disposal overlap', async () => {
    const oldSession = panel.webviewSessionId;
    const first = send(oldSession, 'first');
    await settleMicrotasks();
    await panel.handleMessage({ type: MessageType.CancelRequest, sessionId: oldSession, tabId: 'same-tab' });
    const second = send(oldSession, 'second');
    await settleMicrotasks();
    assert.strictEqual(replies.length, 2);
    profile = 'next';
    Panel.reloadCurrentPanelForStorageChange();
    panel.dispose();
    replies[1]({ ...response, body: 'late-second' });
    replies[0]({ ...response, body: 'late-first' });
    await Promise.all([first, second]);
    assert.deepStrictEqual(posted, []);
    assert.deepStrictEqual(storage.getHistory(), []);
    profile = 'default';
    assert.deepStrictEqual(storage.getHistory(), []);
  });
});
