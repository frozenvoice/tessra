import { HttpService, SendHandle } from '../../services/HttpService';
import { RequestDeadline, RequestTimeoutError } from '../../services/RequestDeadline';
import { getSseSnapshot, SseStreamUpdate } from '../../services/SseStream';
import {
  CollectionItem,
  KeyValue,
  MessageType,
  Request,
  Response,
  ScriptTestResult,
} from '../../models/types';
import {
  CollectionRunReport,
  formatCollectionRunReportJson,
  formatCollectionRunReportMarkdown,
} from './runnerReport';
import { RequestBodyService } from '../../services/RequestBodyService';
import { ScriptRunner } from '../../services/ScriptRunner';
import { LocalizationService } from '../../services/LocalizationService';
import { ExecutionContext, hasEnvironmentChanges } from './executionContext';
import { SecretRedactor } from '../../services/secretVariables';
import { SecretExecutionHost, requestVariableTexts, secretDiagnostic, reprotectScriptVariables } from './secretExecution';
import { prepareExecutableRequest } from './requestPreparation';
import {
  cloneAllKeyValues,
  cloneFormDataFields,
  cloneKeyValues,
  createCancelableDelay,
  createRequestTiming,
  createScriptableRequest,
  isScriptExecutionBlocked,
  normalizeBodyType,
  normalizeMethod,
  normalizeRequestSettings,
  normalizeScripts,
  RequestTiming,
  shouldRetryResponse,
} from './requestUtils';

export interface CollectionRunnerHost extends SecretExecutionHost {
  captureExecutionContext(): ExecutionContext;
  isExecutionContextCurrent(context: ExecutionContext): boolean;
  postMessage(message: unknown): void;
  getActiveVariables(): KeyValue[];
  getDefaultHeaders(): KeyValue[];
  getAllowInsecureCertificates(): boolean;
  getScriptTimeoutMs(): number;
  showInformationMessage?(message: string): void;
  saveEnvironmentChanges(context: ExecutionContext, before: KeyValue[], after: KeyValue[], redactor?: SecretRedactor): void;
  saveToHistory(
    request: Request,
    response: { status: number; statusText: string; time: number } | null,
    timing: RequestTiming | undefined,
    context: ExecutionContext
  ): void;
  refreshHistory(): void;
}

export interface CollectionRunnerOptions {
  delayMs?: number;
  iterations?: number;
  stopOnFailure?: boolean;
  /** Per-run selection of CollectionItem.id values. Omit to run every flattened request. */
  selectedRequestIds?: string[];
}

export interface NormalizedCollectionRunnerOptions {
  delayMs: number;
  iterations: number;
  stopOnFailure: boolean;
}

export interface CollectionRunListEntry {
  id: string;
  name: string;
  method: string;
  folderPath: string;
  request: Request;
}

export interface CollectionRunSelectionTotals {
  collectionTotal: number;
  selectedTotal: number;
}

interface CollectionRequestRunResult {
  name: string;
  method: Request['method'];
  url: string;
  status: number;
  statusText: string;
  time: number;
  error: string | null;
  response: Response | null;
  failed: boolean;
  tests: ScriptTestResult[];
}

export const DEFAULT_COLLECTION_RUNNER_OPTIONS: NormalizedCollectionRunnerOptions = {
  delayMs: 0,
  iterations: 1,
  stopOnFailure: false,
};

export const MAX_COLLECTION_RUNNER_DELAY_MS = 60000;
export const MAX_COLLECTION_RUNNER_ITERATIONS = 100;

export function normalizeCollectionRunnerOptions(options: CollectionRunnerOptions = {}): NormalizedCollectionRunnerOptions {
  return {
    delayMs: normalizeRunnerInteger(options.delayMs, DEFAULT_COLLECTION_RUNNER_OPTIONS.delayMs, 0, MAX_COLLECTION_RUNNER_DELAY_MS),
    iterations: normalizeRunnerInteger(options.iterations, DEFAULT_COLLECTION_RUNNER_OPTIONS.iterations, 1, MAX_COLLECTION_RUNNER_ITERATIONS),
    stopOnFailure: options.stopOnFailure === true,
  };
}

