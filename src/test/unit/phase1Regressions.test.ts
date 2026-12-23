import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import Module = require('module');
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import type { AddressInfo } from 'net';
import { CodegenService } from '../../services/CodegenService';
import { CurlService } from '../../services/CurlService';
import { RequestBodyService } from '../../services/RequestBodyService';
import { getRequestPanelClientScript } from '../../panels/requestPanel/requestPanelClientScript';
import { getRequestPanelResponseClientScript } from '../../panels/requestPanel/requestPanelResponseClientScript';
import { TessraClientRuntime } from '../../webview/requestPanelClientEntry';

const repoRoot = path.resolve(__dirname, '../../../..');

function createRenderedClientScript(): string {
  return getRequestPanelClientScript({
    localizedStrings: JSON.stringify({
      'webview.key': 'Key',
      'webview.value': 'Value',
      'webview.text': 'Text',
      'webview.file': 'File',
      'webview.filePath': 'File path',
      'webview.browse': 'Browse',
      'webview.remove': 'Remove',
      'webview.fileSelected': 'File: {name}',
      'webview.formDataSummaryFields': '{count} fields',
      'webview.formDataSummaryFiles': '{count} files',
      'webview.formDataSummaryText': '{count} text',
      'webview.stage.newRequest': 'New Request',
      'webview.loading': 'Sending...',
      'webview.loading.hint': 'Waiting for response',
    }),
    dateLocale: 'en-US',
    displayLanguage: 'en',
    requestPanelTheme: 'default',
    sessionId: 'sess-1',
    profileName: 'default',
  });
}

function extractFunctionBlock(script: string, signature: string): string {
  const start = script.indexOf(signature);
  assert.ok(start >= 0, `Could not find ${signature}`);
  const bodyStart = script.indexOf('{', start);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = bodyStart; i < script.length; i++) {
    const ch = script[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && (inSingle || inDouble)) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) {
      continue;
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return script.slice(start, i + 1);
      }
    }
  }
  throw new Error(`Unclosed function block for ${signature}`);
}

