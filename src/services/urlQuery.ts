// URL 쿼리 분해·조립 규칙. 확장 호스트의 실제 전송과 Webview의 URL↔Params 미러가 같은 구현을 쓴다.

export interface QueryPair {
  key: string;
  value: string;
}

export interface QueryParam extends QueryPair {
  enabled?: boolean;
}

export interface UrlQueryParts {
  base: string;
  query: string;
  fragment: string;
  pairs: QueryPair[];
}

const TEMPLATE_PATTERN = /(\{\{[^{}]+\}\})/;
const PERCENT_BYTE_PATTERN = /(%[0-9A-Fa-f]{2})/;
const PERCENT_RUN_PATTERN = /(?:%[0-9A-Fa-f]{2})+/g;
// new URL()이 쿼리에서 그대로 두는 문자와 올바른 %XX만으로 된 조각은 다시 인코딩하지 않는다.
const REUSABLE_SEGMENT_PATTERN = /^(?:[A-Za-z0-9\-._~!$'()*+,;:@/?=[\]{}|^]|%[0-9A-Fa-f]{2})*$/;

/** URL을 base / query / fragment로 분리한다. `{{var}}`가 포함된 URL도 허용한다. */
export function splitUrlParts(rawUrl: unknown): UrlQueryParts {
  let working = String(rawUrl ?? '');
  let fragment = '';
  const hashIndex = working.indexOf('#');
  if (hashIndex >= 0) {
    fragment = working.slice(hashIndex);
    working = working.slice(0, hashIndex);
  }

  const questionIndex = working.indexOf('?');
  const base = questionIndex >= 0 ? working.slice(0, questionIndex) : working;
  const query = questionIndex >= 0 ? working.slice(questionIndex + 1) : '';
  return { base, query, fragment, pairs: parseQueryString(query) };
}

/** application/x-www-form-urlencoded 스타일 쿼리 문자열을 순서 보존으로 파싱한다. */
export function parseQueryString(query: string): QueryPair[] {
  return parseSegments(query).map(({ key, value }) => ({ key, value }));
}

/**
 * Params를 쿼리 문자열로 직렬화한다. 현재 URL에 같은 key/value 조각이 있으면 원문을 그대로 쓴다.
 * `?wsdl`에 `=`가 붙거나 EUC-KR `%B0%A1`이 `%25B0%25A1`로 바뀌면 서버가 다른 요청으로 받기 때문이다.
 */
export function serializeQuery(params: readonly QueryParam[], currentQuery = ''): string {
  const available = parseSegments(currentQuery).filter((segment) => REUSABLE_SEGMENT_PATTERN.test(segment.raw));
  return params
    .filter((param) => !!param && param.enabled !== false && !!param.key)
    .map((param) => {
      const value = param.value ?? '';
      const index = available.findIndex((segment) => segment.key === param.key && segment.value === value);
      if (index >= 0) { return available.splice(index, 1)[0].raw; }
      return `${encodeQueryComponent(param.key)}=${encodeQueryComponent(value)}`;
    })
    .join('&');
}

/** 쿼리를 params로 교체한 URL을 만든다. base와 fragment는 유지한다. */
export function replaceUrlQuery(rawUrl: unknown, params: readonly QueryParam[]): string {
  const parts = splitUrlParts(rawUrl);
  const query = serializeQuery(params, parts.query);
  return parts.base + (query ? `?${query}` : '') + parts.fragment;
}

/**
 * URL 입력 변경을 Params 행에 반영한다. 직전 URL에 있던 행만 새 쿼리로 교체하고,
 * 비활성 행과 URL에 없던 행(OpenAPI import 등)은 그대로 둔다.
 */
export function mergeParamsFromUrl(
  previousUrl: unknown,
  nextUrl: unknown,
  rows: readonly QueryParam[]
): QueryParam[] {
  const previousPairs = splitUrlParts(previousUrl).pairs;
  const nextPairs = splitUrlParts(nextUrl).pairs;
  const result: QueryParam[] = [];
  let insertAt = 0;

  for (const row of rows) {
    const index = row.enabled === false
      ? -1
      : previousPairs.findIndex((pair) => pair.key === row.key && pair.value === (row.value ?? ''));
    if (index < 0) {
      result.push(row);
      continue;
    }
    previousPairs.splice(index, 1);
    const replacement = nextPairs.shift();
    if (replacement) { result.push({ ...replacement, enabled: true }); }
    insertAt = result.length;
  }

  result.splice(insertAt, 0, ...nextPairs.map((pair) => ({ ...pair, enabled: true })));
  return result;
}

export function encodeQueryComponent(value: unknown): string {
  return String(value ?? '')
    .split(TEMPLATE_PATTERN)
    .map((part, index) => index % 2 === 1 ? part : encodeLiteral(part))
    .join('');
}

function encodeLiteral(value: string): string {
  // UTF-8이 아닌 %XX는 decodeQueryComponent가 원문으로 남긴 바이트다. %를 다시 인코딩하지 않는다.
  // 같은 값에 섞인 단독 %만 %25로 바꾼다.
  if (hasNonUtf8Bytes(value)) {
    return value
      .split(PERCENT_BYTE_PATTERN)
      .map((part, index) => index % 2 === 1 ? part : encodeURIComponent(part))
      .join('');
  }
  return encodeURIComponent(value);
}

function parseSegments(query: string): Array<QueryPair & { raw: string }> {
  return String(query ?? '')
    .split('&')
    .filter((raw) => raw.length > 0)
    .map((raw) => {
      const eqIndex = raw.indexOf('=');
      return {
        raw,
        key: decodeQueryComponent(eqIndex < 0 ? raw : raw.slice(0, eqIndex)),
        value: eqIndex < 0 ? '' : decodeQueryComponent(raw.slice(eqIndex + 1)),
      };
    })
    .filter((segment) => segment.key.length > 0);
}

function decodeQueryComponent(value: string): string {
  const spaced = value.replace(/\+/g, ' ');
  const decoded = tryDecode(spaced);
  if (decoded !== undefined) { return decoded; }
  // 단독 % 때문에 실패했으면 올바른 %XX만 디코딩한다. UTF-8이 아닌 바이트가 있으면 모든 %XX를 원문으로 둔다.
  return hasNonUtf8Bytes(spaced) ? spaced : spaced.replace(PERCENT_RUN_PATTERN, (run) => decodeURIComponent(run));
}

function hasNonUtf8Bytes(value: string): boolean {
  return (value.match(PERCENT_RUN_PATTERN) ?? []).some((run) => tryDecode(run) === undefined);
}

function tryDecode(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}
