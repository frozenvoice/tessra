import * as vscode from 'vscode';
import { requestContentFingerprint, StorageService } from '../services/StorageService';
import { Collection, CollectionItem, Request, RequestBodyType, RequestSettings } from '../models/types';
import { LocalizationService } from '../services/LocalizationService';
import { buildRequestTreeDescription, buildRequestTreeTooltip, getRequestMethodIcon } from './requestTreeVisuals';

// TreeView에서 사용할 노드 타입
export type CollectionNode =
  | { kind: 'collection'; collection: Collection }
  | { kind: 'folder'; item: CollectionItem; collectionId: string }
  | { kind: 'request'; item: CollectionItem; collectionId: string };

const MIME = 'application/vnd.tessra.collection-node';

interface DraggedItem {
  collectionId: string;
  id: string;
}

interface CollectionFilter {
  terms: string[];
  methods: string[];
  hosts: string[];
  types: string[];
}

interface SaveTarget {
  collectionId: string;
  targetId: string;
  targetType: 'collection' | 'folder';
}

// 트리에 표시한 항목의 원래 위치. 저장 ID가 중복돼도 사용자가 고른 항목을 특정하는 데 사용한다.
interface NodeOrigin {
  root: Collection;
  rootIndex: number;
}

// 컬렉션 TreeView 프로바이더 (드래그앤드롭 지원)
export class CollectionTreeProvider
  implements vscode.TreeDataProvider<CollectionNode>, vscode.TreeDragAndDropController<CollectionNode>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  // DnD 설정
  readonly dragMimeTypes = [MIME];
  readonly dropMimeTypes = [MIME];

  // 검색 필터
  private _filterText = '';
  get filterText(): string { return this._filterText; }
  set filterText(value: string) {
    this._filterText = value;
    this.refresh();
  }

  private readonly nodeOrigins = new WeakMap<Collection | CollectionItem, NodeOrigin>();
  // 요청을 열거나 저장한 시점의 내용. 다른 창이 그 뒤에 저장했는지 확인한다.
  private readonly openedRequests = new Map<string, string>();

  constructor(private storage: StorageService) {}

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  get totalCollectionCount(): number {
    return this.storage.getCollections().length;
  }

  get visibleCollectionCount(): number {
    return this.getChildren().length;
  }

  getTreeItem(node: CollectionNode): vscode.TreeItem {
    switch (node.kind) {
      case 'collection': {
        const item = new vscode.TreeItem(
          node.collection.name,
          vscode.TreeItemCollapsibleState.Expanded
        );
        item.iconPath = new vscode.ThemeIcon('folder-library', new vscode.ThemeColor('charts.blue'));
        item.description = this.describeItemStats(this.countItemStats(node.collection.items));
        item.tooltip = `${node.collection.name}\n${item.description ?? '0 req'}`;
        item.contextValue = 'collection';
        return item;
      }
      case 'folder': {
        const item = new vscode.TreeItem(
          node.item.name,
          vscode.TreeItemCollapsibleState.Expanded
        );
        item.iconPath = new vscode.ThemeIcon('folder', new vscode.ThemeColor('charts.yellow'));
        item.description = this.describeItemStats(this.countItemStats(node.item.children ?? []));
        item.tooltip = `${node.item.name}\n${item.description ?? '0 req'}`;
        item.contextValue = 'folder';
        return item;
      }
      case 'request': {
        const req = node.item.request!;
        const item = new vscode.TreeItem(
          node.item.name,
          vscode.TreeItemCollapsibleState.None
        );
        item.description = buildRequestTreeDescription(req, node.item.name);
        item.tooltip = buildRequestTreeTooltip(req);
        item.iconPath = getRequestMethodIcon(req.method, req);
        item.contextValue = 'request';
        item.command = {
          command: 'tessra.loadFromCollection',
          title: LocalizationService.t('tree.loadRequest'),
          arguments: [node],
        };
        return item;
      }
    }
  }

  getChildren(node?: CollectionNode): CollectionNode[] {
    const filter = this.parseFilter(this._filterText);

    if (!node) {
      const collections = this.storage.getCollections();
      collections.forEach((root, rootIndex) => this.nodeOrigins.set(root, { root, rootIndex }));
      if (!this.hasActiveFilter(filter)) {
        return collections.map((c) => ({ kind: 'collection' as const, collection: c }));
      }
      // 필터 활성: 매칭 항목이 있는 컬렉션만 표시
      return collections
        .filter((c) => this.collectionMatches(c, filter))
        .map((c) => ({ kind: 'collection' as const, collection: c }));
    }

    let items: CollectionItem[] = [];
    let collectionId = '';

    if (node.kind === 'collection') {
      items = node.collection.items;
      collectionId = node.collection.id;
    } else if (node.kind === 'folder') {
      items = node.item.children ?? [];
      collectionId = node.collectionId;
    }

    const origin = this.nodeOrigins.get(node.kind === 'collection' ? node.collection : node.item);
    if (origin) { items.forEach((child) => this.nodeOrigins.set(child, origin)); }

    // 필터 활성 시 매칭 항목만
    if (this.hasActiveFilter(filter)) {
      items = items.filter((child) => this.itemMatches(child, filter));
    }

    return items.map((child) => ({
      kind: child.type === 'folder' ? 'folder' as const : 'request' as const,
      item: child,
      collectionId,
    }));
  }

  // 항목이 검색어에 매칭되는지 (하위 포함)
  private itemMatches(item: CollectionItem, filter: CollectionFilter): boolean {
    if (item.type === 'request') {
      return this.requestMatches(item, filter);
    }
    // 폴더: 이름 매칭 또는 하위에 매칭 항목 존재
    const folderDirectMatch = this.matchesItemType(filter.types, 'folder')
      && this.matchesTerms([item.name], filter.terms);
    return folderDirectMatch || this.hasMatchInItems(item.children ?? [], filter);
  }

  private hasMatchInItems(items: CollectionItem[], filter: CollectionFilter): boolean {
    return items.some((item) => this.itemMatches(item, filter));
  }

  // === 드래그앤드롭 ===

  private collectionMatches(collection: Collection, filter: CollectionFilter): boolean {
    const directMatch = this.matchesItemType(filter.types, 'collection')
      && this.matchesTerms([collection.name], filter.terms);
    return directMatch || this.hasMatchInItems(collection.items, filter);
  }

  private requestMatches(item: CollectionItem, filter: CollectionFilter): boolean {
    const request = item.request;
    if (!request) { return false; }
    const method = request.requestType === 'websocket' || /^wss?:\/\//i.test(request.url || '') ? 'WS' : request.method;
    const haystacks = [item.name, method, request.url, this.extractHost(request.url)];
    if (!this.matchesItemType(filter.types, 'request')) { return false; }
    if (!this.matchesTerms(haystacks, filter.terms)) { return false; }
    if (!this.matchesValues(filter.methods, method)) { return false; }
    if (!this.matchesValues(filter.hosts, this.extractHost(request.url))) { return false; }
    return true;
  }

  private parseFilter(text: string): CollectionFilter {
    const filter: CollectionFilter = { terms: [], methods: [], hosts: [], types: [] };
    for (const token of String(text || '').trim().split(/\s+/).filter(Boolean)) {
      const match = token.match(/^([a-z]+):(.*)$/i);
      if (!match) {
        filter.terms.push(token.toLowerCase());
        continue;
      }
      const key = match[1].toLowerCase();
      const value = match[2].toLowerCase();
      if (!value) { continue; }
      if (key === 'method') filter.methods.push(value);
      else if (key === 'host') filter.hosts.push(value);
      else if (key === 'type') filter.types.push(value);
      else filter.terms.push(token.toLowerCase());
    }
    return filter;
  }

  private hasActiveFilter(filter: CollectionFilter): boolean {
    return filter.terms.length > 0 || filter.methods.length > 0 || filter.hosts.length > 0 || filter.types.length > 0;
  }

  private matchesTerms(haystacks: Array<string | undefined>, terms: string[]): boolean {
    if (terms.length === 0) { return true; }
    const blob = haystacks.filter(Boolean).join(' ').toLowerCase();
    return terms.every((term) => blob.includes(term));
  }

  private matchesValues(filters: string[], value: string): boolean {
    if (filters.length === 0) { return true; }
    const normalized = String(value || '').toLowerCase();
    return filters.some((filter) => normalized.includes(filter));
  }

  private matchesItemType(filters: string[], itemType: 'collection' | 'folder' | 'request'): boolean {
    if (filters.length === 0) { return true; }
    return filters.includes(itemType);
  }

  private extractHost(url: string): string {
    try {
      return new URL(url).host;
    } catch {
      return url || '-';
    }
  }

  private countItemStats(items: CollectionItem[]): { requestCount: number; folderCount: number } {
    let requestCount = 0;
    let folderCount = 0;
    for (const item of items) {
      if (item.type === 'folder') {
        folderCount += 1;
        const nested = this.countItemStats(item.children ?? []);
        requestCount += nested.requestCount;
        folderCount += nested.folderCount;
      } else {
        requestCount += 1;
      }
    }
    return { requestCount, folderCount };
  }

  private describeItemStats(stats: { requestCount: number; folderCount: number }): string | undefined {
    const parts: string[] = [];
    if (stats.requestCount > 0) { parts.push(`${stats.requestCount} req`); }
    if (stats.folderCount > 0) { parts.push(`${stats.folderCount} folders`); }
    if (parts.length > 0) { return parts.join(' · '); }
    return parts.length > 0 ? parts.join(' · ') : undefined;
  }

  handleDrag(source: readonly CollectionNode[], dataTransfer: vscode.DataTransfer): void {
    // 컬렉션 자체는 드래그 불가
    const draggable = source.filter((n) => n.kind !== 'collection');
    if (draggable.length === 0) { return; }
    dataTransfer.set(MIME, new vscode.DataTransferItem({
      profileId: this.storage.getWorkspaceProfileId(),
      items: draggable.map(node => ({ collectionId: node.collectionId, id: node.item.id })),
    }));
  }

  handleDrop(target: CollectionNode | undefined, dataTransfer: vscode.DataTransfer): void {
    const raw = dataTransfer.get(MIME);
    if (!raw) { return; }
    const payload = raw.value;
    if (!payload || payload.profileId !== this.storage.getWorkspaceProfileId() || !Array.isArray(payload.items)) { return; }
    const dragged: DraggedItem[] = payload.items;
    if (dragged.length === 0 || dragged.some(item => !item || typeof item.collectionId !== 'string' || typeof item.id !== 'string')) { return; }
    if (!target) {
      vscode.window.showWarningMessage(LocalizationService.t('collection.dropTarget'));
      return;
    }

    const collections = this.storage.getCollections();
    const targetCollectionId = target.kind === 'collection' ? target.collection.id : target.collectionId;
    const owner = this.findUniqueCollection(collections, targetCollectionId);
    if (!owner) {
      vscode.window.showWarningMessage(LocalizationService.t('collection.targetChanged'));
      return;
    }
    if (target.kind !== 'collection' && dragged.some(item => {
      if (item.collectionId !== owner.id) { return false; }
      const source = this.findInItems(owner.items, item.id);
      return source && this.itemContainsId(source, target.item.id);
    })) {
      vscode.window.showWarningMessage(LocalizationService.t('collection.dropInvalid'));
      return;
    }

    for (const { collectionId, id } of dragged) {
      const source = this.findUniqueCollection(collections, collectionId);
      if (!source || !this.findInItems(source.items, id)) {
        vscode.window.showWarningMessage(LocalizationService.t('collection.ambiguousIdentity'));
        return;
      }
    }
    if (target.kind !== 'collection' && !this.findInItems(owner.items, target.item.id)) {
      vscode.window.showWarningMessage(LocalizationService.t('collection.ambiguousIdentity'));
      return;
    }

    const destination = target.kind === 'request'
      ? this.findParentList([owner], target.item.id)
      : this.getTargetItems([owner], {
        collectionId: owner.id,
        targetType: target.kind,
        targetId: target.kind === 'collection' ? target.collection.id : target.item.id,
      });
    if (!destination) {
      vscode.window.showWarningMessage(LocalizationService.t('collection.targetChanged'));
      return;
    }

    // 드래그된 항목들 수집 후 원래 위치에서 제거
    // 폴더와 그 안의 항목을 함께 골랐으면 폴더만 옮긴다. 항목을 따로 꺼내면 폴더 구조가 풀린다.
    const roots = dragged.filter(({ collectionId, id }) => !dragged.some((other) => {
      if (other.collectionId !== collectionId || other.id === id) { return false; }
      const ancestor = this.findInItems(this.findUniqueCollection(collections, collectionId)!.items, other.id);
      return ancestor !== undefined && this.itemContainsId(ancestor, id);
    }));
    const draggedItems: CollectionItem[] = [];
    for (const { collectionId, id } of roots) {
      const source = this.findUniqueCollection(collections, collectionId);
      const item = source && this.removeAndReturn(source.items, id);
      if (item) { draggedItems.push(item); }
    }
    if (draggedItems.length === 0) { return; }

    const index = target.kind === 'request'
      ? destination.findIndex(item => item.id === target.item.id) + 1
      : destination.length;
    destination.splice(index, 0, ...draggedItems);

    const destinationIds = new Set<string>();
    const pendingItems = [...owner.items];
    while (pendingItems.length > 0) {
      const item = pendingItems.pop()!;
      if (destinationIds.has(item.id)) {
        vscode.window.showWarningMessage(LocalizationService.t('collection.ambiguousIdentity'));
        return;
      }
      destinationIds.add(item.id);
      for (const child of item.children ?? []) { pendingItems.push(child); }
    }

    this.storage.saveCollections(collections);
    this.refresh();
  }

  // === CRUD 메서드 ===

  async createCollection(): Promise<void> {
    const profileId = this.storage.getWorkspaceProfileId();
    const name = await vscode.window.showInputBox({
      prompt: LocalizationService.t('collection.name.prompt'),
      placeHolder: LocalizationService.t('collection.name.placeholder'),
    });
    if (!name || this.storage.getWorkspaceProfileId() !== profileId) { return; }

    const collections = this.storage.getCollections();
    collections.push({ id: this.generateId(), name, items: [] });
    this.storage.saveCollections(collections);
    this.refresh();
  }

  async createFolder(node: CollectionNode): Promise<void> {
    const profileId = this.storage.getWorkspaceProfileId();
    const name = await vscode.window.showInputBox({
      prompt: LocalizationService.t('folder.name.prompt'),
      placeHolder: LocalizationService.t('folder.name.placeholder'),
    });
    if (!name || this.storage.getWorkspaceProfileId() !== profileId) { return; }

    const collections = this.storage.getCollections();
    const folder: CollectionItem = {
      id: this.generateId(),
      type: 'folder',
      name,
      children: [],
    };

    const collectionId = node.kind === 'collection' ? node.collection.id : node.collectionId;
    const targetItems = node.kind === 'request' ? undefined : this.getTargetItems(collections, {
      collectionId,
      targetId: node.kind === 'collection' ? node.collection.id : node.item.id,
      targetType: node.kind,
    });
    if (!targetItems) {
      vscode.window.showWarningMessage(LocalizationService.t('collection.targetChanged'));
      return;
    }
    targetItems.push(folder);

    this.storage.saveCollections(collections);
    this.refresh();
  }

  async saveRequest(
    requestData: {
      requestId?: string;  // 기존 요청 ID (있으면 덮어쓰기)
      requestType?: Request['requestType'];
      method: string;
      url: string;
      headers: Request['headers'];
      params: Request['params'];
      pathVariableOverrides?: Request['pathVariableOverrides'];
      body: string;
      bodyType: RequestBodyType;
      formData?: Request['formData'];
      binaryFilePath?: string;
      auth: Request['auth'];
      scripts?: Request['scripts'];
      timeout?: RequestSettings['timeout'];
      followRedirects?: RequestSettings['followRedirects'];
      saveToHistory?: RequestSettings['saveToHistory'];
      tlsValidation?: RequestSettings['tlsValidation'];
      maxResponseSizeKb?: RequestSettings['maxResponseSizeKb'];
      retryCount?: RequestSettings['retryCount'];
      retryDelayMs?: RequestSettings['retryDelayMs'];
      stopAfterHeaders?: RequestSettings['stopAfterHeaders'];
      skipDefaultHeaders?: RequestSettings['skipDefaultHeaders'];
      disableScripts?: RequestSettings['disableScripts'];
      scriptsTrusted?: RequestSettings['scriptsTrusted'];
      webSocketKeepAliveEnabled?: RequestSettings['webSocketKeepAliveEnabled'];
      webSocketKeepAliveIntervalSeconds?: RequestSettings['webSocketKeepAliveIntervalSeconds'];
      webSocketKeepAliveMessage?: RequestSettings['webSocketKeepAliveMessage'];
    }
  ): Promise<{ requestId: string; name: string } | null> {
    // 기존 요청 덮어쓰기. 질문이 열린 동안에도 파일이 바뀔 수 있으므로 저장 직전에 다시 읽는다.
    let acknowledged: string | undefined;
    while (requestData.requestId) {
      const collections = this.storage.getCollections();
      const profileId = this.storage.getWorkspaceProfileId();
      const matches = this.findItemsByRequestId(collections, requestData.requestId);
      if (matches.length > 1) {
        vscode.window.showWarningMessage(LocalizationService.t('collection.ambiguousIdentity'));
        return null;
      }
      const match = matches[0];
      if (match && !this.findUniqueCollection(collections, match.collectionId)) {
        vscode.window.showWarningMessage(LocalizationService.t('collection.ambiguousIdentity'));
        return null;
      }
      const existing = match?.item;
      if (!existing?.request) { break; }
      const opened = this.openedRequests.get(this.openedRequestKey(requestData.requestId));
      const stored = requestContentFingerprint(existing.request);
      if (opened !== undefined && stored !== opened && stored !== acknowledged
        && stored !== requestContentFingerprint(requestData as Partial<Request>)) {
        const overwrite = LocalizationService.t('action.overwrite');
        const saveAsNew = LocalizationService.t('action.saveAsNew');
        const choice = await vscode.window.showWarningMessage(
          LocalizationService.t('warn.requestChangedElsewhere', { name: existing.name }), { modal: true }, overwrite, saveAsNew
        );
        if (this.storage.getWorkspaceProfileId() !== profileId) { return null; }
        if (choice === saveAsNew) { break; }
        if (choice !== overwrite) { return null; }
        acknowledged = stored;
        continue;
      }
      existing.request.name = existing.name;
      existing.request.requestType = requestData.requestType;
      existing.request.method = requestData.method as any;
      existing.request.url = requestData.url;
      existing.request.headers = requestData.headers ?? [];
      existing.request.params = requestData.params ?? [];
      existing.request.pathVariableOverrides = requestData.pathVariableOverrides ?? [];
      existing.request.body = requestData.body ?? '';
      existing.request.bodyType = requestData.bodyType;
      existing.request.formData = requestData.formData ?? [];
      existing.request.binaryFilePath = requestData.binaryFilePath ?? '';
      existing.request.auth = requestData.auth ?? { type: 'none' };
      existing.request.scripts = requestData.scripts ?? { preRequest: '', test: '' };
      existing.request.timeout = requestData.timeout ?? 0;
      existing.request.followRedirects = requestData.followRedirects === true;
      existing.request.saveToHistory = requestData.saveToHistory !== false;
      existing.request.tlsValidation = requestData.tlsValidation ?? 'default';
      existing.request.maxResponseSizeKb = requestData.maxResponseSizeKb ?? 0;
      existing.request.retryCount = requestData.retryCount ?? 0;
      existing.request.retryDelayMs = requestData.retryDelayMs ?? 0;
      existing.request.stopAfterHeaders = requestData.stopAfterHeaders === true;
      existing.request.skipDefaultHeaders = requestData.skipDefaultHeaders === true;
      existing.request.disableScripts = requestData.disableScripts === true;
      existing.request.scriptsTrusted = requestData.scriptsTrusted !== false;
      existing.request.webSocketKeepAliveEnabled = requestData.webSocketKeepAliveEnabled === true;
      existing.request.webSocketKeepAliveIntervalSeconds = requestData.webSocketKeepAliveIntervalSeconds ?? 30;
      existing.request.webSocketKeepAliveMessage = requestData.webSocketKeepAliveMessage ?? 'ping';
      this.storage.saveCollections(collections);
      this.rememberOpenedRequest(existing.request.id);
      this.refresh();
      return { requestId: existing.request.id, name: existing.name };
    }

    // 새로 저장
    const collections = this.storage.getCollections();
    if (collections.length === 0) {
      vscode.window.showWarningMessage(LocalizationService.t('collection.noneYet'));
      return null;
    }

    const profileId = this.storage.getWorkspaceProfileId();
    const picks = this.buildPickList(collections);
    const selected = await vscode.window.showQuickPick(picks, { placeHolder: LocalizationService.t('collection.chooseSaveTarget') });
    if (!selected) { return null; }

    const name = await vscode.window.showInputBox({
      prompt: LocalizationService.t('collection.saveName.prompt'),
      placeHolder: `${requestData.method} ${requestData.url}`.trim(),
      value: `${requestData.method} ${this.extractPath(requestData.url)}`.trim(),
    });
    if (!name) { return null; }

    const newRequestId = this.generateId();
    const newItem: CollectionItem = {
      id: this.generateId(),
      type: 'request',
      name,
      request: {
        id: newRequestId,
        name,
        requestType: requestData.requestType,
        method: requestData.method as any,
        url: requestData.url,
        headers: requestData.headers ?? [],
        params: requestData.params ?? [],
        pathVariableOverrides: requestData.pathVariableOverrides ?? [],
        body: requestData.body ?? '',
        bodyType: requestData.bodyType,
        formData: requestData.formData ?? [],
        binaryFilePath: requestData.binaryFilePath ?? '',
        auth: requestData.auth ?? { type: 'none' },
        scripts: requestData.scripts ?? { preRequest: '', test: '' },
        timeout: requestData.timeout ?? 0,
        followRedirects: requestData.followRedirects === true,
        saveToHistory: requestData.saveToHistory !== false,
        tlsValidation: requestData.tlsValidation ?? 'default',
        maxResponseSizeKb: requestData.maxResponseSizeKb ?? 0,
        retryCount: requestData.retryCount ?? 0,
        retryDelayMs: requestData.retryDelayMs ?? 0,
        stopAfterHeaders: requestData.stopAfterHeaders === true,
        skipDefaultHeaders: requestData.skipDefaultHeaders === true,
        disableScripts: requestData.disableScripts === true,
        scriptsTrusted: requestData.scriptsTrusted !== false,
        webSocketKeepAliveEnabled: requestData.webSocketKeepAliveEnabled === true,
        webSocketKeepAliveIntervalSeconds: requestData.webSocketKeepAliveIntervalSeconds ?? 30,
        webSocketKeepAliveMessage: requestData.webSocketKeepAliveMessage ?? 'ping',
      },
    };

    if (!this.appendToSelectedTarget(profileId, selected, newItem)) { return null; }
    this.rememberOpenedRequest(newRequestId);
    return { requestId: newRequestId, name };
  }

  private openedRequestKey(requestId: string): string {
    return JSON.stringify([this.storage.getWorkspaceProfileId(), requestId]);
  }

  /** 편집기에 연 내용을 기준으로 기록한다. 저장 직후나 탭 복원처럼 생략하면 기본값이 채워진 현재 저장본을 기준으로 삼는다. */
  rememberOpenedRequest(requestId: string, loaded?: Request): void {
    const request = loaded ?? this.findItemsByRequestId(this.storage.getCollections(), requestId)[0]?.item.request;
    if (request) { this.openedRequests.set(this.openedRequestKey(requestId), requestContentFingerprint(request)); }
  }

  hasOpenedRequest(requestId: string): boolean {
    return this.openedRequests.has(this.openedRequestKey(requestId));
  }

  // request.id로 CollectionItem 검색
  private findItemsByRequestId(collections: Collection[], requestId: string): Array<{ collectionId: string; item: CollectionItem }> {
    const matches: Array<{ collectionId: string; item: CollectionItem }> = [];
    for (const collection of collections) {
      const pending = [...collection.items];
      while (pending.length > 0) {
        const item = pending.pop()!;
        if (item.request?.id === requestId) { matches.push({ collectionId: collection.id, item }); }
        for (const child of item.children ?? []) { pending.push(child); }
      }
    }
    return matches;
  }

  async rename(node: CollectionNode): Promise<void> {
    const profileId = this.storage.getWorkspaceProfileId();
    const currentName = node.kind === 'collection' ? node.collection.name : node.item.name;
    const newName = await vscode.window.showInputBox({ prompt: LocalizationService.t('collection.rename.prompt'), value: currentName });
    if (!newName || newName === currentName || this.storage.getWorkspaceProfileId() !== profileId) { return; }

    const collections = this.storage.getCollections();
    if (node.kind === 'collection') {
      const col = this.findUniqueCollection(collections, node.collection.id);
      if (!col) {
        vscode.window.showWarningMessage(LocalizationService.t('collection.targetChanged'));
        return;
      }
      col.name = newName;
    } else {
      const owner = this.findUniqueCollection(collections, node.collectionId);
      const item = owner && this.findInItems(owner.items, node.item.id);
      if (!item) {
        vscode.window.showWarningMessage(LocalizationService.t('collection.targetChanged'));
        return;
      }
      item.name = newName;
      if (item.request) {
        item.request.name = newName;
      }
    }
    this.storage.saveCollections(collections);
    this.refresh();
  }

  async delete(node: CollectionNode): Promise<void> {
    const profileId = this.storage.getWorkspaceProfileId();
    const name = node.kind === 'collection' ? node.collection.name : node.item.name;
    const confirm = await vscode.window.showWarningMessage(
      LocalizationService.t('collection.delete.confirm', { name }), { modal: true }, LocalizationService.t('warn.delete')
    );
    if (confirm !== LocalizationService.t('warn.delete') || this.storage.getWorkspaceProfileId() !== profileId) { return; }

    const collections = this.storage.getCollections();
    if (node.kind === 'collection') {
      const owner = this.findUniqueCollection(collections, node.collection.id)
        ?? this.locateRenderedRoot(collections, node.collection);
      if (!owner) {
        vscode.window.showWarningMessage(LocalizationService.t('collection.targetChanged'));
        return;
      }
      collections.splice(collections.indexOf(owner), 1);
    } else {
      const owner = this.findUniqueCollection(collections, node.collectionId);
      if (owner && this.findInItems(owner.items, node.item.id)) {
        this.removeAndReturn(owner.items, node.item.id);
      } else if (!this.removeRenderedItem(collections, node.item)) {
        vscode.window.showWarningMessage(LocalizationService.t('collection.targetChanged'));
        return;
      }
    }
    this.storage.saveCollections(collections);
    this.refresh();
  }

  // === Duplicate / Save As ===

  // 같은 컬렉션 안에 "(이름) Copy"로 복제
  async duplicate(node: CollectionNode): Promise<void> {
    if (node.kind === 'collection') { return; }

    const collections = this.storage.getCollections();
    const owner = this.findUniqueCollection(collections, node.collectionId);
    const source = owner && this.findInItems(owner.items, node.item.id);
    if (!owner || !source) {
      vscode.window.showWarningMessage(LocalizationService.t('collection.targetChanged'));
      return;
    }
    const clone = this.deepCloneItem(source);
    clone.name = `${source.name} Copy`;
    if (clone.request) {
      clone.request.name = clone.name;
    }

    // 원본 바로 뒤에 삽입
    const parentList = this.findParentList([owner], node.item.id);
    if (parentList) {
      const idx = parentList.findIndex((i) => i.id === node.item.id);
      parentList.splice(idx + 1, 0, clone);
    }

    this.storage.saveCollections(collections);
    this.refresh();
  }

  // 다른 컬렉션/폴더를 선택해서 복사본 저장
  async saveAs(node: CollectionNode): Promise<void> {
    if (node.kind === 'collection') { return; }

    const collections = this.storage.getCollections();
    const sourceCollection = this.findUniqueCollection(collections, node.collectionId);
    if (!sourceCollection || !this.findInItems(sourceCollection.items, node.item.id)) {
      vscode.window.showWarningMessage(LocalizationService.t('collection.targetChanged'));
      return;
    }
    if (collections.length === 0) {
      vscode.window.showWarningMessage(LocalizationService.t('collection.none'));
      return;
    }

    const profileId = this.storage.getWorkspaceProfileId();
    const picks = this.buildPickList(collections);
    const selected = await vscode.window.showQuickPick(picks, { placeHolder: LocalizationService.t('collection.chooseCopyTarget') });
    if (!selected) { return; }

    const name = await vscode.window.showInputBox({
      prompt: LocalizationService.t('collection.saveName.prompt'),
      value: node.item.name,
    });
    if (!name) { return; }

    const clone = this.deepCloneItem(node.item);
    clone.name = name;
    if (clone.request) {
      clone.request.name = name;
    }

    this.appendToSelectedTarget(profileId, selected, clone);
  }

  private getTargetItems(collections: Collection[], target: SaveTarget): CollectionItem[] | undefined {
    const collection = this.findUniqueCollection(collections, target.collectionId);
    if (!collection) { return undefined; }
    if (target.targetType === 'collection') {
      return collection.id === target.targetId ? collection.items : undefined;
    }
    const folder = this.findInItems(collection.items, target.targetId);
    return folder?.type === 'folder' ? folder.children : undefined;
  }

  private appendToSelectedTarget(profileId: string, target: SaveTarget, item: CollectionItem): boolean {
    if (this.storage.getWorkspaceProfileId() !== profileId) {
      vscode.window.showWarningMessage(LocalizationService.t('collection.targetChanged'));
      return false;
    }
    // 입력창이 열린 동안 다른 요청이 저장되거나 대상이 사라질 수 있다.
    const collections = this.storage.getCollections();
    const items = this.getTargetItems(collections, target);
    if (!items) {
      vscode.window.showWarningMessage(LocalizationService.t('collection.targetChanged'));
      return false;
    }
    items.push(item);
    this.storage.saveCollections(collections);
    this.refresh();
    vscode.window.showInformationMessage(LocalizationService.t('collection.saved', { name: item.name }));
    return true;
  }

  // 항목을 깊은 복사하고 모든 ID를 새로 생성
  private deepCloneItem(item: CollectionItem): CollectionItem {
    const clone: CollectionItem = {
      ...item,
      id: this.generateId(),
      children: item.children?.map((c) => this.deepCloneItem(c)),
    };
    if (clone.request) {
      clone.request = { ...clone.request, id: this.generateId() };
    }
    return clone;
  }

  // --- 유틸리티 ---

  /**
   * 중복 ID 저장소에서 삭제할 컬렉션을 트리에 표시한 순서와 전체 내용으로 특정한다.
   * 표시 뒤에 내용이 바뀌었거나 후보가 여럿이면 undefined를 반환해 삭제를 거부한다.
   */
  private locateRenderedRoot(collections: Collection[], rendered: Collection | CollectionItem): Collection | undefined {
    const origin = this.nodeOrigins.get(rendered);
    if (!origin) { return undefined; }
    const expected = JSON.stringify(origin.root);
    const matches = (collection: Collection | undefined) => collection !== undefined && JSON.stringify(collection) === expected;
    if (matches(collections[origin.rootIndex])) { return collections[origin.rootIndex]; }
    const moved = collections.filter(matches);
    return moved.length === 1 ? moved[0] : undefined;
  }

  private removeRenderedItem(collections: Collection[], rendered: CollectionItem): boolean {
    const root = this.locateRenderedRoot(collections, rendered);
    if (!root) { return false; }
    // 내용이 같은 두 트리를 나란히 내려가며 표시된 객체와 같은 위치의 항목을 찾는다.
    const pending = [{ shown: this.nodeOrigins.get(rendered)!.root.items, current: root.items }];
    while (pending.length > 0) {
      const { shown, current } = pending.pop()!;
      const index = shown.indexOf(rendered);
      if (index >= 0) { current.splice(index, 1); return true; }
      shown.forEach((entry, position) => pending.push({ shown: entry.children ?? [], current: current[position].children ?? [] }));
    }
    return false;
  }

  private findUniqueCollection(collections: Collection[], collectionId: string): Collection | undefined {
    const matches = collections.filter(collection => collection.id === collectionId);
    return matches.length === 1 ? matches[0] : undefined;
  }

  private buildPickList(
    collections: Collection[]
  ): (vscode.QuickPickItem & SaveTarget)[] {
    const result: (vscode.QuickPickItem & SaveTarget)[] = [];
    for (const col of collections) {
      result.push({ label: `$(folder-library) ${col.name}`, collectionId: col.id, targetId: col.id, targetType: 'collection' });
      this.addFolderPicks(col.items, col.name, col.id, result);
    }
    return result;
  }

  private addFolderPicks(
    items: CollectionItem[], prefix: string, collectionId: string,
    result: (vscode.QuickPickItem & SaveTarget)[]
  ): void {
    for (const item of items) {
      if (item.type === 'folder') {
        result.push({ label: `$(folder) ${prefix} / ${item.name}`, collectionId, targetId: item.id, targetType: 'folder' });
        this.addFolderPicks(item.children ?? [], `${prefix} / ${item.name}`, collectionId, result);
      }
    }
  }

  // 폴더를 자기 자신/하위 폴더로 이동하는 경우를 차단
  private itemContainsId(item: CollectionItem, id: string): boolean {
    if (item.id === id) { return true; }
    return (item.children ?? []).some((child) => this.itemContainsId(child, id));
  }

  private findInItems(items: CollectionItem[], id: string): CollectionItem | undefined {
    let match: CollectionItem | undefined;
    const pending = [...items];
    while (pending.length > 0) {
      const item = pending.pop()!;
      if (item.id === id) {
        if (match) { return undefined; }
        match = item;
      }
      for (const child of item.children ?? []) { pending.push(child); }
    }
    return match;
  }

  // 항목을 찾아서 제거 후 반환
  private removeAndReturn(items: CollectionItem[], id: string): CollectionItem | undefined {
    const idx = items.findIndex((i) => i.id === id);
    if (idx >= 0) { return items.splice(idx, 1)[0]; }
    for (const item of items) {
      if (item.children) {
        const result = this.removeAndReturn(item.children, id);
        if (result) { return result; }
      }
    }
    return undefined;
  }

  // 부모 리스트 찾기 (드롭 위치 계산용)
  private findParentList(collections: Collection[], id: string): CollectionItem[] | undefined {
    for (const col of collections) {
      if (col.items.some((i) => i.id === id)) { return col.items; }
      const found = this.findParentInItems(col.items, id);
      if (found) { return found; }
    }
    return undefined;
  }

  private findParentInItems(items: CollectionItem[], id: string): CollectionItem[] | undefined {
    for (const item of items) {
      if (item.children) {
        if (item.children.some((c) => c.id === id)) { return item.children; }
        const found = this.findParentInItems(item.children, id);
        if (found) { return found; }
      }
    }
    return undefined;
  }

  private extractPath(url: string): string {
    try { return new URL(url).pathname; } catch { return url; }
  }

  private generateId(): string {
    return Date.now().toString(36) + Math.random().toString(36).substring(2, 8);
  }
}
