import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { execFile, execFileSync, spawnSync } from 'child_process';
import { promisify } from 'util';
import { CodegenService, CodegenRequest } from '../../services/CodegenService';

const execFileAsync = promisify(execFile);

function hasBinary(cmd: string, args: string[]): boolean {
  try {
    execFileSync(cmd, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function createBaseRequest(): CodegenRequest {
  return {
    method: 'POST',
    url: 'https://api.example.com/v1/items?active=true',
    headers: [
      { key: 'Content-Type', value: 'application/json', enabled: true },
      { key: 'X-Custom', value: 'hello "world" $env', enabled: true },
      { key: 'Disabled', value: 'skip', enabled: false },
    ],
    params: [{ key: 'tag', value: 'alpha', enabled: true }],
    body: '{"message":"hello\\nworld","cost":"$100"}',
    bodyType: 'json',
    formData: [],
    binaryFilePath: '',
    auth: { type: 'bearer', bearer: { token: 'tok_test_123' } },
  };
}

describe('Phase 4-4 Codegen expansion (python, go, powershell)', () => {
  it('generates valid Python requests code with headers, auth, JSON body, and multipart/form-data', function () {
    const jsonCode = CodegenService.generate('python', createBaseRequest());
    assert.ok(jsonCode.includes('import requests'));
    assert.ok(jsonCode.includes('"Authorization": "Bearer tok_test_123"'));
    assert.ok(!jsonCode.includes('Disabled'));
    assert.ok(jsonCode.includes('https://api.example.com/v1/items?tag=alpha'));

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-py-syntax-'));
    const tmpFile = path.join(tmpDir, 'request.py');
    try {
      const multipartReq: CodegenRequest = {
        ...createBaseRequest(),
        headers: [
          { key: 'Content-Type', value: 'multipart/form-data; boundary=stale', enabled: true },
          { key: 'Content-Length', value: '99', enabled: true },
          { key: 'X-Custom', value: 'keep', enabled: true },
        ],
        body: '',
        bodyType: 'formdata',
        formData: [
          { id: 'f1', key: 'title', value: 'hello', enabled: true, type: 'text' },
          { id: 'f2', key: 'upload', value: '/tmp/sample.bin', enabled: true, type: 'file' },
          { id: 'f3', key: 'secret_disabled', value: 'no', enabled: false, type: 'text' },
        ],
      };
      const mpCode = CodegenService.generate('python', multipartReq);
      assert.ok(!mpCode.includes('boundary=stale'));
      assert.ok(!mpCode.includes('Content-Length'));
      assert.ok(!mpCode.includes('secret_disabled'));
      assert.ok(mpCode.includes('"X-Custom": "keep"'));
      assert.ok(mpCode.includes('ExitStack()'));
      if (!hasBinary('python', ['--version'])) { this.skip(); }
      for (const code of [jsonCode, mpCode]) {
        fs.writeFileSync(tmpFile, code, 'utf-8');
        execFileSync('python', ['-m', 'py_compile', tmpFile], { stdio: 'pipe' });
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('generates and compiles Go net/http code and executes it against a real local HTTP server', async function () {
    const received: Array<{
      method?: string;
      url?: string;
      headers: http.IncomingHttpHeaders;
      body: string;
    }> = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        received.push({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf-8'),
        });
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('go-ok');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-go-codegen-'));
    try {
      const fixturePath = path.join(tmpDir, 'payload.txt');
      fs.writeFileSync(fixturePath, 'BINARY_FILE_BYTES', 'utf-8');

      const mpReq: CodegenRequest = {
        method: 'POST',
        url: `http://127.0.0.1:${port}/upload`,
        headers: [
          { key: 'Content-Type', value: 'multipart/form-data; boundary=wrong', enabled: true },
          { key: 'Content-Length', value: '1', enabled: true },
          { key: 'X-Trace', value: 'go-trace-1', enabled: true },
        ],
        params: [{ key: 'mode', value: 'mp', enabled: true }],
        body: '',
        bodyType: 'formdata',
        formData: [
          { id: '1', key: 'note', value: 'hello from go', enabled: true, type: 'text' },
          { id: '2', key: 'attachment', value: fixturePath, enabled: true, type: 'file' },
          { id: '3', key: 'ignored', value: 'nope', enabled: false, type: 'text' },
        ],
        binaryFilePath: '',
        auth: { type: 'bearer', bearer: { token: 'go_token' } },
      };

      const goCode = CodegenService.generate('go', mpReq);
      assert.ok(!goCode.includes('boundary=wrong'));
      assert.ok(!goCode.includes('ignored'));
      if (!hasBinary('go', ['version'])) {
        this.skip();
      }
      const goFile = path.join(tmpDir, 'main.go');
      fs.writeFileSync(goFile, goCode, 'utf-8');
      // 빌드 캐시가 없는 컴퓨터는 표준 라이브러리부터 컴파일하므로 CI 러너에서도 20초를 넘긴다.
      const { stdout: output } = await execFileAsync('go', ['run', goFile], { encoding: 'utf-8', timeout: 120000 });
      assert.ok(output.includes('200'));
      assert.ok(output.includes('go-ok'));

      assert.strictEqual(received.length, 1);
      assert.strictEqual(received[0].url, '/upload?mode=mp');
      assert.strictEqual(received[0].headers.authorization, 'Bearer go_token');
      assert.strictEqual(received[0].headers['x-trace'], 'go-trace-1');
      assert.match(String(received[0].headers['content-type']), /^multipart\/form-data; boundary=/);
      assert.ok(received[0].body.includes('name="note"'));
      assert.ok(received[0].body.includes('hello from go'));
      assert.ok(received[0].body.includes('filename="payload.txt"'));
      assert.ok(received[0].body.includes('BINARY_FILE_BYTES'));
      assert.ok(!received[0].body.includes('ignored'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }).timeout(150000);

  it('generates and executes PowerShell requests against a real local HTTP server without variable expansion injection', async function () {
    const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf-8') });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ps":true}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-ps-codegen-'));
    try {
      const psReq: CodegenRequest = {
        ...createBaseRequest(),
        url: `http://127.0.0.1:${port}/ps`,
        body: '{"literal":"$(whoami) $HOME `quote`"}',
      };
      const psCode = CodegenService.generate('powershell', psReq);
      assert.ok(psCode.includes('Invoke-RestMethod'));
      if (!hasBinary('powershell', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'])) {
        this.skip();
      }
      const psScript = path.join(tmpDir, 'req.ps1');
      fs.writeFileSync(psScript, psCode, 'utf-8');
      await execFileAsync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScript], {
        encoding: 'utf-8',
        timeout: 15000,
      });

      assert.strictEqual(received.length, 1);
      assert.strictEqual(received[0].headers['content-type'], 'application/json');
      assert.strictEqual(received[0].headers.authorization, 'Bearer tok_test_123');
      assert.strictEqual(received[0].headers['x-custom'], 'hello "world" $env');
      assert.strictEqual(received[0].body, '{"literal":"$(whoami) $HOME `quote`"}');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }).timeout(20000);

  it('rejects CR/LF control characters in multipart field names and filenames for python, go, and powershell', () => {
    const badReq: CodegenRequest = {
      ...createBaseRequest(),
      bodyType: 'formdata',
      formData: [{ id: '1', key: 'bad\r\nHeader: inject', value: 'v', enabled: true, type: 'text' }],
    };
    for (const target of ['python', 'go', 'powershell'] as const) {
      assert.throws(() => CodegenService.generate(target, badReq), /control characters/i);
    }
  });

  function findJdkTool(name: 'java' | 'javac'): string | undefined {
    const candidates = [
      ...(process.env.JAVA_HOME ? [path.join(process.env.JAVA_HOME, 'bin', name)] : []),
      name,
    ];
    return candidates.find((candidate) => hasBinary(candidate, ['-version']));
  }

  /** `1.8.0_482`는 8, `17.0.1`은 17로 읽는다. JDK 8은 버전을 stderr에 쓴다. */
  function jdkMajorVersion(javac: string): number {
    const { stdout, stderr } = spawnSync(javac, ['-version'], { encoding: 'utf-8' });
    const match = /(\d+)(?:\.(\d+))?/.exec(`${stdout}${stderr}`);
    return match ? Number(match[1] === '1' ? match[2] : match[1]) : 0;
  }

  it('Java form-data 파일 필드가 여러 개여도 변수 이름이 겹치지 않는다', () => {
    const code = CodegenService.generate('java', {
      ...createBaseRequest(),
      body: '',
      bodyType: 'formdata',
      formData: [
        { id: '1', key: 'a', value: '/tmp/a.bin', enabled: true, type: 'file' },
        { id: '2', key: 'b', value: '/tmp/b.bin', enabled: true, type: 'file' },
      ],
    });
    const names = Array.from(code.matchAll(/String (fileName\w*) =/g), (match) => match[1]);
    assert.strictEqual(names.length, 2);
    assert.strictEqual(new Set(names).size, 2);
    for (const name of names) { assert.ok(code.includes(`filename=\\"" + ${name} + "`)); }
    // HttpURLConnection 코드는 Java 8에서도 컴파일돼야 한다. Path.of()는 Java 11부터 있다.
    const binary = CodegenService.generate('java', { ...createBaseRequest(), body: '', bodyType: 'binary', binaryFilePath: '/tmp/a.bin' });
    for (const source of [code, binary]) {
      assert.ok(source.includes('HttpURLConnection') && source.includes('import java.nio.file.Paths;'));
      assert.ok(!source.includes('Path.of('));
    }
  });

  it('Java PATCH는 메서드를 바꾸지 않고 java.net.http.HttpClient로 생성한다', () => {
    const patch = CodegenService.generate('java', {
      ...createBaseRequest(),
      method: 'PATCH',
      headers: [
        { key: 'Content-Type', value: 'application/json', enabled: true },
        { key: 'content-length', value: '3', enabled: true },
        { key: 'Host', value: 'other.example', enabled: true },
      ],
    });
    assert.ok(patch.includes('import java.net.http.HttpClient;'));
    assert.ok(patch.includes('.method("PATCH", '));
    assert.ok(!patch.includes('(HttpURLConnection)'));
    assert.ok(!/override/i.test(patch));
    assert.ok(patch.includes('.setHeader("Authorization", "Bearer tok_test_123")'));
    // HttpClient가 거부하는 헤더는 실행 오류 대신 주석으로 알린다.
    assert.ok(!/\.setHeader\("(?:host|content-length)"/i.test(patch));
    assert.match(patch, /\/\/ .*Host/);

    const post = CodegenService.generate('java', createBaseRequest());
    assert.ok(post.includes('HttpURLConnection'));
    assert.ok(!post.includes('java.net.http'));

    // HttpURLConnection은 본문이 있는 GET을 POST로 보낸다.
    assert.ok(CodegenService.generate('java', { ...createBaseRequest(), method: 'GET' }).includes('.method("GET", '));
    assert.ok(!CodegenService.generate('java', { ...createBaseRequest(), method: 'GET', body: '', bodyType: 'none' }).includes('java.net.http'));
  });

  it('생성한 Java 코드를 컴파일·실행해 PATCH와 파일 2개 form-data를 전송한다', async function () {
    const javac = findJdkTool('javac');
    const java = findJdkTool('java');
    if (!javac || !java) { this.skip(); }
    const hasHttpClient = jdkMajorVersion(javac) >= 11;

    const received: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string }> = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        received.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf-8') });
        res.end('java-ok');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-java-codegen-'));
    try {
      const first = path.join(tmpDir, 'first.txt');
      const second = path.join(tmpDir, 'second.txt');
      fs.writeFileSync(first, 'FIRST_BYTES');
      fs.writeFileSync(second, 'SECOND_BYTES');
      const files: CodegenRequest['formData'] = [
        { id: '1', key: 'one', value: first, enabled: true, type: 'file' },
        { id: '2', key: 'note', value: 'hello', enabled: true, type: 'text' },
        { id: '3', key: 'two', value: second, enabled: true, type: 'file' },
      ];
      const run = async (request: CodegenRequest) => {
        const source = path.join(tmpDir, 'TessraClientExample.java');
        fs.writeFileSync(source, CodegenService.generate('java', request), 'utf-8');
        await execFileAsync(javac, ['-encoding', 'UTF-8', '-d', tmpDir, source], { timeout: 60000 });
        const { stdout } = await execFileAsync(java, ['-cp', tmpDir, 'TessraClientExample'], { timeout: 60000 });
        assert.match(stdout, /200\s+java-ok/);
        const last = received[received.length - 1];
        assert.strictEqual(last.method, request.method);
        assert.strictEqual(last.headers.authorization, 'Bearer tok_test_123');
        return last;
      };
      const common = { ...createBaseRequest(), url: `${base}/java`, params: [] };
      const stale = [
        { key: 'Content-Length', value: '3', enabled: true },
        { key: 'Host', value: 'other.example', enabled: true },
        { key: 'Connection', value: 'keep-alive', enabled: true },
      ];

      for (const method of hasHttpClient ? ['POST', 'PATCH', 'GET'] : ['POST']) {
        const form = await run({ ...common, method, body: '', bodyType: 'formdata', formData: files });
        assert.match(String(form.headers['content-type']), /^multipart\/form-data; boundary=/);
        assert.ok(form.body.includes('name="one"; filename="first.txt"\r\n\r\nFIRST_BYTES\r\n'));
        assert.ok(form.body.includes('name="note"\r\n\r\nhello\r\n'));
        assert.ok(form.body.includes('name="two"; filename="second.txt"\r\n\r\nSECOND_BYTES\r\n'));
      }

      const posted = await run({ ...common, body: '', bodyType: 'binary', binaryFilePath: first });
      assert.strictEqual(posted.body, 'FIRST_BYTES');
      // 나머지는 Java 11+의 HttpClient 코드다.
      if (!hasHttpClient) { return; }

      const text = await run({
        ...common,
        method: 'PATCH',
        url: `${base}/java/한 글?q=%B0%A1|&p=100%&wsdl#frag`,
        headers: [...common.headers, ...stale],
        body: '{"v":"한글 \\u0041"}',
      });
      assert.strictEqual(text.url, '/java/%ED%95%9C%20%EA%B8%80?q=%B0%A1%7C&p=100%25&wsdl');
      assert.strictEqual(text.headers['content-type'], 'application/json');
      assert.strictEqual(text.headers['x-custom'], 'hello "world" $env');
      assert.strictEqual(text.body, '{"v":"한글 \\u0041"}');

      const binary = await run({ ...common, method: 'PATCH', body: '', bodyType: 'binary', binaryFilePath: first });
      assert.strictEqual(binary.body, 'FIRST_BYTES');
      const none = await run({ ...common, method: 'PATCH', headers: [], body: '', bodyType: 'none' });
      assert.strictEqual(none.body, '');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }).timeout(180000);

  it('PowerShell 문자열이 스마트 따옴표에서 끊기지 않고 원문으로 평가된다', async function () {
    const quotes = `“a” ‘b’ ‚c‛ „d" 'e' it's $(whoami) \`x\` $HOME`;
    const request: CodegenRequest = {
      ...createBaseRequest(),
      headers: [{ key: 'X-Quote”', value: `v„; exit 7 #“`, enabled: true }],
      body: quotes,
      bodyType: 'raw',
      auth: { type: 'none' },
    };
    const code = CodegenService.generate('powershell', request);
    const shell = ['pwsh', 'powershell'].find((name) => hasBinary(name, ['-NoProfile', '-Command', 'exit 0']));
    if (!shell) { this.skip(); }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-ps-quotes-'));
    try {
      const probe = [
        'function Invoke-RestMethod { param($Uri, $Method, $Headers, $ContentType, $Body)',
        '  $key = @($Headers.Keys)[0]',
        '  foreach ($bytes in @($Body, [Text.Encoding]::UTF8.GetBytes($key), [Text.Encoding]::UTF8.GetBytes($Headers[$key]))) {',
        '    Write-Output ([Convert]::ToBase64String([byte[]]$bytes))',
        '  }',
        '}',
        code,
      ].join('\n');
      const script = path.join(tmpDir, 'quotes.ps1');
      // Windows PowerShell 5.1도 UTF-8로 읽도록 BOM을 붙인다.
      fs.writeFileSync(script, `\uFEFF${probe}`, 'utf-8');
      const { stdout } = await execFileAsync(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { timeout: 30000 });
      const decoded = stdout.trim().split(/\s+/).map((line) => Buffer.from(line, 'base64').toString('utf-8'));
      assert.deepStrictEqual(decoded, [quotes, 'X-Quote”', `v„; exit 7 #“`]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }).timeout(60000);
});
