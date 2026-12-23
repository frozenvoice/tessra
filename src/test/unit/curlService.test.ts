import * as assert from 'assert';
import { CurlService } from '../../services/CurlService';

// cURL 파싱 및 생성 테스트
describe('CurlService', () => {

  // === parse: bash 형식 ===
  describe('parse - bash 형식', () => {
    it('단순 GET 요청 파싱', () => {
      const req = CurlService.parse("curl 'https://api.example.com/users'");
      assert.strictEqual(req.method, 'GET');
      assert.strictEqual(req.url, 'https://api.example.com/users');
    });

    it('따옴표 없는 URL 파싱', () => {
      const req = CurlService.parse('curl https://api.example.com/users');
      assert.strictEqual(req.method, 'GET');
      assert.strictEqual(req.url, 'https://api.example.com/users');
    });

    it('-X POST + 헤더 + 바디 파싱', () => {
      const curl = `curl -X POST 'https://api.example.com/users' \\
  -H 'Content-Type: application/json' \\
  -H 'Accept: application/json' \\
  -d '{"name":"test","email":"test@test.com"}'`;
      const req = CurlService.parse(curl);
      assert.strictEqual(req.method, 'POST');
      assert.strictEqual(req.url, 'https://api.example.com/users');
      assert.strictEqual(req.headers.length, 2);
      assert.strictEqual(req.headers[0].key, 'Content-Type');
      assert.strictEqual(req.headers[0].value, 'application/json');
      assert.strictEqual(req.body, '{"name":"test","email":"test@test.com"}');
      assert.strictEqual(req.bodyType, 'json');
    });

    it('-d 옵션 시 명시적 메서드 없으면 POST로 추론', () => {
      const req = CurlService.parse("curl 'https://api.example.com/data' -d 'key=value'");
      assert.strictEqual(req.method, 'POST');
    });

    it('명시적 -X GET + -d는 GET 유지', () => {
      const req = CurlService.parse("curl -X GET 'https://api.example.com/data' -d 'key=value'");
      assert.strictEqual(req.method, 'GET');
    });

    it('Bearer 인증 헤더 파싱', () => {
      const curl = "curl 'https://api.example.com' -H 'Authorization: Bearer mytoken123'";
      const req = CurlService.parse(curl);
      assert.strictEqual(req.auth.type, 'bearer');
      assert.strictEqual(req.auth.bearer?.token, 'mytoken123');
      // Authorization 헤더는 auth로 추출되어 headers에서 제거됨
      assert.strictEqual(req.headers.filter(h => h.key.toLowerCase() === 'authorization').length, 0);
    });

    it('Basic 인증 (-u 옵션) 파싱', () => {
      const curl = "curl -u 'admin:password123' 'https://api.example.com'";
      const req = CurlService.parse(curl);
      assert.strictEqual(req.auth.type, 'basic');
      assert.strictEqual(req.auth.basic?.username, 'admin');
      assert.strictEqual(req.auth.basic?.password, 'password123');
    });

    it('Basic 인증 (Authorization 헤더 Base64) 파싱', () => {
      const encoded = Buffer.from('user:pass').toString('base64');
      const curl = `curl 'https://api.example.com' -H 'Authorization: Basic ${encoded}'`;
      const req = CurlService.parse(curl);
      assert.strictEqual(req.auth.type, 'basic');
      assert.strictEqual(req.auth.basic?.username, 'user');
      assert.strictEqual(req.auth.basic?.password, 'pass');
    });

    it('URL 쿼리 파라미터 추출', () => {
      const curl = "curl 'https://api.example.com/search?q=test&page=1'";
      const req = CurlService.parse(curl);
      assert.strictEqual(req.url, 'https://api.example.com/search');
      assert.strictEqual(req.params.length, 2);
      assert.strictEqual(req.params[0].key, 'q');
      assert.strictEqual(req.params[0].value, 'test');
      assert.strictEqual(req.params[1].key, 'page');
      assert.strictEqual(req.params[1].value, '1');
    });

    it('쿠키 (-b) 옵션 파싱', () => {
      const curl = "curl 'https://api.example.com' -b 'session=abc; lang=ko'";
      const req = CurlService.parse(curl);
      const cookie = req.headers.find(h => h.key === 'Cookie');
      assert.ok(cookie);
      assert.strictEqual(cookie.value, 'session=abc; lang=ko');
    });

    it('무시할 플래그 (--compressed, -k 등) 처리', () => {
      const curl = "curl 'https://api.example.com' --compressed -k -s -L";
      const result = CurlService.parseWithWarnings(curl);
      const req = result.request;
      assert.strictEqual(req.method, 'GET');
      assert.strictEqual(req.url, 'https://api.example.com');
      assert.strictEqual(req.followRedirects, true);
      assert.strictEqual(req.tlsValidation, 'insecure');
      assert.strictEqual(req.headers.find((header) => header.key === 'Accept-Encoding')?.value, 'gzip, deflate, br');
      assert.ok(result.warnings.some((warning) => warning.includes('-s')));
    });

    it('--data-raw 옵션 파싱', () => {
      const curl = "curl -X POST 'https://api.example.com' --data-raw '{\"key\":\"value\"}'";
      const req = CurlService.parse(curl);
      assert.strictEqual(req.method, 'POST');
      assert.strictEqual(req.body, '{"key":"value"}');
    });
  });

  // === parse: Windows cmd 형식 ===
  describe('parse - Windows cmd 형식', () => {
    it('cmd 줄바꿈 연결 (^) 파싱', () => {
      const curl = 'curl "https://api.example.com/users" ^\n  -H "Accept: application/json"';
      const req = CurlService.parse(curl);
      assert.strictEqual(req.url, 'https://api.example.com/users');
      assert.strictEqual(req.headers[0].key, 'Accept');
      assert.strictEqual(req.headers[0].value, 'application/json');
    });

    it('cmd ^" 이스케이프 파싱', () => {
      const curl = 'curl "https://api.example.com" ^\n  -H ^"Content-Type: application/json^"';
      const req = CurlService.parse(curl);
      assert.strictEqual(req.headers.length, 1);
      assert.strictEqual(req.headers[0].key, 'Content-Type');
    });

    it('Chrome DevTools cmd 형식 (복잡한 이스케이프)', () => {
      // Chrome "Copy as cURL (cmd)" 형식: ^\^" → \"  → tokenizer에서 " 로 처리
      const curl = 'curl "https://api.example.com" ^\n  -X POST ^\n  -d ^"test body^"';
      const req = CurlService.parse(curl);
      assert.strictEqual(req.method, 'POST');
      assert.strictEqual(req.url, 'https://api.example.com');
      assert.ok(req.body.includes('test body'));
    });
  });

  // === generate: Request → cURL 문자열 ===
  describe('parseWithWarnings edge flags', () => {
    it('--data-urlencode imports form data and sets content type', () => {
      const result = CurlService.parseWithWarnings("curl 'https://api.example.com/search' --data-urlencode 'q=hello world'");
      assert.strictEqual(result.request.method, 'POST');
      assert.strictEqual(result.request.body, 'q=hello%20world');
      assert.strictEqual(result.request.bodyType, 'form');
      assert.ok(result.request.headers.some((header) =>
        header.key === 'Content-Type' && header.value === 'application/x-www-form-urlencoded'
      ));
      assert.deepStrictEqual(result.warnings, []);
    });

    it('-G moves data values into query params', () => {
      const result = CurlService.parseWithWarnings("curl -G 'https://api.example.com/search?existing=1' -d 'q=test' --data-urlencode 'space=hello world'");
      assert.strictEqual(result.request.method, 'GET');
      assert.strictEqual(result.request.body, '');
      assert.deepStrictEqual(result.request.params.map((param) => [param.key, param.value]), [
        ['existing', '1'],
        ['q', 'test'],
        ['space', 'hello world'],
      ]);
    });

    it('imports --data-binary as a raw body', () => {
      const result = CurlService.parseWithWarnings("curl 'https://api.example.com/upload' --data-binary '{\"raw\":true}'");
      assert.strictEqual(result.request.method, 'POST');
      assert.strictEqual(result.request.body, '{"raw":true}');
      assert.strictEqual(result.request.bodyType, 'raw');
    });

    it('imports --url, --user-agent, --referer, --location, --insecure, and --compressed', () => {
      const result = CurlService.parseWithWarnings("curl --url 'https://api.example.com' --user-agent 'TessraTest' --referer 'https://ref.example' --location --insecure --compressed");
      assert.strictEqual(result.request.url, 'https://api.example.com');
      assert.strictEqual(result.request.followRedirects, true);
      assert.strictEqual(result.request.tlsValidation, 'insecure');
      assert.ok(result.request.headers.some((header) => header.key === 'User-Agent' && header.value === 'TessraTest'));
      assert.ok(result.request.headers.some((header) => header.key === 'Referer' && header.value === 'https://ref.example'));
      assert.ok(result.request.headers.some((header) => header.key === 'Accept-Encoding' && header.value.includes('gzip')));
    });

    it('reports missing and malformed header warnings without failing import', () => {
      const result = CurlService.parseWithWarnings("curl 'https://api.example.com' -H -X -H 'Authorization'");
      assert.strictEqual(result.request.url, 'https://api.example.com');
      assert.ok(result.warnings.some((warning) => warning.includes('Missing value for cURL option: -H')));
      assert.ok(result.warnings.some((warning) => warning.includes('Invalid header format: Authorization')));
    });

    it('reports unsupported flags as warnings', () => {
      const result = CurlService.parseWithWarnings("curl 'https://api.example.com' --http3");
      assert.ok(result.warnings.some((warning) => warning.includes('Unsupported cURL flag ignored: --http3')));
    });

    it('rejects malformed quotes clearly', () => {
      assert.throws(
        () => CurlService.parse("curl 'https://api.example.com"),
        /unmatched quote/
      );
    });

    it('imports compact -X methods without splitting them as flag bundles', () => {
      const post = CurlService.parseWithWarnings('curl -XPOST https://example.com/users');
      const put = CurlService.parseWithWarnings('curl -XPUT https://example.com/users/1');
      const deleteReq = CurlService.parseWithWarnings('curl -XDELETE https://example.com/users/1');
      const patch = CurlService.parseWithWarnings('curl -XPATCH https://example.com/users/1');

      assert.strictEqual(post.request.method, 'POST');
      assert.strictEqual(post.request.url, 'https://example.com/users');
      assert.strictEqual(put.request.method, 'PUT');
      assert.strictEqual(deleteReq.request.method, 'DELETE');
      assert.strictEqual(patch.request.method, 'PATCH');
      assert.deepStrictEqual(post.warnings, []);
    });

    it('imports short boolean flag bundles without failing the request', () => {
      const result = CurlService.parseWithWarnings('curl -skL https://example.com');
      assert.strictEqual(result.request.url, 'https://example.com');
      assert.strictEqual(result.request.tlsValidation, 'insecure');
      assert.strictEqual(result.request.followRedirects, true);
      assert.ok(result.warnings.some((warning) =>
        warning.includes('Ignored cURL flag with no request effect in Tessra: -s')
      ));
    });

    it('imports -sS as ignored no-effect flags without losing the URL', () => {
      const result = CurlService.parseWithWarnings('curl -sS https://example.com');
      assert.strictEqual(result.request.url, 'https://example.com');
      assert.ok(result.warnings.some((warning) => warning.includes(': -s')));
      assert.ok(result.warnings.some((warning) => warning.includes(': -S')));
    });

    it('keeps hyphen-prefixed data values as request bodies', () => {
      const shortData = CurlService.parseWithWarnings("curl -d '-1' https://example.com");
      const longData = CurlService.parseWithWarnings("curl --data '-1' https://example.com");
      const rawData = CurlService.parseWithWarnings("curl --data-raw '-1' https://example.com");
      const binaryData = CurlService.parseWithWarnings("curl --data-binary '-1' https://example.com");

      assert.strictEqual(shortData.request.body, '-1');
      assert.strictEqual(longData.request.body, '-1');
      assert.strictEqual(rawData.request.body, '-1');
      assert.strictEqual(binaryData.request.body, '-1');
      assert.strictEqual(binaryData.request.bodyType, 'raw');
      assert.deepStrictEqual(shortData.warnings, []);
    });

    it('imports compact header and user-agent options', () => {
      const header = CurlService.parseWithWarnings("curl -H'Accept: application/json' https://example.com");
      const userAgent = CurlService.parseWithWarnings("curl -A'Mozilla/5.0' https://example.com");

      assert.strictEqual(header.request.headers.find((h) => h.key === 'Accept')?.value, 'application/json');
      assert.strictEqual(userAgent.request.headers.find((h) => h.key === 'User-Agent')?.value, 'Mozilla/5.0');
    });

    it('imports compact auth, referer, and data options', () => {
      const auth = CurlService.parseWithWarnings('curl -uuser:pass https://example.com');
      const referer = CurlService.parseWithWarnings('curl -ehttps://ref.example https://example.com');
      const data = CurlService.parseWithWarnings('curl -dfoo=bar https://example.com');

      assert.strictEqual(auth.request.auth.type, 'basic');
      assert.strictEqual(auth.request.auth.basic?.username, 'user');
      assert.strictEqual(auth.request.auth.basic?.password, 'pass');
      assert.strictEqual(referer.request.headers.find((h) => h.key === 'Referer')?.value, 'https://ref.example');
      assert.strictEqual(data.request.body, 'foo=bar');
    });

    it('imports inline long data options', () => {
      const raw = CurlService.parseWithWarnings('curl --data-raw=foo=bar https://example.com');
      const binary = CurlService.parseWithWarnings('curl --data-binary=@payload.json https://example.com');

      assert.strictEqual(raw.request.body, 'foo=bar');
      assert.strictEqual(binary.request.body, '');
      assert.strictEqual(binary.request.binaryFilePath, 'payload.json');
      assert.strictEqual(binary.request.bodyType, 'binary');
    });

    it('imports multipart text, duplicate, and file fields without reading files', () => {
      const result = CurlService.parseWithWarnings(
        "curl 'https://example.com/upload' -F 'name=demo' -F 'name=second=value' -F 'file=@fixture.bin'"
      );
      assert.strictEqual(result.request.method, 'POST');
      assert.strictEqual(result.request.bodyType, 'formdata');
      assert.deepStrictEqual(result.request.formData?.map(({ key, value, type }) => ({ key, value, type })), [
        { key: 'name', value: 'demo', type: 'text' },
        { key: 'name', value: 'second=value', type: 'text' },
        { key: 'file', value: 'fixture.bin', type: 'file' },
      ]);
      assert.deepStrictEqual(result.warnings, []);
    });

    it('keeps @ literal for --form-string and warns on unsupported form attributes', () => {
      const text = CurlService.parseWithWarnings("curl --form-string 'value=@literal' https://example.com");
      assert.deepStrictEqual(text.request.formData?.[0], {
        id: text.request.formData?.[0].id,
        key: 'value',
        value: '@literal',
        enabled: true,
        type: 'text',
      });
      const file = CurlService.parseWithWarnings("curl -F 'upload=@fixture.bin;type=application/octet-stream' https://example.com");
      assert.strictEqual(file.request.formData?.[0].type, 'file');
      assert.ok(file.warnings.some((warning) => warning.includes('form attributes')));
    });

    it('consumes unsupported option arguments so they cannot replace the URL', () => {
      const result = CurlService.parseWithWarnings("curl --cert client.pem 'https://example.com/upload'");
      assert.strictEqual(result.request.url, 'https://example.com/upload');
      assert.ok(result.warnings.some((warning) => warning.includes('--cert')));
      assert.ok(!result.warnings.some((warning) => warning.includes('No URL')));

      const missingForm = CurlService.parseWithWarnings("curl -F 'https://example.com/upload'");
      assert.strictEqual(missingForm.request.url, 'https://example.com/upload');
      assert.ok(missingForm.warnings.some((warning) => warning.includes('Missing value for cURL option: -F')));
    });

    it('keeps hyphen-prefixed header values and auth values', () => {
      const header = CurlService.parseWithWarnings("curl -H 'X-Test: -1' https://example.com");
      const auth = CurlService.parseWithWarnings("curl -u '-user:pass' https://example.com");

      assert.strictEqual(header.request.headers.find((h) => h.key === 'X-Test')?.value, '-1');
      assert.strictEqual(auth.request.auth.type, 'basic');
      assert.strictEqual(auth.request.auth.basic?.username, '-user');
      assert.strictEqual(auth.request.auth.basic?.password, 'pass');
    });

    it('does not consume URL-like values as missing -X or -H values', () => {
      const method = CurlService.parseWithWarnings('curl -X https://example.com');
      const header = CurlService.parseWithWarnings('curl -H https://example.com');

      assert.strictEqual(method.request.url, 'https://example.com');
      assert.strictEqual(method.request.method, 'GET');
      assert.ok(method.warnings.some((warning) => warning.includes('Missing value for cURL option: -X')));
      assert.strictEqual(header.request.url, 'https://example.com');
      assert.ok(header.warnings.some((warning) => warning.includes('Missing value for cURL option: -H')));
    });
  });

  describe('generate', () => {
    it('단순 GET 요청 생성', () => {
      const curl = CurlService.generate({
        method: 'GET',
        url: 'https://api.example.com/users',
      });
      assert.ok(curl.startsWith('curl'));
      assert.ok(curl.includes('https://api.example.com/users'));
      // GET은 -X 생략
      assert.ok(!curl.includes('-X'));
    });

    it('POST + 헤더 + 바디 생성', () => {
      const curl = CurlService.generate({
        method: 'POST',
        url: 'https://api.example.com/users',
        headers: [
          { key: 'Content-Type', value: 'application/json', enabled: true },
        ],
        body: '{"name":"test"}',
      });
      assert.ok(curl.includes('-X POST'));
      assert.ok(curl.includes("-H 'Content-Type: application/json'"));
      assert.ok(curl.includes("-d '{\"name\":\"test\"}'"));
    });

    it('비활성 헤더는 출력하지 않음', () => {
      const curl = CurlService.generate({
        method: 'GET',
        url: 'https://api.example.com',
        headers: [
          { key: 'X-Active', value: 'yes', enabled: true },
          { key: 'X-Disabled', value: 'no', enabled: false },
        ],
      });
      assert.ok(curl.includes('X-Active'));
      assert.ok(!curl.includes('X-Disabled'));
    });

    it('쿼리 파라미터 URL에 포함', () => {
      const curl = CurlService.generate({
        method: 'GET',
        url: 'https://api.example.com/search',
        params: [
          { key: 'q', value: 'test', enabled: true },
          { key: 'page', value: '1', enabled: true },
        ],
      });
      assert.ok(curl.includes('q=test'));
      assert.ok(curl.includes('page=1'));
    });

    it('비활성 쿼리 파라미터 제외', () => {
      const curl = CurlService.generate({
        method: 'GET',
        url: 'https://api.example.com',
        params: [
          { key: 'active', value: 'yes', enabled: true },
          { key: 'skip', value: 'no', enabled: false },
        ],
      });
      assert.ok(curl.includes('active=yes'));
      assert.ok(!curl.includes('skip=no'));
    });

    it('Bearer 인증 생성', () => {
      const curl = CurlService.generate({
        method: 'GET',
        url: 'https://api.example.com',
        auth: { type: 'bearer', bearer: { token: 'my-token' } },
      });
      assert.ok(curl.includes('Authorization: Bearer my-token'));
    });

    it('Basic 인증 생성', () => {
      const curl = CurlService.generate({
        method: 'GET',
        url: 'https://api.example.com',
        auth: { type: 'basic', basic: { username: 'admin', password: 'pass' } },
      });
      assert.ok(curl.includes("-u 'admin:pass'"));
    });

    it('API Key (header) 인증 생성', () => {
      const curl = CurlService.generate({
        method: 'GET',
        url: 'https://api.example.com',
        auth: { type: 'apikey', apikey: { key: 'X-API-Key', value: 'secret', addTo: 'header' } },
      });
      assert.ok(curl.includes("'X-API-Key: secret'"));
    });

    it('API Key (query) 인증 생성', () => {
      const curl = CurlService.generate({
        method: 'GET',
        url: 'https://api.example.com',
        auth: { type: 'apikey', apikey: { key: 'apiKey', value: 'secret', addTo: 'query' } },
      });
      assert.ok(curl.includes('apiKey=secret'));
      assert.ok(!curl.includes("'apiKey: secret'"));
    });

    it('싱글쿼트 이스케이프', () => {
      const curl = CurlService.generate({
        method: 'POST',
        url: 'https://api.example.com',
        body: "it's a test",
      });
      // 싱글쿼트가 이스케이프되어야 함
      assert.ok(curl.includes("-d"));
      assert.ok(!curl.includes("it's")); // 원본 그대로가 아닌 이스케이프된 형태
    });
  });

  // === 라운드트립: parse → generate → parse ===
  describe('라운드트립', () => {
    it('parse → generate → parse 결과 일치', () => {
      const original = `curl -X POST 'https://api.example.com/data' \\
  -H 'Content-Type: application/json' \\
  -H 'Accept: */*' \\
  -d '{"name":"test"}'`;

      const parsed1 = CurlService.parse(original);
      const generated = CurlService.generate(parsed1);
      const parsed2 = CurlService.parse(generated);

      assert.strictEqual(parsed1.method, parsed2.method);
      assert.strictEqual(parsed1.url, parsed2.url);
      assert.strictEqual(parsed1.body, parsed2.body);
      assert.strictEqual(parsed1.headers.length, parsed2.headers.length);
    });

    it('preserves multipart field order, duplicates, and file references', () => {
      const original = {
        method: 'POST',
        url: 'https://api.example.com/upload',
        headers: [{ key: 'Authorization', value: 'Bearer token', enabled: true }],
        body: '',
        bodyType: 'formdata' as const,
        formData: [
          { id: '1', key: 'tag', value: 'one', enabled: true, type: 'text' as const },
          { id: '2', key: 'tag', value: 'two=with=equals', enabled: true, type: 'text' as const },
          { id: '3', key: 'attachment', value: 'fixtures/data.bin', enabled: true, type: 'file' as const },
        ],
        auth: { type: 'none' as const },
      };
      const generated = CurlService.generate(original);
      const parsed = CurlService.parse(generated);
      assert.strictEqual(parsed.bodyType, 'formdata');
      assert.deepStrictEqual(parsed.formData?.map(({ key, value, type }) => ({ key, value, type })), original.formData.map(({ key, value, type }) => ({ key, value, type })));
      assert.strictEqual(parsed.auth.type, 'bearer');
      assert.strictEqual(parsed.auth.bearer?.token, 'token');
    });

    it('preserves special multipart text and file paths through generated cURL', () => {
      const original = {
        method: 'POST',
        url: 'https://api.example.com/upload',
        body: '',
        bodyType: 'formdata' as const,
        formData: [
          { id: '1', key: 'at', value: '@literal', enabled: true, type: 'text' as const },
          { id: '2', key: 'less', value: '<literal', enabled: true, type: 'text' as const },
          { id: '3', key: 'attrs', value: 'value;type=text', enabled: true, type: 'text' as const },
          { id: '4', key: 'file', value: 'fixtures/my file;v1.bin', enabled: true, type: 'file' as const },
        ],
      };
      const generated = CurlService.generate(original);
      assert.ok(generated.includes('--form-string'));
      const parsed = CurlService.parse(generated);
      assert.deepStrictEqual(parsed.formData?.map(({ key, value, type }) => ({ key, value, type })), original.formData.map(({ key, value, type }) => ({ key, value, type })));
    });
  });

  describe('ANSI-C quoting ($\'…\')', () => {
    it('Chrome "Copy as cURL (bash)" 출력의 이스케이프를 디코딩한다', () => {
      const curl = [
        `curl 'https://api.example.com/items' \\`,
        `  -H 'content-type: application/json' \\`,
        `  --data-raw $'{"text":"it\\'s done\\u0021","multi":"a\\\\nb"}\\n' \\`,
        `  --compressed`,
      ].join('\n');
      const result = CurlService.parseWithWarnings(curl);
      assert.strictEqual(result.request.body, '{"text":"it\'s done!","multi":"a\\nb"}\n');
      assert.strictEqual(result.request.url, 'https://api.example.com/items');
      assert.strictEqual(result.request.method, 'POST');
      assert.strictEqual(result.request.headers.find((h) => h.key === 'Accept-Encoding')?.value, 'gzip, deflate, br');
      assert.deepStrictEqual(result.warnings, []);
    });

    // 기대값은 bash 5.2의 printf %s $'…' 바이트 출력으로 확인했다. (서로게이트 쌍은 Chrome 출력의 의도대로 합친다.)
    const cases: Array<[string, string]> = [
      ['\\u0021a', '!a'],
      ['\\u21', '!'],
      ['\\U0001F600', '\u{1F600}'],
      ['\\ud83d\\ude00', '\u{1F600}'],
      ['\\xe2\\x82\\xac', '€'],
      ['\\342\\202\\254', '€'],
      ['\\x414', 'A4'],
      ['\\x{41}', 'A'],
      ['\\1234', 'S4'],
      ['\\cA', '\x01'],
      ['\\a\\b\\e\\E\\f\\v\\t\\r\\?\\"\\\\', '\x07\x08\x1b\x1b\x0c\x0b\t\r?"\\'],
      ['\\q\\xZ\\uZ', '\\q\\xZ\\uZ'],
      ['a\\\nb', 'a\\\nb'],
      ['a\\x00b', 'a'],
    ];
    for (const [source, expected] of cases) {
      it(`$'${JSON.stringify(source).slice(1, -1)}' 디코딩`, () => {
        assert.strictEqual(CurlService.parse(`curl https://example.com --data-raw $'${source}'`).body, expected);
      });
    }

    it('앞뒤 문자열과 이어 붙이고 큰따옴표·작은따옴표 안의 $\'는 그대로 둔다', () => {
      assert.strictEqual(CurlService.parse(`curl https://example.com -d a=$'\\x41'"b"'c'`).body, 'a=Abc');
      assert.strictEqual(CurlService.parse(`curl https://example.com -d "cost $'5'"`).body, "cost $'5'");
      assert.strictEqual(CurlService.parse(`curl https://example.com -d 'cost $' -H 'X-A: 1'`).body, 'cost $');
      assert.throws(() => CurlService.parse(`curl https://example.com -d $'abc\\'`), /unmatched quote/);
    });
  });

  it('큰따옴표 안의 백슬래시는 셸이 해석하는 문자 앞에서만 이스케이프로 처리한다', () => {
    // 기대값은 bash의 printf %s "…" 출력과 같다.
    const cases: Array<[string, string]> = [
      ['a\\nb \\t \\d', 'a\\nb \\t \\d'],
      ['{\\"a\\":\\"x\\\\ny\\nz\\"}', '{"a":"x\\ny\\nz"}'],
      ['cost \\$5 \\`x\\` y', 'cost $5 `x` y'],
      ['one\\\n  two', 'one  two'],
    ];
    for (const [source, expected] of cases) {
      assert.strictEqual(CurlService.parse(`curl https://example.com -d "${source}" -H "X-A: 1"`).body, expected);
    }
    assert.strictEqual(CurlService.parse('curl https://example.com -d a\\nb').body, 'anb');
  });

  it('@로 시작하는 Body를 curl이 파일로 읽지 않게 내보낸다', () => {
    const generate = (body: string) => CurlService.generate({ method: 'POST', url: 'https://example.com', body, bodyType: 'raw' });
    assert.match(generate('@/etc/passwd'), /--data-raw '@\/etc\/passwd'$/);
    assert.match(generate('a@b'), /-d 'a@b'$/);
    assert.strictEqual(CurlService.parse(generate('@note')).body, '@note');
  });

  describe('--json', () => {
    const header = (req: ReturnType<typeof CurlService.parse>, key: string) =>
      req.headers.filter((h) => h.key.toLowerCase() === key).map((h) => h.value);

    it('데이터를 구분자 없이 이어 붙이고 POST와 JSON 헤더를 기본으로 쓴다', () => {
      const result = CurlService.parseWithWarnings(`curl --json '{"a":1' --json ',"b":2}' https://example.com/x`);
      assert.strictEqual(result.request.url, 'https://example.com/x');
      assert.strictEqual(result.request.method, 'POST');
      assert.strictEqual(result.request.body, '{"a":1,"b":2}');
      assert.strictEqual(result.request.bodyType, 'json');
      assert.deepStrictEqual(header(result.request, 'content-type'), ['application/json']);
      assert.deepStrictEqual(header(result.request, 'accept'), ['application/json']);
      assert.deepStrictEqual(result.warnings, []);
    });

    it('사용자가 지정한 메서드와 헤더를 유지한다', () => {
      const req = CurlService.parse(
        `curl https://example.com --json '{}' -X PUT -H 'content-type: application/vnd.api+json' -H 'Accept: text/plain'`
      );
      assert.strictEqual(req.method, 'PUT');
      assert.strictEqual(req.bodyType, 'json');
      assert.deepStrictEqual(header(req, 'content-type'), ['application/vnd.api+json']);
      assert.deepStrictEqual(header(req, 'accept'), ['text/plain']);
    });

    it('-d와 섞이면 curl처럼 -d 앞에만 &를 넣는다', () => {
      assert.strictEqual(CurlService.parse('curl https://example.com --json 1 -d 2').body, '1&2');
      assert.strictEqual(CurlService.parse('curl https://example.com -d 1 --json 2').body, '12');
      assert.strictEqual(CurlService.parse('curl https://example.com --json -1').body, '-1');
    });

    it('@file은 파일 참조로, 빈 값은 빈 본문으로 가져오고 URL을 바꾸지 않는다', () => {
      const file = CurlService.parse('curl --json @payload.json https://example.com');
      assert.strictEqual(file.binaryFilePath, 'payload.json');
      assert.strictEqual(file.bodyType, 'binary');
      assert.strictEqual(file.url, 'https://example.com');
      assert.deepStrictEqual(header(file, 'content-type'), ['application/json']);
      const empty = CurlService.parse(`curl --json '' https://example.com`);
      assert.strictEqual(empty.url, 'https://example.com');
      assert.strictEqual(empty.method, 'POST');
      assert.strictEqual(empty.body, '');
    });
  });

  describe('URL 원문 보존', () => {
    const sentUrl = (req: ReturnType<typeof CurlService.parse>) =>
      /'([^']*)'/.exec(CurlService.generate({ ...req, method: 'GET', body: '', headers: [] }))?.[1];

    it('스킴이 없으면 http://를 붙인다', () => {
      assert.strictEqual(CurlService.parse('curl localhost:3000/api').url, 'http://localhost:3000/api');
      assert.strictEqual(CurlService.parse('curl example.com/x').url, 'http://example.com/x');
      assert.strictEqual(CurlService.parse('curl localhost:{{port}}/x').url, 'http://localhost:{{port}}/x');
      const query = CurlService.parse(`curl 'localhost:3000/api?a=1&b=2'`);
      assert.strictEqual(query.url, 'http://localhost:3000/api');
      assert.deepStrictEqual(query.params.map((p) => [p.key, p.value]), [['a', '1'], ['b', '2']]);
      assert.strictEqual(CurlService.parse('curl wss://example.com/ws').url, 'wss://example.com/ws');
    });

    it('변수로 시작하는 URL과 URL 속 {{var}}를 그대로 둔다', () => {
      assert.strictEqual(CurlService.parse('curl {{baseUrl}}/users').url, '{{baseUrl}}/users');
      const base = CurlService.parse(`curl '{{baseUrl}}/users?page={{page}}'`);
      assert.strictEqual(base.url, '{{baseUrl}}/users');
      assert.deepStrictEqual(base.params.map((p) => [p.key, p.value]), [['page', '{{page}}']]);
      const path = CurlService.parse(`curl 'https://example.com/users/{{userId}}?q=1'`);
      assert.strictEqual(path.url, 'https://example.com/users/{{userId}}');
      const get = CurlService.parse(`curl -G 'https://example.com/s' --data-urlencode 'q={{term}} x'`);
      assert.deepStrictEqual(get.params.map((p) => [p.key, p.value]), [['q', '{{term}} x']]);
      assert.strictEqual(get.url, 'https://example.com/s');
    });

    it('쿼리 원문을 다시 인코딩하지 않고 Params에도 보여 준다', () => {
      for (const url of [
        'https://example.com/service?wsdl',
        'https://example.com/s?q=%B0%A1&x=1',
        'https://example.com/s?q=a+b&t=12:30,5',
        'https://user:pw@Example.com?a=b:c#frag',
      ]) {
        const req = CurlService.parse(`curl '${url}'`);
        assert.ok(req.params.length > 0, url);
        assert.strictEqual(sentUrl(req), url);
      }
      const parsed = (url: string) => {
        const req = CurlService.parse(`curl '${url}'`);
        return [req.url, req.params.map((p) => [p.key, p.value])];
      };
      assert.deepStrictEqual(parsed('https://example.com/service?wsdl'), ['https://example.com/service?wsdl', [['wsdl', '']]]);
      assert.deepStrictEqual(parsed('https://example.com/s?q=a+b'), ['https://example.com/s?q=a+b', [['q', 'a b']]]);
      assert.deepStrictEqual(parsed('https://example.com/s?q=%B0%A1'), ['https://example.com/s', [['q', '%B0%A1']]]);
    });

    it('-G는 이미 인코딩된 데이터를 다시 인코딩하지 않는다', () => {
      const req = CurlService.parse(`curl -G -d 'q=a%20b' -d 'z=1&y' 'https://example.com/p?wsdl'`);
      assert.strictEqual(sentUrl(req), 'https://example.com/p?wsdl&q=a%20b&z=1&y');
      assert.deepStrictEqual(req.params.map((p) => [p.key, p.value]), [['wsdl', ''], ['q', 'a b'], ['z', '1'], ['y', '']]);
    });

    it('요청 이름에는 쿼리를 넣지 않는다', () => {
      assert.strictEqual(CurlService.parse(`curl 'https://example.com/s?wsdl&token=abc'`).name, 'GET https://example.com/s');
    });
  });

  describe('Copy as cURL 왕복', () => {
    const bodies = [
      'plain `code` text',
      '"`quoted`"',
      '`"a"` `\'b\'` ``c``',
      'line one `\nline two `\r\nline three',
      "it's `'x'` and 'y'",
      '$HOME $(whoami) `id` ${x} $',
      "$'\\u0021' $' '$'",
      'back\\slash \\\nnext \\\' \\',
      '{"re":"^","x":"a^"} ^\nnext ^"',
      'bang! 한글 😀\ttab',
    ];
    for (const body of bodies) {
      it(`본문 ${JSON.stringify(body)}`, () => {
        const generated = CurlService.generate({
          method: 'POST',
          url: 'https://api.example.com/x',
          headers: [{ key: 'X-Note', value: "a`'b`\"c", enabled: true }],
          body,
          bodyType: 'raw',
        });
        const result = CurlService.parseWithWarnings(generated);
        assert.strictEqual(result.request.body, body);
        assert.strictEqual(result.request.url, 'https://api.example.com/x');
        assert.strictEqual(result.request.method, 'POST');
        assert.deepStrictEqual(result.request.headers.map((h) => [h.key, h.value]), [['X-Note', "a`'b`\"c"]]);
        assert.deepStrictEqual(result.warnings, []);
      });
    }

    it('본문만 백틱·$·^를 담아도 원문과 같다', () => {
      for (const body of bodies) {
        const generated = CurlService.generate({ method: 'POST', url: 'https://api.example.com/x', body, bodyType: 'raw' });
        assert.strictEqual(CurlService.parse(generated).body, body);
      }
    });

    it('큰따옴표 안 아포스트로피가 있어도 PowerShell·cmd 줄 연속을 인식한다', () => {
      const ps = CurlService.parse('curl.exe -H "X-A: don\'t" `\r\n  -d "{`"a`":1}" `\r\n  https://example.com/ps');
      assert.strictEqual(ps.body, '{"a":1}');
      assert.strictEqual(ps.url, 'https://example.com/ps');
      const cmd = CurlService.parse('curl "https://example.com/cmd" ^\r\n  -H "X-A: don\'t" ^\r\n  --data-raw "{^\\^"a^\\^":1}"');
      assert.strictEqual(cmd.body, '{"a":1}');
      assert.strictEqual(cmd.url, 'https://example.com/cmd');
    });
  });
});
