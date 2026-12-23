import type { Collection, CollectionItem, Environment } from '../models/types';

/** 사용 중인 ID는 새 ID로 바꾸고, 반환한 ID는 같은 가져오기 안에서도 다시 쓰지 않게 기록한다. */
function claimId(id: string, used: Set<string>, createId: () => string): string {
  let next = id;
  while (used.has(next)) { next = createId(); }
  used.add(next);
  return next;
}

/**
 * 가져온 컬렉션의 ID가 저장소나 같은 가져오기 안의 다른 항목과 겹치면 새 ID를 부여한다.
 * 겹치지 않는 ID와 내용은 유지하며 입력은 수정하지 않는다. 컬렉션·트리 항목·요청 ID는 서로 다른 조회에 쓰이므로 따로 비교한다.
 */
export function assignUniqueCollectionIds(
  existing: readonly Collection[], imported: readonly Collection[], createId: () => string
): Collection[] {
  const collectionIds = new Set<string>();
  const itemIds = new Set<string>();
  const requestIds = new Set<string>();
  const collect = (item: CollectionItem): void => {
    itemIds.add(item.id);
    if (item.request) { requestIds.add(item.request.id); }
    (item.children ?? []).forEach(collect);
  };
  for (const collection of existing) {
    collectionIds.add(collection.id);
    collection.items.forEach(collect);
  }
  const assign = (item: CollectionItem): CollectionItem => ({
    ...item,
    id: claimId(item.id, itemIds, createId),
    ...(item.request ? { request: { ...item.request, id: claimId(item.request.id, requestIds, createId) } } : {}),
    ...(item.children ? { children: item.children.map(assign) } : {}),
  });
  return imported.map((collection) => ({
    ...collection,
    id: claimId(collection.id, collectionIds, createId),
    items: collection.items.map(assign),
  }));
}

export function assignUniqueEnvironmentIds(
  existing: readonly Environment[], imported: readonly Environment[], createId: () => string
): Environment[] {
  const used = new Set(existing.map((environment) => environment.id));
  return imported.map((environment) => ({ ...environment, id: claimId(environment.id, used, createId) }));
}
