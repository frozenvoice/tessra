import * as assert from 'assert';
import * as http from 'http';
import * as net from 'net';
import { xmlToJsonValue } from '../../services/BodyConversionService';
import { CodegenService } from '../../services/CodegenService';
import { CurlService } from '../../services/CurlService';
import { HttpService } from '../../services/HttpService';
import { ImportExportService } from '../../services/ImportExportService';
import { parseJsonLossless, stringifyJsonLossless } from '../../services/losslessJson';
import { ResponseCompareService } from '../../services/ResponseCompareService';
import { ScriptRunner } from '../../services/ScriptRunner';
import { WebSocketConnection, WebSocketService } from '../../services/WebSocketService';
import { xmlTokenize } from '../../services/xmlTokenizer';
import { findPayloadUnresolvedVariables, findUnresolvedVariables, getActiveBodyInputs } from '../../panels/requestPanel/requestUtils';
import { xmlBuildInline } from '../../webview/client/responseFormatting';
import { isTabStateDirty, parseBulkKeyValueText } from '../../webview/client/serialization';
import { DEFAULT_MAX_RESPONSE_SIZE_KB } from '../../webview/client/tabState';
import type { TabData } from '../../webview/client/types';
import type { CollectionItem, KeyValue, Request } from '../../models/types';

const kv = (key: string, value: string, enabled = true): KeyValue => ({ key, value, enabled });

function listen(server: http.Server, host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => resolve((server.address() as net.AddressInfo).port));
  });
}

const close = (server: http.Server) => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });

