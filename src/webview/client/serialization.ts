import type {
  AuthConfigEntry,
  FormDataEntry,
  KeyValueEntry,
  RequestSettingsFields,
  ScriptsConfigEntry,
  TabData,
} from './types';

function createFallbackFieldId(): string {
  return 'fd_' + Math.random().toString(36).slice(2, 10);
}

export function cloneKvList(items: unknown): KeyValueEntry[] {
  if (!Array.isArray(items)) return [];
  return items.map((item) => {
    if (!item || typeof item !== 'object') {
      return { key: '', value: '', enabled: true };
    }
    return Object.assign({}, item as KeyValueEntry);
  });
}

export function cloneFormDataList(items: unknown, regenerateIds = false): FormDataEntry[] {
  if (!Array.isArray(items)) return [];
  return items
    .filter((field): field is Partial<FormDataEntry> => !!field && typeof field === 'object')
    .map((field) => {
      const cloned: FormDataEntry = {
        id: !regenerateIds && typeof field.id === 'string' && field.id ? field.id : createFallbackFieldId(),
        key: String(field.key || ''),
        value: String(field.value || ''),
        enabled: field.enabled !== false,
        type: field.type === 'file' ? 'file' : 'text',
      };
      return cloned;
    });
}

export function cloneAuthConfig(auth: unknown): AuthConfigEntry {
  if (!auth || typeof auth !== 'object') return { type: 'none' };
  try {
    return JSON.parse(JSON.stringify(auth)) as AuthConfigEntry;
  } catch {
    return { type: 'none' };
  }
}

export function cloneScriptsConfig(scripts: unknown): ScriptsConfigEntry {
  if (!scripts || typeof scripts !== 'object') return { preRequest: '', test: '' };
  const candidate = scripts as Partial<ScriptsConfigEntry>;
  return {
    preRequest: typeof candidate.preRequest === 'string' ? candidate.preRequest : '',
    test: typeof candidate.test === 'string' ? candidate.test : '',
  };
}

export function getFileName(filePath: string): string {
  const normalized = String(filePath || '').replace(/\\/g, '/');
  const parts = normalized.split('/');
  return parts[parts.length - 1] || normalized;
}

export function collectKv(container: ParentNode | null | undefined): KeyValueEntry[] {
  if (!container) return [];
  const arr: KeyValueEntry[] = [];
  container.querySelectorAll('.kv-row').forEach((row) => {
    const htmlRow = row as HTMLElement;
    if (htmlRow.dataset?.auto) return;
    const cb = row.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const inputs = row.querySelectorAll<HTMLInputElement>('input[type="text"],input[type="password"]');
    if (inputs[0]?.value) {
      arr.push({
        key: inputs[0].value,
        value: inputs[1]?.value || '',
        enabled: cb?.checked !== false,
      });
    }
  });
  return arr;
}

export function collectAllKv(container: ParentNode | null | undefined): KeyValueEntry[] {
  if (!container) return [];
  const arr: KeyValueEntry[] = [];
  container.querySelectorAll('.kv-row').forEach((row) => {
    const cb = row.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const inputs = row.querySelectorAll<HTMLInputElement>('input[type="text"],input[type="password"]');
    if (inputs[0]?.value) {
      arr.push({
        key: inputs[0].value,
        value: inputs[1]?.value || '',
        enabled: cb?.checked !== false,
      });
    }
  });
  return arr;
}

export function collectFormData(container: ParentNode | null | undefined): FormDataEntry[] {
  if (!container) return [];
  const arr: FormDataEntry[] = [];
  container.querySelectorAll('.formdata-row').forEach((row) => {
    const htmlRow = row as HTMLElement;
    const cb = row.querySelector<HTMLInputElement>('.js-formdata-enabled, input[type="checkbox"]');
    const key = row.querySelector<HTMLInputElement>('.js-formdata-key')?.value || '';
    const value = row.querySelector<HTMLInputElement>('.js-formdata-value')?.value || '';
    const rawType = row.querySelector<HTMLSelectElement>('.js-formdata-type')?.value || 'text';
    if (!key && !value) return;
    let rowId = htmlRow.dataset?.rowId || '';
    if (!rowId) {
      rowId = createFallbackFieldId();
      if (htmlRow.dataset) {
        htmlRow.dataset.rowId = rowId;
      }
    }
    arr.push({
      id: rowId,
      key,
      value,
      enabled: cb?.checked !== false,
      type: rawType === 'file' ? 'file' : 'text',
    });
  });
  return arr;
}

