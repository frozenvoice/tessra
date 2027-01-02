import * as assert from 'assert';
import * as http from 'http';
import * as vm from 'vm';
import type { CollectionRunnerHost } from '../../panels/requestPanel/CollectionRunner';
import { formatCollectionRunReportJson, formatCollectionRunReportMarkdown, redactRunnerReportUrl } from '../../panels/requestPanel/runnerReport';
import { HttpService } from '../../services/HttpService';
import { SecretRedactor } from '../../services/secretVariables';
import { CollectionItem, KeyValue, MessageType, Request } from '../../models/types';
import { getRequestPanelRunnerClientScript } from '../../panels/requestPanel/requestPanelRunnerClientScript';

const Module = require('module');

function loadCollectionRunner() {
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
    if (request === 'vscode') {
      return {
        workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) },
        window: { showInformationMessage: () => undefined },
      };
    }
    return originalLoad.apply(this, [request, parent, isMain]);
  };
  try {
    delete require.cache[require.resolve('../../panels/requestPanel/CollectionRunner')];
    return (require('../../panels/requestPanel/CollectionRunner') as typeof import('../../panels/requestPanel/CollectionRunner')).CollectionRunner;
  } finally {
    Module._load = originalLoad;
  }
}

function makeRequest(id: string, name: string, url: string, testScript: string): Request {
  return {
    id,
    name,
    method: 'GET',
    url,
    headers: [],
    params: [],
    body: '',
    bodyType: 'none',
    auth: { type: 'none' },
    scripts: { preRequest: '', test: testScript },
  };
}

