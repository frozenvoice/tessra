import * as assert from 'assert';
import * as http from 'http';
import Module = require('module');
import type { AddressInfo } from 'net';
import { HttpService } from '../../services/HttpService';
import { SecretRedactor } from '../../services/secretVariables';
import { prepareExecutableRequest } from '../../panels/requestPanel/requestPreparation';
import { createScriptableRequest, normalizeRequestSettings } from '../../panels/requestPanel/requestUtils';
import type { RequestExecutor, RequestExecutorHost } from '../../panels/requestPanel/RequestExecutor';
import type { CollectionRunner, CollectionRunnerHost } from '../../panels/requestPanel/CollectionRunner';
import { CollectionItem, KeyValue, MessageType } from '../../models/types';

describe('Request preparation parity contract', () => {
  let RequestExecutorCtor: new (httpService: HttpService, host: RequestExecutorHost) => RequestExecutor;
  let CollectionRunnerCtor: new (httpService: HttpService, host: CollectionRunnerHost) => CollectionRunner;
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
    CollectionRunnerCtor = require('../../panels/requestPanel/CollectionRunner').CollectionRunner;
  });

  after(() => {
    restoreLoad?.();
  });

  it('produces identical prepared HTTP requests across RequestExecutor and CollectionRunner', async () => {
    const captured: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on('end', () => {
        captured.push({
          method: req.method || 'GET',
          url: req.url || '/',
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const sharedVars: KeyValue[] = [
        { key: 'baseUrl', value: baseUrl, enabled: true },
        { key: 'itemId', value: 'env-item', enabled: true },
        { key: 'token', value: 'parity-token', enabled: true },
        { key: 'greeting', value: 'hi', enabled: true },
      ];
      const defaultHeaders: KeyValue[] = [
        { key: 'X-Default', value: 'kept', enabled: true },
        { key: 'X-Override', value: 'from-default', enabled: true },
      ];
      const baseRequest = {
        method: 'POST' as const,
        url: '{{baseUrl}}/v1/items/{{itemId}}?fromUrl=1',
        headers: [
          { key: 'X-Override', value: 'from-request', enabled: true },
        ],
        params: [
          { key: 'filter', value: 'active', enabled: true },
          { key: 'ignored', value: 'off', enabled: false },
        ],
        pathVariableOverrides: [{ key: 'itemId', value: 'override-99', enabled: true }],
        body: '',
        bodyType: 'formdata' as const,
        formData: [
          { id: 'f1', key: 'msg', value: '{{greeting}}', enabled: true, type: 'text' as const },
          { id: 'f2', key: 'skip', value: 'no', enabled: false, type: 'text' as const },
        ],
        binaryFilePath: '',
        auth: { type: 'bearer' as const, bearer: { token: '{{token}}' } },
      };

      const direct = await prepareExecutableRequest({
        requestState: createScriptableRequest(baseRequest),
        initialMethod: baseRequest.method,
        pathVariableOverrides: baseRequest.pathVariableOverrides,
        sourceDefaults: defaultHeaders,
        vars: sharedVars,
        settings: normalizeRequestSettings({}),
        redactor: new SecretRedactor([]),
      });
      assert.strictEqual(direct.ok, true);

      const httpService = new HttpService();
      const executorMessages: Array<{ type: string }> = [];
      const executorHost: RequestExecutorHost = {
        captureExecutionContext: () => ({ profileName: 'default', generation: 1, environmentId: null }),
        isExecutionContextCurrent: () => true,
        postMessage: (m) => executorMessages.push(m as { type: string }),
        getActiveVariables: () => sharedVars,
        getDefaultHeaders: () => defaultHeaders,
        getScriptTimeoutMs: () => 2000,
        getAllowInsecureCertificates: () => false,
        saveEnvironmentChanges: () => undefined,
        saveToHistory: () => undefined,
        refreshHistory: () => undefined,
      };
      const executor = new RequestExecutorCtor(httpService, executorHost);
      await executor.execute({
        type: MessageType.SendRequest,
        tabId: 'tab-parity',
        ...baseRequest,
        saveToHistory: false,
      });

      const runnerMessages: Array<{ type: string; index?: number }> = [];
      const runnerHost: CollectionRunnerHost = {
        ...executorHost,
        postMessage: (m) => runnerMessages.push(m as { type: string; index?: number }),
      };
      const runner = new CollectionRunnerCtor(httpService, runnerHost);
      const items: CollectionItem[] = [
        {
          id: 'req-1',
          type: 'request',
          name: 'Parity Request',
          request: {
            id: 'req-1',
            name: 'Parity Request',
            ...baseRequest,
            saveToHistory: false,
          },
        },
      ];
      await runner.runCollection('Parity', items, { iterations: 1, delayMs: 0, stopOnFailure: false });

      assert.strictEqual(captured.length, 2);
      const [singleWire, runnerWire] = captured;
      assert.strictEqual(singleWire.method, runnerWire.method);
      assert.strictEqual(singleWire.url, runnerWire.url);
      assert.strictEqual(singleWire.url, '/v1/items/override-99?filter=active');
      assert.strictEqual(singleWire.headers['authorization'], runnerWire.headers['authorization']);
      assert.strictEqual(singleWire.headers['authorization'], 'Bearer parity-token');
      assert.strictEqual(singleWire.headers['x-default'], 'kept');
      assert.strictEqual(runnerWire.headers['x-default'], 'kept');
      assert.strictEqual(singleWire.headers['x-override'], 'from-request');
      assert.strictEqual(runnerWire.headers['x-override'], 'from-request');
      assert.ok(singleWire.body.includes('name="msg"\r\n\r\nhi'));
      assert.ok(runnerWire.body.includes('name="msg"\r\n\r\nhi'));
      assert.ok(!singleWire.body.includes('skip'));
      assert.ok(!runnerWire.body.includes('skip'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