export function parseBulkKeyValueText(text: string, target: 'headers' | 'params'): KeyValueEntry[] {
  const source = String(text || '').trim();
  if (!source) return [];
  if (target === 'params') {
    let query = source;
    const question = query.indexOf('?');
    if (question >= 0) query = query.substring(question + 1);
    if (query.indexOf('&') >= 0 && query.indexOf('\n') < 0) {
      return query
        .split('&')
        .filter(Boolean)
        .map((part) => {
          const eqIndex = part.indexOf('=');
          if (eqIndex < 0) {
            return { key: decodeURIComponent(part), value: '', enabled: true };
          }
          return {
            key: decodeURIComponent(part.substring(0, eqIndex).replace(/\+/g, ' ')),
            value: decodeURIComponent(part.substring(eqIndex + 1).replace(/\+/g, ' ')),
            enabled: true,
          };
        })
        .filter((item) => !!item.key);
    }
  }

  return source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((rawLine) => {
      let line = rawLine;
      if (target === 'headers' && /^-H\s+/i.test(line)) {
        line = line.replace(/^-H\s+/i, '').replace(/^['"]|['"]$/g, '');
      }
      let sepIndex = line.indexOf(':');
      if (target === 'params' && (sepIndex < 0 || (line.indexOf('=') >= 0 && line.indexOf('=') < sepIndex))) {
        sepIndex = line.indexOf('=');
      }
      if (sepIndex < 0 && /\t/.test(line)) {
        const parts = line.split(/\t+/);
        return { key: parts.shift() || '', value: parts.join('\t'), enabled: true };
      }
      if (sepIndex < 0) {
        return { key: line, value: '', enabled: true };
      }
      return {
        key: line.substring(0, sepIndex).trim(),
        value: line.substring(sepIndex + 1).trim(),
        enabled: true,
      };
    })
    .filter((item) => !!item.key);
}

export function countEnabledKeyValues(items: KeyValueEntry[] | undefined): number {
  return (items || []).filter((item) => !!item && item.enabled !== false && (item.key || item.value)).length;
}

export function countEnabledFormData(items: FormDataEntry[] | undefined): number {
  return (items || []).filter((item) => !!item && item.enabled !== false && (item.key || item.value)).length;
}

export function buildSaveRequestPayload(
  tab: TabData,
  requestType: 'http' | 'websocket',
  prunedOverrides: KeyValueEntry[],
  settingsSnapshot: RequestSettingsFields,
  requestId?: string
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    type: 'saveRequest',
    requestType,
    method: tab.method,
    url: tab.url,
    headers: tab.headers,
    params: tab.params,
    pathVariableOverrides: prunedOverrides,
    body: tab.body,
    bodyType: tab.bodyType,
    formData: tab.formData || [],
    binaryFilePath: tab.binaryFilePath || '',
    auth: tab.auth,
    scripts: tab.scripts || { preRequest: '', test: '' },
  };
  if (requestId !== undefined) {
    payload.requestId = requestId;
  }
  return Object.assign(payload, settingsSnapshot);
}

export function buildTabSnapshotJson(
  tab: TabData,
  requestType: 'http' | 'websocket',
  prunedOverrides: KeyValueEntry[],
  settingsSnapshot: RequestSettingsFields
): string {
  return JSON.stringify({
    requestType,
    method: tab.method,
    url: tab.url,
    headers: tab.headers,
    params: tab.params,
    pathVariableOverrides: prunedOverrides,
    body: tab.body,
    bodyType: tab.bodyType,
    formData: tab.formData,
    binaryFilePath: tab.binaryFilePath,
    auth: tab.auth,
    scripts: tab.scripts,
    settings: settingsSnapshot,
  });
}

export function isTabStateDirty(
  tab: TabData | null | undefined,
  normalizedOverrides: KeyValueEntry[],
  currentSnapshotJson: string
): boolean {
  if (!tab) return false;
  if (!tab._snapshot) {
    return !!(
      tab.url ||
      (tab.headers || []).some((h) => h.key || h.value) ||
      (tab.params || []).some((p) => p.key || p.value) ||
      normalizedOverrides.length > 0 ||
      tab.body ||
      (tab.formData || []).some((field) => field.key || field.value) ||
      tab.binaryFilePath ||
      tab.scripts?.preRequest ||
      tab.scripts?.test ||
      tab.timeout ||
      tab.followRedirects ||
      tab.saveToHistory === false ||
      (tab.tlsValidation && tab.tlsValidation !== 'default') ||
      tab.maxResponseSizeKb ||
      tab.retryCount ||
      tab.retryDelayMs ||
      tab.stopAfterHeaders ||
      tab.skipDefaultHeaders ||
      tab.disableScripts ||
      tab.scriptsTrusted === false ||
      tab.webSocketKeepAliveEnabled
    );
  }
  return tab._snapshot !== currentSnapshotJson;
}