describe('Phase 1 Regressions', () => {
  describe('1-1 collectFormData & multipart integrity', () => {
    it('defines collectFormData only once and preserves disabled checkboxes, empty filtering, null safety, and row IDs', () => {
      const script = createRenderedClientScript();
      const matches = script.match(/function collectFormData\(/g) || [];
      assert.strictEqual(matches.length, 1, 'collectFormData must only be declared once');

      const fnCode = extractFunctionBlock(script, 'function collectFormData(container)');
      const ctx = vm.createContext({
        Math,
        TessraClientRuntime,
      });
      vm.runInContext(fnCode, ctx);
      const collectFormData = ctx.collectFormData as (container: unknown) => Array<{
        id: string;
        key: string;
        value: string;
        enabled: boolean;
        type: string;
      }>;

      assert.deepStrictEqual(JSON.parse(JSON.stringify(collectFormData(null))), []);
      assert.deepStrictEqual(JSON.parse(JSON.stringify(collectFormData(undefined))), []);

      const fakeRows = [
        {
          dataset: { rowId: 'fd_keep_1' },
          querySelector(sel: string) {
            if (sel.includes('checkbox')) return { checked: true };
            if (sel === '.js-formdata-key') return { value: 'greeting' };
            if (sel === '.js-formdata-value') return { value: 'hello' };
            if (sel === '.js-formdata-type') return { value: 'text' };
            return null;
          },
        },
        {
          dataset: { rowId: 'fd_disabled_file' },
          querySelector(sel: string) {
            if (sel.includes('checkbox')) return { checked: false };
            if (sel === '.js-formdata-key') return { value: 'secretFile' };
            if (sel === '.js-formdata-value') return { value: '/tmp/secret.bin' };
            if (sel === '.js-formdata-type') return { value: 'file' };
            return null;
          },
        },
        {
          dataset: { rowId: 'fd_empty' },
          querySelector(sel: string) {
            if (sel.includes('checkbox')) return { checked: true };
            if (sel === '.js-formdata-key') return { value: '' };
            if (sel === '.js-formdata-value') return { value: '' };
            if (sel === '.js-formdata-type') return { value: 'text' };
            return null;
          },
        },
      ];

      const collected = collectFormData({
        querySelectorAll(selector: string) {
          assert.strictEqual(selector, '.formdata-row');
          return fakeRows;
        },
      });

      assert.deepStrictEqual(JSON.parse(JSON.stringify(collected)), [
        { id: 'fd_keep_1', key: 'greeting', value: 'hello', enabled: true, type: 'text' },
        { id: 'fd_disabled_file', key: 'secretFile', value: '/tmp/secret.bin', enabled: false, type: 'file' },
      ]);
    });

    it('CurlService.generate excludes enabled=false form-data fields and includes omitted enabled fields', () => {
      const cmd = CurlService.generate({
        method: 'POST',
        url: 'https://example.com/upload',
        bodyType: 'formdata',
        formData: [
          { id: '1', key: 'defaultEnabled', value: 'yes', type: 'text' } as unknown as {
            id: string;
            key: string;
            value: string;
            enabled: boolean;
            type: 'text';
          },
          { id: '2', key: 'hiddenSecret', value: '/tmp/secret.txt', enabled: false, type: 'file' },
        ],
      });
      assert.ok(cmd.includes('defaultEnabled=yes'));
      assert.ok(!cmd.includes('hiddenSecret'));
      assert.ok(!cmd.includes('/tmp/secret.txt'));
    });
  });

  describe('1-2 Tab duplication & state isolation', () => {
    it('deep-clones mutable structures, preserves pathVariableOverrides/UI settings, and isolates requestId', () => {
      const script = createRenderedClientScript();
      const cloneKvCode = extractFunctionBlock(script, 'function cloneKvList(items)');
      const cloneFdCode = extractFunctionBlock(script, 'function cloneFormDataList(items, regenerateIds)');
      const cloneAuthCode = extractFunctionBlock(script, 'function cloneAuthConfig(auth)');
      const cloneScriptsCode = extractFunctionBlock(script, 'function cloneScriptsConfig(scripts)');
      const dupMatch = script.match(/case 'duplicate':[\s\S]*?break;/);
      assert.ok(dupMatch, 'duplicate case should exist');

      const createdPayloads: Array<Record<string, unknown>> = [];
      const originalTab = {
        id: 'tab_1',
        requestId: 'req-saved-1',
        name: 'Saved Upload',
        autoName: false,
        requestType: 'http',
        requestEditorTab: 'body',
        requestEditorExpanded: false,
        requestSplitHeightPx: 320,
        method: 'POST',
        url: 'https://api.example.com/users/{{userId}}',
        headers: [{ key: 'X-Api', value: 'v1', enabled: true }],
        params: [{ key: 'q', value: '1', enabled: true }],
        pathVariableOverrides: [{ key: 'userId', value: '42', enabled: true }],
        body: '',
        bodyType: 'formdata',
        formData: [{ id: 'fd_orig_1', key: 'doc', value: '/tmp/a.txt', enabled: true, type: 'file' }],
        binaryFilePath: '',
        auth: { type: 'bearer', bearer: { token: 'tok' } },
        scripts: { preRequest: 'console.log(1)', test: 'test("ok",()=>{})' },
        timeout: 5000,
        followRedirects: true,
        saveToHistory: true,
        tlsValidation: 'default',
        maxResponseSizeKb: 0,
        retryCount: 0,
        retryDelayMs: 0,
        stopAfterHeaders: false,
        skipDefaultHeaders: false,
        disableScripts: false,
        scriptsTrusted: true,
        webSocketKeepAliveEnabled: false,
        webSocketKeepAliveIntervalSeconds: 30,
        webSocketKeepAliveMessage: 'ping',
        jsonFormatStyle: 'pretty',
        xmlFormatStyle: 'pretty',
        formatIndent: '4',
        responseSearchQuery: 'match',
        responseSearchIndex: 2,
        responseSearchCaseSensitive: true,
        responseSearchRegex: false,
        scriptHelpCollapsed: true,
        pinned: true,
      };

      const ctx = vm.createContext({
        Math,
        JSON,
        TessraClientRuntime,
        tab: originalTab,
        saveActiveTabState: () => undefined,
        prunePathVariableOverrides: (_u: string, items: unknown[]) => items,
        normalizeRequestSplitHeight: (v: unknown) => v,
        normalizeWebSocketKeepAliveInterval: (v: unknown) => v,
        normalizeWebSocketKeepAliveMessage: (v: unknown) => v,
        createTab: (payload: Record<string, unknown>) => createdPayloads.push(payload),
      });
      vm.runInContext([cloneKvCode, cloneFdCode, cloneAuthCode, cloneScriptsCode].join('\n'), ctx);
      vm.runInContext(`(function(){ switch ('duplicate') { ${dupMatch![0]} } })()`, ctx);

      assert.strictEqual(createdPayloads.length, 1);
      const dup = createdPayloads[0];
      assert.strictEqual(dup.requestId, undefined);
      assert.strictEqual(dup.pinned, false);
      assert.strictEqual(dup.requestEditorExpanded, false);
      assert.strictEqual(dup.requestSplitHeightPx, 320);
      assert.strictEqual(dup.responseSearchQuery, '');
      assert.strictEqual(dup.responseSearchIndex, 0);
      assert.deepStrictEqual(JSON.parse(JSON.stringify(dup.pathVariableOverrides)), [{ key: 'userId', value: '42', enabled: true }]);

      (dup.headers as Array<{ value: string }>)[0].value = 'mutated';
      (dup.pathVariableOverrides as Array<{ value: string }>)[0].value = '99';
      (dup.auth as { bearer: { token: string } }).bearer.token = 'changed';
      (dup.scripts as { preRequest: string }).preRequest = 'changed';
      const dupFd = dup.formData as Array<{ id: string; value: string }>;
      dupFd[0].value = '/tmp/b.txt';

      assert.strictEqual(originalTab.headers[0].value, 'v1');
      assert.strictEqual(originalTab.pathVariableOverrides[0].value, '42');
      assert.strictEqual(originalTab.auth.bearer.token, 'tok');
      assert.strictEqual(originalTab.scripts.preRequest, 'console.log(1)');
      assert.strictEqual(originalTab.formData[0].value, '/tmp/a.txt');
      assert.notStrictEqual(dupFd[0].id, originalTab.formData[0].id);
    });
  });

  describe('1-3 Elapsed timer lifecycle', () => {
    it('tracks _elapsedTimer handle, prevents stale callbacks across cancel/resend and tab switches, and recovers DOM on switch back', () => {
      const script = createRenderedClientScript();
      const responseScript = getRequestPanelResponseClientScript();
      const sendFn = extractFunctionBlock(script, 'function sendActiveTab()');
      const clearFn = extractFunctionBlock(script, 'function clearTabRequestState(tab)');
      const clearAllFn = extractFunctionBlock(script, 'function clearAllTabRequestState()');
      const syncFn = extractFunctionBlock(script, 'function syncActiveLoadingElapsedTimer(mc, tab, requestToken)');
      const buildResFn = extractFunctionBlock(responseScript, 'function buildHttpResponseAreaHtml(tab)');

      let nowMs = 1000;
      let nextTimerId = 1;
      const timeouts = new Map<number, { fn: () => void; at: number }>();
      const intervals = new Map<number, { fn: () => void; every: number; nextAt: number }>();

      const makeLoadingDom = () => {
        const loadingSummary = {
          ownerDocument: {
            createElement: () => ({ className: '', textContent: '' }),
          },
          children: [] as Array<{ className: string; textContent: string }>,
          querySelector(sel: string) {
            return sel === '.js-elapsed-timer' ? this.children[0] || null : null;
          },
          appendChild(el: { className: string; textContent: string }) {
            this.children.push(el);
          },
        };
        return {
          loadingSummary,
          mc: {
            querySelector(sel: string) {
              if (sel === '.js-loading-summary') return loadingSummary;
              if (sel === '.js-header-rows') return null;
              if (sel === '.js-url') return { classList: { add() {} } };
              return null;
            },
          },
        };
      };

      const domA = makeLoadingDom();
      const tabA: Record<string, unknown> = {
        id: 'tab_a',
        method: 'GET',
        url: 'http://127.0.0.1/held',
        headers: [],
        params: [],
        pathVariableOverrides: [],
        body: '',
        bodyType: 'none',
        formData: [],
        binaryFilePath: '',
        auth: { type: 'none' },
        scripts: { preRequest: '', test: '' },
        loading: false,
      };
      const tabB: Record<string, unknown> = {
        id: 'tab_b',
        method: 'GET',
        url: 'http://127.0.0.1/users',
        loading: false,
      };

      const ctx: Record<string, unknown> = {
        Date: { now: () => nowMs },
        Math,
        TessraClientRuntime,
        requestExecutionSeq: 0,
        tabs: [tabA, tabB],
        activeTabId: 'tab_a',
        mainContent: domA.mc,
        document: {
          createElement: () => ({ className: '', textContent: '' }),
        },
        setTimeout: (fn: () => void, ms: number) => {
          const id = nextTimerId++;
          timeouts.set(id, { fn, at: nowMs + ms });
          return id;
        },
        clearTimeout: (id: number) => timeouts.delete(id),
        setInterval: (fn: () => void, ms: number) => {
          const id = nextTimerId++;
          intervals.set(id, { fn, every: ms, nextAt: nowMs + ms });
          return id;
        },
        clearInterval: (id: number) => intervals.delete(id),
        saveActiveTabState: () => undefined,
        ensureTrustedScriptsBeforeSend: () => true,
        collectAllKv: () => [],
        prunePathVariableOverrides: () => [],
        normalizeTlsValidation: (v: unknown) => v || 'default',
        normalizeMaxResponseSizeSetting: (v: unknown) => v || 0,
        normalizeNumberSetting: (v: unknown) => v || 0,
        renderRequestActivity: () => undefined,
        escapeHtml: (s: string) => s,
        tr: (k: string) => k,
        vscode: { postMessage: () => undefined },
      };
      const origClearTimeout = globalThis.clearTimeout;
      const origClearInterval = globalThis.clearInterval;
      (globalThis as unknown as { clearTimeout: (id: number) => void }).clearTimeout = (id: number) => timeouts.delete(id);
      (globalThis as unknown as { clearInterval: (id: number) => void }).clearInterval = (id: number) => intervals.delete(id);
      try {
        vm.createContext(ctx);
        vm.runInContext([clearFn, clearAllFn, syncFn, sendFn, buildResFn].join('\n'), ctx);

        // 1. Send Request #1 and trigger 3000ms threshold
        (ctx.sendActiveTab as () => void)();
        assert.strictEqual(timeouts.size, 1);
        const timer1 = [...timeouts.values()][0];
        nowMs = timer1.at;
        timeouts.clear();
        timer1.fn();

        assert.ok(tabA._elapsedTimer, '_elapsedTimer should be stored directly on tab');
        assert.strictEqual(intervals.size, 1);
        assert.strictEqual(domA.loadingSummary.children[0].textContent, '3.0s');

        // 2. Switch to Tab B while Tab A is loading -> interval must NOT touch Tab B DOM
        ctx.activeTabId = 'tab_b';
        const tabBDom = { querySelector: () => ({ appendChild() { throw new Error('touched tab B DOM'); } }) };
        ctx.mainContent = tabBDom;
        nowMs += 200;
        [...intervals.values()][0].fn();

        // 3. Switch back to Tab A -> buildHttpResponseAreaHtml renders .js-elapsed-timer immediately
        ctx.activeTabId = 'tab_a';
        ctx.mainContent = domA.mc;
        const renderedHtml = (ctx.buildHttpResponseAreaHtml as (t: unknown) => string)(tabA);
        assert.ok(renderedHtml.includes('js-elapsed-timer'));
        assert.ok(renderedHtml.includes('3.2s'));

        // 4. Cancel then immediately send Request #2
        (ctx.clearTabRequestState as (t: unknown) => void)(tabA);
        assert.strictEqual(tabA._elapsedTimer, null);
        assert.strictEqual(intervals.size, 0);

        nowMs = 5000;
        (ctx.sendActiveTab as () => void)();
        assert.strictEqual(timeouts.size, 1);

        // Stale Request #1 callback must do nothing when fired on Request #2
        timer1.fn();
        assert.strictEqual(tabA.progressVisible, false);

        // Clean up all timers on profile swap / unload
        (ctx.clearAllTabRequestState as () => void)();
        assert.strictEqual(timeouts.size, 0);
        assert.strictEqual(intervals.size, 0);
      } finally {
        globalThis.clearTimeout = origClearTimeout;
        globalThis.clearInterval = origClearInterval;
      }
    });
  });

  describe('1-4 Axios & Java multipart Codegen', () => {
    it('Axios form-data ignores case-insensitive Content-Type and Content-Length and sends valid multipart wire payload to HTTP server', async () => {
      const fixturePath = path.join(os.tmpdir(), `tessra-axios-codegen-${Date.now()}.txt`);
      fs.writeFileSync(fixturePath, 'axios-wire-payload', 'utf8');

      const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
      const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        req.on('end', () => {
          received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const port = (server.address() as AddressInfo).port;

      try {
        const code = CodegenService.generate('axios', {
          method: 'POST',
          url: `http://127.0.0.1:${port}/upload`,
          headers: [
            { key: 'content-type', value: 'multipart/form-data; boundary=wrong-lower', enabled: true },
            { key: 'Content-Type', value: 'application/json', enabled: true },
            { key: 'Content-Length', value: '9999', enabled: true },
            { key: 'X-Custom', value: 'keep-me', enabled: true },
          ],
          params: [],
          body: '',
          bodyType: 'formdata',
          formData: [
            { id: '1', key: 'note', value: 'hello', enabled: true, type: 'text' },
            { id: '2', key: 'upload', value: fixturePath, enabled: true, type: 'file' },
          ],
          binaryFilePath: '',
          auth: { type: 'bearer', bearer: { token: 'axios-tok' } },
        });

        assert.ok(!code.includes('wrong-lower'));
        assert.ok(!code.includes('application/json'));
        assert.ok(!code.includes('"Content-Length"'));
        assert.ok(code.includes('...form.getHeaders()'));
        assert.ok(code.includes('"Authorization": "Bearer axios-tok"'));
        assert.ok(code.includes('"X-Custom": "keep-me"'));

        class FakeFormData {
          private readonly boundary = '----TessraAxiosBoundaryTest';
          private readonly entries: Array<{ key: string; value: unknown }> = [];
          append(key: string, value: unknown) {
            this.entries.push({ key, value });
          }
          getHeaders() {
            return { 'content-type': `multipart/form-data; boundary=${this.boundary}` };
          }
          async toBuffer(): Promise<Buffer> {
            const parts: Buffer[] = [];
            for (const entry of this.entries) {
              parts.push(Buffer.from(`--${this.boundary}\r\n`));
              if (typeof entry.value === 'string') {
                parts.push(Buffer.from(`Content-Disposition: form-data; name="${entry.key}"\r\n\r\n${entry.value}\r\n`));
              } else {
                const stream = entry.value as fs.ReadStream;
                const chunks: Buffer[] = [];
                for await (const chunk of stream) {
                  chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                }
                const fname = path.basename(String(stream.path));
                parts.push(Buffer.from(`Content-Disposition: form-data; name="${entry.key}"; filename="${fname}"\r\n\r\n`));
                parts.push(Buffer.concat(chunks));
                parts.push(Buffer.from('\r\n'));
              }
            }
            parts.push(Buffer.from(`--${this.boundary}--\r\n`));
            return Buffer.concat(parts);
          }
        }

        const axiosMock = async (cfg: { method: string; url: string; headers: Record<string, string>; data: FakeFormData }) => {
          const payload = await cfg.data.toBuffer();
          const res = await fetch(cfg.url, {
            method: cfg.method.toUpperCase(),
            headers: cfg.headers,
            body: new Uint8Array(payload),
          });
          return { status: res.status, data: await res.json() };
        };

        const done = new Promise<void>((resolve, reject) => {
          const ctx = vm.createContext({
            require: (mod: string) => {
              if (mod === 'axios') return axiosMock;
              if (mod === 'form-data') return FakeFormData;
              if (mod === 'fs') return fs;
              return require(mod);
            },
            console: {
              log: () => resolve(),
              error: (err: unknown) => reject(err),
            },
          });
          vm.runInContext(code, ctx);
        });
        await done;

        assert.strictEqual(received.length, 1);
        assert.strictEqual(received[0].headers['content-type'], 'multipart/form-data; boundary=----TessraAxiosBoundaryTest');
        assert.strictEqual(received[0].headers['authorization'], 'Bearer axios-tok');
        assert.strictEqual(received[0].headers['x-custom'], 'keep-me');
        assert.ok(received[0].body.includes('name="note"\r\n\r\nhello'));
        assert.ok(received[0].body.includes('axios-wire-payload'));
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        fs.rmSync(fixturePath, { force: true });
      }
    });

    it('Java form-data drops stale Content-Type/Content-Length headers and rejects CR/LF field names', () => {
      const code = CodegenService.generate('java', {
        method: 'POST',
        url: 'https://example.com/upload',
        headers: [
          { key: 'Content-Type', value: 'text/plain', enabled: true },
          { key: 'Content-Length', value: '123', enabled: true },
          { key: 'X-Trace', value: 't-1', enabled: true },
        ],
        params: [],
        body: '',
        bodyType: 'formdata',
        formData: [{ id: '1', key: 'field', value: 'val', enabled: true, type: 'text' }],
        binaryFilePath: '',
        auth: { type: 'none' },
      });

      assert.ok(!code.includes('setRequestProperty("Content-Type", "text/plain")'));
      assert.ok(!code.includes('setRequestProperty("Content-Length"'));
      assert.ok(code.includes('setRequestProperty("X-Trace", "t-1")'));
      assert.throws(() =>
        CodegenService.generate('axios', {
          method: 'POST',
          url: 'https://example.com/upload',
          headers: [],
          params: [],
          body: '',
          bodyType: 'formdata',
          formData: [{ id: '1', key: 'bad\r\nX-Inject: 1', value: 'x', enabled: true, type: 'text' }],
          binaryFilePath: '',
          auth: { type: 'none' },
        })
      );
    });
  });

  describe('1-5 RequestBodyService multipart header control-char safety', () => {
    it('rejects CR/LF/control chars before or after variable substitution, while preserving Unicode filenames and multiline field values', async () => {
      await assert.rejects(
        () =>
          RequestBodyService.prepare({
            bodyType: 'formdata',
            body: '',
            formData: [{ id: '1', key: '{{badKey}}', value: 'safe', enabled: true, type: 'text' }],
            binaryFilePath: '',
            headers: [],
            vars: [{ key: 'badKey', value: 'field\r\nContent-Type: text/html', enabled: true }],
          }),
        /control characters/i
      );

      await assert.rejects(
        () =>
          RequestBodyService.prepare({
            bodyType: 'formdata',
            body: '',
            formData: [{ id: '1', key: 'file', value: '/tmp/evil\nname.txt', enabled: true, type: 'file' }],
            binaryFilePath: '',
            headers: [],
            vars: [],
          }),
        /control characters/i
      );

      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-i18n-'));
      const unicodeFile = path.join(tempDir, '한글-日本語-"quote".txt');
      const fallbackSafeFile = path.join(tempDir, '한글-日本語-doc.txt');
      let targetFile = unicodeFile;
      try {
        fs.writeFileSync(unicodeFile, 'multi-lang-file', 'utf8');
      } catch {
        // Windows forbids literal `"` in NTFS filenames; test backslash/quote escaping on field key too.
        targetFile = fallbackSafeFile;
        fs.writeFileSync(fallbackSafeFile, 'multi-lang-file', 'utf8');
      }

      try {
        const prepared = await RequestBodyService.prepare({
          bodyType: 'formdata',
          body: '',
          formData: [
            { id: '1', key: 'notes\\"v1', value: 'line1\nline2\r\nline3', enabled: true, type: 'text' },
            { id: '2', key: 'doc', value: targetFile, enabled: true, type: 'file' },
          ],
          binaryFilePath: '',
          headers: [],
          vars: [],
        });

        const text = (prepared.data as Buffer).toString('utf8');
        assert.ok(text.includes('name="notes\\\\\\"v1"'));
        assert.ok(text.includes('line1\nline2\r\nline3'));
        assert.ok(text.includes(`filename="${path.basename(targetFile).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`));
        assert.ok(text.includes('multi-lang-file'));
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe('1-6 CSP & CSPRNG nonces', () => {
    it('uses Node crypto instead of Math.random in RequestPanel and sets strict nonce CSP in GuidePanel', () => {
      const rpSource = fs.readFileSync(path.join(repoRoot, 'src/panels/RequestPanel.ts'), 'utf8');
      assert.doesNotMatch(rpSource, /Math\.random\(/);

      const originalLoad = (Module as unknown as { _load: (...args: unknown[]) => unknown })._load;
      let capturedHtml = '';
      (Module as unknown as { _load: (...args: unknown[]) => unknown })._load = function (request: unknown, ...args: unknown[]): unknown {
        if (request === 'vscode') {
          return {
            ViewColumn: { One: 1 },
            env: { language: 'en' },
            workspace: {
              getConfiguration: () => ({
                get: (_k: string, fallback: unknown) => fallback,
              }),
            },
            Uri: { joinPath: (...parts: unknown[]) => ({ fsPath: path.join(...parts.map(String)) }) },
            window: {
              createWebviewPanel: () => ({
                webview: {
                  set html(value: string) {
                    capturedHtml = value;
                  },
                  get html() {
                    return capturedHtml;
                  },
                },
                onDidDispose: () => ({ dispose() {} }),
                reveal: () => undefined,
              }),
            },
          };
        }
        return originalLoad.apply(this, [request, ...args]);
      };

      try {
        const gpModulePath = require.resolve('../../panels/GuidePanel');
        delete require.cache[gpModulePath];
        const { GuidePanel } = require('../../panels/GuidePanel') as { GuidePanel: { show: (uri: unknown) => void } };
        GuidePanel.show({ fsPath: repoRoot });
        assert.match(
          capturedHtml,
          /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-[A-Za-z0-9_-]{32}'; img-src data:;"\/>/
        );
        assert.match(capturedHtml, /<style nonce="[A-Za-z0-9_-]{32}">/);
        assert.doesNotMatch(capturedHtml, /unsafe-inline|unsafe-eval/);
      } finally {
        (Module as unknown as { _load: (...args: unknown[]) => unknown })._load = originalLoad;
      }
    });
  });

  describe('1-7 Multiline cURL parsing across shells and invalid input', () => {
    it('parses Bash, PowerShell, and Windows CMD multiline cURL (LF & CRLF), JSON, multipart, auth, and rejects invalid input', () => {
      const psCurl = [
        'curl.exe -X POST `',
        '  -H "Authorization: Bearer ps-token" `',
        '  -H "Content-Type: application/json" `',
        '  -d "{`"name`":`"tessra`"}" `',
        '  https://api.example.com/ps',
      ].join('\r\n');
      const psReq = CurlService.parse(psCurl);
      assert.strictEqual(psReq.method, 'POST');
      assert.strictEqual(psReq.url, 'https://api.example.com/ps');
      assert.strictEqual(psReq.auth.type, 'bearer');
      assert.strictEqual(psReq.auth.bearer?.token, 'ps-token');
      assert.strictEqual(psReq.bodyType, 'json');
      assert.strictEqual(psReq.body, '{"name":"tessra"}');

      const bashMultipart = [
        "curl -X POST 'https://api.example.com/upload' \\",
        "  -H 'X-Trace: m1' \\",
        "  -F 'note=hello world' \\",
        "  -F 'doc=@/tmp/my file.txt'",
      ].join('\r\n');
      const mpReq = CurlService.parse(bashMultipart);
      assert.strictEqual(mpReq.bodyType, 'formdata');
      assert.strictEqual(mpReq.formData?.length, 2);
      assert.strictEqual(mpReq.formData?.[1].value, '/tmp/my file.txt');

      const cmdCurl = [
        'curl -X PUT ^',
        '  -H "Content-Type: application/json" ^',
        '  -d "{\\"ok\\":true}" ^',
        '  "https://api.example.com/cmd"',
      ].join('\r\n');
      const cmdReq = CurlService.parse(cmdCurl);
      assert.strictEqual(cmdReq.method, 'PUT');
      assert.strictEqual(cmdReq.url, 'https://api.example.com/cmd');
      assert.strictEqual(cmdReq.body, '{"ok":true}');

      assert.throws(() => CurlService.parse('   '), /Empty cURL/);
      assert.throws(() => CurlService.parse('curl'), /No URL/);
      assert.throws(() => CurlService.parse('just some plain text without curl'), /does not look like a cURL/i);
    });
  });
});
