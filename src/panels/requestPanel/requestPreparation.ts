import {
  AuthConfig,
  FormDataField,
  HttpMethod,
  KeyValue,
  PathVariableOverride,
  Request,
  RequestBodyType,
} from '../../models/types';
import { AuthService } from '../../services/AuthService';
import { LocalizationService } from '../../services/LocalizationService';
import { PathVariableService } from '../../services/PathVariableService';
import { PreparedRequestBody, RequestBodyService } from '../../services/RequestBodyService';
import { ScriptableRequest } from '../../services/ScriptRunner';
import { SecretRedactor } from '../../services/secretVariables';
import { VariableService } from '../../services/VariableService';
import {
  buildUrl,
  coalesceQueryParams,
  createHistoryRequestSnapshot,
  createScriptableRequest,
  createUnresolvedVariableError,
  findPayloadUnresolvedVariables,
  findUnresolvedVariables,
  getActiveBodyInputs,
  normalizeBodyType,
  normalizeMethod,
  ResolvedRequestSettings,
} from './requestUtils';
import { createSecretHistorySnapshot } from './secretExecution';

export interface PrepareExecutableRequestInput {
  requestState: ScriptableRequest;
  initialMethod: HttpMethod;
  pathVariableOverrides?: PathVariableOverride[];
  sourceDefaults: KeyValue[];
  vars: KeyValue[];
  settings: ResolvedRequestSettings;
  redactor: SecretRedactor;
  rejectWebSocketUrl?: boolean;
  signal?: AbortSignal;
  onBeforePrepareBody?: (info: { method: HttpMethod; url: string }) => void;
}

export type PrepareExecutableRequestResult =
  | {
      ok: true;
      method: HttpMethod;
      bodyType: RequestBodyType;
      resolvedUrl: string;
      resolvedHeaders: KeyValue[];
      url: string;
      preparedBody: PreparedRequestBody;
      credentialHeaderNames: string[];
      executedRequest: ScriptableRequest;
      historySnapshot: Request;
    }
  | {
      ok: false;
      errorMessage: string;
    };

// 기본 헤더와 요청 헤더를 대소문자 구분 없이 병합한다(활성 요청 헤더 우선).
export function mergeDefaultAndRequestHeaders(
  defaultHeaders: KeyValue[],
  resolvedHeaders: KeyValue[]
): KeyValue[] {
  const requestKeySet = new Set(
    resolvedHeaders
      .filter((header) => header.enabled && header.key)
      .map((header) => header.key.toLowerCase())
  );
  const mergedDefaults = defaultHeaders.filter(
    (header) => header.enabled && header.key && !requestKeySet.has(header.key.toLowerCase())
  );
  return [...mergedDefaults, ...resolvedHeaders];
}

/**
 * 단일 요청 실행(RequestExecutor)과 컬렉션 러너(CollectionRunner)가 공통으로 사용하는
 * HTTP 요청 준비 파이프라인. 실행 세대, 재시도, SSE, 취소 정책은 각 실행기에 남긴다.
 */
export async function prepareExecutableRequest(
  input: PrepareExecutableRequestInput
): Promise<PrepareExecutableRequestResult> {
  const { requestState, sourceDefaults, vars, settings, redactor } = input;
  const method = normalizeMethod(requestState.method, input.initialMethod);
  const bodyType = normalizeBodyType(requestState.bodyType);
  requestState.method = method;
  requestState.bodyType = bodyType;

  const pathVariableOverrides = PathVariableService.pruneOverrides(
    requestState.url,
    input.pathVariableOverrides
  );
  const resolvedUrl = PathVariableService.resolveUrl(requestState.url, pathVariableOverrides, vars);

  if (input.rejectWebSocketUrl && /^wss?:\/\//i.test(resolvedUrl)) {
    return {
      ok: false,
      errorMessage: LocalizationService.t('panel.runnerWebSocketUnsupported'),
    };
  }

  const resolvedHeaders = VariableService.resolveKeyValues(requestState.headers, vars);
  const resolvedParams = VariableService.resolveKeyValues(requestState.params, vars);
  const resolvedBody = VariableService.resolve(requestState.body ?? '', vars);
  const resolvedFormData = (requestState.formData ?? []).map((field: FormDataField) => ({
    ...field,
    key: VariableService.resolve(field.key, vars),
    value: VariableService.resolve(field.value, vars),
  }));
  const resolvedBinaryFilePath = VariableService.resolve(requestState.binaryFilePath ?? '', vars);
  const defaultHeaders = VariableService.resolveKeyValues(sourceDefaults, vars);

  const finalHeaders = mergeDefaultAndRequestHeaders(defaultHeaders, resolvedHeaders);
  const finalParams = coalesceQueryParams(resolvedUrl, resolvedParams);
  const activeBody = getActiveBodyInputs(bodyType, {
    body: resolvedBody, formData: resolvedFormData, binaryFilePath: resolvedBinaryFilePath,
  });
  const unresolvedVariables = findUnresolvedVariables(
    resolvedUrl,
    finalHeaders,
    finalParams,
    activeBody.body,
    requestState.auth,
    vars
  );
  unresolvedVariables.push(...findPayloadUnresolvedVariables(activeBody.formData, activeBody.binaryFilePath, vars));
  if (unresolvedVariables.length > 0) {
    return {
      ok: false,
      errorMessage: createUnresolvedVariableError(unresolvedVariables),
    };
  }

  const credentialHeaderNames = AuthService.applyAuth(requestState.auth, finalHeaders, finalParams, vars);

  let url: string;
  try {
    url = buildUrl(resolvedUrl, finalParams);
  } catch {
    return {
      ok: false,
      errorMessage: redactor.mask(`Invalid URL: ${resolvedUrl}`),
    };
  }

  input.onBeforePrepareBody?.({ method, url });

  const preparedBody = await RequestBodyService.prepare({
    bodyType,
    body: requestState.body ?? '',
    formData: requestState.formData ?? [],
    binaryFilePath: requestState.binaryFilePath ?? '',
    headers: finalHeaders,
    vars,
    signal: input.signal,
  });

  const executedRequest = createScriptableRequest({
    method,
    url,
    headers: preparedBody.headers,
    params: finalParams,
    body: preparedBody.resolvedBody,
    bodyType,
    formData: preparedBody.resolvedFormData,
    binaryFilePath: preparedBody.resolvedBinaryFilePath,
    auth: { type: 'none' },
  });

  const historySnapshot = redactor.hasSecrets
    ? createSecretHistorySnapshot(
        { ...requestState, method, bodyType, pathVariableOverrides } as {
          method: HttpMethod;
          url: string;
          headers: KeyValue[];
          params: KeyValue[];
          pathVariableOverrides?: PathVariableOverride[];
          body: string;
          bodyType: RequestBodyType;
          formData?: Request['formData'];
          binaryFilePath?: string;
          auth: AuthConfig;
        },
        sourceDefaults,
        settings,
        redactor
      )
    : createHistoryRequestSnapshot(
        method,
        url,
        preparedBody.headers,
        preparedBody.resolvedBody,
        bodyType,
        preparedBody.resolvedFormData,
        preparedBody.resolvedBinaryFilePath,
        settings
      );

  return {
    ok: true,
    method,
    bodyType,
    resolvedUrl,
    resolvedHeaders,
    url,
    preparedBody,
    credentialHeaderNames,
    executedRequest,
    historySnapshot,
  };
}
