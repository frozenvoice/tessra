import * as assert from 'assert';
import { randomUUID } from 'crypto';
import { ImportExportService } from '../../services/ImportExportService';
import { buildUrl } from '../../panels/requestPanel/requestUtils';

describe('ImportExportService', () => {
  it('exports only explicit secret metadata for protected and interrupted environment variables', () => {
    const id = randomUUID(); const referenceId = randomUUID(); const pendingId = randomUUID(); const pendingReferenceId = randomUUID();
    const exported = ImportExportService.exportEnvironment({ id: 'env', name: 'Safe export', variables: [
      { id, key: 'token', value: 'synthetic-current-secret', enabled: false, secretRef: { id: referenceId } },
      { id: pendingId, key: 'pending', value: 'synthetic-pending-original', enabled: true, secretPendingRef: { id: pendingReferenceId } },
      { key: 'plain', value: 'preserve-existing-plaintext', enabled: true },
    ] });
    const values = exported.values as Array<Record<string, unknown>>;
    assert.deepStrictEqual(values[0], { key: 'token', value: '', enabled: false, type: 'secret',
      _tessraSecret: { version: 1, variableId: id, referenceId } });
    assert.deepStrictEqual(values[1], { key: 'pending', value: '', enabled: true, type: 'secret',
      _tessraSecret: { version: 1, variableId: pendingId, referenceId: pendingReferenceId } });
    assert.deepStrictEqual(values[2], { key: 'plain', value: 'preserve-existing-plaintext', enabled: true, type: 'text' });
    assert.ok(!JSON.stringify(exported).includes('synthetic-'));
  });

  it('round trips explicit Tessra references as fresh missing values while retaining variable IDs', () => {
    const id = randomUUID(); const referenceId = randomUUID();
    const exported = ImportExportService.exportEnvironment({ id: 'env', name: 'References', variables: [
      { id, key: 'token', value: '', enabled: true, secretRef: { id: referenceId } },
    ] });
    const first = ImportExportService.importPostmanEnvironmentDocument(exported).variables[0];
    const second = ImportExportService.importDocuments([exported]).environments[0].variables[0];
    assert.strictEqual(first.id, id); assert.strictEqual(first.value, ''); assert.ok(first.secretRef);
    assert.notStrictEqual(first.secretRef!.id, referenceId); assert.notStrictEqual(first.secretRef!.id, second.secretRef!.id);
  });

  it('ignores marker-bearing input values and defaults instead of storing mask strings as real secrets', () => {
    const id = randomUUID(); const referenceId = randomUUID();
    const imported = ImportExportService.importPostmanEnvironmentDocument({ name: 'Explicit reference', values: [
      { key: 'token', value: '••••', default: 'synthetic-default', disabled: true,
        _tessraSecret: { version: 1, variableId: id, referenceId } },
    ] });
    assert.strictEqual(imported.variables[0].value, ''); assert.strictEqual(imported.variables[0].enabled, false);
    assert.ok(imported.variables[0].secretRef); assert.strictEqual(imported.variables[0].id, id);
  });

  it('rejects malformed explicit references without falling back to plaintext import or export', () => {
    for (const marker of [null, {}, { version: 2, variableId: randomUUID(), referenceId: randomUUID() },
      { version: 1, variableId: 'invalid', referenceId: randomUUID() }]) {
      assert.throws(() => ImportExportService.importPostmanEnvironmentDocument({ name: 'Bad marker', values: [
        { key: 'token', value: 'synthetic-secret', _tessraSecret: marker },
      ] }), /Invalid Tessra protected variable reference/);
    }
    assert.throws(() => ImportExportService.exportEnvironment({ id: 'env', name: 'Bad export', variables: [
      { key: 'token', value: 'synthetic-secret', enabled: true, secretRef: { id: randomUUID() } },
    ] }), /requires stable IDs/);
  });

  it('imports a Postman environment with enabled state and fallback values', () => {
    const postmanEnvironment = {
      id: 'postman-env-id',
      name: 'Demo Environment',
      values: [
        { key: 'baseUrl', value: 'https://api.example.com', enabled: true, type: 'text' },
        { key: 'token', value: 'secret-token', enabled: false, type: 'secret' },
        { key: 'version', default: 2, type: 'text' },
      ],
    };

    const imported = ImportExportService.importPostmanEnvironmentDocument(postmanEnvironment);

    assert.strictEqual(imported.name, 'Demo Environment');
    assert.strictEqual(imported.variables.length, 3);
    assert.deepStrictEqual(imported.variables[0], {
      key: 'baseUrl',
      value: 'https://api.example.com',
      enabled: true,
    });
    assert.deepStrictEqual(imported.variables[1], {
      key: 'token',
      value: 'secret-token',
      enabled: false,
    });
    assert.deepStrictEqual(imported.variables[2], {
      key: 'version',
      value: '2',
      enabled: true,
    });
  });

  it('imports a Postman environment with an empty values array', () => {
    const imported = ImportExportService.importPostmanEnvironmentDocument({
      name: 'Empty Environment',
      values: [],
    });

    assert.strictEqual(imported.name, 'Empty Environment');
    assert.deepStrictEqual(imported.variables, []);
  });

  it('rejects Postman environment documents without a name or values array', () => {
    assert.throws(
      () => ImportExportService.importPostmanEnvironmentDocument({ values: [] }),
      /missing a name/
    );
    assert.throws(
      () => ImportExportService.importPostmanEnvironmentDocument({ name: 'No Values' }),
      /missing a values array/
    );
    assert.throws(
      () => ImportExportService.importPostmanEnvironmentDocument({ info: { name: 'Collection' }, item: [] }),
      /not a Postman Environment/
    );
  });

  it('Postman 컬렉션의 form-data와 스크립트를 가져온다', () => {
    const postmanCollection = {
      info: {
        name: 'Sample Collection',
        schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      item: [
        {
          name: 'Upload',
          request: {
            method: 'POST',
            url: { raw: 'https://example.com/upload' },
            body: {
              mode: 'formdata',
              formdata: [
                { key: 'name', value: 'tessra', type: 'text' },
                { key: 'file', src: '/tmp/file.txt', type: 'file' },
              ],
            },
            event: [
              {
                listen: 'prerequest',
                script: { exec: ['env.set("token", "abc");'] },
              },
              {
                listen: 'test',
                script: { exec: ['pm.test("status", function () {});'] },
              },
            ],
          },
        },
      ],
    };

    const imported = ImportExportService.importDocuments([postmanCollection]);
    assert.strictEqual(imported.collections.length, 1);
    const request = imported.collections[0].items[0].request!;
    assert.strictEqual(request.bodyType, 'formdata');
    assert.strictEqual(request.formData?.length, 2);
    assert.strictEqual(request.formData?.[1].type, 'file');
    assert.ok(request.scripts?.preRequest.includes('env.set'));
    assert.ok(request.scripts?.test.includes('pm.test'));
    assert.strictEqual(request.disableScripts, true);
    assert.strictEqual(request.scriptsTrusted, false);
  });

  function importItems(document: Record<string, unknown>) {
    return ImportExportService.importDocuments([{
      info: { name: 'C', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, ...document,
    }]);
  }

  it('item.event의 스크립트를 가져오고 신뢰 전까지 비활성으로 둔다', () => {
    const event = (listen: string, exec: string) => ({ listen, script: { exec: [exec] } });
    const request = importItems({ item: [{ name: 'R', event: [event('prerequest', 'a();'), event('test', 'b();')],
      request: { method: 'GET', url: 'https://e.test' } }] }).collections[0].items[0].request!;
    assert.deepStrictEqual(request.scripts, { preRequest: 'a();', test: 'b();' });
    assert.strictEqual(request.scriptsTrusted, false);
    assert.strictEqual(request.disableScripts, true);
  });

  it('컬렉션·폴더 인증을 요청에 적용하고 noauth와 자체 인증을 우선한다', () => {
    const bearer = (token: string) => ({ type: 'bearer', bearer: [{ key: 'token', value: token }] });
    const request = (auth?: unknown) => ({ method: 'GET', url: 'https://e.test', auth });
    const { collections, warnings } = importItems({ auth: bearer('{{root}}'), item: [
      { name: 'inherits', request: request() },
      { name: 'none', request: request({ type: 'noauth' }) },
      { name: 'folder', auth: { type: 'basic', basic: { username: 'u', password: 'p' } }, item: [
        { name: 'nested', request: request() }, { name: 'own', request: request(bearer('own')) },
      ] },
    ] });
    const [inherits, none, folder] = collections[0].items;
    assert.deepStrictEqual(inherits.request!.auth, { type: 'bearer', bearer: { token: '{{root}}' } });
    assert.deepStrictEqual(none.request!.auth, { type: 'none' });
    assert.deepStrictEqual(folder.children![0].request!.auth, { type: 'basic', basic: { username: 'u', password: 'p' } });
    assert.deepStrictEqual(folder.children![1].request!.auth, { type: 'bearer', bearer: { token: 'own' } });
    assert.deepStrictEqual(warnings, []);
  });

  it('적용하지 못한 인증과 상위 스크립트를 경고로 돌려준다', () => {
    const { warnings } = importItems({
      event: [{ listen: 'prerequest', script: { exec: 'setup();' } }],
      item: [{ name: 'signed', request: { method: 'GET', url: 'https://e.test', auth: { type: 'awsv4' } } }],
    });
    assert.deepStrictEqual(warnings, [
      { kind: 'containerScripts', name: 'C' },
      { kind: 'unsupportedAuth', name: 'signed', detail: 'awsv4' },
    ]);
  });

  it('URL의 {{변수}}와 원문 쿼리를 보존한다', () => {
    const importUrl = (url: unknown) => {
      const request = importItems({ item: [{ name: 'R', request: { method: 'GET', url } }] }).collections[0].items[0].request!;
      return { url: request.url, params: request.params, sent: buildUrl(request.url, request.params) };
    };
    const variable = importUrl('https://{{host}}/v1/{{id}}?q={{term}}');
    assert.strictEqual(variable.url, 'https://{{host}}/v1/{{id}}');
    assert.deepStrictEqual(variable.params, [{ key: 'q', value: '{{term}}', enabled: true }]);
    for (const raw of ['https://e.test/s?wsdl', 'https://e.test/s?q=%B0%A1', 'https://e.test/s?q=a+b', 'https://e.test/p?x=a%20b#top']) {
      assert.strictEqual(importUrl(raw).sent, raw);
    }
    const declared = importUrl({ raw: 'https://e.test/s?q=a%20b', query: [
      { key: 'q', value: 'a%20b' }, { key: 'debug', value: '1', disabled: true },
    ] });
    assert.deepStrictEqual(declared.params, [{ key: 'q', value: 'a b', enabled: true }, { key: 'debug', value: '1', enabled: false }]);
    assert.strictEqual(declared.sent, 'https://e.test/s?q=a%20b');
  });

  it('urlencoded 본문의 {{변수}}를 인코딩하지 않는다', () => {
    const body = importItems({ item: [{ name: 'R', request: { method: 'POST', url: 'https://e.test', body: { mode: 'urlencoded',
      urlencoded: [{ key: 'token', value: '{{token}}' }, { key: 'q', value: 'a b' }] } } }] }).collections[0].items[0].request!.body;
    assert.strictEqual(body, 'token={{token}}&q=a%20b');
  });

  it('exports form-urlencoded values using the first equals and plus as a space', () => {
    const exported = ImportExportService.exportCollection({
      id: 'collection-1',
      name: 'Form collection',
      items: [{
        id: 'request-1',
        name: 'Form request',
        type: 'request',
        request: {
          id: 'request-1',
          name: 'Form request',
          method: 'POST',
          url: 'https://example.com/form',
          headers: [],
          params: [],
          body: 'message=hello+world&signature=abc==',
          bodyType: 'form',
          formData: [],
          binaryFilePath: '',
          auth: { type: 'none' },
        },
      }],
    });
    const body = (exported.item as Array<Record<string, unknown>>)[0].request as Record<string, unknown>;
    const entries = body.body as Record<string, unknown>;
    assert.deepStrictEqual(entries.urlencoded, [
      { key: 'message', value: 'hello world', disabled: false },
      { key: 'signature', value: 'abc==', disabled: false },
    ]);
  });
});
