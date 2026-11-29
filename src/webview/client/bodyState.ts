import { cloneFormDataList } from './serialization';
import type { BodyUndoSnapshot, BodyUndoState, FormDataEntry, RequestBodyType, TabData } from './types';

export const BODY_UNDO_MAX_ENTRIES = 100;
export const BODY_UNDO_COALESCE_MS = 700;
export const BODY_JSON_HIGHLIGHT_MAX_CHARS = 120000;
export const BODY_JSON_HIGHLIGHT_DEBOUNCE_MS = 80;

export function normalizeBodyType(bodyType: unknown): RequestBodyType {
  switch (bodyType) {
    case 'json':
    case 'xml':
    case 'form':
    case 'formdata':
    case 'binary':
    case 'raw':
    case 'none':
      return bodyType;
    case 'text':
      return 'raw';
    default:
      return 'none';
  }
}

export function isBodyUndoRedoShortcut(event: KeyboardEvent | { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; key?: string } | null | undefined): boolean {
  if (!event || event.altKey) return false;
  const isPrimaryModifier = !!(event.ctrlKey || event.metaKey);
  if (!isPrimaryModifier) return false;
  const key = String(event.key || '').toLowerCase();
  return key === 'z' || key === 'y';
}

export function isBodyRedoShortcut(event: KeyboardEvent | { key?: string; shiftKey?: boolean }): boolean {
  const key = String(event.key || '').toLowerCase();
  return (key === 'y' && !event.shiftKey) || (key === 'z' && !!event.shiftKey);
}

export function createBodyUndoSnapshot(
  value: string,
  textarea?: HTMLTextAreaElement | { selectionStart?: number; selectionEnd?: number } | null,
  extras?: { conversion?: boolean; bodyType?: RequestBodyType; formData?: FormDataEntry[]; binaryFilePath?: string }
): BodyUndoSnapshot {
  const text = String(value || '');
  const fallbackOffset = text.length;
  const selectionStart = typeof textarea?.selectionStart === 'number' ? textarea.selectionStart : fallbackOffset;
  const selectionEnd = typeof textarea?.selectionEnd === 'number' ? textarea.selectionEnd : selectionStart;
  const snapshot: BodyUndoSnapshot = {
    value: text,
    selectionStart: Math.min(selectionStart, text.length),
    selectionEnd: Math.min(selectionEnd, text.length),
  };
  if (extras?.conversion) {
    snapshot.conversion = true;
    snapshot.bodyType = normalizeBodyType(extras.bodyType);
    snapshot.formData = cloneFormDataList(extras.formData, false);
    snapshot.binaryFilePath = String(extras.binaryFilePath || '');
  }
  return snapshot;
}

export function bodyUndoSnapshotsEqual(a: BodyUndoSnapshot | null | undefined, b: BodyUndoSnapshot | null | undefined): boolean {
  if (!a || !b) return false;
  if (a.value !== b.value) return false;
  if (!!a.conversion !== !!b.conversion) return false;
  if (a.conversion) {
    if (normalizeBodyType(a.bodyType) !== normalizeBodyType(b.bodyType)) return false;
    if (String(a.binaryFilePath || '') !== String(b.binaryFilePath || '')) return false;
    try {
      return JSON.stringify(a.formData || []) === JSON.stringify(b.formData || []);
    } catch {
      return false;
    }
  }
  return true;
}

export function resetBodyUndoState(
  tab: TabData | null | undefined,
  value: string,
  textarea?: HTMLTextAreaElement | { selectionStart?: number; selectionEnd?: number } | null
): BodyUndoState | null {
  if (!tab) return null;
  const snapshot = createBodyUndoSnapshot(value, textarea);
  tab._bodyUndoState = {
    undo: [],
    redo: [],
    lastValue: snapshot.value,
    lastSelectionStart: snapshot.selectionStart,
    lastSelectionEnd: snapshot.selectionEnd,
    lastRecordedAt: 0,
    lastInputType: '',
    lastBodyType: normalizeBodyType(tab.bodyType),
  };
  return tab._bodyUndoState;
}

export function pushBodyUndoSnapshot(stack: BodyUndoSnapshot[], snapshot: BodyUndoSnapshot): void {
  const top = stack[stack.length - 1];
  if (bodyUndoSnapshotsEqual(top, snapshot)) return;
  stack.push(snapshot);
  if (stack.length > BODY_UNDO_MAX_ENTRIES) {
    stack.shift();
  }
}

export function shouldEnableBodySyntaxHighlight(bodyType: unknown, isWs: boolean): boolean {
  if (isWs) return false;
  const type = normalizeBodyType(bodyType);
  return type === 'json' || type === 'xml';
}
