import {
  AuthConfig,
  Collection,
  CollectionItem,
  Environment,
  FormDataField,
  HttpMethod,
  KeyValue,
  Request,
  RequestBodyType,
  RequestScripts,
} from '../models/types';
import { buildUrl, coalesceQueryParams } from '../panels/requestPanel/requestUtils';
import { importSecretVariables, isSecretId } from './secretVariables';
import { encodeQueryComponent, serializeQuery, splitUrlParts } from './urlQuery';
import { YamlParserService } from './YamlParserService';

type PostmanValue = Record<string, unknown>;

/** 가져왔지만 Tessra에 대응하는 기능이 없어 적용하지 못한 항목. */
export interface PostmanImportWarning {
  kind: 'unsupportedAuth' | 'containerScripts';
  /** 요청·폴더·컬렉션 이름 */
  name: string;
  /** 지원하지 않는 인증 타입 이름 */
  detail?: string;
}

export interface PostmanImportResult {
  collections: Collection[];
  environments: Environment[];
  warnings: PostmanImportWarning[];
}

interface PostmanImportContext {
  /** 상위 폴더·컬렉션에서 물려받은 인증. Tessra에는 상속이 없으므로 각 요청에 적용한다. */
  auth: AuthConfig;
  warnings: PostmanImportWarning[];
}

// Postman import/export 서비스
export class ImportExportService {
  static isPostmanDocument(value: unknown): boolean {
    if (!value || typeof value !== 'object') { return false; }
    return this.looksLikePostmanCollection(value as object) || this.looksLikePostmanEnvironment(value as object);
  }