describe('전체 코드 리뷰 회귀', () => {
  describe('전송하는 Body만 미해결 변수를 검사한다', () => {
    const inputs = {
      body: '{{textOnly}}', binaryFilePath: '{{fileOnly}}',
      formData: [{ id: 'f', key: 'k', value: '{{formOnly}}', type: 'text' as const, enabled: true }],
    };
    const missing = (bodyType: Parameters<typeof getActiveBodyInputs>[0]) => {
      const active = getActiveBodyInputs(bodyType, inputs);
      return [...findUnresolvedVariables('https://example.test/', [], [], active.body, { type: 'none' }, []),
        ...findPayloadUnresolvedVariables(active.formData, active.binaryFilePath, [])];
    };
    for (const [bodyType, expected] of [['none', []], ['json', ['textOnly']], ['raw', ['textOnly']],
      ['formdata', ['formOnly']], ['binary', ['fileOnly']]] as const) {
      it(bodyType, () => assert.deepStrictEqual(missing(bodyType), expected));
    }
  });

  describe('cURL·코드 생성은 실제 전송과 같은 요청을 만든다', () => {
    const base = { method: 'GET', url: 'https://example.test/a?keep=1&off=2', headers: [], body: '', bodyType: 'none' as const,
      formData: [], binaryFilePath: '', auth: { type: 'none' as const } };

    it('끈 파라미터는 URL에 있던 같은 쿼리와 함께 빠진다', () => {
      const params = [kv('keep', '1'), kv('off', '2', false)];
      assert.ok(!CurlService.generate({ ...base, params }).includes('off='));
      assert.ok(CurlService.generate({ ...base, params }).includes('keep=1'));
      assert.ok(!CodegenService.generate('fetch', { ...base, params }).includes('off='));
    });

    it('쿼리 API Key를 더해도 URL에만 있던 쿼리가 남는다', () => {
      const auth = { type: 'apikey' as const, apikey: { key: 'api_key', value: 'synthetic', addTo: 'query' as const } };
      for (const text of [CurlService.generate({ ...base, params: [], auth }), CodegenService.generate('fetch', { ...base, params: [], auth })]) {
        assert.match(text, /keep=1/);
        assert.match(text, /api_key=synthetic/);
      }
    });

    it('Body가 있는 GET은 메서드를 적고, none에 남은 본문은 내보내지 않는다', () => {
      assert.match(CurlService.generate({ ...base, body: '{"a":1}', bodyType: 'json' }), /-X GET/);
      const none = CurlService.generate({ ...base, body: 'left over', bodyType: 'none' });
      assert.ok(!none.includes('left over'));
      assert.ok(!none.includes('-X GET'));
    });
  });

  describe('cURL 가져오기', () => {
    it('사용자 이름 없는 Basic 인증을 유지한다', () => {
      assert.deepStrictEqual(CurlService.parse('curl -u :synthetic https://example.test/').auth,
        { type: 'basic', basic: { username: '', password: 'synthetic' } });
    });

    it('PowerShell 폴더 경로의 마지막 백슬래시 뒤에서 따옴표를 닫는다', () => {
      const request = CurlService.parse('curl.exe `\n  -H "X-Dir: a" `\n  --output "C:\\out\\" `\n  "https://example.test/next"');
      assert.strictEqual(request.url, 'https://example.test/next');
      assert.deepStrictEqual(request.headers.map((header) => [header.key, header.value]), [['X-Dir', 'a']]);
    });

    it('큰따옴표 안에서 ^로 끝나는 값을 cmd 문법으로 보지 않는다', () => {
      const request = CurlService.parse(`curl -H "X-Mark: a^" -H 'X-Next: b c' https://example.test/`);
      assert.deepStrictEqual(request.headers.map((header) => header.value), ['a^', 'b c']);
    });

    it('-o 다음 값은 옵션처럼 보여도 출력 파일 이름이다', () => {
      const request = CurlService.parse('curl -o -dfile https://example.test/');
      assert.strictEqual(request.method, 'GET');
      assert.strictEqual(request.body, '');
      assert.strictEqual(request.url, 'https://example.test/');
    });
  });

  describe('OpenAPI 가져오기', () => {
    const requests = (items: CollectionItem[]): Request[] => items.flatMap((item) =>
      item.type === 'request' ? [item.request!] : requests(item.children ?? []));
    const load = (requestBody: unknown, server = 'https://example.test/v1/') => {
      const result = ImportExportService.importOpenApiDocuments([{ openapi: '3.0.0', info: { title: 'T' }, servers: [{ url: server }],
        paths: { '/a': { post: { requestBody } }, '/b': { get: {} } } }]);
      return { requests: requests(result.collections[0].items), environment: result.environments[0] };
    };

    it('본문 형식이 비어 있어도 나머지 요청까지 가져온다', () => {
      const loaded = load({ content: {} }).requests;
      assert.strictEqual(loaded.length, 2);
      assert.strictEqual(loaded[0].bodyType, 'none');
    });

    it('서버 주소 끝의 /가 경로의 /와 겹치지 않는다', () => {
      const { environment } = load(undefined);
      assert.ok(environment.variables.some((variable) => variable.value === 'https://example.test/v1'));
    });
  });

  it('잘못된 %가 있는 urlencoded 본문도 Postman으로 내보낸다', () => {
    const request: Request = { id: 'r', name: 'R', method: 'POST', url: 'https://example.test/', headers: [], params: [],
      body: 'rate=100%&b=a+b', bodyType: 'form', auth: { type: 'none' } };
    const exported = ImportExportService.exportCollection({ id: 'c', name: 'C', items: [{ id: 'r', type: 'request', name: 'R', request }] });
    const text = JSON.stringify(exported);
    assert.match(text, /"key":"rate","value":"100%"/);
    assert.match(text, /"key":"b","value":"a b"/);
  });

  describe('Params 일괄 입력', () => {
    const pairs = (text: string) => parseBulkKeyValueText(text, 'params').map((entry) => [entry.key, entry.value]);
    it('잘못된 % 표기가 있어도 나머지를 잃지 않는다', () => assert.deepStrictEqual(pairs('rate=100%&b=2'), [['rate', '100%'], ['b', '2']]));
    it('URL을 붙여 넣으면 fragment를 제외한다', () =>
      assert.deepStrictEqual(pairs('https://example.test/?a=1&b=2#top'), [['a', '1'], ['b', '2']]));
  });

  it('손대지 않은 새 탭은 기본 응답 크기 제한 때문에 미저장으로 보이지 않는다', () => {
    const tab = { url: '', headers: [], params: [], body: '', maxResponseSizeKb: DEFAULT_MAX_RESPONSE_SIZE_KB } as unknown as TabData;
    assert.strictEqual(isTabStateDirty(tab, [], ''), false);
    assert.strictEqual(isTabStateDirty({ ...tab, maxResponseSizeKb: 10 }, [], ''), true);
  });

  describe('스크립트 환경은 {{variable}} 치환과 같은 행을 쓴다', () => {
    const request = { method: 'GET' as const, url: 'https://example.test/', headers: [], params: [], body: '', bodyType: 'none' as const,
      formData: [], binaryFilePath: '', auth: { type: 'none' as const } };
    const run = (preRequest: string, variables: KeyValue[]) => ScriptRunner.runPreRequest({ preRequest, test: '' }, request, variables);

    it('꺼진 행은 건너뛰고 활성 행 중 마지막 값을 읽는다', () => {
      const result = run('request.url = [env.get("host"), env.get("off") === undefined, JSON.stringify(env.toObject())].join("|");',
        [kv('host', 'first'), kv('host', 'last'), kv('host', 'disabled', false), kv('off', 'x', false)]);
      assert.strictEqual(result.request.url, 'last|true|{"host":"last"}');
    });

    it('꺼진 행만 있는 이름에 set하면 그 행을 두고 활성 행을 더한다', () => {
      const rows = run('env.set("host", "script");', [kv('host', 'disabled', false)]).envVariables;
      assert.deepStrictEqual(rows.map((row) => [row.value, row.enabled]), [['disabled', false], ['script', true]]);
    });

    it('unset은 활성 행을 모두 지우고 꺼진 행은 남긴다', () => {
      const rows = run('env.unset("host");', [kv('host', 'a'), kv('host', 'off', false), kv('host', 'b')]).envVariables;
      assert.deepStrictEqual(rows.map((row) => row.value), ['off']);
    });
  });

  describe('XML', () => {
    it('문자 참조를 한 번만 해석하고 객체 기본 이름도 값으로 다룬다', () => {
      assert.deepStrictEqual(xmlToJsonValue('<root>&amp;lt;b&amp;gt;</root>'), { root: '&lt;b&gt;' });
      const value = xmlToJsonValue('<root><toString>a</toString><constructor>b</constructor><__proto__>c</__proto__></root>');
      assert.strictEqual(JSON.stringify(value), '{"root":{"toString":"a","constructor":"b","__proto__":"c"}}');
    });

    it('속성과 DOCTYPE 내부 선언의 >에서 태그를 끊지 않는다', () => {
      assert.deepStrictEqual(xmlTokenize('<a t="x > y"><b u=\'>\'/></a>').map((token) => [token.type, token.value]),
        [['open', '<a t="x > y">'], ['self', "<b u='>'/>"], ['close', '</a>']]);
      assert.deepStrictEqual(xmlTokenize('<!DOCTYPE a [<!ENTITY b "c">]><a>t</a>').map((token) => [token.type, token.value]),
        [['decl', '<!DOCTYPE a [<!ENTITY b "c">]>'], ['open', '<a>'], ['text', 't'], ['close', '</a>']]);
    });

    it('닫히지 않은 따옴표·선언이 반복돼도 선형 시간에 끝나고 원문을 잃지 않는다', () => {
      for (const unit of ['<a b="', "<a b='<", '<!DOCTYPE a [', '<a b="x" c=', '<!x[]']) {
        const input = unit.repeat(200_000);
        const started = process.hrtime.bigint();
        const text = xmlTokenize(input + '>').map((token) => token.value).join('');
        const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
        assert.ok(elapsedMs < 3000, `${unit}: ${elapsedMs}ms`);
        assert.strictEqual(text.replace(/\s/g, ''), (input + '>').replace(/\s/g, ''));
      }
    });

    it('문서 끝의 <a><b/></a>도 한 줄로 만든다', () => {
      assert.strictEqual(xmlBuildInline(xmlTokenize('<a><b/></a>'), '  '), '<a><b/></a>');
    });
  });

  it('숫자 표식처럼 생긴 응답 문자열을 숫자로 바꾸지 않는다', () => {
    const text = '{"a":"\uE000tessra-number:12345678901234567890","b":12345678901234567890}';
    assert.strictEqual(stringifyJsonLossless(parseJsonLossless(text)), text);
  });

  describe('HTTP 리다이렉트', () => {
    it('다른 서버로 옮길 때 직접 지정한 Host를 보내지 않는다', async () => {
      const hosts: Array<string | undefined> = [];
      const target = http.createServer((req, res) => { hosts.push(req.headers.host); res.end('ok'); });
      const targetPort = await listen(target);
      const source = http.createServer((req, res) => {
        hosts.push(req.headers.host); res.writeHead(302, { Location: `http://127.0.0.1:${targetPort}/` }); res.end();
      });
      const sourcePort = await listen(source);
      try {
        await new HttpService().send('GET', `http://127.0.0.1:${sourcePort}/`, [kv('Host', 'internal.test')], '', { followRedirects: true }).promise;
        assert.deepStrictEqual(hosts, ['internal.test', `127.0.0.1:${targetPort}`]);
      } finally { await close(source); await close(target); }
    });

    it('리다이렉트 본문에도 응답 크기 제한을 적용한다', async () => {
      const server = http.createServer((req, res) => {
        if (req.url === '/next') { res.end('ok'); return; }
        res.writeHead(302, { Location: '/next' }); res.end(Buffer.alloc(64 * 1024));
      });
      const port = await listen(server);
      try {
        const send = (maxResponseSizeBytes: number) => new HttpService()
          .send('GET', `http://127.0.0.1:${port}/`, [], '', { followRedirects: true, maxResponseSizeBytes }).promise;
        await assert.rejects(send(1024), /size|limit/i);
        assert.strictEqual((await send(1024 * 1024)).body, 'ok');
      } finally { await close(server); }
    });
  });

  describe('IPv6 주소', () => {
    it('HTTP 요청을 보낸다', async function() {
      const server = http.createServer((req, res) => res.end(req.headers.host));
      let port: number;
      try { port = await listen(server, '::1'); } catch { this.skip(); return; }
      try { assert.strictEqual((await new HttpService().send('GET', `http://[::1]:${port}/`, [], '').promise).body, `[::1]:${port}`); }
      finally { await close(server); }
    });

    it('WebSocket을 대괄호 없는 주소로 연결한다', async function() {
      const server = http.createServer();
      const seen = new Promise<string | undefined>((resolve) => server.on('upgrade', (req, socket) => { resolve(req.headers.host); socket.destroy(); }));
      let port: number;
      try { port = await listen(server, '::1'); } catch { this.skip(); return; }
      const connection = new WebSocketService().connect(`ws://[::1]:${port}/`, []);
      connection.on('error', () => undefined);
      try { assert.strictEqual(await seen, `[::1]:${port}`); }
      finally { connection.close(); await close(server); }
    });
  });

  it('WebSocket handshake가 끝나기 전에는 프레임을 쓰지 않는다', () => {
    const socket = new net.Socket();
    const connection = new WebSocketConnection(socket, 'accept', 1000);
    connection.on('error', () => undefined);
    let writes = 0;
    socket.write = (() => { writes++; return true; }) as typeof socket.write;
    try {
      assert.throws(() => connection.sendText('early'), /not connected yet/);
      assert.strictEqual(writes, 0);
      socket.emit('data', Buffer.from('HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: accept\r\n\r\n'));
      connection.sendText('ready');
      assert.strictEqual(writes, 1);
    } finally { socket.destroy(); }
  });

  it('응답 비교의 Inline XML도 문서 끝을 한 줄로 만든다', () => {
    const service = ResponseCompareService as unknown as { xmlBuildInline(tokens: unknown[], indent: string): string };
    assert.strictEqual(service.xmlBuildInline(xmlTokenize('<a><b/></a>'), '  '), '<a><b/></a>');
  });
});
