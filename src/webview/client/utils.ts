import type { KeyValueEntry } from './types';

export function isSensitiveKeyName(value: unknown): boolean {
  return /(^|[-_])(authorization|token|secret|password|passwd|pwd|api[-_]?key|session|cookie|access[-_]?token|refresh[-_]?token)([-_]|$)/i.test(
    String(value || '').trim()
  );
}

export function encodeQueryComponentPreservingTemplates(value: unknown): string {
  return String(value || '').replace(/\{\{[^{}]+\}\}|[^{}]+/g, (part) => {
    if (part.charAt(0) === '{') return part;
    return encodeURIComponent(part);
  });
}

function safeDecodeQueryComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
}

export function splitUrlParts(rawUrl: unknown): { base: string; pairs: KeyValueEntry[]; fragment: string } {
  const raw = String(rawUrl || '');
  let working = raw;
  let fragment = '';
  const hashIndex = working.indexOf('#');
  if (hashIndex >= 0) {
    fragment = working.substring(hashIndex);
    working = working.substring(0, hashIndex);
  }
  let base = working;
  let query = '';
  const questionIndex = working.indexOf('?');
  if (questionIndex >= 0) {
    base = working.substring(0, questionIndex);
    query = working.substring(questionIndex + 1);
  }
  const pairs = query
    .split('&')
    .filter((part) => part.length > 0)
    .map((part) => {
      const eqIndex = part.indexOf('=');
      if (eqIndex < 0) {
        return { key: safeDecodeQueryComponent(part), value: '', enabled: true };
      }
      return {
        key: safeDecodeQueryComponent(part.substring(0, eqIndex)),
        value: safeDecodeQueryComponent(part.substring(eqIndex + 1)),
        enabled: true,
      };
    });
  return { base, pairs, fragment };
}

export function composeUrlWithParams(rawUrl: unknown, params: KeyValueEntry[] | undefined): string {
  const parts = splitUrlParts(rawUrl);
  const active = (params || []).filter((item) => !!item && item.enabled !== false && !!item.key);
  let next = parts.base;
  if (active.length > 0) {
    next +=
      '?' +
      active
        .map((item) => encodeQueryComponentPreservingTemplates(item.key) + '=' + encodeQueryComponentPreservingTemplates(item.value || ''))
        .join('&');
  }
  return next + parts.fragment;
}
