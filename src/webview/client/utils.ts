import type { KeyValueEntry } from './types';
import {
  mergeParamsFromUrl as mergeQueryParamsFromUrl,
  replaceUrlQuery,
  splitUrlParts as splitUrlQuery,
} from '../../services/urlQuery';

export function isSensitiveKeyName(value: unknown): boolean {
  return /(^|[-_])(authorization|token|secret|password|passwd|pwd|api[-_]?key|session|cookie|access[-_]?token|refresh[-_]?token)([-_]|$)/i.test(
    String(value || '').trim()
  );
}

export function splitUrlParts(rawUrl: unknown): { base: string; query: string; pairs: KeyValueEntry[]; fragment: string } {
  const parts = splitUrlQuery(rawUrl);
  return { ...parts, pairs: parts.pairs.map((pair) => ({ ...pair, enabled: true })) };
}

export function composeUrlWithParams(rawUrl: unknown, params: KeyValueEntry[] | undefined): string {
  return replaceUrlQuery(rawUrl, params || []);
}

export function mergeParamsFromUrl(
  previousUrl: unknown,
  nextUrl: unknown,
  rows: KeyValueEntry[] | undefined
): KeyValueEntry[] {
  return mergeQueryParamsFromUrl(previousUrl, nextUrl, rows || []) as KeyValueEntry[];
}