  static isOpenApiDocument(value: unknown): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) { return false; }
    const document = value as PostmanValue;
    return typeof document.paths === 'object'
      && document.paths !== null
      && (typeof document.openapi === 'string' || typeof document.swagger === 'string');
  }

  static importDocuments(documents: unknown[]): PostmanImportResult {
    const result: PostmanImportResult = {
      collections: [],
      environments: [],
      warnings: [],
    };

    for (const document of documents) {
      if (!document || typeof document !== 'object') { continue; }
      if (this.looksLikePostmanCollection(document)) {
        const collection = this.importCollection(document as PostmanValue, result.warnings);
        if (collection) {
          result.collections.push(collection);
        }
      } else if (this.looksLikePostmanEnvironment(document)) {
        const environment = this.importEnvironment(document as PostmanValue);
        if (environment) {
          result.environments.push(environment);
        }
      }
    }

    return result;
  }

  static importPostmanEnvironmentDocument(document: unknown): Environment {
    const environment = this.asObject(document);
    if (!environment) {
      throw new Error('The selected JSON is not a Postman Environment document.');
    }

    const hasName = typeof environment.name === 'string' && environment.name.trim().length > 0;
    const hasValues = Array.isArray(environment.values);
    if (!hasName && hasValues) {
      throw new Error('Postman Environment is missing a name.');
    }
    if (hasName && !hasValues) {
      throw new Error('Postman Environment is missing a values array.');
    }
    if (!hasName || !hasValues) {
      throw new Error('The selected JSON is not a Postman Environment document.');
    }

    const imported = this.importEnvironment(environment);
    if (!imported) {
      throw new Error('The selected JSON is not a Postman Environment document.');
    }
    return imported;
  }

  static parseStructuredDocuments(rawText: string, filePath?: string, allowYaml = false): unknown[] {
    const trimmed = String(rawText || '').replace(/^\uFEFF/, '').trim();
    if (!trimmed) {
      throw new Error('Selected file is empty.');
    }

    const lowerPath = (filePath || '').toLowerCase();
    const isYamlFile = lowerPath.endsWith('.yaml') || lowerPath.endsWith('.yml');
    const looksLikeJson = trimmed.startsWith('{') || trimmed.startsWith('[');

    if (isYamlFile || (allowYaml && !looksLikeJson)) {
      const docs = YamlParserService.parseAll(trimmed);
      const flat: unknown[] = [];
      for (const doc of docs) {
        if (Array.isArray(doc)) {
          flat.push(...doc);
        } else if (doc !== null && doc !== undefined) {
          flat.push(doc);
        }
      }
      return flat;
    }

    const parsed: unknown = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [parsed];
  }

  static importOpenApiDocuments(documents: unknown[]): PostmanImportResult {
    const result: PostmanImportResult = {
      collections: [],
      environments: [],
      warnings: [],
    };

    for (const document of documents) {
      if (!this.isOpenApiDocument(document)) { continue; }
      const imported = this.importOpenApiDocument(document as PostmanValue);
      if (!imported) { continue; }
      result.collections.push(imported.collection);
      if (imported.environment) {
        result.environments.push(imported.environment);
      }
    }

    return result;
  }

  private static importOpenApiDocument(document: PostmanValue): { collection: Collection; environment?: Environment } | null {
    const paths = this.asObject(document.paths);
    if (!paths) { return null; }

    const collectionName = this.extractOpenApiCollectionName(document);
    const baseUrl = this.extractOpenApiBaseUrl(document);
    const rootItems: CollectionItem[] = [];
    const groupedItems = new Map<string, CollectionItem[]>();
    const methodKeys = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;

    for (const [routePath, rawPathItem] of Object.entries(paths)) {
      const pathItem = this.asObject(this.resolveMaybeRef(document, rawPathItem));
      if (!pathItem) { continue; }
      const sharedParameters = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];

      for (const methodKey of methodKeys) {
        const operation = this.asObject(this.resolveMaybeRef(document, pathItem[methodKey]));
        if (!operation) { continue; }

        const method = methodKey.toUpperCase() as HttpMethod;
        const request = this.buildOpenApiRequest(document, routePath, method, sharedParameters, operation, baseUrl);
        const item: CollectionItem = {
          id: this.generateId(),
          type: 'request',
          name: request.name,
          request,
        };
        const groupName = this.chooseOpenApiGroupName(operation, routePath);
        if (!groupName) {
          rootItems.push(item);
          continue;
        }

        const bucket = groupedItems.get(groupName) ?? [];
        bucket.push(item);
        groupedItems.set(groupName, bucket);
      }
    }

    const groupedFolders: CollectionItem[] = Array.from(groupedItems.entries()).map(([name, children]) => ({
      id: this.generateId(),
      type: 'folder',
      name,
      children,
    }));

    let items: CollectionItem[] = [];
    if (rootItems.length > 0) {
      items = [...rootItems, ...groupedFolders];
    } else if (groupedFolders.length === 1) {
      items = groupedFolders[0].children ?? [];
    } else {
      items = groupedFolders;
    }

    if (items.length === 0) { return null; }

    return {
      collection: {
        id: this.generateId(),
        name: collectionName,
        items,
      },
      environment: baseUrl
        ? {
            id: this.generateId(),
            name: `${collectionName} Environment`,
            variables: [{ key: 'baseUrl', value: baseUrl, enabled: true }],
          }
        : undefined,
    };
  }

  private static extractOpenApiCollectionName(document: PostmanValue): string {
    const info = this.asObject(document.info);
    if (typeof info?.title === 'string' && info.title.trim()) {
      return info.title.trim();
    }
    return typeof document.openapi === 'string'
      ? 'Imported OpenAPI'
      : 'Imported Swagger';
  }

  private static extractOpenApiBaseUrl(document: PostmanValue): string {
    if (Array.isArray(document.servers)) {
      for (const serverValue of document.servers) {
        const server = this.asObject(serverValue);
        const resolved = this.resolveOpenApiServerUrl(server);
        if (resolved) { return resolved; }
      }
    }

    const host = typeof document.host === 'string' ? document.host.trim() : '';
    if (!host) { return ''; }
    const schemes = Array.isArray(document.schemes)
      ? document.schemes.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      : [];
    const scheme = schemes[0] || 'https';
    const basePath = typeof document.basePath === 'string' ? document.basePath.trim() : '';
    return `${scheme}://${host}${basePath}`;
  }

  private static resolveOpenApiServerUrl(server: PostmanValue | null): string {
    if (!server || typeof server.url !== 'string' || !server.url.trim()) { return ''; }
    let url = server.url.trim();
    const variables = this.asObject(server.variables);
    if (!variables) { return url; }
    url = url.replace(/\{([^}]+)\}/g, (_, name: string) => {
      const variable = this.asObject(variables[name]);
      if (!variable) { return ''; }
      if (typeof variable.default === 'string' || typeof variable.default === 'number' || typeof variable.default === 'boolean') {
        return String(variable.default);
      }
      if (Array.isArray(variable.enum) && variable.enum.length > 0) {
        return String(variable.enum[0]);
      }
      return '';
    });
    return url;
  }

  private static chooseOpenApiGroupName(operation: PostmanValue, routePath: string): string | null {
    if (Array.isArray(operation.tags)) {
      const firstTag = operation.tags.find((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0);
      if (firstTag) { return firstTag.trim(); }
    }

    const firstSegment = routePath.split('/').filter(Boolean)[0];
    return firstSegment ? this.humanizeOpenApiSegment(firstSegment) : null;
  }

  private static humanizeOpenApiSegment(value: string): string {
    return value
      .replace(/[{}]/g, '')
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (char) => char.toUpperCase());
  }

  private static buildOpenApiRequest(
    document: PostmanValue,
    routePath: string,
    method: HttpMethod,
    sharedParameters: unknown[],
    operation: PostmanValue,
    baseUrl: string
  ): Request {
    const parameters = this.mergeOpenApiParameters(document, sharedParameters, Array.isArray(operation.parameters) ? operation.parameters : []);
    const body = this.buildOpenApiBody(document, parameters, operation);

    return {
      id: this.generateId(),
      name: this.extractOpenApiRequestName(operation, method, routePath),
      method,
      url: this.buildOpenApiRequestUrl(routePath, baseUrl),
      headers: parameters
        .filter((parameter) => String(parameter.in || '').toLowerCase() === 'header')
        .map((parameter) => this.toOpenApiKeyValue(document, parameter))
        .filter((value): value is KeyValue => value !== null),
      params: parameters
        .filter((parameter) => String(parameter.in || '').toLowerCase() === 'query')
        .map((parameter) => this.toOpenApiKeyValue(document, parameter))
        .filter((value): value is KeyValue => value !== null),
      body: body.body,
      bodyType: body.bodyType,
      formData: body.formData,
      binaryFilePath: '',
      auth: this.inferOpenApiAuth(document, operation),
      scripts: { preRequest: '', test: '' },
    };
  }

  private static extractOpenApiRequestName(operation: PostmanValue, method: HttpMethod, routePath: string): string {
    if (typeof operation.summary === 'string' && operation.summary.trim()) {
      return operation.summary.trim();
    }
    if (typeof operation.operationId === 'string' && operation.operationId.trim()) {
      return operation.operationId.trim();
    }
    return `${method} ${routePath}`;
  }

  private static buildOpenApiRequestUrl(routePath: string, baseUrl: string): string {
    const templatedPath = this.convertOpenApiPathParameters(routePath);
    const normalizedPath = templatedPath.startsWith('/') ? templatedPath : `/${templatedPath}`;
    if (!baseUrl) { return normalizedPath; }
    return `{{baseUrl}}${normalizedPath}`;
  }

  private static convertOpenApiPathParameters(routePath: string): string {
    return routePath.replace(/\{([^}/]+)\}/g, (_match, name: string) => {
      const trimmed = name.trim();
      return trimmed ? `{{${trimmed}}}` : _match;
    });
  }

  private static mergeOpenApiParameters(document: PostmanValue, ...sources: unknown[][]): PostmanValue[] {
    const merged = new Map<string, PostmanValue>();

    for (const source of sources) {
      for (const value of source) {
        const parameter = this.asObject(this.resolveMaybeRef(document, value));
        if (!parameter || typeof parameter.name !== 'string') { continue; }
        const location = typeof parameter.in === 'string' ? parameter.in : 'query';
        merged.set(`${location}:${parameter.name}`, parameter);
      }
    }

    return Array.from(merged.values());
  }

  private static toOpenApiKeyValue(document: PostmanValue, parameter: PostmanValue): KeyValue | null {
    if (typeof parameter.name !== 'string' || !parameter.name) { return null; }
    const example = this.readOpenApiExample(document, parameter);
    return {
      key: parameter.name,
      value: example === undefined ? '' : this.stringifyExampleValue(example),
      enabled: true,
    };
  }

  private static buildOpenApiBody(
    document: PostmanValue,
    parameters: PostmanValue[],
    operation: PostmanValue
  ): { body: string; bodyType: RequestBodyType; formData: FormDataField[] } {
    const requestBody = this.asObject(this.resolveMaybeRef(document, operation.requestBody));
    if (requestBody) {
      const content = this.asObject(requestBody.content);
      if (content) {
        const mediaType = this.pickOpenApiMediaType(Object.keys(content));
        const media = this.asObject(this.resolveMaybeRef(document, content[mediaType]));
        const schema = this.asObject(this.resolveMaybeRef(document, media?.schema));
        const example = this.readMediaTypeExample(document, media, schema);
        return this.materializeBodyFromMediaType(document, mediaType, schema, example);
      }
    }

    const consumes = this.readSwaggerConsumes(document, operation);
    const formParameters = parameters.filter((parameter) => String(parameter.in || '').toLowerCase() === 'formdata');
    if (formParameters.length > 0) {
      const wantsMultipart = consumes.some((value) => value.includes('multipart/'));
      if (wantsMultipart || formParameters.some((parameter) => parameter.type === 'file')) {
        return {
          body: '',
          bodyType: 'formdata',
          formData: formParameters.map((parameter) => ({
            id: this.generateId(),
            key: typeof parameter.name === 'string' ? parameter.name : '',
            value: '',
            enabled: true,
            type: parameter.type === 'file' ? 'file' : 'text',
          })),
        };
      }

      const formBody = formParameters.map((parameter) => {
        const key = typeof parameter.name === 'string' ? parameter.name : '';
        const value = this.stringifyExampleValue(this.readOpenApiExample(document, parameter) ?? '');
        return `${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
      }).join('&');
      return { body: formBody, bodyType: 'form', formData: [] };
    }

    const bodyParameter = parameters.find((parameter) => String(parameter.in || '').toLowerCase() === 'body');
    if (bodyParameter) {
      const schema = this.asObject(this.resolveMaybeRef(document, bodyParameter.schema));
      const example = this.readOpenApiExample(document, bodyParameter);
      const mediaType = consumes.find((value) => value.includes('json') || value.includes('xml')) || consumes[0] || 'application/json';
      return this.materializeBodyFromMediaType(document, mediaType, schema, example);
    }

    return { body: '', bodyType: 'none', formData: [] };
  }

  private static pickOpenApiMediaType(mediaTypes: string[]): string {
    const priorities = [
      'application/json',
      'application/xml',
      'text/xml',
      'application/x-www-form-urlencoded',
      'multipart/form-data',
      'application/octet-stream',
      'text/plain',
    ];

    for (const priority of priorities) {
      const match = mediaTypes.find((mediaType) => mediaType.toLowerCase() === priority);
      if (match) { return match; }
    }

    return mediaTypes[0];
  }

  private static materializeBodyFromMediaType(
    document: PostmanValue,
    mediaType: string,
    schema: PostmanValue | null,
    example: unknown
  ): { body: string; bodyType: RequestBodyType; formData: FormDataField[] } {
    const normalized = mediaType.toLowerCase();
    if (normalized.includes('json')) {
      return {
        body: this.stringifyStructuredExample(example, '{}'),
        bodyType: 'json',
        formData: [],
      };
    }
    if (normalized.includes('xml')) {
      const xmlValue = typeof example === 'string'
        ? example
        : this.buildXmlFromExample(example, schema?.xml && typeof schema.xml === 'object' && schema.xml && typeof (schema.xml as PostmanValue).name === 'string'
          ? String((schema.xml as PostmanValue).name)
          : 'root');
      return { body: xmlValue, bodyType: 'xml', formData: [] };
    }
    if (normalized.includes('x-www-form-urlencoded')) {
      return {
        body: this.buildFormEncodedBody(document, example, schema),
        bodyType: 'form',
        formData: [],
      };
    }
    if (normalized.includes('multipart/form-data')) {
      return {
        body: '',
        bodyType: 'formdata',
        formData: this.buildFormDataFields(document, schema, example),
      };
    }
    if (normalized.includes('octet-stream') || this.isBinarySchema(schema)) {
      return {
        body: '',
        bodyType: 'binary',
        formData: [],
      };
    }
    return {
      body: typeof example === 'string' ? example : this.stringifyStructuredExample(example, ''),
      bodyType: 'raw',
      formData: [],
    };
  }

  private static readSwaggerConsumes(document: PostmanValue, operation: PostmanValue): string[] {
    const operationConsumes = Array.isArray(operation.consumes) ? operation.consumes : [];
    const documentConsumes = Array.isArray(document.consumes) ? document.consumes : [];
    return [...operationConsumes, ...documentConsumes]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .map((value) => value.toLowerCase());
  }

  private static inferOpenApiAuth(document: PostmanValue, operation: PostmanValue): AuthConfig {
    const security = Array.isArray(operation.security)
      ? operation.security
      : Array.isArray(document.security)
        ? document.security
        : [];
    if (!security.length) { return { type: 'none' }; }

    const firstRequirement = this.asObject(security[0]);
    if (!firstRequirement) { return { type: 'none' }; }

    const schemeName = Object.keys(firstRequirement)[0];
    if (!schemeName) { return { type: 'none' }; }

    const schemesRoot = this.asObject(document.components)?.securitySchemes;
    const schemes = this.asObject(schemesRoot) ?? this.asObject(document.securityDefinitions);
    const scheme = this.asObject(this.resolveMaybeRef(document, schemes?.[schemeName]));
    if (!scheme) { return { type: 'none' }; }

    const schemeType = typeof scheme.type === 'string' ? scheme.type.toLowerCase() : '';
    if (schemeType === 'http') {
      const httpScheme = typeof scheme.scheme === 'string' ? scheme.scheme.toLowerCase() : '';
      if (httpScheme === 'basic') {
        return { type: 'basic', basic: { username: '', password: '' } };
      }
      if (httpScheme === 'bearer') {
        return { type: 'bearer', bearer: { token: '' } };
      }
    }
    if (schemeType === 'apikey') {
      return {
        type: 'apikey',
        apikey: {
          key: typeof scheme.name === 'string' ? scheme.name : '',
          value: '',
          addTo: scheme.in === 'query' ? 'query' : 'header',
        },
      };
    }
    if (schemeType === 'basic') {
      return { type: 'basic', basic: { username: '', password: '' } };
    }
    return { type: 'none' };
  }

  private static readMediaTypeExample(document: PostmanValue, media: PostmanValue | null, schema: PostmanValue | null): unknown {
    if (media && Object.prototype.hasOwnProperty.call(media, 'example')) {
      return media.example;
    }

    const examples = this.asObject(media?.examples);
    if (examples) {
      for (const value of Object.values(examples)) {
        const example = this.asObject(this.resolveMaybeRef(document, value));
        if (example && Object.prototype.hasOwnProperty.call(example, 'value')) {
          return example.value;
        }
      }
    }

    if (schema && Object.prototype.hasOwnProperty.call(schema, 'example')) {
      return schema.example;
    }

    return this.buildExampleFromSchema(document, schema);
  }

  private static readOpenApiExample(document: PostmanValue, parameter: PostmanValue): unknown {
    if (Object.prototype.hasOwnProperty.call(parameter, 'example')) {
      return parameter.example;
    }

    const schema = this.asObject(this.resolveMaybeRef(document, parameter.schema));
    if (schema && Object.prototype.hasOwnProperty.call(schema, 'example')) {
      return schema.example;
    }
    if (schema && Object.prototype.hasOwnProperty.call(schema, 'default')) {
      return schema.default;
    }
    if (Object.prototype.hasOwnProperty.call(parameter, 'default')) {
      return parameter.default;
    }

    return this.buildExampleFromSchema(document, schema);
  }

  private static buildExampleFromSchema(document: PostmanValue, schema: unknown): unknown {
    const budget = { nodes: 5000 };
    const fill = (value: unknown): unknown => {
      if (value === undefined) { return ''; }
      if (Array.isArray(value)) { return value.map(fill); }
      const object = this.asObject(value);
      return object ? Object.fromEntries(Object.entries(object).map(([key, entry]) => [key, fill(entry)])) : value;
    };
    return fill(this.sampleSchema(document, schema, [], budget));
  }

  /**
   * 스키마의 예시 값을 만든다. $ref는 문서 안에서 해석하고 allOf는 합치며 oneOf·anyOf는 첫 번째 후보를 쓴다.
   * 형식을 알 수 없으면 undefined를 반환한다. 자신을 참조하는 스키마는 반복 지점에서 멈춘다.
   */
  private static sampleSchema(document: PostmanValue, value: unknown, path: PostmanValue[], budget: { nodes: number }): unknown {
    const schema = this.asObject(this.resolveMaybeRef(document, value));
    if (!schema || path.includes(schema) || path.length > 12 || budget.nodes-- <= 0) { return undefined; }
    const has = (key: string) => Object.prototype.hasOwnProperty.call(schema, key);
    if (has('example')) { return schema.example; }
    if (Array.isArray(schema.examples) && schema.examples.length > 0) { return schema.examples[0]; }
    if (has('default')) { return schema.default; }
    if (has('const')) { return schema.const; }
    if (Array.isArray(schema.enum) && schema.enum.length > 0) { return schema.enum[0]; }

    const nested = [...path, schema];
    const sample = (child: unknown) => this.sampleSchema(document, child, nested, budget);
    let result: unknown;
    for (const part of this.schemaParts(document, schema)) { result = this.mergeSamples(result, sample(part)); }

    const properties = this.asObject(schema.properties);
    const type = this.schemaType(schema);
    if (type === 'object' || (!type && properties)) {
      const own = Object.fromEntries(Object.entries(properties ?? {})
        // 자기 자신을 다시 담는 속성은 예시를 끝낼 수 없으므로 넣지 않는다.
        .filter(([, property]) => !nested.includes(this.resolveMaybeRef(document, property) as PostmanValue))
        .map(([key, property]) => [key, sample(property)]));
      return this.mergeSamples(result, own);
    }
    if (result !== undefined) { return result; }
    if (type === 'array') {
      return nested.includes(this.resolveMaybeRef(document, schema.items) as PostmanValue) ? [] : [sample(schema.items)];
    }
    if (type === 'integer' || type === 'number') { return 0; }
    if (type === 'boolean') { return true; }
    return type === 'string' ? '' : undefined;
  }

  private static mergeSamples(base: unknown, next: unknown): unknown {
    if (next === undefined) { return base; }
    const left = this.asObject(base);
    const right = this.asObject(next);
    if (!left || !right) { return next; }
    const merged: PostmanValue = { ...left };
    for (const [key, value] of Object.entries(right)) { merged[key] = this.mergeSamples(left[key], value); }
    return merged;
  }

  /** 현재 스키마와 함께 적용할 하위 스키마. oneOf·anyOf는 null이 아닌 첫 번째 후보만 고른다. */
  private static schemaParts(document: PostmanValue, schema: PostmanValue): unknown[] {
    const parts: unknown[] = Array.isArray(schema.allOf) ? [...schema.allOf] : [];
    for (const variants of [schema.oneOf, schema.anyOf]) {
      if (!Array.isArray(variants)) { continue; }
      const chosen = variants.find((variant) => this.schemaType(this.asObject(this.resolveMaybeRef(document, variant))) !== 'null');
      if (chosen !== undefined) { parts.push(chosen); }
    }
    return parts;
  }

  // OpenAPI 3.1은 type에 ['string', 'null'] 같은 배열을 허용한다.
  private static schemaType(schema: PostmanValue | null): string {
    const types = Array.isArray(schema?.type) ? schema.type : [schema?.type];
    const names = types.filter((type): type is string => typeof type === 'string').map((type) => type.toLowerCase());
    return names.find((type) => type !== 'null') ?? names[0] ?? '';
  }

  /** allOf 등으로 나뉜 속성까지 모은다. 같은 이름은 나중에 선언한 스키마가 우선한다. */
  private static collectSchemaProperties(document: PostmanValue, value: unknown, path: PostmanValue[] = []): Map<string, PostmanValue | null> {
    const properties = new Map<string, PostmanValue | null>();
    const schema = this.asObject(this.resolveMaybeRef(document, value));
    if (!schema || path.includes(schema) || path.length > 12) { return properties; }
    for (const part of this.schemaParts(document, schema)) {
      for (const [key, property] of this.collectSchemaProperties(document, part, [...path, schema])) { properties.set(key, property); }
    }
    for (const [key, property] of Object.entries(this.asObject(schema.properties) ?? {})) {
      properties.set(key, this.asObject(this.resolveMaybeRef(document, property)));
    }
    return properties;
  }

  private static buildFormEncodedBody(document: PostmanValue, example: unknown, schema: PostmanValue | null): string {
    const value = this.asObject(example) ?? this.asObject(this.buildExampleFromSchema(document, schema));
    if (!value) { return ''; }
    return Object.entries(value)
      .map(([key, entry]) => `${encodeURIComponent(key)}=${encodeURIComponent(this.stringifyExampleValue(entry))}`)
      .join('&');
  }

  private static buildFormDataFields(document: PostmanValue, schema: PostmanValue | null, example: unknown): FormDataField[] {
    const exampleObject = this.asObject(example);
    const properties = this.collectSchemaProperties(document, schema);
    const fieldNames = new Set<string>([
      ...properties.keys(),
      ...Object.keys(exampleObject ?? {}),
    ]);

    return Array.from(fieldNames).map((key) => {
      const propertySchema = properties.get(key) ?? null;
      const fieldValue = exampleObject && Object.prototype.hasOwnProperty.call(exampleObject, key)
        ? exampleObject[key]
        : this.buildExampleFromSchema(document, propertySchema);
      const isFile = this.isBinarySchema(propertySchema);
      return {
        id: this.generateId(),
        key,
        value: isFile ? '' : this.stringifyExampleValue(fieldValue),
        enabled: true,
        type: isFile ? 'file' : 'text',
      };
    });
  }

  private static buildXmlFromExample(example: unknown, rootName: string): string {
    const xmlBody = this.stringifyXmlNode(rootName || 'root', example);
    return `<?xml version="1.0" encoding="UTF-8"?>\n${xmlBody}`;
  }

  private static stringifyXmlNode(nodeName: string, value: unknown): string {
    if (Array.isArray(value)) {
      return value.map((entry) => this.stringifyXmlNode(nodeName, entry)).join('');
    }

    if (value && typeof value === 'object') {
      const entries = Object.entries(value as Record<string, unknown>);
      const children = entries.length === 0
        ? ''
        : entries.map(([key, entry]) => this.stringifyXmlNode(key, entry)).join('');
      return `<${nodeName}>${children}</${nodeName}>`;
    }

    return `<${nodeName}>${this.escapeXml(String(value ?? ''))}</${nodeName}>`;
  }

  private static stringifyStructuredExample(example: unknown, fallback: string): string {
    if (example === undefined) { return fallback; }
    if (typeof example === 'string') { return example; }
    try {
      return JSON.stringify(example ?? {}, null, 2);
    } catch {
      return fallback;
    }
  }

  private static stringifyExampleValue(value: unknown): string {
    if (value === undefined || value === null) { return ''; }
    if (typeof value === 'string') { return value; }
    if (typeof value === 'number' || typeof value === 'boolean') { return String(value); }
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }

  private static isBinarySchema(schema: PostmanValue | null): boolean {
    if (!schema) { return false; }
    const schemaType = this.schemaType(schema);
    const format = typeof schema.format === 'string' ? schema.format.toLowerCase() : '';
    return schemaType === 'string' && (format === 'binary' || format === 'base64');
  }

  private static resolveMaybeRef(document: PostmanValue, value: unknown): unknown {
    let resolved: unknown = value;
    const seen = new Set<string>();
    for (let hop = 0; hop < 5; hop++) {
      const current = this.asObject(resolved);
      if (!current || typeof current.$ref !== 'string' || !current.$ref.startsWith('#/')) {
        return resolved;
      }
      if (seen.has(current.$ref)) {
        return resolved;
      }
      seen.add(current.$ref);

      const segments = current.$ref.slice(2).split('/');
      let cursor: unknown = document;
      for (const segment of segments) {
        const decoded = this.decodeRefSegment(segment);
        if (
          decoded === '__proto__'
          || decoded === 'constructor'
          || decoded === 'prototype'
          || !cursor
          || typeof cursor !== 'object'
          || !Object.prototype.hasOwnProperty.call(cursor, decoded)
        ) {
          return resolved;
        }
        cursor = (cursor as PostmanValue)[decoded];
      }

      if (cursor && typeof cursor === 'object' && !Array.isArray(cursor)) {
        resolved = cursor;
        continue;
      }
      return resolved;
    }
    return resolved;
  }

  // $ref는 URI fragment이므로 %7B 같은 이스케이프를 먼저 풀고 JSON Pointer 규칙을 적용한다.
  private static decodeRefSegment(segment: string): string {
    let decoded = segment;
    try { decoded = decodeURIComponent(segment); } catch { /* 잘못된 %는 원문으로 찾는다. */ }
    return decoded.replace(/~1/g, '/').replace(/~0/g, '~');
  }

  private static escapeXml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  static exportCollection(collection: Collection): PostmanValue {
    return {
      info: {
        _postman_id: collection.id,
        name: collection.name,
        schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      item: collection.items.map((item) => this.exportCollectionItem(item)),
    };
  }

  static exportEnvironment(environment: Environment): PostmanValue {
    return {
      id: environment.id,
      name: environment.name,
      values: environment.variables.map((variable) => {
        const reference = variable.secretPendingRef ?? variable.secretRef;
        if (reference) {
          if (!isSecretId(variable.id) || !isSecretId(reference.id)) {
            throw new Error('Protected environment variable requires stable IDs.');
          }
          return {
            key: variable.key,
            value: '',
            enabled: variable.enabled !== false,
            type: 'secret',
            _tessraSecret: { version: 1, variableId: variable.id, referenceId: reference.id },
          };
        }
        return { key: variable.key, value: variable.value, enabled: variable.enabled !== false, type: 'text' };
      }),
      _postman_variable_scope: 'environment',
    };
  }

  private static looksLikePostmanCollection(value: object): boolean {
    const document = value as PostmanValue;
    return Array.isArray(document.item) && typeof document.info === 'object';
  }

  private static looksLikePostmanEnvironment(value: object): boolean {
    const document = value as PostmanValue;
    return Array.isArray(document.values) && typeof document.name === 'string';
  }

  private static importCollection(document: PostmanValue, warnings: PostmanImportWarning[]): Collection | null {
    const info = this.asObject(document.info);
    const items = Array.isArray(document.item) ? document.item : [];
    if (!info || typeof info.name !== 'string') { return null; }
    const context = this.enterContainer(document, info.name, { auth: { type: 'none' }, warnings });

    return {
      id: typeof info._postman_id === 'string' && info._postman_id ? info._postman_id : this.generateId(),
      name: info.name,
      items: items
        .map((item) => this.importCollectionItem(item, context))
        .filter((item): item is CollectionItem => item !== null),
    };
  }

  private static importEnvironment(document: PostmanValue): Environment | null {
    if (typeof document.name !== 'string' || !document.name.trim() || !Array.isArray(document.values)) { return null; }

    return {
      id: typeof document.id === 'string' && document.id ? document.id : this.generateId(),
      name: document.name.trim(),
      variables: document.values
        .map((value) => this.importEnvironmentKeyValue(value))
        .filter((value): value is KeyValue => value !== null),
    };
  }

  private static enterContainer(container: PostmanValue, name: string, parent: PostmanImportContext): PostmanImportContext {
    if (this.hasExecutableScripts(this.importScripts(container))) {
      // 상위 스크립트를 요청 스크립트와 합치면 실행 순서와 변수 범위가 달라지므로 적용하지 않고 알린다.
      parent.warnings.push({ kind: 'containerScripts', name });
    }
    return { ...parent, auth: this.importAuth(container.auth, name, parent) };
  }

  private static importCollectionItem(value: unknown, context: PostmanImportContext): CollectionItem | null {
    const item = this.asObject(value);
    if (!item) { return null; }

    if (Array.isArray(item.item)) {
      const folderName = typeof item.name === 'string' && item.name ? item.name : 'Imported Folder';
      const folderContext = this.enterContainer(item, folderName, context);
      return {
        id: typeof item.id === 'string' && item.id ? item.id : this.generateId(),
        type: 'folder',
        name: folderName,
        children: item.item
          .map((child) => this.importCollectionItem(child, folderContext))
          .filter((child): child is CollectionItem => child !== null),
      };
    }

    const request = this.importRequest(item, typeof item.name === 'string' ? item.name : 'Imported Request', context);
    if (!request) { return null; }

    return {
      id: typeof item.id === 'string' && item.id ? item.id : this.generateId(),
      type: 'request',
      name: request.name,
      request,
    };
  }

  private static importRequest(item: PostmanValue, fallbackName: string, context: PostmanImportContext): Request | null {
    const request = this.asObject(item.request);
    if (!request) { return null; }

    const { url, params } = this.importUrl(request.url);
    const body = this.importBody(this.asObject(request.body));
    // Postman v2의 표준 위치는 item.event다. request.event에만 있는 문서도 읽는다.
    const itemScripts = this.importScripts(item);
    const requestScripts = this.importScripts(request);
    const scripts: RequestScripts = {
      preRequest: itemScripts.preRequest || requestScripts.preRequest,
      test: itemScripts.test || requestScripts.test,
    };
    const hasScripts = this.hasExecutableScripts(scripts);

    return {
      id: this.generateId(),
      name: fallbackName,
      method: this.normalizeMethod(request.method),
      url,
      headers: Array.isArray(request.header)
        ? request.header.map((header) => this.importKeyValue(header)).filter((header): header is KeyValue => header !== null)
        : [],
      params,
      body: body.body,
      bodyType: body.bodyType,
      formData: body.formData,
      binaryFilePath: body.binaryFilePath,
      auth: this.importAuth(request.auth, fallbackName, context),
      scripts,
      disableScripts: hasScripts,
      scriptsTrusted: hasScripts ? false : true,
    };
  }

  // new URL()로 정규화하면 {{var}}가 %7B%7B…로 바뀌고 EUC-KR 쿼리 바이트가 사라지므로 원문을 문자열로 나눈다.
  private static importUrl(value: unknown): { url: string; params: KeyValue[] } {
    if (typeof value === 'string') { return this.splitImportedUrl(value, []); }

    const url = this.asObject(value);
    if (!url) { return { url: '', params: [] }; }

    const params = Array.isArray(url.query)
      ? url.query.map((query) => this.importKeyValue(query)).filter((query): query is KeyValue => query !== null)
      : [];
    if (typeof url.raw === 'string' && url.raw) { return this.splitImportedUrl(url.raw, params); }

    const protocol = typeof url.protocol === 'string' && url.protocol ? `${url.protocol}://` : '';
    const host = Array.isArray(url.host) ? url.host.join('.') : typeof url.host === 'string' ? url.host : '';
    const port = typeof url.port === 'string' && url.port ? `:${url.port}` : '';
    const path = Array.isArray(url.path) ? `/${url.path.join('/')}` : '';
    return { url: `${protocol}${host}${port}${path}`, params };
  }

  private static splitImportedUrl(raw: string, declared: KeyValue[]): { url: string; params: KeyValue[] } {
    const parts = splitUrlParts(raw);
    const enabledCount = declared.filter((param) => param.enabled !== false).length;
    let params = declared;
    if (parts.pairs.length > 0 && (declared.length === 0 || enabledCount === parts.pairs.length)) {
      // Postman의 query 값은 raw와 같은 인코딩 상태다. 이중 인코딩되지 않도록 활성 값은 raw에서 해독해 쓴다.
      const pairs = parts.pairs.map((pair): KeyValue => ({ ...pair, enabled: true }));
      params = declared.length === 0
        ? pairs
        : declared.map((param) => param.enabled === false ? param : pairs.shift() ?? param);
    }
    // Params만으로 원문을 다시 만들 수 없는 `?wsdl` 같은 쿼리는 URL에도 남겨 전송 표기를 유지한다.
    const url = serializeQuery(params) === parts.query ? parts.base + parts.fragment : raw;
    return { url, params };
  }

  private static importAuth(value: unknown, name: string, context: PostmanImportContext): AuthConfig {
    const auth = this.asObject(value);
    // auth가 없으면 상위 설정을 상속하고, noauth는 상속을 명시적으로 끊는다.
    if (!auth || typeof auth.type !== 'string') {
      return JSON.parse(JSON.stringify(context.auth)) as AuthConfig;
    }

    switch (auth.type) {
      case 'basic': {
        const basic = this.readAuthAttributes(auth.basic);
        return {
          type: 'basic',
          basic: {
            username: basic.username ?? '',
            password: basic.password ?? '',
          },
        };
      }
      case 'bearer': {
        const bearer = this.readAuthAttributes(auth.bearer);
        return {
          type: 'bearer',
          bearer: { token: bearer.token ?? '' },
        };
      }
      case 'apikey': {
        const apikey = this.readAuthAttributes(auth.apikey);
        return {
          type: 'apikey',
          apikey: {
            key: apikey.key ?? '',
            value: apikey.value ?? '',
            addTo: apikey.in === 'query' ? 'query' : 'header',
          },
        };
      }
      case 'noauth':
        return { type: 'none' };
      default:
        context.warnings.push({ kind: 'unsupportedAuth', name, detail: auth.type });
        return { type: 'none' };
    }
  }

  private static importBody(body: PostmanValue | null): {
    body: string;
    bodyType: RequestBodyType;
    formData: FormDataField[];
    binaryFilePath: string;
  } {
    if (!body || typeof body.mode !== 'string') {
      return { body: '', bodyType: 'none', formData: [], binaryFilePath: '' };
    }

    switch (body.mode) {
      case 'raw':
        return {
          body: typeof body.raw === 'string' ? body.raw : '',
          bodyType: this.inferRawBodyType(body),
          formData: [],
          binaryFilePath: '',
        };
      case 'urlencoded': {
        const parts = Array.isArray(body.urlencoded)
          ? body.urlencoded
              .map((entry) => this.importKeyValue(entry))
              .filter((entry): entry is KeyValue => entry !== null && entry.enabled !== false)
              .map((entry) => `${encodeQueryComponent(entry.key)}=${encodeQueryComponent(entry.value)}`)
          : [];
        return {
          body: parts.join('&'),
          bodyType: 'form',
          formData: [],
          binaryFilePath: '',
        };
      }
      case 'formdata':
        return {
          body: '',
          bodyType: 'formdata',
          formData: Array.isArray(body.formdata)
            ? body.formdata
                .map((entry) => this.importFormDataField(entry))
                .filter((entry): entry is FormDataField => entry !== null)
            : [],
          binaryFilePath: '',
        };
      case 'file': {
        const file = this.asObject(body.file);
        return {
          body: '',
          bodyType: 'binary',
          formData: [],
          binaryFilePath: typeof file?.src === 'string'
            ? file.src
            : Array.isArray(file?.src) && typeof file.src[0] === 'string'
              ? file.src[0]
              : '',
        };
      }
      default:
        return { body: '', bodyType: 'none', formData: [], binaryFilePath: '' };
    }
  }

  private static importScripts(request: PostmanValue): RequestScripts {
    const events = Array.isArray(request.event) ? request.event : [];
    const scripts: RequestScripts = { preRequest: '', test: '' };

    for (const event of events) {
      const postmanEvent = this.asObject(event);
      const script = this.asObject(postmanEvent?.script);
      const listen = typeof postmanEvent?.listen === 'string' ? postmanEvent.listen : '';
      const source = Array.isArray(script?.exec)
        ? script.exec.filter((line): line is string => typeof line === 'string').join('\n')
        : typeof script?.exec === 'string'
          ? script.exec
          : '';
      if (!source) { continue; }
      if (listen === 'prerequest') {
        scripts.preRequest = source;
      } else if (listen === 'test') {
        scripts.test = source;
      }
    }

    return scripts;
  }

  private static hasExecutableScripts(scripts: RequestScripts): boolean {
    return !!(scripts.preRequest.trim() || scripts.test.trim());
  }

  private static importFormDataField(value: unknown): FormDataField | null {
    const field = this.asObject(value);
    if (!field || typeof field.key !== 'string' || !field.key) { return null; }

    const src = typeof field.src === 'string'
      ? field.src
      : Array.isArray(field.src) && typeof field.src[0] === 'string'
        ? field.src[0]
        : '';

    return {
      id: this.generateId(),
      key: field.key,
      value: field.type === 'file' ? src : typeof field.value === 'string' ? field.value : '',
      enabled: field.disabled !== true,
      type: field.type === 'file' ? 'file' : 'text',
    };
  }

  private static importKeyValue(value: unknown): KeyValue | null {
    const entry = this.asObject(value);
    if (!entry || typeof entry.key !== 'string') { return null; }
    const rawValue = Object.prototype.hasOwnProperty.call(entry, 'value') ? entry.value : entry.default;
    return {
      key: entry.key,
      value: this.stringifyExampleValue(rawValue),
      enabled: entry.disabled !== true && entry.enabled !== false,
    };
  }

  private static inferRawBodyType(body: PostmanValue): RequestBodyType {
    const options = this.asObject(body.options);
    const raw = this.asObject(options?.raw);
    const language = typeof raw?.language === 'string' ? raw.language.toLowerCase() : '';

    if (language === 'json') { return 'json'; }
    if (language === 'xml') { return 'xml'; }
    if (language === 'text') { return 'raw'; }
    return 'raw';
  }

  private static exportCollectionItem(item: CollectionItem): PostmanValue {
    if (item.type === 'folder') {
      return {
        id: item.id,
        name: item.name,
        item: (item.children ?? []).map((child) => this.exportCollectionItem(child)),
      };
    }

    const request = item.request!;
    const body = this.exportBody(request);
    const event = this.exportScripts(request.scripts ?? { preRequest: '', test: '' });

    return {
      id: item.id,
      name: item.name,
      request: {
        method: request.method,
        header: request.headers.map((header) => ({
          key: header.key,
          value: header.value,
          disabled: header.enabled === false,
        })),
        url: {
          raw: this.exportRawUrl(request.url, request.params),
          query: request.params.map((param) => ({
            key: param.key,
            value: param.value,
            disabled: param.enabled === false,
          })),
        },
        auth: this.exportAuth(request.auth),
        body,
        event,
      },
      event,
    };
  }

  private static exportBody(request: Request): PostmanValue | undefined {
    switch (request.bodyType) {
      case 'json':
      case 'xml':
      case 'raw':
        return {
          mode: 'raw',
          raw: request.body,
          options: {
            raw: {
              language: request.bodyType === 'json' ? 'json' : request.bodyType === 'xml' ? 'xml' : 'text',
            },
          },
        };
      case 'form':
        return {
          mode: 'urlencoded',
          urlencoded: this.parseUrlEncodedBody(request.body).map((entry) => ({
            key: entry.key,
            value: entry.value,
            disabled: entry.enabled === false,
          })),
        };
      case 'formdata':
        return {
          mode: 'formdata',
          formdata: (request.formData ?? []).map((field) => ({
            key: field.key,
            value: field.type === 'text' ? field.value : undefined,
            src: field.type === 'file' ? field.value : undefined,
            type: field.type,
            disabled: field.enabled === false,
          })),
        };
      case 'binary':
        return {
          mode: 'file',
          file: {
            src: request.binaryFilePath,
          },
        };
      default:
        return undefined;
    }
  }

  private static exportAuth(auth: AuthConfig): PostmanValue | undefined {
    switch (auth.type) {
      case 'basic':
        return {
          type: 'basic',
          basic: [
            { key: 'username', value: auth.basic?.username ?? '' },
            { key: 'password', value: auth.basic?.password ?? '' },
          ],
        };
      case 'bearer':
        return {
          type: 'bearer',
          bearer: [
            { key: 'token', value: auth.bearer?.token ?? '' },
          ],
        };
      case 'apikey':
        return {
          type: 'apikey',
          apikey: [
            { key: 'key', value: auth.apikey?.key ?? '' },
            { key: 'value', value: auth.apikey?.value ?? '' },
            { key: 'in', value: auth.apikey?.addTo === 'query' ? 'query' : 'header' },
          ],
        };
      default:
        return undefined;
    }
  }

  private static exportScripts(scripts: RequestScripts): PostmanValue[] {
    const events: PostmanValue[] = [];
    if (scripts.preRequest?.trim()) {
      events.push({
        listen: 'prerequest',
        script: {
          type: 'text/javascript',
          exec: scripts.preRequest.split(/\r?\n/),
        },
      });
    }
    if (scripts.test?.trim()) {
      events.push({
        listen: 'test',
        script: {
          type: 'text/javascript',
          exec: scripts.test.split(/\r?\n/),
        },
      });
    }
    return events;
  }

  private static exportRawUrl(baseUrl: string, params: KeyValue[]): string {
    return buildUrl(baseUrl, coalesceQueryParams(baseUrl, params));
  }

  private static parseUrlEncodedBody(body: string): KeyValue[] {
    if (!body) { return []; }
    return body.split('&').filter((entry) => entry.length > 0).map((entry) => {
      const separator = entry.indexOf('=');
      const rawKey = separator >= 0 ? entry.slice(0, separator) : entry;
      const rawValue = separator >= 0 ? entry.slice(separator + 1) : '';
      return {
        key: decodeURIComponent(rawKey.replace(/\+/g, ' ')),
        value: decodeURIComponent(rawValue.replace(/\+/g, ' ')),
        enabled: true,
      };
    });
  }

  private static importEnvironmentKeyValue(value: unknown): KeyValue | null {
    const entry = this.asObject(value);
    if (!entry || !Object.prototype.hasOwnProperty.call(entry, '_tessraSecret')) { return this.importKeyValue(value); }
    const marker = this.asObject(entry._tessraSecret);
    if (!marker || marker.version !== 1 || !isSecretId(marker.variableId) || !isSecretId(marker.referenceId)
      || typeof entry.key !== 'string') {
      throw new Error('Invalid Tessra protected variable reference.');
    }
    // 외부 Postman type=secret은 기존 평문 가져오기 계약을 유지한다.
    // 명시적 Tessra marker만 새 참조로 가져오고 값은 사용자가 다시 입력한다.
    return importSecretVariables([{ id: marker.variableId, key: entry.key, value: '',
      enabled: entry.disabled !== true && entry.enabled !== false, secretRef: { id: marker.referenceId } }])[0];
  }

  private static readAuthAttributes(value: unknown): Record<string, string> {
    const result: Record<string, string> = {};
    // v2.1은 key/value 배열, v2.0은 객체로 저장한다.
    const entries: Array<[unknown, unknown]> = Array.isArray(value)
      ? value.map((entry) => { const attribute = this.asObject(entry); return [attribute?.key, attribute?.value]; })
      : Object.entries(this.asObject(value) ?? {});
    for (const [key, attribute] of entries) {
      if (typeof key === 'string' && typeof attribute === 'string') {
        result[key] = attribute;
      }
    }

    return result;
  }

  private static normalizeMethod(value: unknown): HttpMethod {
    const method = typeof value === 'string' ? value.toUpperCase() : 'GET';
    const methods: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
    return methods.includes(method as HttpMethod) ? method as HttpMethod : 'GET';
  }

  private static asObject(value: unknown): PostmanValue | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as PostmanValue : null;
  }

  private static generateId(): string {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }
}