function normalizeRunnerInteger(value: unknown, fallback: number, min: number, max: number): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) { return fallback; }
  return Math.min(max, Math.max(min, Math.floor(numeric)));
}

function isWebSocketCollectionRequest(request: Pick<Request, 'requestType' | 'url'>): boolean {
  return request.requestType === 'websocket' || /^wss?:\/\//i.test(request.url || '');
}

export function getCollectionRunMethodLabel(request: Pick<Request, 'requestType' | 'method' | 'url'>): string {
  if (isWebSocketCollectionRequest(request)) {
    return 'WS';
  }
  return String(request.method || 'GET').toUpperCase();
}

/** Flatten nested folders in collection-tree order. Identity is CollectionItem.id. */
export function flattenCollectionRunEntries(items: CollectionItem[]): CollectionRunListEntry[] {
  const requests: CollectionRunListEntry[] = [];
  const collect = (list: CollectionItem[], folderPath: string): void => {
    for (const item of list) {
      if (item.type === 'request' && item.request) {
        requests.push({
          id: item.id,
          name: item.name,
          method: getCollectionRunMethodLabel(item.request),
          folderPath,
          request: item.request,
        });
      } else if (item.type === 'folder' && item.children) {
        const nextPath = folderPath ? `${folderPath} / ${item.name}` : item.name;
        collect(item.children, nextPath);
      }
    }
  };
  collect(items, '');
  return requests;
}

/** Keep original flatten order; unknown ids are ignored. */
export function filterCollectionRunEntriesBySelection(
  entries: CollectionRunListEntry[],
  selectedRequestIds?: string[] | null
): CollectionRunListEntry[] {
  if (selectedRequestIds == null) {
    return entries.slice();
  }
  const selected = new Set(
    selectedRequestIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
  );
  return entries.filter((entry) => selected.has(entry.id));
}

export class CollectionRunner {
  private collectionRunAbort = false;
  private activeRunId = 0;
  private runningRunId: number | null = null;
  private stoppedRunIds = new Set<number>();
  private currentCollectionRequest: SendHandle | null = null;
  private currentCollectionPreparationAbort: AbortController | null = null;
  private currentCollectionDelayCancel: (() => void) | null = null;
  private lastCollectionRunRequests: Array<{ name: string; request: Request }> = [];
  private lastCollectionRunName: string | null = null;
  private lastCollectionRunBaseName: string | null = null;
  private lastCollectionRunOptions: NormalizedCollectionRunnerOptions = { ...DEFAULT_COLLECTION_RUNNER_OPTIONS };
  private lastCollectionRunReport: CollectionRunReport | null = null;

  constructor(
    private readonly httpService: HttpService,
    private readonly host: CollectionRunnerHost
  ) {}

  async runCollection(name: string, items: CollectionItem[], options: CollectionRunnerOptions = {}): Promise<void> {
    const allEntries = flattenCollectionRunEntries(items);
    const selectedEntries = filterCollectionRunEntriesBySelection(allEntries, options.selectedRequestIds);
    if (selectedEntries.length === 0) {
      this.host.showInformationMessage?.(LocalizationService.t('info.noRequestsToRun'));
      return;
    }
    this.lastCollectionRunBaseName = name;
    await this.runCollectionRequests(
      name,
      selectedEntries.map((entry) => ({ name: entry.name, request: entry.request })),
      options,
      {
        collectionTotal: allEntries.length,
        selectedTotal: selectedEntries.length,
      }
    );
  }

  async rerunFailed(failedIndices: number[]): Promise<void> {
    const validIndices = Array.from(new Set(failedIndices.filter((index) => Number.isInteger(index) && index >= 0)));
    if (validIndices.length === 0 || this.lastCollectionRunRequests.length === 0) {
      return;
    }

    const requests = validIndices
      .map((index) => this.lastCollectionRunRequests[index])
      .filter((entry): entry is { name: string; request: Request } => !!entry);

    if (requests.length === 0) {
      return;
    }

    const baseName = this.lastCollectionRunBaseName ?? this.lastCollectionRunName ?? LocalizationService.t('panel.collectionRun');
    const runName = LocalizationService.t('panel.rerunFailedCollectionLabel', {
      name: baseName,
    });
    await this.runCollectionRequests(runName, requests, {
      ...this.lastCollectionRunOptions,
      iterations: 1,
    });
  }

