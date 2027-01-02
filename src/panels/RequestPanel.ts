import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { HttpService } from '../services/HttpService';
import { WebSocketService } from '../services/WebSocketService';
import { StorageService } from '../services/StorageService';
import { CollectionTreeProvider } from '../providers/CollectionTreeProvider';
import { HistoryTreeProvider } from '../providers/HistoryTreeProvider';
import { EnvironmentTreeProvider } from '../providers/EnvironmentTreeProvider';
import {
  MessageType,
  Request,
  AuthConfig,
  KeyValue,
  Environment,
  CollectionItem,
  RequestBodyType,
  CompareResponsesMessage,
  FormDataField,
  StoredTabState,
} from '../models/types';
import { CurlService } from '../services/CurlService';
import { CodegenService } from '../services/CodegenService';
import { ResponseCompareService } from '../services/ResponseCompareService';
import { LocalizationService } from '../services/LocalizationService';
import { RequestExportService } from '../services/RequestExportService';
import { ScriptRunner } from '../services/ScriptRunner';
import { RequestExecutor } from './requestPanel/RequestExecutor';
import {
  CollectionRunner,
  DEFAULT_COLLECTION_RUNNER_OPTIONS,
  flattenCollectionRunEntries,
  NormalizedCollectionRunnerOptions,
  normalizeCollectionRunnerOptions,
} from './requestPanel/CollectionRunner';
import { WebSocketManager } from './requestPanel/WebSocketManager';
import {
  createEmptyScripts,
  DEFAULT_MAX_RESPONSE_SIZE_KB,
  normalizeBodyType,
  RequestTiming,
} from './requestPanel/requestUtils';
import {
  isIncomingWebviewMessage,
  shouldQueueWebviewMessage,
} from './requestPanel/messages';
import { getRequestPanelHtml } from './requestPanel/requestPanelHtml';
import { getConfiguredRequestTabLayout, saveRequestTabLayout } from './requestPanel/requestTabLayoutSetting';
import { ExecutionContext } from './requestPanel/executionContext';
import { SecretVariableService, SecretVariableView } from '../services/SecretVariableService';
import { SecretRedactor } from '../services/secretVariables';
import { SecretVariableEditor } from './requestPanel/SecretVariableEditor';
import { previewVariables, secretDiagnostic } from './requestPanel/secretExecution';

// Request webview panel manager with multi-tab support.
export class RequestPanel {
  public static currentPanel: RequestPanel | undefined;
  public static storage: StorageService;
  public static historyProvider: HistoryTreeProvider;
  public static collectionProvider: CollectionTreeProvider;
  public static environmentProvider: EnvironmentTreeProvider;
  public static secretVariables: SecretVariableService;
  private static readonly viewType = 'tessra.requestPanel';

  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private readonly httpService: HttpService;
  private readonly requestExecutor: RequestExecutor;
  private readonly collectionRunner: CollectionRunner;
  private readonly webSocketManager: WebSocketManager;
  private readonly secretEditor: SecretVariableEditor;
  private disposables: vscode.Disposable[] = [];
  private isDisposed = false;
  private executionGeneration = 0;
  private storageProfileName: string;
  private webviewSessionId = '';
  private latestTabDraft: StoredTabState | null = null;
  // 기본 헤더 편집기에 마지막으로 보낸 저장 내용
  private editingDefaultHeaders: string | undefined;
  private openTabs: StoredTabState['tabs'] = [];
  private webviewReady = false;
  private pendingWebviewMessages: unknown[] = [];
  private pendingEditorOpen: (() => Promise<void>) | null = null;
  private pendingFlushResolvers = new Map<string, (error?: Error) => void>();
  private pendingCollectionRun: { name: string; items: CollectionItem[] } | null = null;
  private lastCollectionRunnerOptions: NormalizedCollectionRunnerOptions = { ...DEFAULT_COLLECTION_RUNNER_OPTIONS };
  private editorLoadSequence = 0;
  private editingVariableScope: string | null | undefined;
  private activeVariableSequence = 0;

