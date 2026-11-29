import { ScriptTestResult } from '../../models/types';

export interface CollectionRunReportResult {
  index: number;
  requestIndex: number;
  iteration: number;
  name: string;
  method: string;
  url: string;
  status: number;
  statusText: string;
  time: number;
  failed: boolean;
  error: string | null;
  tests: ScriptTestResult[];
}

export interface CollectionRunReport {
  name: string;
  startedAt: string;
  totalTimeMs: number;
  total: number;
  collectionTotal: number;
  selectedTotal: number;
  iterations: number;
  passed: number;
  failed: number;
  skipped: number;
  stopped: boolean;
  stoppedOnFailure: boolean;
  results: CollectionRunReportResult[];
}

const SENSITIVE_QUERY_PARAM_PATTERN = /^(?:access_?token|api_?key|apikey|auth|authorization|bearer|client_secret|credential|key|pass(?:word|wd)?|private_?key|pwd|secret|session(?:_?id)?|sig(?:nature)?|token|x[-_]api[-_]key)$/i;

/**
 * 실행 보고서 내보내기 전에 URL의 userinfo와 민감 쿼리 파라미터를 마스킹한다.
 * Authorization/Cookie 등 원시 요청·응답 헤더와 본문은 보고서 스키마에 포함하지 않는다.
 */
export function redactRunnerReportUrl(rawUrl: string): string {
  const input = String(rawUrl ?? '').trim();
  if (!input) { return ''; }

  const hashIndex = input.indexOf('#');
  const withoutHash = hashIndex >= 0 ? input.slice(0, hashIndex) : input;
  const fragment = hashIndex >= 0 ? input.slice(hashIndex) : '';
  const queryIndex = withoutHash.indexOf('?');
  let basePart = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
  const queryPart = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : '';

  basePart = basePart.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^/@\s]+)@/i, '$1[redacted]@');

  if (!queryPart) {
    return `${basePart}${fragment}`;
  }

  const sanitizedPairs = queryPart.split('&').map((segment) => {
    const eqIndex = segment.indexOf('=');
    if (eqIndex < 0) {
      return segment;
    }
    const rawKey = segment.slice(0, eqIndex);
    const rawVal = segment.slice(eqIndex + 1);
    let decodedKey = rawKey;
    try {
      decodedKey = decodeURIComponent(rawKey.replace(/\+/g, ' '));
    } catch {
      decodedKey = rawKey;
    }
    if (SENSITIVE_QUERY_PARAM_PATTERN.test(decodedKey.trim()) && !/^\{\{[^}]+\}\}$/.test(rawVal)) {
      return `${rawKey}=[redacted]`;
    }
    return segment;
  });

  return `${basePart}?${sanitizedPairs.join('&')}${fragment}`;
}

export function formatCollectionRunReportJson(report: CollectionRunReport): string {
  const sanitized: CollectionRunReport = {
    ...report,
    results: report.results.map((entry) => ({
      ...entry,
      url: redactRunnerReportUrl(entry.url),
      tests: entry.tests.map((test) => ({ ...test })),
    })),
  };
  return JSON.stringify(sanitized, null, 2);
}

function escapeMdCell(value: string): string {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function formatCollectionRunReportMarkdown(report: CollectionRunReport): string {
  const lines: string[] = [];
  lines.push(`# Collection Run Report: ${report.name}`);
  lines.push('');
  lines.push(`- **Started At:** ${report.startedAt}`);
  lines.push(`- **Total Time:** ${report.totalTimeMs} ms`);
  lines.push(`- **Iterations:** ${report.iterations}`);
  lines.push(`- **Requests (Selected / Total):** ${report.selectedTotal} / ${report.collectionTotal}`);
  lines.push(`- **Summary:** Passed ${report.passed}, Failed ${report.failed}, Skipped ${report.skipped}`);
  if (report.stopped) {
    lines.push('- **Status:** Stopped early');
  } else if (report.stoppedOnFailure) {
    lines.push('- **Status:** Stopped on failure');
  }
  lines.push('');
  lines.push('| # | Iter | Method | Request | Status | Duration | Assertions | Outcome |');
  lines.push('| ---: | ---: | --- | --- | --- | ---: | --- | --- |');

  for (const entry of report.results) {
    const totalTests = entry.tests.length;
    const passedTests = entry.tests.filter((t) => t.passed).length;
    const assertionsSummary = totalTests > 0 ? `${passedTests}/${totalTests}` : '-';
    const statusDisplay = entry.status > 0
      ? `${entry.status}${entry.statusText ? ` ${entry.statusText}` : ''}`
      : 'ERR';
    const outcome = entry.failed ? 'FAIL' : 'PASS';
    lines.push(
      `| ${entry.index + 1} | ${entry.iteration} | ${escapeMdCell(entry.method)} | ${escapeMdCell(entry.name)} | ${escapeMdCell(statusDisplay)} | ${entry.time} ms | ${assertionsSummary} | ${outcome} |`
    );
  }

  const detailedEntries = report.results.filter((entry) => entry.error || entry.tests.length > 0);
  if (detailedEntries.length > 0) {
    lines.push('');
    lines.push('## Details & Assertions');
    for (const entry of detailedEntries) {
      lines.push('');
      lines.push(`### ${entry.index + 1}. [Iter ${entry.iteration}] ${entry.method} ${entry.name}`);
      lines.push(`- **URL:** \`${redactRunnerReportUrl(entry.url)}\``);
      if (entry.error) {
        lines.push(`- **Failure Diagnostic:** ${entry.error}`);
      }
      if (entry.tests.length > 0) {
        lines.push('- **Assertions:**');
        for (const test of entry.tests) {
          const badge = test.passed ? 'PASS' : 'FAIL';
          const errSuffix = !test.passed && test.error ? ` — \`${test.error}\`` : '';
          lines.push(`  - [${badge}] ${test.name}${errSuffix}`);
        }
      }
    }
  }

  return `${lines.join('\n')}\n`;
}