  stop(): void {
    this.collectionRunAbort = true;
    this.stoppedRunIds.add(this.activeRunId);
    this.currentCollectionRequest?.abort();
    this.currentCollectionPreparationAbort?.abort();
    this.currentCollectionPreparationAbort = null;
    this.currentCollectionDelayCancel?.();
    this.currentCollectionDelayCancel = null;
  }

  /** 중지 요청을 받은 실행은 마지막 요청을 정리하는 중이어도 끝난 것으로 본다. */
  isRunning(): boolean {
    return this.runningRunId !== null && !this.isRunStopped(this.runningRunId);
  }

  reset(): void {
    this.stop();
    this.runningRunId = null;
    ++this.activeRunId;
    this.stoppedRunIds.clear();
    this.lastCollectionRunRequests = [];
    this.lastCollectionRunName = null;
    this.lastCollectionRunBaseName = null;
    this.lastCollectionRunReport = null;
  }

  buildLastRunReport(format: 'json' | 'markdown'): { content: string; defaultName: string } | null {
    if (!this.lastCollectionRunReport || this.lastCollectionRunReport.results.length === 0) {
      return null;
    }
    const baseSlug = (this.lastCollectionRunReport.name || 'collection-run')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'collection-run';
    return {
      content: format === 'markdown'
        ? formatCollectionRunReportMarkdown(this.lastCollectionRunReport)
        : formatCollectionRunReportJson(this.lastCollectionRunReport),
      defaultName: format === 'markdown' ? `${baseSlug}-report.md` : `${baseSlug}-report.json`,
    };
  }

  private async runCollectionRequests(
    name: string,
    requests: Array<{ name: string; request: Request }>,
    rawOptions: CollectionRunnerOptions = {},
    selectionTotals?: CollectionRunSelectionTotals
  ): Promise<void> {
    this.stop();
    const runId = ++this.activeRunId;
    const context = this.host.captureExecutionContext();
    if (!this.host.isExecutionContextCurrent(context)) { return; }
    this.stoppedRunIds.clear();
    this.collectionRunAbort = false;
    this.runningRunId = runId;
    try {
      await this.executeCollectionRun(runId, context, name, requests, rawOptions, selectionTotals);
    } finally {
      if (this.runningRunId === runId) { this.runningRunId = null; }
    }
  }

