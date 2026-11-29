export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
export type RequestBodyType = 'none' | 'json' | 'xml' | 'form' | 'formdata' | 'binary' | 'raw';
export type RequestEditorTab = 'params' | 'headers' | 'body' | 'auth' | 'scripts' | 'settings';
export type ResponseEditorTab = 'resBody' | 'resCookies' | 'resHeaders' | 'resTests' | 'resPreview';
export type TlsValidationMode = 'default' | 'strict' | 'insecure';

export interface KeyValueEntry {
  key: string;
  value: string;
  enabled: boolean;
}

export interface FormDataEntry {
  id: string;
  key: string;
  value: string;
  enabled: boolean;
  type: 'text' | 'file';
}

export interface AuthConfigEntry {
  type: 'none' | 'basic' | 'bearer' | 'apikey';
  basic?: { username: string; password: string };
  bearer?: { token: string };
  apikey?: { key: string; value: string; addTo: 'header' | 'query' };
}

export interface ScriptsConfigEntry {
  preRequest: string;
  test: string;
}

export interface RequestSettingsFields {
  timeout: number;
  followRedirects: boolean;
  saveToHistory: boolean;
  tlsValidation: TlsValidationMode;
  maxResponseSizeKb: number;
  retryCount: number;
  retryDelayMs: number;
  stopAfterHeaders: boolean;
  skipDefaultHeaders: boolean;
  disableScripts: boolean;
  scriptsTrusted: boolean;
  webSocketKeepAliveEnabled: boolean;
  webSocketKeepAliveIntervalSeconds: number;
  webSocketKeepAliveMessage: string;
}

export interface BodyUndoSnapshot {
  value: string;
  selectionStart: number;
  selectionEnd: number;
  conversion?: boolean;
  bodyType?: RequestBodyType;
  formData?: FormDataEntry[];
  binaryFilePath?: string;
}

export interface BodyUndoState {
  undo: BodyUndoSnapshot[];
  redo: BodyUndoSnapshot[];
  lastValue: string;
  lastSelectionStart: number;
  lastSelectionEnd: number;
  lastRecordedAt: number;
  lastInputType: string;
  lastBodyType: RequestBodyType;
}

export interface CompareSettingsState {
  mode: 'raw' | 'pretty' | 'normalized';
  includeMetadataSummary: boolean;
  foldUnchangedSections: boolean;
  ignoreHeaders: string[];
  ignoreJsonPaths: string[];
}

export interface ResponsePayload {
  status: number;
  statusText: string;
  headers: Record<string, string | string[]>;
  rawSetCookies?: string[];
  body: string;
  bodyBase64?: string;
  decodingWarning?: string | null;
  truncated?: boolean;
  size: number;
  time: number;
  sse?: unknown;
}

export interface ResponseSnapshotState {
  label: string;
  body: string;
  bodyBase64: string;
  decodingWarning?: string | null;
  contentType: string;
  status: number;
  statusText: string;
  size: number;
  time: number;
  resolvedUrl: string;
  headers: Record<string, string | string[]>;
  timestamp: number;
  jsonFormatStyle: string;
  xmlFormatStyle: string;
  formatIndent: string;
  signature?: string;
}

export interface TabData extends RequestSettingsFields {
  id: string;
  name: string;
  autoName: boolean;
  requestType: 'http' | 'websocket';
  requestEditorTab: RequestEditorTab;
  requestEditorExpanded?: boolean;
  requestSplitHeightPx?: number;
  requestId: string | null;
  method: string;
  url: string;
  headers: KeyValueEntry[];
  params: KeyValueEntry[];
  pathVariableOverrides: KeyValueEntry[];
  body: string;
  bodyType: RequestBodyType;
  formData: FormDataEntry[];
  binaryFilePath: string;
  auth: AuthConfigEntry;
  scripts: ScriptsConfigEntry;
  jsonFormatStyle: 'pretty' | 'compact';
  xmlFormatStyle: 'pretty' | 'compact' | 'inline';
  formatIndent: '2' | '4' | 'tab';
  responseSearchQuery: string;
  responseSearchIndex: number;
  responseSearchCaseSensitive: boolean;
  responseSearchRegex: boolean;
  scriptHelpCollapsed: boolean;
  pinned: boolean;
  dirty?: boolean;
  _snapshot?: string | null;
  _bodyUndoState?: BodyUndoState;
  _progressTimer?: ReturnType<typeof setTimeout> | null;
  _elapsedTimer?: ReturnType<typeof setInterval> | null;
  _requestToken?: string | null;
  response?: ResponsePayload | null;
  sseView?: unknown;
  websocketStatus?: string;
  websocketMessages?: unknown[];
  resolvedUrl?: string;
  resolvedHeaders?: KeyValueEntry[];
  scriptResults?: unknown;
  error?: string | null;
  loading?: boolean;
  progressVisible?: boolean;
  slideIn?: boolean;
  lastEvent?: string;
  responseTab?: ResponseEditorTab | string;
  sendTime?: number;
  requestStartedAt?: number | null;
  requestEndedAt?: number | null;
  durationMs?: number | null;
}

export interface SerializedTabDraft extends RequestSettingsFields {
  name: string;
  autoName: boolean;
  requestType: 'http' | 'websocket';
  requestEditorTab: RequestEditorTab;
  requestEditorExpanded: boolean;
  requestSplitHeightPx?: number;
  method: string;
  url: string;
  headers: KeyValueEntry[];
  params: KeyValueEntry[];
  pathVariableOverrides: KeyValueEntry[];
  body: string;
  bodyType: RequestBodyType;
  formData: FormDataEntry[];
  binaryFilePath: string;
  auth: AuthConfigEntry;
  scripts: ScriptsConfigEntry;
  jsonFormatStyle: string;
  xmlFormatStyle: string;
  formatIndent: string;
  responseSearchQuery: string;
  responseSearchIndex: number;
  responseSearchCaseSensitive: boolean;
  responseSearchRegex: boolean;
  scriptHelpCollapsed: boolean;
  pinned: boolean;
  requestId?: string;
}

export interface WebviewDraftState {
  profileName: string;
  tabs: SerializedTabDraft[];
  activeIndex: number;
  compareSettings: CompareSettingsState;
}

export interface IncomingWebviewMessage {
  type: string;
  [key: string]: unknown;
}

export interface OutgoingWebviewMessage {
  type: string;
  sessionId?: string;
  [key: string]: unknown;
}

export interface VsCodeWebviewApi {
  getState(): unknown;
  setState(state: unknown): void;
  postMessage(message: OutgoingWebviewMessage): void;
}
