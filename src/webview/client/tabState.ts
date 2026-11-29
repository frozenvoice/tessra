import { cloneAuthConfig, cloneFormDataList, cloneKvList, cloneScriptsConfig } from './serialization';
import type {
  CompareSettingsState,
  KeyValueEntry,
  RequestEditorTab,
  RequestSettingsFields,
  SerializedTabDraft,
  TabData,
  TlsValidationMode,
  WebviewDraftState,
} from './types';

export const DEFAULT_WS_KEEPALIVE_INTERVAL_SECONDS = 30;
export const MIN_WS_KEEPALIVE_INTERVAL_SECONDS = 5;
export const MAX_WS_KEEPALIVE_INTERVAL_SECONDS = 300;
export const DEFAULT_WS_KEEPALIVE_MESSAGE = 'ping';
export const DEFAULT_MAX_RESPONSE_SIZE_KB = 10240;
export const REQUEST_EDITOR_TABS: readonly RequestEditorTab[] = ['params', 'headers', 'body', 'auth', 'scripts', 'settings'];

export function normalizeNumberSetting(value: unknown): number {
  const num = parseInt(String(value ?? ''), 10);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

export function normalizeMaxResponseSizeSetting(value: unknown): number {
  const num = normalizeNumberSetting(value);
  return num > 0 ? num : DEFAULT_MAX_RESPONSE_SIZE_KB;
}

export function normalizeWebSocketKeepAliveInterval(value: unknown): number {
  const num = normalizeNumberSetting(value);
  if (num <= 0) return DEFAULT_WS_KEEPALIVE_INTERVAL_SECONDS;
  return Math.min(MAX_WS_KEEPALIVE_INTERVAL_SECONDS, Math.max(MIN_WS_KEEPALIVE_INTERVAL_SECONDS, num));
}

export function normalizeWebSocketKeepAliveMessage(value: unknown): string {
  const text = String(value ?? '').trim();
  return text || DEFAULT_WS_KEEPALIVE_MESSAGE;
}

export function normalizeTlsValidation(value: unknown): TlsValidationMode {
  return value === 'strict' || value === 'insecure' ? value : 'default';
}

export function normalizeRequestEditorTab(value: unknown): RequestEditorTab {
  return REQUEST_EDITOR_TABS.includes(value as RequestEditorTab) ? (value as RequestEditorTab) : 'params';
}

export function normalizeRequestSplitHeight(value: unknown): number | undefined {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return Math.round(num);
}

export function getRequestSettings(data: Partial<RequestSettingsFields> | null | undefined): RequestSettingsFields {
  return {
    timeout: normalizeNumberSetting(data?.timeout),
    followRedirects: data?.followRedirects === true,
    saveToHistory: data?.saveToHistory !== false,
    tlsValidation: normalizeTlsValidation(data?.tlsValidation),
    maxResponseSizeKb: normalizeMaxResponseSizeSetting(data?.maxResponseSizeKb),
    retryCount: normalizeNumberSetting(data?.retryCount),
    retryDelayMs: normalizeNumberSetting(data?.retryDelayMs),
    stopAfterHeaders: data?.stopAfterHeaders === true,
    skipDefaultHeaders: data?.skipDefaultHeaders === true,
    disableScripts: data?.disableScripts === true,
    scriptsTrusted: data?.scriptsTrusted !== false,
    webSocketKeepAliveEnabled: data?.webSocketKeepAliveEnabled === true,
    webSocketKeepAliveIntervalSeconds: normalizeWebSocketKeepAliveInterval(data?.webSocketKeepAliveIntervalSeconds),
    webSocketKeepAliveMessage: normalizeWebSocketKeepAliveMessage(data?.webSocketKeepAliveMessage),
  };
}

export function applyRequestSettings<T extends Record<string, unknown>>(
  target: T,
  data: Partial<RequestSettingsFields> | null | undefined
): T & RequestSettingsFields {
  return Object.assign(target, getRequestSettings(data));
}

export function requestSettingsSnapshot(tab: Partial<RequestSettingsFields>): RequestSettingsFields {
  return {
    timeout: normalizeNumberSetting(tab.timeout),
    followRedirects: !!tab.followRedirects,
    saveToHistory: tab.saveToHistory !== false,
    tlsValidation: normalizeTlsValidation(tab.tlsValidation),
    maxResponseSizeKb: normalizeMaxResponseSizeSetting(tab.maxResponseSizeKb),
    retryCount: normalizeNumberSetting(tab.retryCount),
    retryDelayMs: normalizeNumberSetting(tab.retryDelayMs),
    stopAfterHeaders: !!tab.stopAfterHeaders,
    skipDefaultHeaders: !!tab.skipDefaultHeaders,
    disableScripts: !!tab.disableScripts,
    scriptsTrusted: tab.scriptsTrusted !== false,
    webSocketKeepAliveEnabled: tab.webSocketKeepAliveEnabled === true,
    webSocketKeepAliveIntervalSeconds: normalizeWebSocketKeepAliveInterval(tab.webSocketKeepAliveIntervalSeconds),
    webSocketKeepAliveMessage: normalizeWebSocketKeepAliveMessage(tab.webSocketKeepAliveMessage),
  };
}

export function createDuplicateTabPayload(
  tab: TabData,
  prunedOverrides: KeyValueEntry[]
): Record<string, unknown> {
  return {
    name: tab.name,
    autoName: !!(tab.autoName && !tab.requestId),
    requestType: tab.requestType,
    requestEditorTab: tab.requestEditorTab,
    requestEditorExpanded: tab.requestEditorExpanded !== false,
    requestSplitHeightPx: normalizeRequestSplitHeight(tab.requestSplitHeightPx),
    method: tab.method,
    url: tab.url,
    headers: cloneKvList(tab.headers),
    params: cloneKvList(tab.params),
    pathVariableOverrides: cloneKvList(prunedOverrides),
    body: tab.body,
    bodyType: tab.bodyType,
    formData: cloneFormDataList(tab.formData, true),
    binaryFilePath: tab.binaryFilePath || '',
    auth: cloneAuthConfig(tab.auth),
    scripts: cloneScriptsConfig(tab.scripts),
    ...requestSettingsSnapshot(tab),
    jsonFormatStyle: tab.jsonFormatStyle,
    xmlFormatStyle: tab.xmlFormatStyle,
    formatIndent: tab.formatIndent,
    responseSearchQuery: '',
    responseSearchIndex: 0,
    responseSearchCaseSensitive: tab.responseSearchCaseSensitive === true,
    responseSearchRegex: tab.responseSearchRegex === true,
    scriptHelpCollapsed: tab.scriptHelpCollapsed === true,
    pinned: false,
  };
}

export function buildWebviewDraftStatePayload(
  tabs: TabData[],
  activeTabId: string | null,
  currentWorkspaceProfile: string,
  compareSettings: CompareSettingsState,
  helpers: {
    normalizeRequestType: (type: string | undefined, url: string | undefined) => 'http' | 'websocket';
    prunePathVariableOverrides: (url: string, overrides: KeyValueEntry[]) => KeyValueEntry[];
    cloneCompareSettings: (settings: CompareSettingsState) => CompareSettingsState;
  }
): WebviewDraftState {
  const tabData: SerializedTabDraft[] = tabs.map((t) =>
    Object.assign(
      {
        name: t.name,
        autoName: !!t.autoName,
        requestType: helpers.normalizeRequestType(t.requestType, t.url),
        requestEditorTab: normalizeRequestEditorTab(t.requestEditorTab),
        requestEditorExpanded: t.requestEditorExpanded !== false,
        requestSplitHeightPx: normalizeRequestSplitHeight(t.requestSplitHeightPx) || undefined,
        method: t.method,
        url: t.url,
        headers: t.headers,
        params: t.params,
        pathVariableOverrides: helpers.prunePathVariableOverrides(t.url || '', t.pathVariableOverrides),
        body: t.body,
        bodyType: t.bodyType,
        formData: t.formData || [],
        binaryFilePath: t.binaryFilePath || '',
        auth: t.auth,
        scripts: t.scripts || { preRequest: '', test: '' },
        jsonFormatStyle: t.jsonFormatStyle,
        xmlFormatStyle: t.xmlFormatStyle,
        formatIndent: t.formatIndent,
        responseSearchQuery: t.responseSearchQuery || '',
        responseSearchIndex: typeof t.responseSearchIndex === 'number' ? t.responseSearchIndex : 0,
        responseSearchCaseSensitive: t.responseSearchCaseSensitive === true,
        responseSearchRegex: t.responseSearchRegex === true,
        scriptHelpCollapsed: t.scriptHelpCollapsed === true,
        pinned: t.pinned || false,
        requestId: t.requestId || undefined,
      },
      requestSettingsSnapshot(t)
    )
  );
  const activeIdx = tabs.findIndex((t) => t.id === activeTabId);
  return {
    profileName: currentWorkspaceProfile || 'default',
    tabs: tabData,
    activeIndex: Math.max(0, activeIdx),
    compareSettings: helpers.cloneCompareSettings(compareSettings),
  };
}

export function readInitialWebviewDraft(
  state: unknown,
  currentWorkspaceProfile: string
): { profileName: string; tabs: unknown[]; activeIndex: number; compareSettings: unknown } | null {
  if (!state || typeof state !== 'object') return null;
  const draft = state as { profileName?: unknown; tabs?: unknown; activeIndex?: unknown; compareSettings?: unknown };
  if (!Array.isArray(draft.tabs) || draft.tabs.length === 0) {
    return null;
  }
  const normalizedProfile =
    typeof draft.profileName === 'string' && draft.profileName.trim() ? draft.profileName : 'default';
  if (normalizedProfile !== (currentWorkspaceProfile || 'default')) {
    return null;
  }
  const activeIndex = Number.isInteger(draft.activeIndex) ? (draft.activeIndex as number) : 0;
  return {
    profileName: normalizedProfile,
    tabs: draft.tabs,
    activeIndex: Math.max(0, activeIndex),
    compareSettings: draft.compareSettings,
  };
}