  private async executeCollectionRun(
    runId: number,
    context: ExecutionContext,
    name: string,
    requests: Array<{ name: string; request: Request }>,
    rawOptions: CollectionRunnerOptions,
    selectionTotals?: CollectionRunSelectionTotals
  ): Promise<void> {
    this.currentCollectionRequest = null;
    this.currentCollectionDelayCancel = null;
    const options = normalizeCollectionRunnerOptions(rawOptions);
    this.lastCollectionRunOptions = options;
    this.lastCollectionRunName = name;
    requests = requests.map(({ name: requestName, request }) => ({
      name: requestName,
      request: {
        ...request,
        headers: cloneKeyValues(request.headers ?? []),
        params: cloneAllKeyValues(request.params ?? []),
        pathVariableOverrides: request.pathVariableOverrides?.map(override => ({ ...override })),
        formData: cloneFormDataFields(request.formData ?? []),
        auth: JSON.parse(JSON.stringify(request.auth ?? { type: 'none' })),
        scripts: request.scripts ? { ...request.scripts } : undefined,
      },
    }));
    this.lastCollectionRunRequests = requests;
    const collectionTotal = selectionTotals?.collectionTotal ?? requests.length;
    const selectedTotal = selectionTotals?.selectedTotal ?? requests.length;
    this.host.postMessage({
      type: MessageType.RunCollectionStart,
      runId,
      name,
      total: requests.length,
      collectionTotal,
      selectedTotal,
      totalRuns: requests.length * options.iterations,
      iterations: options.iterations,
      delayMs: options.delayMs,
      stopOnFailure: options.stopOnFailure,
    });

    let vars = this.host.getActiveVariables();
    const startTime = Date.now();
    const report: CollectionRunReport = {
      name,
      startedAt: new Date(startTime).toISOString(),
      totalTimeMs: 0,
      total: requests.length,
      collectionTotal,
      selectedTotal,
      iterations: options.iterations,
      passed: 0,
      failed: 0,
      skipped: 0,
      stopped: false,
      stoppedOnFailure: false,
      results: [],
    };
    this.lastCollectionRunReport = report;
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    let completedRuns = 0;
    let stoppedOnFailure = false;
    const totalRuns = requests.length * options.iterations;

    runLoop:
    for (let iterationIndex = 0; iterationIndex < options.iterations; iterationIndex++) {
      for (let requestIndex = 0; requestIndex < requests.length; requestIndex++) {
        if (this.isRunStopped(runId) || !this.host.isExecutionContextCurrent(context)) { break runLoop; }

        const runIndex = completedRuns;
        const result = await this.executeCollectionRequest({
          runId,
          runIndex,
          requestIndex,
          totalRequests: requests.length,
          totalRuns,
          iteration: iterationIndex + 1,
          totalIterations: options.iterations,
          entry: requests[requestIndex],
          vars,
          context,
        });
        if (!result || this.isRunStopped(runId) || !this.host.isExecutionContextCurrent(context)) { break runLoop; }
        vars = result.vars;
        completedRuns++;
        if (result.result.failed) { failed++; } else { passed++; }

        report.results.push({
          index: runIndex,
          requestIndex,
          iteration: iterationIndex + 1,
          name: result.result.name,
          method: result.result.method,
          url: result.result.url,
          status: result.result.status,
          statusText: result.result.statusText,
          time: result.result.time,
          failed: result.result.failed,
          error: result.result.error,
          tests: result.result.tests.map((test) => ({ ...test })),
        });
        report.passed = passed;
        report.failed = failed;
        report.skipped = skipped;
        report.totalTimeMs = Date.now() - startTime;

        const progressContentType = String(result.result.response?.headers?.['content-type'] || result.result.response?.headers?.['Content-Type'] || '');
        const webviewResponse = result.result.response && result.result.response.bodyBase64 && HttpService.isBinaryContentType(progressContentType)
          ? { ...result.result.response, body: '' }
          : result.result.response;

        this.host.postMessage({
          type: MessageType.RunCollectionProgress,
          index: runIndex,
          requestIndex,
          total: requests.length,
          totalRuns,
          iteration: iterationIndex + 1,
          totalIterations: options.iterations,
          name: result.result.name,
          method: result.result.method,
          url: result.result.url,
          status: result.result.status,
          statusText: result.result.statusText,
          time: result.result.time,
          error: result.result.error,
          requestFailed: result.result.failed,
          tests: result.result.tests,
          response: webviewResponse,
          passed,
          failed,
          skipped,
        });

        if (result.result.failed && options.stopOnFailure) {
          stoppedOnFailure = true;
          skipped = totalRuns - completedRuns;
          break runLoop;
        }

        if (completedRuns < totalRuns && options.delayMs > 0) {
          this.host.postMessage({
            type: 'runCollectionStatus',
            phase: 'delay',
            index: runIndex,
            requestIndex,
            total: requests.length,
            totalRuns,
            iteration: iterationIndex + 1,
            totalIterations: options.iterations,
            name: result.result.name,
            method: result.result.method,
            delayMs: options.delayMs,
          });
          try {
            await this.waitForCollectionRunnerDelay(options.delayMs, runId);
          } catch (err: unknown) {
            if (this.isRunStopped(runId)) { break runLoop; }
            throw err;
          }
        }
      }
    }

    if (runId === this.activeRunId && this.host.isExecutionContextCurrent(context)) {
      report.passed = passed;
      report.failed = failed;
      report.skipped = skipped;
      report.totalTimeMs = Date.now() - startTime;
      report.stopped = this.stoppedRunIds.has(runId);
      report.stoppedOnFailure = stoppedOnFailure;
      this.host.postMessage({
        type: MessageType.RunCollectionDone,
        total: requests.length,
        collectionTotal,
        selectedTotal,
        totalRuns,
        passed,
        failed,
        skipped,
        time: Date.now() - startTime,
        stopped: this.stoppedRunIds.has(runId),
        stoppedOnFailure,
        iterations: options.iterations,
        delayMs: options.delayMs,
        stopOnFailure: options.stopOnFailure,
      });
      this.stoppedRunIds.delete(runId);
      this.collectionRunAbort = false;
    }
  }