  private constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri, serializedDraft?: unknown) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.storageProfileName = RequestPanel.storage.getWorkspaceProfileName();
    this.httpService = new HttpService();
    this.secretEditor = new SecretVariableEditor(RequestPanel.storage, RequestPanel.secretVariables, {
      captureExecutionContext: () => this.captureExecutionContext(),
      isExecutionContextCurrent: (context) => this.isExecutionContextCurrent(context),
      postMessage: (message) => this.postMessage(message),
      variablesChanged: (environmentId) => this.variablesChanged(environmentId),
      variablesConflicted: (keys) => {
        vscode.window.showWarningMessage(LocalizationService.t('warn.variableEditConflict', { keys: keys.join(', ') }));
      },
    });
    this.webSocketManager = new WebSocketManager(new WebSocketService(), {
      postMessage: (message: unknown) => this.postMessage(message),
      getActiveVariables: () => RequestPanel.environmentProvider.getActiveVariables(),
      getDefaultHeaders: () => RequestPanel.storage.getDefaultHeaders(),
      getAllowInsecureCertificates: () => this.getAllowInsecureCertificates(),
      captureExecutionContext: () => this.captureExecutionContext(),
      isExecutionContextCurrent: (context: ExecutionContext) => this.isExecutionContextCurrent(context),
      getExecutionVariables: (context: ExecutionContext) => RequestPanel.storage.getScopedVariables(
        RequestPanel.storage.getVariableScope(context.environmentId, context.profileName)),
      resolveSecretVariables: (context: ExecutionContext, variables: KeyValue[], texts: string[], scriptsAll: boolean) =>
        this.resolveSecretVariables(context, variables, texts, scriptsAll),
    });
    const executionHost = {
      captureExecutionContext: () => this.captureExecutionContext(),
      isExecutionContextCurrent: (context: ExecutionContext) => this.isExecutionContextCurrent(context),
      postMessage: (message: unknown) => this.postMessage(message),
      getActiveVariables: () => RequestPanel.environmentProvider.getActiveVariables(),
      getDefaultHeaders: () => RequestPanel.storage.getDefaultHeaders(),
      getAllowInsecureCertificates: () => this.getAllowInsecureCertificates(),
      getScriptTimeoutMs: () => this.getScriptTimeoutMs(),
      showInformationMessage: (message: string) => vscode.window.showInformationMessage(message),
      resolveSecretVariables: (context: ExecutionContext, variables: KeyValue[], texts: string[], scriptsAll: boolean) =>
        this.resolveSecretVariables(context, variables, texts, scriptsAll),
      saveEnvironmentChanges: (context: ExecutionContext, before: KeyValue[], after: KeyValue[], redactor?: SecretRedactor) => this.saveEnvironmentChanges(context, before, after, redactor),
      saveToHistory: (
        request: Request,
        response: { status: number; statusText: string; time: number } | null,
        timing: RequestTiming | undefined,
        context: ExecutionContext
      ) => {
        if (this.isExecutionContextCurrent(context)) { this.saveToHistory(request, response, timing, context); }
      },
      refreshHistory: () => this.refreshHistory(),
    };
    this.requestExecutor = new RequestExecutor(this.httpService, executionHost);
    this.collectionRunner = new CollectionRunner(this.httpService, executionHost);

    this.reloadWebview();

    this.panel.webview.onDidReceiveMessage(
      (message) => this.handleMessage(message).catch((error: unknown) => {
        vscode.window.showErrorMessage(secretDiagnostic(error));
      }),
      null,
      this.disposables
    );

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    // Restore saved tab state.
    this.restoreTabState();
    const draft = this.readScopedDraft(serializedDraft);
    if (draft) {
      // 소유 기록이 없던 이전 버전에서 온 초안은 기존 저장본을 이 창의 이전 상태로 본다.
      if (!RequestPanel.storage.hasTabOwnership(this.storageProfileName)) {
        RequestPanel.storage.adoptTabState(this.storageProfileName, this.pendingRestore);
      }
      this.pendingRestore = draft;
      this.latestTabDraft = draft;
    }
  }

  // Prepare saved tab state for the webview.
  private restoreTabState() {
    const state = RequestPanel.storage.getTabState();
    if (state && (state.tabs.length > 0 || state.compareSettings)) {
      this.pendingRestore = state;
    }
  }
  private pendingRestore: StoredTabState | null = null;

  private postMessage(message: unknown): void {
    if (this.isDisposed) { return; }
    if (!this.webviewReady && shouldQueueWebviewMessage(message)) {
      this.pendingWebviewMessages.push(message);
      return;
    }

    void this.panel.webview.postMessage(message);
  }

  private flushPendingWebviewMessages(): void {
    if (this.isDisposed || !this.webviewReady || this.pendingWebviewMessages.length === 0) { return; }

    const messages = this.pendingWebviewMessages.splice(0);
    for (const message of messages) {
      void this.panel.webview.postMessage(message);
    }
  }

  private getAllowInsecureCertificates(): boolean {
    return vscode.workspace.getConfiguration('tessra').get<boolean>('allowInsecureCertificates', false);
  }

  private getScriptTimeoutMs(): number {
    return ScriptRunner.normalizeTimeoutMs(
      vscode.workspace.getConfiguration('tessra').get<number>('scriptTimeoutMs', ScriptRunner.DEFAULT_TIMEOUT_MS)
    );
  }

  private static createNonce(): string {
    return crypto.randomBytes(24).toString('base64url');
  }

  // Show the panel. createNewTab=true opens an additional tab.
  public static show(extensionUri: vscode.Uri, createNewTab: boolean = false) {
    if (RequestPanel.currentPanel) {
      if (!RequestPanel.currentPanel.webviewReady) {
        RequestPanel.currentPanel.reloadWebview();
      }
      RequestPanel.currentPanel.panel.reveal();
      if (createNewTab) {
        RequestPanel.currentPanel.newTab();
      }
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      RequestPanel.viewType,
      'Tessra',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist')],
      }
    );

    RequestPanel.currentPanel = new RequestPanel(panel, extensionUri);
  }

  public static revive(panel: vscode.WebviewPanel, extensionUri: vscode.Uri, serializedDraft?: unknown) {
    RequestPanel.currentPanel = new RequestPanel(panel, extensionUri, serializedDraft);
  }

  public static refreshCurrentPanel(): void {
    if (!RequestPanel.currentPanel) { return; }
    RequestPanel.currentPanel.refreshLocalization();
  }

  public static async flushCurrentPanelState(): Promise<void> {
    if (!RequestPanel.currentPanel) { return; }
    await RequestPanel.currentPanel.flushTabStateNow();
  }

  public static reloadCurrentPanelForStorageChange(): void {
    if (!RequestPanel.currentPanel) { return; }
    RequestPanel.currentPanel.persistLatestTabDraft();
    RequestPanel.currentPanel.invalidateExecutions();
    RequestPanel.currentPanel.latestTabDraft = null;
    RequestPanel.currentPanel.openTabs = [];
    RequestPanel.currentPanel.storageProfileName = RequestPanel.storage.getWorkspaceProfileName();
    RequestPanel.currentPanel.pendingRestore = RequestPanel.storage.getTabState();
    RequestPanel.currentPanel.reloadWebview();
  }

  private reloadWebview(): void {
    this.webviewReady = false;
    this.webviewSessionId = RequestPanel.createNonce();
    this.panel.webview.html = this.getHtmlContent();
  }

  private flushTabStateNow(): Promise<void> {
    if (!this.webviewReady || this.isDisposed) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const requestId = RequestPanel.createNonce();
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) { return; }
        settled = true;
        clearTimeout(timer);
        this.pendingFlushResolvers.delete(requestId);
        if (error) { reject(error); } else { resolve(); }
      };

      const timer = setTimeout(() => finish(new Error(LocalizationService.t('error.tabStateFlushFailed'))), 2000);
      this.pendingFlushResolvers.set(requestId, finish);
      this.postMessage({ type: MessageType.FlushTabState, requestId });
    });
  }

  private refreshLocalization(): void {
    if (!this.webviewReady) {
      this.reloadWebview();
      return;
    }

    const displayLanguage = LocalizationService.getDisplayLanguage();
    this.postMessage({
      type: MessageType.UpdateLocalization,
      displayLanguage,
      strings: LocalizationService.getStrings(displayLanguage),
      dateLocale: LocalizationService.getDateLocale(displayLanguage),
      allowInsecureCertificates: this.getAllowInsecureCertificates(),
    });
  }

  /** 화면 문구 갱신과 달리 입력 요소를 다시 그리지 않도록 배치만 따로 보낸다. */
  public static refreshRequestTabLayout(): void {
    RequestPanel.currentPanel?.sendRequestTabLayout();
  }

  private sendRequestTabLayout(): void {
    this.postMessage({ type: MessageType.UpdateRequestTabLayout, layout: getConfiguredRequestTabLayout() });
  }

  public newTab() {
    this.postMessage({ type: 'newTab' });
  }

  public loadRequest(req: Request) {
    // 이미 열린 요청은 Webview가 기존 탭으로 이동하므로, 그 탭을 연 시점의 기준을 유지한다.
    if (req.id && !this.openTabs.some((tab) => tab.requestId === req.id)) {
      RequestPanel.collectionProvider.rememberOpenedRequest(req.id, req);
    }
    this.postMessage({
      type: MessageType.LoadRequest,
      requestId: req.id,
      requestType: req.requestType,
      method: req.method,
      url: req.url,
      headers: req.headers ?? [],
      params: req.params ?? [],
      pathVariableOverrides: req.pathVariableOverrides ?? [],
      body: req.body ?? '',
      bodyType: normalizeBodyType(req.bodyType),
      formData: req.formData ?? [],
      binaryFilePath: req.binaryFilePath ?? '',
      auth: req.auth ?? { type: 'none' },
      scripts: req.scripts ?? createEmptyScripts(),
      timeout: req.timeout ?? 0,
      followRedirects: req.followRedirects === true,
      saveToHistory: req.saveToHistory !== false,
      tlsValidation: req.tlsValidation ?? 'default',
      maxResponseSizeKb: req.maxResponseSizeKb ?? DEFAULT_MAX_RESPONSE_SIZE_KB,
      retryCount: req.retryCount ?? 0,
      retryDelayMs: req.retryDelayMs ?? 0,
      stopAfterHeaders: req.stopAfterHeaders === true,
      skipDefaultHeaders: req.skipDefaultHeaders === true,
      disableScripts: req.disableScripts === true,
      scriptsTrusted: req.scriptsTrusted !== false,
      webSocketKeepAliveEnabled: req.webSocketKeepAliveEnabled === true,
      webSocketKeepAliveIntervalSeconds: req.webSocketKeepAliveIntervalSeconds ?? 30,
      webSocketKeepAliveMessage: req.webSocketKeepAliveMessage ?? 'ping',
      name: req.name || `${req.method} ${req.url}`,
    });
  }

  public async loadEnvironment(env: Environment, reveal = true) {
    if (!reveal && this.editingVariableScope !== env.id) { return; }
    if (this.deferEditorOpen(reveal, () => this.loadEnvironment(env))) { return; }
    this.editingVariableScope = env.id;
    const sequence = ++this.editorLoadSequence;
    const data = await this.secretEditor.data(env.id, !reveal);
    if (sequence !== this.editorLoadSequence) { return; }
    this.postMessage({
      type: MessageType.LoadEnvironment,
      envId: env.id,
      envName: env.name,
      ...data,
      reveal,
    });
  }

  public async loadWorkspaceVariables(reveal = true): Promise<void> {
    if (!reveal && this.editingVariableScope !== null) { return; }
    if (this.deferEditorOpen(reveal, () => this.loadWorkspaceVariables())) { return; }
    this.editingVariableScope = null;
    const sequence = ++this.editorLoadSequence;
    const data = await this.secretEditor.data(null, !reveal);
    if (sequence !== this.editorLoadSequence) { return; }
    this.postMessage({ type: 'loadWorkspaceVariables', ...data, reveal });
  }

  /** 화면이 준비되면 활성 환경부터 보낸다. 그 전에 연 편집기는 활성 환경이 덮지 않도록 그 뒤에 연다. */
  private deferEditorOpen(reveal: boolean, open: () => Promise<void>): boolean {
    if (!reveal || this.webviewReady || this.isDisposed) { return false; }
    this.pendingEditorOpen = open;
    return true;
  }

  private async openPendingEditor(activeEnvironmentSent: Promise<void>): Promise<void> {
    const open = this.pendingEditorOpen;
    this.pendingEditorOpen = null;
    await activeEnvironmentSent;
    if (open) { await open(); }
  }

  private variablesChanged(environmentId: string | null): void {
    RequestPanel.environmentProvider.refresh();
    if (environmentId === RequestPanel.environmentProvider.activeEnvId) { this.sendActiveVarsToWebview(); }
    if (environmentId === null) {
      void this.loadWorkspaceVariables(false).catch((error) => vscode.window.showErrorMessage(secretDiagnostic(error)));
    } else {
      const env = RequestPanel.storage.getEnvironments().find((candidate) => candidate.id === environmentId);
      if (env) { void this.loadEnvironment(env, false).catch((error) => vscode.window.showErrorMessage(secretDiagnostic(error))); }
    }
  }

  public loadDefaultHeaders() {
    this.sendDefaultHeadersToWebview(true);
  }

  public async updateActiveEnv(envName: string | null) {
    const envId = RequestPanel.environmentProvider.activeEnvId;
    this.editingVariableScope = envId;
    const sequence = ++this.editorLoadSequence;
    // 활성 환경 표시/치환 정보는 편집기 조회와 별개다. 뒤의 수동 편집기 열기가 이를 지연시키지 않는다.
    this.postMessage({ type: MessageType.UpdateActiveEnv, envName, profileName: this.storageProfileName });
    this.sendActiveVarsToWebview();
    let data: { variables: KeyValue[]; scopeToken?: string } = { variables: [] };
    try {
      if (envId) { data = await this.secretEditor.data(envId); }
    } catch (error) {
      if (!this.isDisposed && sequence === this.editorLoadSequence) { vscode.window.showErrorMessage(secretDiagnostic(error)); }
      return;
    }
    if (sequence !== this.editorLoadSequence || envId !== RequestPanel.environmentProvider.activeEnvId) { return; }
    this.postMessage({
      type: MessageType.UpdateActiveEnv,
      envId,
      envName,
      ...data,
      profileName: RequestPanel.storage.getWorkspaceProfileName(),
    });
  }

  private sendDefaultHeadersToWebview(reveal = false): void {
    const headers = RequestPanel.storage.getDefaultHeaders();
    this.editingDefaultHeaders = JSON.stringify(headers);
    this.postMessage({
      type: MessageType.LoadDefaultHeaders,
      headers,
      reveal,
    });
  }

  // 편집기를 연 뒤 다른 창에서 바뀐 기본 헤더는 확인 없이 덮어쓰지 않는다. 취소하면 편집 중인 행을 그대로 둔다.
  private async saveDefaultHeaders(headers: KeyValue[], canSave: () => boolean): Promise<void> {
    let confirmed = this.editingDefaultHeaders;
    let saved = JSON.stringify(RequestPanel.storage.getDefaultHeaders());
    while (confirmed !== undefined && saved !== confirmed && saved !== JSON.stringify(headers)) {
      const overwrite = LocalizationService.t('action.overwrite');
      const load = LocalizationService.t('action.loadSaved');
      const choice = await vscode.window.showWarningMessage(
        LocalizationService.t('warn.defaultHeadersChangedElsewhere'), { modal: true }, overwrite, load);
      if (!canSave()) { return; }
      if (choice === load) { this.sendDefaultHeadersToWebview(true); return; }
      if (choice !== overwrite) { return; }
      // 질문이 떠 있는 동안 다시 바뀌었으면 한 번 더 묻는다.
      confirmed = saved;
      saved = JSON.stringify(RequestPanel.storage.getDefaultHeaders());
    }
    RequestPanel.storage.saveDefaultHeaders(headers);
    this.sendDefaultHeadersToWebview(true);
    vscode.window.showInformationMessage(LocalizationService.t('panel.savedDefaultHeaders'));
  }

  // 컬렉션 전체 실행 (재귀적으로 하위 폴더 포함)
  public async runCollection(name: string, items: CollectionItem[]) {
    const entries = flattenCollectionRunEntries(items);
    if (entries.length === 0) {
      vscode.window.showInformationMessage(LocalizationService.t('info.noRequestsToRun'));
      return;
    }
    // 설정 화면이 실행 화면을 대신하면 중지 버튼이 사라진다. 진행 중인 실행을 어떻게 할지 먼저 정한다.
    if (this.collectionRunner.isRunning()) {
      const generation = this.executionGeneration;
      const stop = LocalizationService.t('action.stopRunAndContinue');
      const choice = await vscode.window.showWarningMessage(LocalizationService.t('warn.collectionRunInProgress'), stop);
      if (choice !== stop || this.isDisposed || generation !== this.executionGeneration) { return; }
      this.collectionRunner.stop();
    }
    this.pendingCollectionRun = { name, items };
    this.postMessage({
      type: MessageType.ConfigureCollectionRun,
      name,
      total: entries.length,
      requests: entries.map((entry) => ({
        id: entry.id,
        name: entry.name,
        method: entry.method,
        folderPath: entry.folderPath,
      })),
      options: this.lastCollectionRunnerOptions,
    });
  }

  private async handleMessage(message: unknown) {
    if (!isIncomingWebviewMessage(message)) { return; }
    if (this.isDisposed || this.storageProfileName !== RequestPanel.storage.getWorkspaceProfileName()) { return; }
    if ((message as { sessionId?: unknown }).sessionId !== this.webviewSessionId) { return; }
    const sessionId = this.webviewSessionId;
    const canReply = () => !this.isDisposed && this.webviewSessionId === sessionId
      && this.storageProfileName === RequestPanel.storage.getWorkspaceProfileName();
    // Restore saved state after the webview finishes initializing.
    if (message.type === 'webviewReady') {
      this.webviewReady = true;
      // Read the latest saved state each time the webview reports readiness.
      // With retainContextWhenHidden disabled, VS Code can recreate the webview.
      const webviewDraft = this.readScopedDraft((message as { webviewDraft?: unknown }).webviewDraft);
      const state = webviewDraft ?? this.pendingRestore ?? RequestPanel.storage.getTabState();
      if (webviewDraft) { this.latestTabDraft = webviewDraft; }
      if (state && (state.tabs.length > 0 || state.compareSettings)) {
        this.postMessage({
          type: MessageType.RestoreTabState,
          tabs: state.tabs,
          activeIndex: state.activeIndex,
          compareSettings: state.compareSettings,
          replace: true,
        });
        if (!webviewDraft) { RequestPanel.storage.adoptTabState(this.storageProfileName, state); }
        this.trackRestoredTabs(state);
      }
      this.pendingRestore = null;
      void this.openPendingEditor(this.updateActiveEnv(RequestPanel.environmentProvider.getActiveEnvironmentName()))
        .catch((error) => vscode.window.showErrorMessage(secretDiagnostic(error)));
      this.sendDefaultHeadersToWebview(false);
      this.flushPendingWebviewMessages();
      // 다시 만들어진 Webview는 패널을 처음 열 때의 배치로 시작한다.
      this.sendRequestTabLayout();
      return;
    }
    switch (message.type) {
      case MessageType.FlushedTabState: {
        const resolver = this.pendingFlushResolvers.get(message.requestId);
        if (!resolver) { break; }
        try {
          const state = RequestPanel.storage.validateTabState(message);
          if (!state) { throw new Error(LocalizationService.t('error.tabStateFlushFailed')); }
          RequestPanel.storage.saveTabState(state.tabs, state.activeIndex, state.compareSettings);
          this.latestTabDraft = state;
          resolver();
        } catch (error: unknown) {
          resolver(error instanceof Error ? error : new Error(LocalizationService.t('error.tabStateFlushFailed')));
        }
        break;
      }
      case MessageType.SendRequest:
        await this.requestExecutor.execute(message);
        break;
      case MessageType.CancelRequest: {
        this.requestExecutor.cancel(message.tabId);
        break;
      }
      case MessageType.SaveRequest: {
        const result = await RequestPanel.collectionProvider.saveRequest({
          requestId: message.requestId,
          requestType: message.requestType,
          method: message.method,
          url: message.url,
          headers: message.headers ?? [],
          params: message.params ?? [],
          pathVariableOverrides: message.pathVariableOverrides ?? [],
          body: message.body ?? '',
          bodyType: normalizeBodyType(message.bodyType),
          formData: message.formData ?? [],
          binaryFilePath: message.binaryFilePath ?? '',
          auth: message.auth ?? { type: 'none' },
          scripts: message.scripts ?? createEmptyScripts(),
          timeout: message.timeout ?? 0,
          followRedirects: message.followRedirects === true,
          saveToHistory: message.saveToHistory !== false,
          tlsValidation: message.tlsValidation ?? 'default',
          maxResponseSizeKb: message.maxResponseSizeKb ?? DEFAULT_MAX_RESPONSE_SIZE_KB,
          retryCount: message.retryCount ?? 0,
          retryDelayMs: message.retryDelayMs ?? 0,
          stopAfterHeaders: message.stopAfterHeaders === true,
          skipDefaultHeaders: message.skipDefaultHeaders === true,
          disableScripts: message.disableScripts === true,
          scriptsTrusted: message.scriptsTrusted !== false,
          webSocketKeepAliveEnabled: message.webSocketKeepAliveEnabled === true,
          webSocketKeepAliveIntervalSeconds: message.webSocketKeepAliveIntervalSeconds ?? 30,
          webSocketKeepAliveMessage: message.webSocketKeepAliveMessage ?? 'ping',
        }).catch((error: unknown) => {
          // 결과를 보내지 않으면 저장 후 닫으려던 탭이 다른 탭을 저장할 때 편집과 함께 닫힌다.
          if (canReply()) { this.postMessage({ type: MessageType.SaveRequestResult, tabId: message.tabId, saved: false }); }
          throw error;
        });
        if (!canReply()) { break; }
        this.postMessage({
          type: MessageType.SaveRequestResult,
          tabId: message.tabId,
          saved: !!result,
          requestId: result?.requestId,
          name: result?.name,
        });
        break;
      }
      case MessageType.CopyAsCurl: {
        const exported = RequestExportService.resolve({
          method: message.method,
          url: message.url,
          headers: message.headers ?? [],
          params: message.params ?? [],
          pathVariableOverrides: message.pathVariableOverrides ?? [],
          body: message.body ?? '',
          bodyType: normalizeBodyType(message.bodyType),
          formData: message.formData ?? [],
          binaryFilePath: message.binaryFilePath ?? '',
          auth: message.auth ?? { type: 'none' },
        }, previewVariables(RequestPanel.environmentProvider.getActiveVariables()), {
          defaultHeaders: RequestPanel.storage.getDefaultHeaders(),
          skipDefaultHeaders: message.skipDefaultHeaders === true,
        });
        const curl = CurlService.generate(exported);
        vscode.env.clipboard.writeText(curl);
      vscode.window.showInformationMessage(LocalizationService.t('info.copiedCurl'));
        break;
      }
      case MessageType.CopyResponseBody:
        await vscode.env.clipboard.writeText(message.body ?? '');
      vscode.window.showInformationMessage(LocalizationService.t('panel.copiedResponseBody'));
        break;
      case MessageType.CopyToClipboard:
        await vscode.env.clipboard.writeText(message.text ?? '');
        break;
      case MessageType.SaveResponseBody: {
        const bodySaved = await this.saveResponseBody(message.body, message.contentType, message.bodyBase64);
        if (!canReply()) { break; }
        this.postMessage({ type: MessageType.SaveResponseBodyResult, saved: bodySaved });
        break;
      }
      case MessageType.SaveEnvironmentVars:
        try { await this.secretEditor.save(message); }
        catch (error) { this.variablesChanged(message.envId); throw error; }
        break;
      case MessageType.SaveWorkspaceVariables:
        try { await this.secretEditor.save({ ...message, envId: null }); }
        catch (error) { this.variablesChanged(null); throw error; }
        break;
      case MessageType.OpenWorkspaceVariables:
        await this.loadWorkspaceVariables();
        break;
      case MessageType.OpenActiveEnvironment: {
        const activeId = RequestPanel.environmentProvider.activeEnvId;
        const active = activeId ? RequestPanel.storage.getEnvironment(activeId) : undefined;
        if (active) { await this.loadEnvironment(active); }
        else { await vscode.commands.executeCommand('tessra.switchEnvironment'); }
        break;
      }
      case MessageType.SecretVariableAction:
        try { await this.secretEditor.action(message); }
        catch (error) {
          this.variablesChanged(message.envId);
          throw error;
        }
        break;
      case MessageType.SaveDefaultHeaders:
        await this.saveDefaultHeaders(message.headers, canReply);
        break;
      case MessageType.SaveTabState:
      case MessageType.UpdateTabDraft: {
        const state = RequestPanel.storage.validateTabState(message);
        if (state) {
          this.latestTabDraft = state;
          this.openTabs = state.tabs;
          if (message.type === MessageType.SaveTabState) {
            RequestPanel.storage.saveTabState(state.tabs, state.activeIndex, state.compareSettings);
          }
        }
        break;
      }
      case MessageType.CompareResponses:
        await this.compareResponses(message);
        break;
      case MessageType.StopCollectionRun:
        this.collectionRunner.stop();
        break;
      case MessageType.StartCollectionRun: {
        const pendingRun = this.pendingCollectionRun;
        if (!pendingRun) { break; }
        const options = normalizeCollectionRunnerOptions({
          delayMs: message.delayMs,
          iterations: message.iterations,
          stopOnFailure: message.stopOnFailure,
        });
        this.lastCollectionRunnerOptions = options;
        this.pendingCollectionRun = null;
        const selectedRequestIds = Array.isArray(message.selectedRequestIds)
          ? message.selectedRequestIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
          : undefined;
        if (selectedRequestIds && selectedRequestIds.length === 0) {
          vscode.window.showInformationMessage(LocalizationService.t('info.noRequestsToRun'));
          break;
        }
        await this.collectionRunner.runCollection(pendingRun.name, pendingRun.items, {
          ...options,
          selectedRequestIds,
        });
        break;
      }
      case MessageType.RerunFailedCollection:
        await this.collectionRunner.rerunFailed(message.failedIndices ?? []);
        break;
      case MessageType.ExportCollectionRunReport: {
        const built = this.collectionRunner.buildLastRunReport(message.format === 'markdown' ? 'markdown' : 'json');
        if (!built) { break; }
        const isMd = message.format === 'markdown';
        const saveUri = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(built.defaultName),
          filters: isMd ? { Markdown: ['md'] } : { JSON: ['json'] },
        });
        if (saveUri) {
          await vscode.workspace.fs.writeFile(saveUri, Buffer.from(built.content, 'utf-8'));
          vscode.window.showInformationMessage(LocalizationService.t('info.exportedRunnerReport', { path: saveUri.fsPath }));
        }
        break;
      }
      case MessageType.WebSocketConnect:
        this.webSocketManager.connect(message);
        break;
      case MessageType.WebSocketDisconnect:
        this.webSocketManager.disconnect(message.tabId);
        break;
      case MessageType.WebSocketSend:
        this.webSocketManager.send(message);
        break;
      case MessageType.PickFile: {
        const selected = await vscode.window.showOpenDialog({
          canSelectMany: false,
          openLabel: LocalizationService.t('panel.selectFile'),
        });
        if (!canReply()) { break; }
        this.postMessage({
          type: MessageType.PickFileResult,
          target: message.target,
          rowId: message.rowId,
          tabId: message.tabId,
          filePath: selected?.[0]?.fsPath,
        });
        break;
      }
      case MessageType.GenerateCode: {
        await this.generateCode(message);
        break;
      }
      case MessageType.OpenDefaultHeaders:
        this.loadDefaultHeaders();
        break;
      case MessageType.SwitchEnvironment:
        await vscode.commands.executeCommand('tessra.switchEnvironment');
        break;
      case MessageType.SetRequestTabLayout:
        try { await saveRequestTabLayout(message.layout); }
        catch (error) { this.sendRequestTabLayout(); throw error; }
        break;
      case MessageType.ChangeWorkspaceProfile:
        await vscode.commands.executeCommand('tessra.changeWorkspaceProfile');
        break;
      case MessageType.OpenResponseUrl:
        await this.openResponseUrl(message.url);
        break;
      case MessageType.OpenGuide:
        await vscode.commands.executeCommand('tessra.openGuide');
        break;
    }
  }

  private async openResponseUrl(url: string): Promise<void> {
    try {
      if (!url) {
        return;
      }
      const uri = vscode.Uri.parse(url, true);
      if (uri.scheme !== 'http' && uri.scheme !== 'https') {
        vscode.window.showErrorMessage(LocalizationService.t('panel.openUrlUnsupportedScheme'));
        return;
      }
      await vscode.env.openExternal(uri);
    } catch (error) {
      vscode.window.showErrorMessage(
        LocalizationService.t('panel.failedOpenUrl', {
          message: error instanceof Error ? error.message : String(error),
        })
      );
    }
  }

  // Send active environment variables to the webview.
  private sendActiveVarsToWebview() {
    const sequence = ++this.activeVariableSequence;
    try {
      const context = this.captureExecutionContext();
      const source = RequestPanel.environmentProvider.getActiveVariables();
      const publish = (vars: SecretVariableView[]) => {
        if (sequence !== this.activeVariableSequence || !this.isExecutionContextCurrent(context)
          || context.environmentId !== RequestPanel.environmentProvider.activeEnvId) { return; }
        const varKeys = vars.filter((row) => row.enabled && row.key).map((row) => row.key);
        const varValues = Object.fromEntries(vars.filter((row) => row.enabled !== false && row.key).map((row) => [row.key,
          row.secretRef || row.secretPendingRef ? (row.secretState === 'set' ? '[secret]' : `{{${row.key}}}`) : row.value]));
        this.postMessage({ type: 'activeVarKeys', varKeys, varValues });
      };
      if (context.environmentId && source.some((row) => row.secretRef || row.secretPendingRef)) {
        const scope = RequestPanel.storage.getVariableScope(context.environmentId, context.profileName);
        void RequestPanel.secretVariables.describe(scope).then(publish).catch(() => publish(source.map((row) => ({ ...row, secretState: 'unavailable' }))));
      } else { publish(source); }
    } catch (error) { vscode.window.showErrorMessage(secretDiagnostic(error)); }
  }

  private captureExecutionContext(): ExecutionContext {
    return {
      profileName: this.storageProfileName,
      profileId: RequestPanel.storage.getWorkspaceProfileId(this.storageProfileName),
      environmentId: RequestPanel.environmentProvider.activeEnvId,
      generation: this.executionGeneration,
    };
  }

  // 저장된 탭은 언제 요청을 열었는지 알 수 없다. 복원 시점 이후의 다른 창 저장부터 확인한다.
  private trackRestoredTabs(state: StoredTabState): void {
    this.openTabs = state.tabs;
    for (const { requestId } of state.tabs) {
      if (requestId && !RequestPanel.collectionProvider.hasOpenedRequest(requestId)) {
        RequestPanel.collectionProvider.rememberOpenedRequest(requestId);
      }
    }
  }

  private readScopedDraft(value: unknown): StoredTabState | null {
    if (!value || typeof value !== 'object' || (value as { profileName?: unknown }).profileName !== this.storageProfileName) { return null; }
    try { return RequestPanel.storage.validateTabState(value); } catch { return null; }
  }

  private isExecutionContextCurrent(context: ExecutionContext): boolean {
    return !this.isDisposed
      && context.generation === this.executionGeneration
      && context.profileName === this.storageProfileName
      && context.profileName === RequestPanel.storage.getWorkspaceProfileName();
  }

  private async resolveSecretVariables(context: ExecutionContext, variables: KeyValue[], texts: string[], scriptsAll: boolean) {
    const scope = RequestPanel.storage.getVariableScope(context.environmentId, context.profileName);
    if (scope.profileId !== context.profileId || !this.isExecutionContextCurrent(context)) { throw new Error(LocalizationService.t('secret.error.conflict')); }
    if (context.environmentId === null) { return { variables, redactor: new SecretRedactor([]) }; }
    return RequestPanel.secretVariables.resolve(scope, texts, { variables, scriptsAll });
  }

  private saveEnvironmentChanges(context: ExecutionContext, before: KeyValue[], after: KeyValue[], redactor = new SecretRedactor([])): void {
    if (!this.isExecutionContextCurrent(context) || !context.environmentId) { return; }
    if (!RequestPanel.storage.getEnvironment(context.environmentId)) {
      // 실행 중 삭제된 환경이다. 저장할 곳이 없을 뿐이므로 이미 얻은 응답과 테스트 결과는 그대로 보여준다.
      vscode.window.showWarningMessage(LocalizationService.t('warn.scriptEnvironmentMissing'));
      return;
    }
    const current = RequestPanel.storage.getScopedVariables(RequestPanel.storage.getVariableScope(context.environmentId, context.profileName));
    const protectedKeys = new Set(current.filter((row) => row.secretRef || row.secretPendingRef).map((row) => row.key));
    const rowId = (row: KeyValue) => JSON.stringify([row.key, row.value]);
    const storedRows = new Set(current.map(rowId));
    // 앞 단계가 비밀값을 복사한 변수는 참조로 저장됐다. 비교 기준도 같은 형태로 바꿔야 충돌로 오인하지 않는다.
    const toStored = (row: KeyValue): KeyValue => protectedKeys.has(row.key) || storedRows.has(rowId(row))
      ? row : { ...row, value: redactor.preserveReferences(row.value) };
    const result = RequestPanel.storage.applyEnvironmentVariableChanges(context.environmentId, before.map(toStored), after.map(toStored));
    if (result.conflicts.length > 0) {
      vscode.window.showWarningMessage(LocalizationService.t('warn.environmentVariableConflict', {
        keys: result.conflicts.join(', '),
      }));
    }
    if (result.changed) {
      RequestPanel.environmentProvider.refresh();
      if (context.environmentId === RequestPanel.environmentProvider.activeEnvId) { this.sendActiveVarsToWebview(); }
    }
  }

  private invalidateExecutions(): void {
    ++this.executionGeneration;
    ++this.editorLoadSequence;
    ++this.activeVariableSequence;
    this.editingVariableScope = undefined;
    this.secretEditor.invalidate();
    this.requestExecutor.cancelAll();
    this.collectionRunner.reset();
    this.webSocketManager.disconnectAll();
    this.pendingCollectionRun = null;
    this.pendingWebviewMessages = [];
    this.pendingEditorOpen = null;
    for (const finish of this.pendingFlushResolvers.values()) {
      finish(new Error(LocalizationService.t('error.tabStateFlushFailed')));
    }
  }

  private static readonly historySaveWarnings = new WeakSet<ExecutionContext>();

  private refreshHistory(): void {
    try { RequestPanel.historyProvider.refresh(); }
    catch {
      // 다른 창의 백업 가져오기처럼 저장소를 읽을 수 없는 동안이다. 목록은 다음 갱신 때 맞춰지며,
      // 여기서 던지면 이미 받은 응답이 실패로 바뀌고 러너가 중단된다.
    }
  }

  private saveToHistory(
    request: Request,
    response: { status: number; statusText: string; time: number } | null,
    timing: RequestTiming | undefined,
    context: ExecutionContext
  ) {
    const maxItems = vscode.workspace.getConfiguration('tessra').get<number>('historyMaxItems', 500);
    let removed: number;
    try {
      removed = RequestPanel.storage.addHistoryEntry({
        id: Date.now().toString(36) + crypto.randomBytes(4).toString('hex'),
        request,
        response,
        timestamp: Date.now(),
        startedAt: timing?.requestStartedAt,
        endedAt: timing?.requestEndedAt,
        durationMs: timing?.durationMs,
      });
    } catch (error: unknown) {
      // 이미 끝난 요청이다. 기록 실패를 요청 실패로 보이면 사용자가 같은 요청을 다시 보낸다.
      // 러너의 모든 항목은 같은 context를 쓰므로 한 실행에서 한 번만 알린다.
      if (RequestPanel.historySaveWarnings.has(context)) { return; }
      RequestPanel.historySaveWarnings.add(context);
      const reason = (error as NodeJS.ErrnoException | null)?.code ?? secretDiagnostic(error);
      vscode.window.showWarningMessage(LocalizationService.t('warn.historySaveFailed', { reason }));
      return;
    }
    if (removed > 0) {
      vscode.window.setStatusBarMessage(LocalizationService.t('status.historyTrimmed', { removed, maxItems }), 3000);
    }
  }

  // Map Content-Type values to file extensions.
  private static contentTypeToExt(ct: string): string {
    const mime = ct.split(';')[0].trim().toLowerCase();
    const map: Record<string, string> = {
      'application/json': 'json',
      'application/xml': 'xml',
      'text/xml': 'xml',
      'text/html': 'html',
      'text/css': 'css',
      'text/javascript': 'js',
      'application/javascript': 'js',
      'text/plain': 'txt',
      'text/csv': 'csv',
      'application/pdf': 'pdf',
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/gif': 'gif',
      'image/svg+xml': 'svg',
      'application/octet-stream': 'bin',
      'application/zip': 'zip',
      'application/gzip': 'gz',
    };
    return map[mime] || 'txt';
  }

  // Save response body to a file.
  private async saveResponseBody(body: string, contentType: string, bodyBase64?: string): Promise<boolean> {
    const ext = RequestPanel.contentTypeToExt(contentType);
    // Default filename: response_YYYYMMDD_HHmmss.ext.
    const now = new Date();
    const ts = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
    const uri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(`response_${ts}.${ext}`),
      filters: {
        [`${ext.toUpperCase()} Files`]: [ext],
        'All Files': ['*'],
      },
    });
    if (!uri) { return false; }
    try {
      const bytes = bodyBase64 ? Buffer.from(bodyBase64, 'base64') : Buffer.from(body, 'utf-8');
      await vscode.workspace.fs.writeFile(uri, bytes);
      vscode.window.showInformationMessage(LocalizationService.t('panel.savedResponseBody', { path: uri.fsPath }));
      return true;
    } catch (err: unknown) {
      vscode.window.showErrorMessage(LocalizationService.t('panel.failedSaveResponseBody', { message: err instanceof Error ? err.message : String(err) }));
      return false;
    }
  }

  // Save two responses as temporary files and compare them in VS Code diff.
  private async compareResponses(message: CompareResponsesMessage): Promise<void> {
    const comparison = ResponseCompareService.prepareComparison(message.left, message.right, message.options);
    try {
      const basePath = RequestPanel.storage.getStoragePath();
      await ResponseCompareService.cleanupDiffArtifacts(basePath);
      const diffDir = vscode.Uri.joinPath(vscode.Uri.file(basePath), '.diff');
      await vscode.workspace.fs.createDirectory(diffDir);
      const ts = Date.now().toString(36);
      const uriL = vscode.Uri.joinPath(diffDir, `resp_left_${ts}.${comparison.left.extension}`);
      const uriR = vscode.Uri.joinPath(diffDir, `resp_right_${ts}.${comparison.right.extension}`);

      await vscode.workspace.fs.writeFile(uriL, new TextEncoder().encode(comparison.left.content));
      await vscode.workspace.fs.writeFile(uriR, new TextEncoder().encode(comparison.right.content));

      await vscode.commands.executeCommand('vscode.diff', uriL, uriR, comparison.title);
    } catch (err: unknown) {
      vscode.window.showErrorMessage(LocalizationService.t('panel.failedCompareResponses', { message: err instanceof Error ? err.message : String(err) }));
    }
  }

  private async generateCode(message: {
    method: Request['method'];
    url: string;
    headers: KeyValue[];
    params: KeyValue[];
    pathVariableOverrides?: Request['pathVariableOverrides'];
    body: string;
    bodyType: RequestBodyType;
    formData?: FormDataField[];
    binaryFilePath?: string;
    auth: AuthConfig;
    skipDefaultHeaders?: boolean;
  }): Promise<void> {
    const target = await vscode.window.showQuickPick([
      { label: 'cURL', target: 'curl' as const },
      { label: 'fetch', target: 'fetch' as const },
      { label: 'axios', target: 'axios' as const },
      { label: 'Java HttpURLConnection', target: 'java' as const },
      { label: 'Python (requests)', target: 'python' as const },
      { label: 'Go (net/http)', target: 'go' as const },
      { label: 'PowerShell (Invoke-RestMethod)', target: 'powershell' as const },
    ], {
      placeHolder: LocalizationService.t('panel.chooseCodegen'),
    });
    if (!target) { return; }

    const exported = RequestExportService.resolve({
      method: message.method,
      url: message.url,
      headers: message.headers ?? [],
      params: message.params ?? [],
      pathVariableOverrides: message.pathVariableOverrides ?? [],
      body: message.body ?? '',
      bodyType: message.bodyType,
      formData: message.formData ?? [],
      binaryFilePath: message.binaryFilePath ?? '',
      auth: message.auth ?? { type: 'none' },
    }, previewVariables(RequestPanel.environmentProvider.getActiveVariables()), {
      defaultHeaders: RequestPanel.storage.getDefaultHeaders(),
      skipDefaultHeaders: message.skipDefaultHeaders === true,
    });

    const code = target.target === 'curl'
      ? CurlService.generate(exported)
      : CodegenService.generate(target.target, exported);

    await vscode.env.clipboard.writeText(code);
    vscode.window.showInformationMessage(LocalizationService.t('panel.copiedCode', { label: target.label }));
  }

  private persistLatestTabDraft(): void {
    if (this.latestTabDraft) {
      try {
        RequestPanel.storage.saveTabStateForProfile(this.storageProfileName, this.latestTabDraft.tabs, this.latestTabDraft.activeIndex, this.latestTabDraft.compareSettings);
      } catch (error: unknown) {
        vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
      }
    }
  }

  private dispose() {
    if (this.isDisposed) { return; }
    this.persistLatestTabDraft();
    this.isDisposed = true;
    if (RequestPanel.currentPanel === this) { RequestPanel.currentPanel = undefined; }
    this.invalidateExecutions();
    // Tab state is saved periodically from the webview before disposal.
    for (const d of this.disposables) { d.dispose(); }
    this.disposables = [];
  }

  // ===================================================================
  // Webview HTML for request tabs, environment editing, and variable preview.
  // ===================================================================
  private getHtmlContent(): string {
    return getRequestPanelHtml({
      allowInsecureCertificates: this.getAllowInsecureCertificates(),
      webview: this.panel.webview,
      extensionUri: this.extensionUri,
      nonce: RequestPanel.createNonce(),
      sessionId: this.webviewSessionId,
      profileName: this.storageProfileName,
    });
  }
}
