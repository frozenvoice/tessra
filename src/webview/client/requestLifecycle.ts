import type { TabData } from './types';

export function normalizeEpochMs(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : null;
}

export function normalizeDurationMs(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.round(num) : null;
}

export function applyResponseTiming(
  tab: TabData | null | undefined,
  msg: { requestStartedAt?: unknown; requestEndedAt?: unknown; durationMs?: unknown } | null | undefined
): void {
  if (!tab || !msg) return;
  const startedAt = normalizeEpochMs(msg.requestStartedAt);
  const endedAt = normalizeEpochMs(msg.requestEndedAt);
  const durationMs = normalizeDurationMs(msg.durationMs);
  if (startedAt !== null) tab.requestStartedAt = startedAt;
  if (endedAt !== null) tab.requestEndedAt = endedAt;
  if (durationMs !== null) {
    tab.durationMs = durationMs;
  } else if (startedAt !== null && endedAt !== null && endedAt >= startedAt) {
    tab.durationMs = endedAt - startedAt;
  }
}

export function clearTabRequestState(tab: TabData | null | undefined): void {
  if (!tab) return;
  tab.loading = false;
  tab.progressVisible = false;
  tab._requestToken = null;
  if (tab._progressTimer) {
    clearTimeout(tab._progressTimer);
    tab._progressTimer = null;
  }
  if (tab._elapsedTimer) {
    clearInterval(tab._elapsedTimer);
    tab._elapsedTimer = null;
  }
}

export function clearAllTabRequestState(tabs: TabData[]): void {
  for (let i = 0; i < tabs.length; i++) {
    clearTabRequestState(tabs[i]);
  }
}

export function syncActiveLoadingElapsedTimer(
  mc: ParentNode | null | undefined,
  tabs: TabData[],
  activeTabId: string | null,
  tab: TabData | null | undefined,
  requestToken?: string | null,
  nowMs?: number
): boolean {
  if (!tab || !tab.loading || (requestToken && tab._requestToken !== requestToken) || tabs.indexOf(tab) < 0) {
    return false;
  }
  if (activeTabId !== tab.id || !mc) {
    return true;
  }
  const loadingDiv = mc.querySelector('.js-loading-summary');
  if (!loadingDiv) {
    return true;
  }
  let timerEl = loadingDiv.querySelector('.js-elapsed-timer');
  if (!timerEl) {
    const doc = (loadingDiv as { ownerDocument?: Document }).ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) return true;
    timerEl = doc.createElement('span');
    timerEl.className = 'elapsed-timer js-elapsed-timer';
    loadingDiv.appendChild(timerEl);
  }
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const elapsed = ((now - (tab.sendTime || now)) / 1000).toFixed(1);
  timerEl.textContent = elapsed + 's';
  return true;
}

export function buildLoadingSummaryElapsedHtml(tab: TabData | null | undefined, nowMs?: number): string {
  if (!tab || !tab.loading || !tab.progressVisible) return '';
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const elapsed = ((now - (tab.sendTime || now)) / 1000).toFixed(1);
  return '<span class="elapsed-timer js-elapsed-timer">' + elapsed + 's</span>';
}