  private async executeCollectionRequest(input: {
    runId: number;
    runIndex: number;
    requestIndex: number;
    totalRequests: number;
    totalRuns: number;
    iteration: number;
    totalIterations: number;
    entry: { name: string; request: Request };
    vars: KeyValue[];
    context: ExecutionContext;
  }): Promise<{ result: CollectionRequestRunResult; vars: KeyValue[] } | null> {
    let vars = input.vars;
    const sourceVariables = vars.map((variable) => ({ ...variable }));
    let redactor = new SecretRedactor([]);
    const { name: reqName, request: req } = input.entry;
    const settings = normalizeRequestSettings(req);
    const scripts = normalizeScripts(req.scripts);
    const sourceDefaults = settings.skipDefaultHeaders ? [] : this.host.getDefaultHeaders().map((header) => ({ ...header }));
    const initialMethod = normalizeMethod(req.method);
    const initialBodyType = normalizeBodyType(req.bodyType);
    const requestStartedAt = Date.now();
    let progressMethod = initialMethod;
    let progressUrl = req.url;
    let historyRequest: Request | null = null;
    let requestState = createScriptableRequest({
      method: initialMethod,
      url: req.url,
      headers: RequestBodyService.withDefaultContentType(req.headers ?? [], initialBodyType),
      params: req.params ?? [],
      body: req.body ?? '',
      bodyType: initialBodyType,
      formData: req.formData ?? [],
      binaryFilePath: req.binaryFilePath ?? '',
      auth: req.auth ?? { type: 'none' },
    });

    let response: Response | null = null;
    let error: string | null = null;
    let status = 0;
    let statusText = '';
    let time = 0;
    let tests: ScriptTestResult[] = [];
    const isStopped = () => this.isRunStopped(input.runId) || !this.host.isExecutionContextCurrent(input.context);
    const preparationAbort = new AbortController();

    try {
      if (isStopped()) { return null; }
      this.currentCollectionPreparationAbort = preparationAbort;
      if (isWebSocketCollectionRequest(req)) {
        throw new Error(LocalizationService.t('panel.runnerWebSocketUnsupported'));
      }
      if (isScriptExecutionBlocked(scripts, settings)) {
        throw new Error(LocalizationService.t('panel.importedScriptsBlocked'));
      }
      if (this.host.resolveSecretVariables) {
        const resolved = await this.host.resolveSecretVariables(input.context, sourceVariables,
          requestVariableTexts({ ...requestState, pathVariableOverrides: req.pathVariableOverrides }, sourceDefaults),
          !settings.disableScripts && !!(scripts.preRequest.trim() || scripts.test.trim()));
        if (isStopped()) { return null; }
        vars = resolved.variables;
        redactor = resolved.redactor;
      }
      if (!settings.disableScripts) {
        const preRequestResult = ScriptRunner.runPreRequest(scripts, requestState, vars, this.host.getScriptTimeoutMs());
        requestState = preRequestResult.request;
        if (hasEnvironmentChanges(vars, preRequestResult.envVariables)) {
          this.host.saveEnvironmentChanges(input.context, vars, preRequestResult.envVariables, redactor);
        }
        vars = preRequestResult.envVariables;
      }

      const prepared = await prepareExecutableRequest({
        signal: preparationAbort.signal,
        requestState,
        initialMethod,
        pathVariableOverrides: req.pathVariableOverrides,
        sourceDefaults,
        vars,
        settings,
        redactor,
        rejectWebSocketUrl: true,
        onBeforePrepareBody: ({ method: preparedMethod, url: preparedUrl }) => {
          progressMethod = preparedMethod;
          progressUrl = redactor.mask(preparedUrl);
        },
      });
      if (!prepared.ok) {
        throw new Error(prepared.errorMessage);
      }
      if (isStopped()) { return null; }

      const { method, bodyType, url, preparedBody, credentialHeaderNames, executedRequest } = prepared;
      historyRequest = prepared.historySnapshot;

      const totalAttempts = Math.max(1, settings.retryCount + 1);
      const deadline = new RequestDeadline(settings.timeout);
      let sseStarted = false;
      const publishSseUpdate = (update: SseStreamUpdate) => {
        if (update.phase === 'started') { sseStarted = true; }
        const current = input.runId === this.activeRunId && this.host.isExecutionContextCurrent(input.context);
        if (!current || (update.phase !== 'ended' && isStopped())) { return; }
        this.host.postMessage({
          type: MessageType.RunCollectionSseUpdate,
          runId: input.runId,
          index: input.runIndex,
          requestIndex: input.requestIndex,
          iteration: input.iteration,
          name: redactor.mask(reqName),
          update,
        });
      };
      for (let attempt = 0; attempt <= settings.retryCount; attempt++) {
        if (isStopped()) {
          throw new Error('Request was canceled');
        }
        deadline.throwIfExpired();

        this.host.postMessage({
          type: 'runCollectionStatus',
          phase: 'sending',
          index: input.runIndex,
          requestIndex: input.requestIndex,
          total: input.totalRequests,
          totalRuns: input.totalRuns,
          iteration: input.iteration,
          totalIterations: input.totalIterations,
          name: reqName,
          method,
          attempt: attempt + 1,
          totalAttempts,
        });

        const handle = this.httpService.send(
          method,
          url,
          preparedBody.headers,
          preparedBody.data,
          {
            timeoutSec: settings.timeout,
            deadline,
            allowInsecureHttps: this.resolveAllowInsecureHttps(settings.tlsValidation),
            followRedirects: settings.followRedirects,
            credentialHeaderNames,
            maxResponseSizeBytes: settings.maxResponseSizeKb > 0 ? settings.maxResponseSizeKb * 1024 : 0,
            stopAfterHeaders: settings.stopAfterHeaders,
            onSseUpdate: publishSseUpdate,
          }
        );
        this.currentCollectionRequest = handle;
        if (isStopped()) { handle.abort(); }

        try {
          response = await handle.promise;
          if (this.currentCollectionRequest === handle) { this.currentCollectionRequest = null; }
        } catch (err: unknown) {
          if (this.currentCollectionRequest === handle) { this.currentCollectionRequest = null; }
          if (isStopped() || sseStarted || getSseSnapshot(err) || err instanceof RequestTimeoutError || attempt >= settings.retryCount) {
            throw err;
          }
          this.host.postMessage({
            type: 'runCollectionStatus',
            phase: 'retry',
            index: input.runIndex,
            requestIndex: input.requestIndex,
            total: input.totalRequests,
            totalRuns: input.totalRuns,
            iteration: input.iteration,
            totalIterations: input.totalIterations,
            name: reqName,
            method,
            attempt: attempt + 2,
            totalAttempts,
            retryDelayMs: settings.retryDelayMs,
          });
          await this.waitForCollectionRetryDelay(settings.retryDelayMs, input.runId, deadline);
          continue;
        }

        if (isStopped()) { return null; }

        if (response && !sseStarted && !getSseSnapshot(response) && attempt < settings.retryCount && shouldRetryResponse(response.status)) {
          this.host.postMessage({
            type: 'runCollectionStatus',
            phase: 'retry',
            index: input.runIndex,
            requestIndex: input.requestIndex,
            total: input.totalRequests,
            totalRuns: input.totalRuns,
            iteration: input.iteration,
            totalIterations: input.totalIterations,
            name: reqName,
            method,
            attempt: attempt + 2,
            totalAttempts,
            retryDelayMs: settings.retryDelayMs,
          });
          await this.waitForCollectionRetryDelay(settings.retryDelayMs, input.runId, deadline);
          response = null;
          continue;
        }

        break;
      }

      if (!response) {
        throw new Error('Request did not produce a response.');
      }
      if (isStopped()) { return null; }
      deadline.throwIfExpired();
      status = response.status;
      statusText = response.statusText;
      time = response.time;

      if (!settings.disableScripts) {
        const testResult = ScriptRunner.runTests(scripts, executedRequest, response, vars, this.host.getScriptTimeoutMs());
        if (hasEnvironmentChanges(vars, testResult.envVariables)) {
          this.host.saveEnvironmentChanges(input.context, vars, testResult.envVariables, redactor);
        }
        vars = testResult.envVariables;
        // 결과는 화면과 내보낸 보고서에 그대로 남으므로 단일 실행과 같은 규칙으로 비밀값을 가린다.
        tests = testResult.result.tests.map((test) => ({
          name: redactor.mask(test.name),
          passed: test.passed,
          ...(test.error ? { error: redactor.mask(test.error) } : {}),
        }));
        const failedTests = tests.filter((test) => !test.passed).length;
        if (failedTests > 0) {
          error = `Tests failed: ${failedTests}`;
        }
      }
    } catch (err: unknown) {
      if (isStopped()) { return null; }
      const partial = getSseSnapshot(err);
      if (partial) {
        response = {
          status: partial.status,
          statusText: partial.statusText,
          headers: partial.headers,
          body: partial.rawBody,
          bodyBase64: partial.rawBodyBase64,
          size: partial.decodedBytes,
          time: partial.time,
          sse: partial,
        };
        status = partial.status;
        statusText = partial.statusText;
        time = partial.time;
      } else if (err instanceof RequestTimeoutError) { response = null; }
      error = secretDiagnostic(err, redactor);
    } finally {
      if (this.currentCollectionPreparationAbort === preparationAbort) {
        this.currentCollectionPreparationAbort = null;
      }
      if (input.runId === this.activeRunId) { this.currentCollectionRequest = null; }
      if (!isStopped() && settings.saveToHistory && historyRequest) {
        this.host.saveToHistory(
          historyRequest,
          response && (!getSseSnapshot(response) || getSseSnapshot(response)!.state === 'completed')
            ? { status: response.status, statusText: response.statusText, time: response.time } : null,
          createRequestTiming(requestStartedAt),
          input.context
        );
        this.host.refreshHistory();
      }
    }

    return {
      vars: this.host.resolveSecretVariables ? reprotectScriptVariables(vars, sourceVariables, redactor) : vars,
      result: {
        name: reqName,
        method: progressMethod,
        url: progressUrl,
        status,
        statusText,
        time,
        error,
        response,
        // 테스트를 작성했다면 그 결과가 기준이다. 404를 기대한 테스트가 통과하면 성공이며,
        // 테스트가 없을 때만 HTTP 상태로 판단한다. 전송·스크립트 오류는 항상 실패다.
        failed: !!error || (tests.length === 0 && status >= 400),
        tests,
      },
    };
  }

