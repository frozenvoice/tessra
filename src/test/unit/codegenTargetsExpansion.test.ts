import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { execFile, execFileSync } from 'child_process';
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
  it('generates valid Python requests code with headers, auth, JSON body, and multipart/form-data', () => {
    const jsonCode = CodegenService.generate('python', createBaseRequest());
    assert.ok(jsonCode.includes('import requests'));
    assert.ok(jsonCode.includes('"Authorization": "Bearer tok_test_123"'));
    assert.ok(!jsonCode.includes('Disabled'));
    assert.ok(jsonCode.includes('https://api.example.com/v1/items?tag=alpha'));

    if (!hasBinary('python', ['--version'])) {
      return;
    }

    const tmpFile = path.join(os.tmpdir(), `tessra-py-syntax-${Date.now()}.py`);
    try {
      fs.writeFileSync(tmpFile, jsonCode, 'utf-8');
      execFileSync('python', ['-m', 'py_compile', tmpFile], { stdio: 'pipe' });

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
      fs.writeFileSync(tmpFile, mpCode, 'utf-8');
      execFileSync('python', ['-m', 'py_compile', tmpFile], { stdio: 'pipe' });
    } finally {
      fs.rmSync(tmpFile, { force: true });
      fs.rmSync(path.join(os.tmpdir(), '__pycache__'), { recursive: true, force: true });
    }
  });

  it('generates and compiles Go net/http code and executes it against a real local HTTP server', async () => {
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
        return;
      }
      const goFile = path.join(tmpDir, 'main.go');
      fs.writeFileSync(goFile, goCode, 'utf-8');
      const { stdout: output } = await execFileAsync('go', ['run', goFile], { encoding: 'utf-8', timeout: 20000 });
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
  }).timeout(25000);

  it('generates and executes PowerShell requests against a real local HTTP server without variable expansion injection', async () => {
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
        return;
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
});
