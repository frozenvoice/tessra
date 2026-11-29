import * as assert from 'assert';
import * as http from 'http';
import Module = require('module');
import * as vm from 'vm';
import type { AddressInfo } from 'net';
import { HttpService } from '../../services/HttpService';
import { getRequestPanelResponseClientScript } from '../../panels/requestPanel/requestPanelResponseClientScript';
import { TessraClientRuntime } from '../../webview/requestPanelClientEntry';
import type { RequestExecutor, RequestExecutorHost } from '../../panels/requestPanel/RequestExecutor';
import { MessageType, Response } from '../../models/types';

describe('Phase 3 Performance optimizations & functional correctness', () => {
  let RequestExecutorCtor: new (httpService: HttpService, host: RequestExecutorHost) => RequestExecutor;
  let restoreLoad: (() => void) | null = null;

  before(() => {
    const originalLoad = (Module as unknown as { _load: (...args: unknown[]) => unknown })._load;
    (Module as unknown as { _load: (...args: unknown[]) => unknown })._load = function (request: unknown, ...args: unknown[]): unknown {
      if (request === 'vscode') {
        return {
          env: { language: 'en' },
          workspace: {
            getConfiguration: () => ({
              get: (_k: string, fallback: unknown) => fallback,
            }),
          },
        };
      }
      return originalLoad.apply(this, [request, ...args]);
    };
    restoreLoad = () => {
      (Module as unknown as { _load: (...args: unknown[]) => unknown })._load = originalLoad;
    };
    RequestExecutorCtor = require('../../panels/requestPanel/RequestExecutor').RequestExecutor;
  });

  after(() => {
    restoreLoad?.();
  });

  it('strips duplicate binary response.body on Webview postMessage while keeping ScriptRunner and bodyBase64 intact', async () => {
    const binaryPayload = Buffer.alloc(128 * 1024);
    for (let i = 0; i < binaryPayload.length; i++) binaryPayload[i] = (i * 19 + 3) & 0xff;

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': binaryPayload.length });
      res.end(binaryPayload);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;

    try {
      const posted: Array<{ type: string; response?: Response }> = [];
      const executor = new RequestExecutorCtor(new HttpService(), {
        captureExecutionContext: () => ({ profileName: 'default', generation: 1, environmentId: null }),
        isExecutionContextCurrent: () => true,
        postMessage: (m) => posted.push(m as { type: string; response?: Response }),
        getActiveVariables: () => [],
        getDefaultHeaders: () => [],
        getScriptTimeoutMs: () => 2000,
        getAllowInsecureCertificates: () => false,
        saveEnvironmentChanges: () => undefined,
        saveToHistory: () => undefined,
        refreshHistory: () => undefined,
      });

      await executor.execute({
        type: MessageType.SendRequest,
        tabId: 'tab-bin',
        method: 'GET',
        url: `http://127.0.0.1:${port}/bin`,
        headers: [],
        params: [],
        body: '',
        bodyType: 'none',
        auth: { type: 'none' },
        scripts: { preRequest: '', test: 'test("has base64", () => expect(pm.response.text().length > 0).to.equal(true));' },
        saveToHistory: false,
      });

      const msg = posted.find((m) => m.type === MessageType.ReceiveResponse);
      assert.ok(msg?.response);
      assert.strictEqual(msg!.response!.body, '');
      assert.strictEqual(msg!.response!.bodyBase64, binaryPayload.toString('base64'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('bounds initial JSON tree DOM for large payloads and hydrates subtrees on expand without losing paths', () => {
    const largeData = {
      items: Array.from({ length: 1000 }, (_, i) => ({
        id: i,
        nested: { label: `entry-${i}`, flag: i % 2 === 0 },
      })),
    };

    const ctx = vm.createContext({
      TessraClientRuntime,
      Map,
      hljs: { highlight: (code: string) => ({ value: code }) },
      tabs: [],
      activeTabId: null,
      currentEnvName: null,
      pinnedResponses: [],
      lastResponse: null,
      compareSettings: TessraClientRuntime.normalizeCompareSettings(null),
      tr: (k: string) => k,
      tf: (k: string, args: { path?: string }) => `${k}:${args?.path || ''}`,
      tfCount: (_k: string, n: number) => `${n} items`,
      escapeHtml: TessraClientRuntime.escapeHtml,
      escapeAttr: TessraClientRuntime.escapeAttr,
      truncate: TessraClientRuntime.truncate,
      isBinaryContentType: TessraClientRuntime.isBinaryContentType,
      DEFAULT_COMPARE_FOLD_UNCHANGED: true,
      DEFAULT_COMPARE_IGNORE_HEADERS: [],
      DEFAULT_COMPARE_IGNORE_JSON_PATHS: [],
    });
    vm.runInContext(getRequestPanelResponseClientScript(), ctx);

    const lazyNodes = new Map<string, unknown>();
    const fakeTreeContainer: Record<string, unknown> = {
      innerHTML: '',
      _lazyNodes: lazyNodes,
      dataset: { togglesBound: 'true' },
    };
    const mountFn = ctx.mountJsonTree as (container: unknown, parsed: unknown) => void;
    const hydrateFn = ctx.hydrateLazyJsonNode as (container: unknown, childrenEl: unknown) => void;

    mountFn(fakeTreeContainer, largeData);
    const html = String(fakeTreeContainer.innerHTML);
    const initialRows = (html.match(/class="jt-row"/g) || []).length;
    assert.ok(initialRows < 1000, `Expected bounded initial rows, got ${initialRows}`);
    assert.ok(lazyNodes.size > 0, 'Expected deferred lazy subtrees for large JSON tree');

    const firstLazyMatch = html.match(/data-lazy-node="([^"]+)"/);
    assert.ok(firstLazyMatch);
    const lazyId = firstLazyMatch![1];
    const attrs = new Map<string, string>();
    const fakeChildrenEl = {
      dataset: { lazyNode: lazyId },
      innerHTML: '',
      removeAttribute: (name: string) => {
        attrs.delete(name);
        if (name === 'data-lazy-node') delete (fakeChildrenEl.dataset as Record<string, string>).lazyNode;
      },
    };
    hydrateFn(fakeTreeContainer, fakeChildrenEl);
    assert.ok(fakeChildrenEl.innerHTML.includes('entry-0') || fakeChildrenEl.innerHTML.includes('nested'));
  });
});
