import * as assert from 'assert';
import { YamlParserService } from '../../services/YamlParserService';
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

describe('Phase 4-1 OpenAPI YAML import & safe YAML parser', () => {
  for (const [style, paths] of [
    ['block', '  /orders:\n    get: {}\n  /orders:\n    post: {}'],
    ['flow', '  /orders: {get: {}, get: {summary: Replacement}}'],
    ['quoted', '  /orders:\n    get: {}\n    "get": {summary: Replacement}'],
  ]) {
    it(`rejects duplicate ${style} mapping keys before an import can discard operations`, () => {
      const yaml = 'openapi: 3.0.3\ninfo: {title: Orders}\npaths:\n' + paths;
      assert.throws(
        () => ImportExportService.parseStructuredDocuments(yaml, 'orders.yaml', true),
        /Duplicate YAML mapping key.*line/i
      );
    });
  }

  it('preserves scalar-looking property names in flow schema mappings', () => {
    const yaml = [
      'openapi: 3.0.3',
      'info: {title: Flow properties}',
      'paths:',
      '  /settings:',
      '    post:',
      '      requestBody:',
      '        content:',
      '          application/json:',
      '            schema:',
      '              type: object',
      '              properties: {null: {type: string, example: unset}, 1e2: {type: string, example: numeric}, true: {type: string, example: enabled}}',
    ].join('\n');
    const documents = ImportExportService.parseStructuredDocuments(yaml, 'settings.yaml', true);
    const imported = ImportExportService.importOpenApiDocuments(documents);
    const [request] = flattenRequests(imported.collections[0].items);
    assert.deepStrictEqual(JSON.parse(request.body), { null: 'unset', '1e2': 'numeric', true: 'enabled' });
  });

  it('parses OpenAPI 3.0 YAML with tags, $ref, multiline descriptions, flow collections, and headers', () => {
    const yaml = `
openapi: "3.0.3"
info:
  title: Orders YAML API
  description: |
    Line one
    Line two
servers:
  - url: https://{env}.example.com/v2
    variables:
      env:
        default: sandbox
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
  schemas:
    CreateOrder:
      type: object
      properties:
        item:
          type: string
          example: keyboard
        qty:
          type: integer
          default: 2
        tags: [urgent, hardware]
paths:
  /orders/{orderId}:
    parameters:
      - name: X-Trace-Id
        in: header
        example: trace-123
    get:
      tags: [Orders]
      summary: Get Order
      parameters:
        - name: expand
          in: query
          schema:
            type: boolean
            default: true
      security:
        - bearerAuth: []
    post:
      tags: [Orders]
      summary: Create Order
      requestBody:
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/CreateOrder'
`;

    const docs = ImportExportService.parseStructuredDocuments(yaml, 'orders.yaml', true);
    assert.strictEqual(docs.length, 1);
    assert.strictEqual(ImportExportService.isOpenApiDocument(docs[0]), true);

    const imported = ImportExportService.importOpenApiDocuments(docs);
    assert.strictEqual(imported.collections.length, 1);
    assert.strictEqual(imported.collections[0].name, 'Orders YAML API');
    assert.strictEqual(imported.environments[0].variables[0].value, 'https://sandbox.example.com/v2');

    const requests = flattenRequests(imported.collections[0].items);
    assert.strictEqual(requests.length, 2);

    const getOrder = requests.find((r) => r.method === 'GET');
    assert.ok(getOrder);
    assert.strictEqual(getOrder!.url, '{{baseUrl}}/orders/{{orderId}}');
    assert.strictEqual(getOrder!.auth.type, 'bearer');
    assert.deepStrictEqual(getOrder!.headers.map((h) => [h.key, h.value]), [['X-Trace-Id', 'trace-123']]);
    assert.deepStrictEqual(getOrder!.params.map((p) => [p.key, p.value]), [['expand', 'true']]);

    const createOrder = requests.find((r) => r.method === 'POST');
    assert.ok(createOrder);
    assert.strictEqual(createOrder!.bodyType, 'json');
    const parsedBody = JSON.parse(createOrder!.body);
    assert.strictEqual(parsedBody.item, 'keyboard');
    assert.strictEqual(parsedBody.qty, 2);
  });

  it('imports Swagger 2.0 YAML documents with host/basePath and formData', () => {
    const swaggerYaml = `
swagger: '2.0'
info:
  title: Legacy Uploader
host: api.legacy.local
basePath: /v1
schemes:
  - https
paths:
  /upload:
    post:
      summary: Upload File
      consumes: [multipart/form-data]
      parameters:
        - name: document
          in: formData
          type: file
        - name: label
          in: formData
          type: string
`;

    const docs = ImportExportService.parseStructuredDocuments(swaggerYaml, 'swagger.yml', true);
    const imported = ImportExportService.importOpenApiDocuments(docs);
    assert.strictEqual(imported.collections.length, 1);
    assert.strictEqual(imported.environments[0].variables[0].value, 'https://api.legacy.local/v1');
    const [uploadReq] = flattenRequests(imported.collections[0].items);
    assert.strictEqual(uploadReq.bodyType, 'formdata');
    assert.deepStrictEqual(
      (uploadReq.formData ?? []).map((f) => [f.key, f.type]),
      [['document', 'file'], ['label', 'text']]
    );
  });

  it('rejects YAML anchors, aliases, merge keys, tabs, and unsafe depth/prototype keys', () => {
    assert.throws(
      () => YamlParserService.parse('a: &bomb ["x", "x"]\nb: *bomb\n'),
      /anchors and aliases/i
    );
    assert.throws(
      () => YamlParserService.parse('base: { a: 1 }\nchild:\n  <<: *base\n'),
      /merge keys|anchors/i
    );
    assert.throws(
      () => YamlParserService.parse('openapi: 3.0.0\n\tpaths: {}\n'),
      /Tabs are not allowed/i
    );

    const parsedProto = YamlParserService.parse('__proto__:\n  polluted: true\nsafe: ok\n') as Record<string, unknown>;
    assert.strictEqual(({} as Record<string, unknown>).polluted, undefined);
    assert.strictEqual(parsedProto.safe, 'ok');
  });

  it('ignores external remote $ref URLs instead of fetching or embedding remote schemas', () => {
    const yaml = `
openapi: 3.0.0
info:
  title: Offline Safe
paths:
  /items:
    get:
      parameters:
        - $ref: 'https://evil.example.invalid/param.yaml'
`;
    const docs = ImportExportService.parseStructuredDocuments(yaml, 'offline.yaml', true);
    const imported = ImportExportService.importOpenApiDocuments(docs);
    assert.strictEqual(imported.collections.length, 1);
    const [req] = flattenRequests(imported.collections[0].items);
    assert.deepStrictEqual(req.params, []);
  });
});