describe('Phase 4-3 Runner per-assertion details & JSON/Markdown export', () => {
  it('sends one report export message for each JSON or Markdown button click', () => {
    const posted: unknown[] = [];
    const buttons = new Map<string, { click(): void }>();
    const overlay = {
      className: '', innerHTML: '', remove() {},
      querySelector(selector: string) {
        const listeners: Array<() => void> = [];
        const button = buttons.get(selector);
        if (button) { return button; }
        const element = {
          addEventListener(_event: string, listener: () => void) { listeners.push(listener); },
          click() { listeners.forEach(listener => listener.call(element)); },
        };
        buttons.set(selector, element);
        return element;
      },
    };
    const context = vm.createContext({
      document: { createElement: () => overlay, body: { appendChild() {} } },
      vscode: { postMessage: (message: unknown) => posted.push(message) },
      escapeHtml: String, tr: String, tf: String,
      syncPanelWidthClasses() {},
    });
    vm.runInContext(getRequestPanelRunnerClientScript(), context);
    vm.runInContext('showRunner({ name: "Synthetic", total: 1 })', context);
    buttons.get('.js-runner-export-json')!.click();
    buttons.get('.js-runner-export-md')!.click();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(posted)), [
      { type: 'exportCollectionRunReport', format: 'json' },
      { type: 'exportCollectionRunReport', format: 'markdown' },
    ]);
  });

  it('redacts userinfo and secret query params in exported URLs without breaking variable tokens', () => {
    assert.strictEqual(
      redactRunnerReportUrl('https://alice:hunter2@api.example.com/v1/data?api_key=secret-123&page=2&token=tok_xyz'),
      'https://[redacted]@api.example.com/v1/data?api_key=[redacted]&page=2&token=[redacted]'
    );
    assert.strictEqual(
      redactRunnerReportUrl('https://api.example.com/v1/data?api_key={{API_KEY}}&limit=5'),
      'https://api.example.com/v1/data?api_key={{API_KEY}}&limit=5'
    );
  });

  it('captures per-assertion pass/fail results in RunCollectionProgress and generates redacted JSON/Markdown reports', async () => {
    const CollectionRunner = loadCollectionRunner();
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, path: req.url }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const posted: Array<Record<string, unknown>> = [];
      let vars: KeyValue[] = [];
      const host: CollectionRunnerHost = {
        captureExecutionContext: () => ({ profileName: 'default', profileId: 'default', environmentId: null, generation: 1 }),
        isExecutionContextCurrent: () => true,
        postMessage: (msg) => posted.push(msg as Record<string, unknown>),
        getActiveVariables: () => vars,
        getDefaultHeaders: () => [],
        getAllowInsecureCertificates: () => false,
        getScriptTimeoutMs: () => 2000,
        saveEnvironmentChanges: (_ctx, _before, after) => { vars = after; },
        saveToHistory: () => undefined,
        refreshHistory: () => undefined,
      };

      const runner = new CollectionRunner(new HttpService(), host);
      const items: CollectionItem[] = [
        {
          id: 'item-1',
          type: 'request',
          name: 'Health Check',
          request: makeRequest(
            'item-1',
            'Health Check',
            `${baseUrl}/health?token=secret-999&v=1`,
            `
pm.test('status is 200', () => pm.expect(pm.response.code).to.equal(200));
pm.test('body check fails intentionally', () => pm.expect(pm.response.json().ok).to.equal(false));
`
          ),
        },
      ];

      await runner.runCollection('Smoke Suite', items);

      const progress = posted.find((m) => m.type === MessageType.RunCollectionProgress);
      assert.ok(progress);
      assert.strictEqual(progress!.failed, 1);
      assert.ok(Array.isArray(progress!.tests));
      assert.strictEqual((progress!.tests as Array<{ passed: boolean }>).length, 2);
      assert.strictEqual((progress!.tests as Array<{ passed: boolean }>)[0].passed, true);
      assert.strictEqual((progress!.tests as Array<{ passed: boolean }>)[1].passed, false);

      const jsonReport = runner.buildLastRunReport('json');
      assert.ok(jsonReport);
      assert.strictEqual(jsonReport!.defaultName, 'Smoke-Suite-report.json');
      const parsedJson = JSON.parse(jsonReport!.content);
      assert.strictEqual(parsedJson.failed, 1);
      assert.strictEqual(parsedJson.results[0].tests.length, 2);
      assert.ok(!jsonReport!.content.includes('secret-999'), 'Expected query secret to be redacted');

      const mdReport = runner.buildLastRunReport('markdown');
      assert.ok(mdReport);
      assert.strictEqual(mdReport!.defaultName, 'Smoke-Suite-report.md');
      assert.ok(mdReport!.content.includes('# Collection Run Report: Smoke Suite'));
      assert.ok(mdReport!.content.includes('1/2'));
      assert.ok(mdReport!.content.includes('[PASS] status is 200'));
      assert.ok(mdReport!.content.includes('[FAIL] body check fails intentionally'));
      assert.ok(!mdReport!.content.includes('secret-999'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('테스트 이름과 오류에 들어간 비밀값을 가리고 실행 상태를 알린다', async () => {
    const CollectionRunner = loadCollectionRunner();
    const server = http.createServer((_req, res) => res.end('{}'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    try {
      const posted: Array<Record<string, unknown>> = [];
      const running: boolean[] = [];
      const token = { id: '11111111-1111-4111-8111-111111111111', key: 'token', value: 'synthetic-secret-value', enabled: true,
        secretRef: { id: '22222222-2222-4222-8222-222222222222' } };
      const host: CollectionRunnerHost = {
        captureExecutionContext: () => ({ profileName: 'default', profileId: 'default', environmentId: null, generation: 1 }),
        isExecutionContextCurrent: () => true,
        postMessage: (msg) => { posted.push(msg as Record<string, unknown>); running.push(runner.isRunning()); },
        resolveSecretVariables: async (_context, variables) => ({ variables, redactor: new SecretRedactor([token]) }),
        getActiveVariables: () => [token], getDefaultHeaders: () => [], getAllowInsecureCertificates: () => false,
        getScriptTimeoutMs: () => 2000, saveEnvironmentChanges: () => undefined, saveToHistory: () => undefined, refreshHistory: () => undefined,
      };
      const runner = new CollectionRunner(new HttpService(), host);
      assert.strictEqual(runner.isRunning(), false);
      const script = `const value = pm.environment.get('token');
pm.test('uses ' + value, () => { throw new Error('bad ' + value); });`;
      await runner.runCollection('Secrets', [{ id: 'i', type: 'request', name: 'R', request: makeRequest('i', 'R', url, script) }]);
      assert.ok(running[0]);
      assert.strictEqual(runner.isRunning(), false);
      assert.match(JSON.stringify(posted), /"name":"uses /);
      assert.ok(!JSON.stringify(posted).includes('synthetic-secret-value'));
      assert.ok(!runner.buildLastRunReport('json')!.content.includes('synthetic-secret-value'));
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  });

  it('테스트가 있으면 테스트 결과로, 없으면 HTTP 상태로 성공을 판단하고 저장된 JSON 요청에 Content-Type을 붙인다', async () => {
    const CollectionRunner = loadCollectionRunner();
    const contentTypes: Array<string | undefined> = [];
    const server = http.createServer((req, res) => { contentTypes.push(req.headers['content-type']); res.writeHead(404); res.end('{}'); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/missing`;
    try {
      const posted: Array<Record<string, unknown>> = [];
      const host: CollectionRunnerHost = {
        captureExecutionContext: () => ({ profileName: 'default', profileId: 'default', environmentId: null, generation: 1 }),
        isExecutionContextCurrent: () => true,
        postMessage: (msg) => posted.push(msg as Record<string, unknown>),
        getActiveVariables: () => [],
        getDefaultHeaders: () => [],
        getAllowInsecureCertificates: () => false,
        getScriptTimeoutMs: () => 2000,
        saveEnvironmentChanges: () => undefined,
        saveToHistory: () => undefined,
        refreshHistory: () => undefined,
      };
      const cases = [
        { name: 'expected 404', script: "pm.test('404', () => pm.expect(pm.response.code).to.equal(404));", failed: false },
        { name: 'wrong expectation', script: "pm.test('200', () => pm.expect(pm.response.code).to.equal(200));", failed: true },
        { name: 'no tests', script: '', failed: true },
        { name: 'script error', script: "pm.test('404', () => pm.expect(pm.response.code).to.equal(404)); throw new Error('boom');", failed: true },
      ];
      const items: CollectionItem[] = cases.map(({ name, script }) => ({ id: name, type: 'request', name,
        request: { ...makeRequest(name, name, url, script), method: 'POST', body: '{}', bodyType: 'json' } }));
      await new CollectionRunner(new HttpService(), host).runCollection('Expected failures', items);
      const progress = posted.filter((message) => message.type === MessageType.RunCollectionProgress);
      assert.deepStrictEqual(progress.map((message) => message.requestFailed), cases.map((entry) => entry.failed));
      assert.deepStrictEqual(contentTypes, cases.map(() => 'application/json'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('produces syntactically valid Runner client script and formats escaped report sections', () => {
    assert.doesNotThrow(() => new vm.Script(getRequestPanelRunnerClientScript()));
    const sampleJson = formatCollectionRunReportJson({
      name: 'Audit',
      startedAt: '2026-01-01T00:00:00.000Z',
      totalTimeMs: 42,
      total: 1,
      collectionTotal: 1,
      selectedTotal: 1,
      iterations: 1,
      passed: 1,
      failed: 0,
      skipped: 0,
      stopped: false,
      stoppedOnFailure: false,
      results: [{
        index: 0,
        requestIndex: 0,
        iteration: 1,
        name: 'Ping',
        method: 'GET',
        url: 'https://example.com/ping?key=topsecret',
        status: 200,
        statusText: 'OK',
        time: 42,
        failed: false,
        error: null,
        tests: [{ name: 'status 200', passed: true }],
      }],
    });
    assert.ok(sampleJson.includes('key=[redacted]'));
    const md = formatCollectionRunReportMarkdown(JSON.parse(sampleJson));
    assert.ok(md.includes('| 1 | 1 | GET | Ping | 200 OK | 42 ms | 1/1 | PASS |'));
  });
});
