import type { KeyValue } from '../models/types';

// 같은 변수 목록을 두 VS Code 창에서 편집할 때의 3-way 병합. 확장 호스트의 저장과 Webview의 갱신이 같은 규칙을 쓴다.

export interface VariableMerge<T extends KeyValue> {
  rows: T[];
  /** 양쪽에서 다르게 바꾼 행의 ID. */
  conflicts: string[];
}

function isProtected(row: KeyValue): boolean {
  return Boolean(row.secretRef || row.secretPendingRef);
}

/** 보호 변수의 값은 편집기에 전달하지 않으므로 비교하지 않는다. */
export function sameVariable(left: KeyValue, right: KeyValue): boolean {
  return left.key === right.key
    && (left.enabled !== false) === (right.enabled !== false)
    && left.secretRef?.id === right.secretRef?.id
    && left.secretPendingRef?.id === right.secretPendingRef?.id
    && (isProtected(left) || (left.value ?? '') === (right.value ?? ''));
}

/**
 * base는 편집을 시작할 때 본 목록, mine은 편집한 목록, current는 지금 저장된 목록이다.
 * 한쪽만 바꾼 행은 그 변경을 따르고, 양쪽이 다르게 바꾼 행은 prefer 쪽을 남긴다.
 * 이 창에서 고친 평문 행이 다른 창에서 삭제됐으면 입력을 잃지 않도록 다시 추가한다.
 */
export function mergeVariables<T extends KeyValue>(
  base: readonly KeyValue[],
  mine: readonly T[],
  current: readonly T[],
  prefer: 'mine' | 'current'
): VariableMerge<T> {
  const byId = <R extends KeyValue>(rows: readonly R[]) => new Map(rows.filter((row) => row.id).map((row) => [row.id!, row]));
  const baseRows = byId(base);
  const mineRows = byId(mine);
  const currentRows = byId(current);
  const conflicts: string[] = [];

  const pick = (id: string): T | undefined => {
    const before = baseRows.get(id);
    const edited = mineRows.get(id);
    const saved = currentRows.get(id);
    if (edited && saved) {
      if (sameVariable(edited, saved) || (before && sameVariable(edited, before))) { return saved; }
      if (!before || sameVariable(before, saved)) { return edited; }
    } else if (edited) {
      if (!before) { return edited; }
      if (sameVariable(edited, before)) { return undefined; }
      if (!isProtected(edited)) { return edited; }
      conflicts.push(id);
      return undefined;
    } else {
      if (!before) { return saved; }
      if (saved && sameVariable(before, saved)) { return undefined; }
    }
    conflicts.push(id);
    return prefer === 'mine' ? edited : saved;
  };

  const rows = mine.map((row) => row.id ? pick(row.id) : row).filter((row): row is T => row !== undefined);
  // 이 창의 순서를 유지하고, 다른 창에서 추가한 행은 저장된 순서의 앞 행 뒤에 넣는다.
  let previousId: string | undefined;
  for (const saved of current) {
    if (saved.id && !mineRows.has(saved.id)) {
      const row = pick(saved.id);
      if (row) { rows.splice(rows.findIndex((candidate) => candidate.id === previousId) + 1, 0, row); }
    }
    previousId = rows.some((row) => row.id === saved.id) ? saved.id : previousId;
  }
  return { rows, conflicts };
}
