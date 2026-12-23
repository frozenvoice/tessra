import * as assert from 'assert';
import { ImportExportService } from '../../services/ImportExportService';
import { CollectionItem, Request } from '../../models/types';

function flattenRequests(items: CollectionItem[]): Request[] {
  const requests: Request[] = [];
  for (const item of items) {
    if (item.type === 'request' && item.request) {
      requests.push(item.request);
    } else if (item.type === 'folder') {
      requests.push(...flattenRequests(item.children ?? []));
    }
  }
  return requests;
}

describe('OpenAPI import', () => {
  it('OpenAPI 문서를 컬렉션과 환경으로 가져온다', () => {
    const document = {
      openapi: '3.0.0',
      info: { title: 'Pet API' },
      servers: [{ url: 'https://api.example.com/v1' }],
      paths: {
        '/pets': {
          get: {
            summary: 'List pets',
            parameters: [
              {
                name: 'limit',
                in: 'query',
                schema: { type: 'integer', default: 10 },
              },
            ],
            responses: {
              '200': { description: 'OK' },
            },
          },
          post: {
            summary: 'Create pet',
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      name: { type: 'string', example: 'Fluffy' },
                      age: { type: 'integer', default: 3 },
                    },
                  },
                },
              },
            },
            responses: {
              '201': { description: 'Created' },
            },
          },
        },
      },
    };

    const imported = ImportExportService.importOpenApiDocuments([document]);
    assert.strictEqual(imported.collections.length, 1);
    assert.strictEqual(imported.environments.length, 1);
    assert.strictEqual(imported.collections[0].name, 'Pet API');
    assert.strictEqual(imported.environments[0].variables[0].key, 'baseUrl');
    assert.strictEqual(imported.environments[0].variables[0].value, 'https://api.example.com/v1');

    const requests = imported.collections[0].items;
    assert.strictEqual(requests.length, 2);

    const getRequest = requests.find((item) => item.request?.method === 'GET')?.request;
    const postRequest = requests.find((item) => item.request?.method === 'POST')?.request;

    assert.ok(getRequest);
    assert.ok(postRequest);
    assert.strictEqual(getRequest?.url, '{{baseUrl}}/pets');
    assert.strictEqual(getRequest?.params[0].key, 'limit');
    assert.strictEqual(getRequest?.params[0].value, '10');
    assert.strictEqual(postRequest?.bodyType, 'json');
    assert.match(postRequest?.body ?? '', /Fluffy/);
  });

  it('path parameter를 Tessra 변수 placeholder로 가져온다', () => {
    const document = {
      openapi: '3.0.0',
      info: { title: 'Orders API' },
      servers: [{ url: 'https://api.example.com' }],
      paths: {
        '/users/{userId}': {
          get: {
            summary: 'Get user',
            parameters: [
              { name: 'userId', in: 'path', required: true, schema: { type: 'string', example: 'u1' } },
              { name: 'include', in: 'query', schema: { type: 'string', default: 'profile' } },
              { name: 'X-Trace', in: 'header', schema: { type: 'string', example: 'trace-1' } },
            ],
            responses: { '200': { description: 'OK' } },
          },
        },
        '/orders/{orderId}/items/{itemId}': {
          get: {
            summary: 'Get order item',
            parameters: [
              { name: 'orderId', in: 'path', required: true, schema: { type: 'string' } },
              { name: 'itemId', in: 'path', required: true, schema: { type: 'string' } },
            ],
            responses: { '200': { description: 'OK' } },
          },
        },
        '/mixed/{AccountID}': {
          get: {
            summary: 'Get mixed case account',
            parameters: [
              { name: 'AccountID', in: 'path', required: true, schema: { type: 'string' } },
            ],
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    };

    const imported = ImportExportService.importOpenApiDocuments([document]);
    const requests = flattenRequests(imported.collections[0].items);
    const userRequest = requests.find((request) => request?.name === 'Get user');
    const orderRequest = requests.find((request) => request?.name === 'Get order item');
    const mixedRequest = requests.find((request) => request?.name === 'Get mixed case account');

    assert.strictEqual(userRequest?.url, '{{baseUrl}}/users/{{userId}}');
    assert.deepStrictEqual(userRequest?.params.map((param) => [param.key, param.value]), [['include', 'profile']]);
    assert.deepStrictEqual(userRequest?.headers.map((header) => [header.key, header.value]), [['X-Trace', 'trace-1']]);
    assert.strictEqual(orderRequest?.url, '{{baseUrl}}/orders/{{orderId}}/items/{{itemId}}');
    assert.strictEqual(mixedRequest?.url, '{{baseUrl}}/mixed/{{AccountID}}');
  });

  describe('$ref·allOf 스키마의 예시 Body', () => {
    const importBody = (schema: unknown, schemas: Record<string, unknown> = {}, mediaType = 'application/json') => {
      const [collection] = ImportExportService.importOpenApiDocuments([{
        openapi: '3.1.0', info: { title: 'Refs' }, components: { schemas },
        paths: { '/items': { post: { requestBody: { content: { [mediaType]: { schema } } } } } },
      }]).collections;
      return flattenRequests(collection.items)[0];
    };
    const json = (schema: unknown, schemas?: Record<string, unknown>) => JSON.parse(importBody(schema, schemas).body);
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

    it('속성과 배열 안의 $ref를 따라간다', () => {
      assert.deepStrictEqual(json(ref('Order'), {
        Order: { type: 'object', properties: { id: { type: 'integer' }, customer: ref('Customer'), lines: { type: 'array', items: ref('Line') } } },
        Customer: { type: 'object', properties: { address: ref('Address'), tier: ref('Tier') } },
        Address: { type: 'object', properties: { geo: { type: 'object', properties: { point: { type: 'object', properties: { lat: { type: 'number', example: 37.5 } } } } } } },
        Tier: { type: 'string', enum: ['gold', 'silver'] },
        Line: { type: 'object', properties: { sku: { type: 'string', default: 'A-1' } } },
      }), { id: 0, customer: { address: { geo: { point: { lat: 37.5 } } }, tier: 'gold' }, lines: [{ sku: 'A-1' }] });
    });

    it('allOf를 합치고 oneOf·anyOf는 null이 아닌 첫 후보를 쓴다', () => {
      assert.deepStrictEqual(json({
        allOf: [ref('Base'), { required: ['name'] }, { type: 'object', properties: { name: { type: 'string', example: 'Pet' }, meta: { type: 'object', properties: { b: { type: 'boolean' } } } } }],
        properties: { owner: { oneOf: [{ type: 'null' }, ref('Owner')] }, note: { type: ['null', 'string'], examples: ['hi'] }, kind: { allOf: [ref('Kind')], description: 'x' } },
      }, {
        Base: { type: 'object', properties: { id: { type: 'integer' }, meta: { type: 'object', properties: { a: { const: 1 } } } } },
        Owner: { type: 'object', properties: { email: { type: 'string' } } },
        Kind: { type: 'string', enum: ['cat'] },
      }), { id: 0, meta: { a: 1, b: true }, name: 'Pet', owner: { email: '' }, note: 'hi', kind: 'cat' });
    });

    it('자신을 참조하는 스키마에서 멈춘다', () => {
      assert.deepStrictEqual(json(ref('Node'), {
        Node: { type: 'object', properties: { value: { type: 'integer' }, next: ref('Node'), children: { type: 'array', items: ref('Node') } } },
      }), { value: 0, children: [] });
      assert.strictEqual(importBody(ref('Loop'), { Loop: ref('Loop') }).bodyType, 'json');
      assert.strictEqual(importBody(ref('Loop'), { Loop: { allOf: [ref('Loop')] } }).bodyType, 'json');
    });

    it('서로 넓게 참조하는 스키마도 제한된 크기로 끝난다', () => {
      const names = Array.from({ length: 12 }, (_, index) => `S${index}`);
      const schemas = Object.fromEntries(names.map(name => [name, { type: 'object', properties: Object.fromEntries(names.map(other => [other, ref(other)])) }]));
      const started = Date.now();
      assert.ok(importBody(ref('S0'), schemas).body.length < 2_000_000);
      assert.ok(Date.now() - started < 5_000);
    });

    it('form-data와 form-urlencoded 필드도 참조한 스키마에서 만든다', () => {
      const schemas = { Upload: { allOf: [ref('Meta'), { type: 'object', properties: { file: ref('File') } }] },
        Meta: { type: 'object', properties: { title: { type: 'string', example: 'T' } } }, File: { type: 'string', format: 'binary' } };
      assert.deepStrictEqual(importBody(ref('Upload'), schemas, 'multipart/form-data').formData?.map(({ key, value, type }) => [key, value, type]),
        [['title', 'T', 'text'], ['file', '', 'file']]);
      assert.strictEqual(importBody(ref('Meta'), schemas, 'application/x-www-form-urlencoded').body, 'title=T');
    });

    it('이스케이프된 이름과 배열 위치를 가리키는 $ref를 해석한다', () => {
      assert.deepStrictEqual(json({ $ref: '#/components/schemas/a~1b%20c' }, { 'a/b c': { type: 'object', properties: { ok: { type: 'boolean' } } } }), { ok: true });
      assert.deepStrictEqual(json({ $ref: '#/components/schemas/Pair/allOf/1' }, { Pair: { allOf: [{}, { type: 'object', properties: { n: { type: 'number' } } }] } }), { n: 0 });
    });
  });
});