  private async waitForCollectionRetryDelay(ms: number, runId: number, deadline: RequestDeadline): Promise<void> {
    deadline.throwIfExpired();
    // Node 타이머는 소수를 절삭하므로 남은 예산까지 기다릴 때는 올림한다.
    await this.waitForCancelableDelay(Math.ceil(Math.min(ms, deadline.remainingMs())), runId);
    deadline.throwIfExpired();
  }

  private async waitForCollectionRunnerDelay(ms: number, runId: number): Promise<void> {
    await this.waitForCancelableDelay(ms, runId);
  }

  private async waitForCancelableDelay(ms: number, runId: number): Promise<void> {
    if (ms <= 0) { return; }

    let delayCancel: (() => void) | null = null;
    try {
      await createCancelableDelay(ms, (cancel) => {
        if (cancel) {
          delayCancel = cancel;
          this.currentCollectionDelayCancel = cancel;
        } else if (this.currentCollectionDelayCancel === delayCancel) {
          this.currentCollectionDelayCancel = null;
        }
      });
    } finally {
      if (this.currentCollectionDelayCancel === delayCancel) {
        this.currentCollectionDelayCancel = null;
      }
    }

    if (this.isRunStopped(runId)) {
      throw new Error('Request was canceled');
    }
  }

  private isRunStopped(runId: number): boolean {
    return runId !== this.activeRunId || this.stoppedRunIds.has(runId);
  }

  private resolveAllowInsecureHttps(tlsValidation: Request['tlsValidation']): boolean {
    if (tlsValidation === 'insecure') { return true; }
    if (tlsValidation === 'strict') { return false; }
    return this.host.getAllowInsecureCertificates();
  }
}
