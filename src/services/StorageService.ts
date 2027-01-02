import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import { isSecretId, secretStorageKey, stringifySecretReferences } from './secretVariables';
import {
  AuthConfig,
  Collection,
  CollectionItem,
  CompareSettings,
  Environment,
  FormDataField,
  HistoryEntry,
  KeyValue,
  Request,
  RequestBodyType,
  TabState,
  StoredTabState,
} from '../models/types';
import { classifyFileLockError, tryFileLock } from './fileLock';
import { LocalizationService } from './LocalizationService';

export interface WorkspaceBackupData {
  collections: Collection[];
  environments: Environment[];
  activeEnvironmentId: string | null;
  defaultHeaders: KeyValue[];
  variables: KeyValue[];
  tabState: StoredTabState | null;
  history: HistoryEntry[] | null;
}

export interface WorkspaceBackup {
  app: 'tessra';
  schemaVersion: 1;
  exportedAt: string;
  tessraVersion?: string;
  profile: {
    name: string;
  };
  data: WorkspaceBackupData;
}

export interface WorkspaceBackupImportResult {
  collections: number;
  environments: number;
  activeEnvironmentRestored: boolean;
  preImportBackupPath: string;
}

export interface EnvironmentVariableChangesResult {
  changed: boolean;
  conflicts: string[];
  appliedKeys: string[];
}

export interface StoredVariableScope {
  profileName: string;
  profileId: string;
  /** null은 요청 치환에 참여하지 않는 workspace 변수 저장소다. */
  environmentId: string | null;
}

// 조회용 snapshot은 내부 중첩 객체까지 동결한다. 수정하려면 getHistory()의 복사본을 사용한다.
export interface HistorySnapshot {
  readonly filePath: string;
  readonly entries: readonly HistoryEntry[];
  readonly count: number;
}

// 값이 없거나 기본값인 필드는 저장 경로에 따라 생략될 수 있어 내용 비교에서 제외한다.
const REQUEST_CONTENT_DEFAULTS: Record<string, unknown> = {
  requestType: 'http', bodyType: 'none', followRedirects: false, saveToHistory: true, tlsValidation: 'default',
  maxResponseSizeKb: 10 * 1024, stopAfterHeaders: false, skipDefaultHeaders: false, disableScripts: false, scriptsTrusted: true,
  webSocketKeepAliveEnabled: false, webSocketKeepAliveIntervalSeconds: 30, webSocketKeepAliveMessage: 'ping',
};
const REQUEST_CONTENT_FIELDS = [
  'method', 'url', 'headers', 'params', 'pathVariableOverrides', 'body', 'formData', 'binaryFilePath', 'auth', 'scripts',
  'timeout', 'retryCount', 'retryDelayMs', ...Object.keys(REQUEST_CONTENT_DEFAULTS),
] as const;

/** 창 사이의 요청 내용 비교용 식별값. 이름과 화면 표시 상태는 포함하지 않는다. */
export function requestContentFingerprint(request: Partial<Request> | Partial<TabState>): string {
  const canonical = (value: unknown): unknown => {
    if (value === undefined || value === null || value === '' || value === 0) { return undefined; }
    if (Array.isArray(value)) { return value.length > 0 ? value.map((entry) => canonical(entry) ?? null) : undefined; }
    if (typeof value !== 'object') { return value; }
    const entries = Object.entries(value)
      .map(([key, child]): [string, unknown] => [key, canonical(child)])
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  };
  const source = request as Record<string, unknown>;
  const content: Record<string, unknown> = {};
  for (const field of REQUEST_CONTENT_FIELDS) {
    if (source[field] !== REQUEST_CONTENT_DEFAULTS[field]) { content[field] = source[field]; }
  }
  // form-data 행 ID는 화면에서 다시 만들어질 수 있다.
  if (Array.isArray(content.formData)) {
    content.formData = content.formData.map((row: FormDataField) => ({ ...row, id: undefined }));
  }
  if ((content.auth as AuthConfig | undefined)?.type === 'none') { delete content.auth; }
  return createHash('sha256').update(JSON.stringify(canonical(content)) ?? '').digest('hex');
}

/** 읽은 뒤 다른 창이 저장해, 지금 쓰면 그 내용을 덮게 되는 경우. */
class StorageFileChangedError extends Error {
  constructor(filePath: string) {
    super(LocalizationService.t('error.storageChangedElsewhere', { file: path.basename(filePath) }));
  }
}

// globalStorage 경로에 JSON 파일로 데이터 영속화
export class StorageService {
  private static readonly DEFAULT_PROFILE_NAME = 'default';
  private static readonly PROFILE_ROOT_DIR = 'profiles';
  private static readonly PROFILE_META_FILE = 'profile.json';
  private static readonly WORKSPACE_BACKUP_SCHEMA_VERSION = 1;
  private static readonly WORKSPACE_BACKUP_APP = 'tessra';
  private static readonly WORKSPACE_BACKUP_DIR = 'backups';
  private static readonly IMPORT_RECOVERY_FILE = '.workspace-import-recovery.json';
  private static readonly IMPORT_FILES = ['collections.json', 'environments.json', 'default-headers.json', 'variables.json', 'active-environment.json'];
  private static readonly LEGACY_STORAGE_DIR_CANDIDATES = ['arc.arc-client', 'arc-client'];
  private static readonly STORAGE_DATA_INDICATOR_FILES = [
    'collections.json',
    'environments.json',
    'history.json',
  ];
  private static readonly MIGRATABLE_STORAGE_ENTRIES = [
    'collections.json',
    'history.json',
    'environments.json',
    'active-environment.json',
    'default-headers.json',
    'variables.json',
    'tab-state.json',
    StorageService.PROFILE_ROOT_DIR,
  ];
  private readonly rootStoragePath: string;
  private migratedLegacyStorage = false;
  private legacyMigrationError: string | null = null;
  private readonly corruptJsonWarnings = new Set<string>();
  private static readonly TRANSIENT_RENAME_ERRORS = new Set(['EPERM', 'EACCES', 'EBUSY']);
  private static readonly RENAME_RETRY_DELAYS_MS = [5, 10, 20, 40, 80, 100, 100, 100];
  private static readonly BLOCKED_PATH_COOLDOWN_MS = 30_000;
  private static readonly HISTORY_UPDATE_ATTEMPTS = 10;
  // 잠금을 쥔 창의 저장이 rename 재시도를 모두 쓰는 시간보다 길어야 한다.
  private static readonly HISTORY_LOCK_WAIT_MS = 2_000;
  private static readonly HISTORY_LOCK_SHORT_WAIT_MS = 100;
  private static readonly HISTORY_LOCK_FILE = '.history.json.lock';
  // 끝까지 막힌 대상과 다시 기다려도 되는 시각. 읽기 전용 파일 때문에 저장마다 멈추지 않게 한다.
  private readonly blockedPaths = new Map<string, number>();
  private readonly historySnapshots = new Map<string, { fingerprint: string; snapshot: HistorySnapshot }>();
  // 호출자에게 준 복사본이 어느 파일 내용에서 왔는지 기억해, 오래된 복사본의 저장만 거부한다.
  private readonly sourceRevisions = new WeakMap<object, { filePath: string; revision: string }>();
  private static readonly REVISION_TRACKED_FILES = new Set(['collections.json', 'environments.json', 'default-headers.json', 'variables.json']);
  // 이름을 바꾸기 전에 시작된 작업이 옛 프로필 폴더를 다시 만들지 않게 한다.
  private readonly profileRenames = new Map<string, { newName: string; deactivated: boolean }>();
  // 이 창이 저장했거나 화면에 복원한 탭. 다른 창의 탭과 구분하며 창을 다시 로드해도 유지한다.
  private static readonly TAB_OWNERSHIP_KEY = 'tessra.tabOwnership.';
  private readonly tabOwnership = new Map<string, Set<string>>();
  private readonly workspaceState: vscode.Memento | undefined;
  private sharedTabsNoticeShown = false;

  constructor(context: vscode.ExtensionContext) {
    this.rootStoragePath = context.globalStorageUri.fsPath;
    this.workspaceState = context.workspaceState;
    this.ensureDir(this.rootStoragePath);
    try {
      this.migratedLegacyStorage = this.migrateLegacyStorageIfNeeded();
    } catch (err: unknown) {
      this.legacyMigrationError = err instanceof Error ? err.message : String(err);
    }
  }

  // globalStorage 경로 반환 (임시 파일 등에 활용)
  getStoragePath(): string {
    return this.getActiveStoragePath();
  }

  didMigrateLegacyStorage(): boolean {
    return this.migratedLegacyStorage;
  }

  getLegacyMigrationError(): string | null {
    return this.legacyMigrationError;
  }

  private migrateLegacyStorageIfNeeded(): boolean {
    if (this.hasStorageData(this.rootStoragePath)) { return false; }

    const legacyStoragePath = this.findLegacyStoragePath();
    if (!legacyStoragePath) { return false; }

    let copied = false;
    for (const entry of StorageService.MIGRATABLE_STORAGE_ENTRIES) {
      const sourcePath = path.join(legacyStoragePath, entry);
      if (!fs.existsSync(sourcePath)) { continue; }
      const targetPath = path.join(this.rootStoragePath, entry);
      copied = this.copyStorageEntry(sourcePath, targetPath) || copied;
    }
    return copied;
  }

  private hasStorageData(storagePath: string): boolean {
    return StorageService.STORAGE_DATA_INDICATOR_FILES.some((entry) => fs.existsSync(path.join(storagePath, entry)));
  }

  private findLegacyStoragePath(): string | null {
    const storageParent = path.dirname(this.rootStoragePath);
    for (const dirName of StorageService.LEGACY_STORAGE_DIR_CANDIDATES) {
      const candidate = path.join(storageParent, dirName);
      if (fs.existsSync(candidate) && this.hasStorageData(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  private copyStorageEntry(sourcePath: string, targetPath: string): boolean {
    if (fs.existsSync(targetPath)) { return false; }

    const stat = fs.lstatSync(sourcePath);
    if (stat.isSymbolicLink()) { return false; }

    if (stat.isDirectory()) {
      let copied = false;
      this.ensureDir(targetPath);
      for (const entry of fs.readdirSync(sourcePath)) {
        copied = this.copyStorageEntry(path.join(sourcePath, entry), path.join(targetPath, entry)) || copied;
      }
      return copied;
    }

    if (!stat.isFile()) { return false; }
    this.ensureDir(path.dirname(targetPath));
    fs.copyFileSync(sourcePath, targetPath, fs.constants.COPYFILE_EXCL);
    return true;
  }

  getWorkspaceProfileName(): string {
    const configured = vscode.workspace.getConfiguration('tessra').get<string>(
      'workspaceProfile',
      StorageService.DEFAULT_PROFILE_NAME
    );
    const trimmed = String(configured || '').trim();
    return trimmed || StorageService.DEFAULT_PROFILE_NAME;
  }

  // 이름/경로와 별도로 비밀 저장 키의 프로필 ID를 유지한다. backup import는 이를 교체하지 않는다.
  getWorkspaceProfileId(profileName = this.getWorkspaceProfileName()): string {
    const storagePath = this.getStoragePathForProfile(profileName);
    const metaPath = path.join(storagePath, StorageService.PROFILE_META_FILE);
    const meta = this.readJson<{ name?: string; id?: string }>(metaPath, {}, (raw) => {
      const data = this.asObject(raw, 'Workspace profile');
      if (typeof data.name !== 'undefined' && (typeof data.name !== 'string' || !data.name.trim())) {
        throw new Error('Workspace profile name is invalid.');
      }
      if (typeof data.id !== 'undefined' && !StorageService.isStableVariableId(data.id)) {
        throw new Error('Workspace profile identity is invalid.');
      }
      return data as { name?: string; id?: string };
    });
    this.requireRecoveredJson(metaPath);
    const currentName = this.resolveRenamedProfile(profileName);
    if (meta.name && meta.name !== currentName) { throw new Error('Workspace profile identity does not match.'); }
    if (meta.id) {
      if (!StorageService.isStableVariableId(meta.id)) { throw new Error('Invalid workspace profile identity.'); }
      return meta.id;
    }
    const id = randomUUID();
    this.writeJsonFile(metaPath, { ...meta, name: currentName, id });
    return id;
  }

  /** 이름 변경 전에 고정된 프로필 이름을 현재 이름으로 해석한다. 옛 이름을 다시 활성화하면 별도 프로필로 취급한다. */
  private resolveRenamedProfile(profileName: string): string {
    const activeName = this.profileRenames.size > 0 ? this.getWorkspaceProfileName() : '';
    for (const [oldName, rename] of this.profileRenames) {
      if (activeName !== oldName) { rename.deactivated = true; }
      else if (rename.deactivated) {
        this.profileRenames.delete(oldName);
        this.releasePreviousProfileName(oldName);
      }
    }
    return this.followRenamedProfile(this.profileRenames.get(profileName)?.newName ?? profileName);
  }

  /** 설정에 적힌 프로필이 다른 창에서 이름이 바뀌었으면 새 이름을, 아니면 설정 값을 반환한다. */
  getCurrentWorkspaceProfileName(): string {
    return this.resolveRenamedProfile(this.getWorkspaceProfileName());
  }

  // 폴더가 없어진 이름을 다른 프로필이 이전 이름으로 기록했으면 그 프로필을 따른다. 빈 폴더를 새로 만들지 않는다.
  private followRenamedProfile(profileName: string): string {
    if (profileName === StorageService.DEFAULT_PROFILE_NAME || fs.existsSync(this.resolveProfilePath(profileName))) { return profileName; }
    const renamed = this.readProfileMetas().find(({ meta }) => meta.previousNames?.includes(profileName))?.meta.name;
    if (!renamed) { return profileName; }
    this.recordProfileRename(profileName, renamed);
    return renamed;
  }

  /** 새 프로필이 이 이름을 쓸 수 있게 이전 이름 기록을 지운다. */
  releasePreviousProfileName(profileName: string): void {
    for (const { filePath, meta } of this.readProfileMetas()) {
      if (!meta.previousNames?.includes(profileName)) { continue; }
      this.writeJsonFile(filePath, { ...meta, previousNames: meta.previousNames.filter((name) => name !== profileName) });
    }
  }

  // 손상된 프로필 정보는 건너뛴다. 해당 프로필을 실제로 사용할 때 별도로 경고한다.
  private readProfileMetas(): Array<{ filePath: string; meta: { name: string; id?: string; previousNames?: string[] } }> {
    const profilesRoot = path.join(this.rootStoragePath, StorageService.PROFILE_ROOT_DIR);
    if (!fs.existsSync(profilesRoot)) { return []; }
    return fs.readdirSync(profilesRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap((entry) => {
      const filePath = path.join(profilesRoot, entry.name, StorageService.PROFILE_META_FILE);
      try {
        const meta = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        if (typeof meta?.name !== 'string' || !meta.name) { return []; }
        return [{ filePath, meta: { ...meta, previousNames: StorageService.readPreviousNames(meta.previousNames) } }];
      } catch {
        return [];
      }
    });
  }

  private static readPreviousNames(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [];
  }

  private getStoragePathForProfile(requestedName: string): string {
    const profileName = this.resolveRenamedProfile(requestedName);
    if (profileName === StorageService.DEFAULT_PROFILE_NAME) {
      this.recoverInterruptedImport(this.rootStoragePath);
      return this.rootStoragePath;
    }
    const storagePath = this.resolveProfilePath(profileName);
    this.ensureDir(storagePath);
    this.ensureProfileMeta(storagePath, profileName);
    this.recoverInterruptedImport(storagePath);
    return storagePath;
  }

  static isStableVariableId(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  }

  getVariableScope(environmentId: string | null, profileName = this.getWorkspaceProfileName()): StoredVariableScope {
    return { profileName, profileId: this.getWorkspaceProfileId(profileName), environmentId };
  }

  private scopedVariableFile(scope: StoredVariableScope): string {
    if (this.getWorkspaceProfileId(scope.profileName) !== scope.profileId) {
      throw new Error('Workspace profile identity changed.');
    }
    return path.join(this.getStoragePathForProfile(scope.profileName), scope.environmentId === null ? 'variables.json' : 'environments.json');
  }

  getScopedVariables(scope: StoredVariableScope): KeyValue[] {
    const filePath = this.scopedVariableFile(scope);
    if (scope.environmentId === null) {
      const variables = this.readJson<KeyValue[]>(filePath, [], (value) => this.normalizeVariableArray(value, 'Variables'));
      this.requireRecoveredJson(filePath);
      return variables;
    }
    const environments = this.readJson<Environment[]>(filePath, [], (value) => this.normalizeEnvironmentArray(value, 'Environments'));
    this.requireRecoveredJson(filePath);
    const matching = environments.filter((env) => env.id === scope.environmentId);
    if (matching.length !== 1) { throw new Error('Environment is missing or its identity is ambiguous.'); }
    return matching[0].variables;
  }

  ensureVariableIds(scope: StoredVariableScope): KeyValue[] {
    const before = this.getScopedVariables(scope);
    if (before.every((variable) => variable.id)) { return before; }
    const next = before.map((variable) => ({ ...variable, id: variable.id ?? randomUUID() }));
    this.compareAndSaveScopedVariables(scope, before, next);
    return next;
  }

  // 비동기 키체인 작업 후 이름/ID/값의 동시 변경을 덮어쓰지 않는다. 실제 JSON 쓰기는 기존 atomic rename을 사용한다.
  compareAndSaveScopedVariables(scope: StoredVariableScope, expected: KeyValue[], next: KeyValue[]): void {
    const filePath = this.scopedVariableFile(scope);
    const normalized = this.normalizeVariableArray(next, 'Variables');
    const serialize = (variables: KeyValue[]) => JSON.stringify(variables);
    if (scope.environmentId === null) {
      const current = this.getScopedVariables(scope);
      if (serialize(current) !== serialize(expected)) { throw new Error('Variables changed during the secret operation.'); }
      this.writeJsonFile(filePath, normalized);
      return;
    }
    const environments = this.readJson<Environment[]>(filePath, [], (value) => this.normalizeEnvironmentArray(value, 'Environments'));
    this.requireRecoveredJson(filePath);
    const matches = environments.filter((env) => env.id === scope.environmentId);
    if (matches.length !== 1 || serialize(matches[0].variables) !== serialize(expected)) {
      throw new Error('Variables changed during the secret operation.');
    }
    matches[0].variables = normalized;
    this.writeJsonFile(filePath, environments);
  }

  listProfiles(): string[] {
    const names = new Set<string>([StorageService.DEFAULT_PROFILE_NAME]);
    const profilesRoot = path.join(this.rootStoragePath, StorageService.PROFILE_ROOT_DIR);

    if (fs.existsSync(profilesRoot)) {
      for (const entry of fs.readdirSync(profilesRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) { continue; }
        const dirPath = path.join(profilesRoot, entry.name);
        const meta = this.readJson<{ name?: string } | null>(path.join(dirPath, StorageService.PROFILE_META_FILE), null);
        const displayName = typeof meta?.name === 'string' && meta.name.trim() ? meta.name.trim() : entry.name;
        names.add(displayName);
      }
    }

    return Array.from(names).sort((left, right) => {
      if (left === StorageService.DEFAULT_PROFILE_NAME) { return -1; }
      if (right === StorageService.DEFAULT_PROFILE_NAME) { return 1; }
      return left.localeCompare(right);
    });
  }

  private getActiveStoragePath(): string {
    const profileName = this.resolveRenamedProfile(this.getWorkspaceProfileName());
    if (profileName === StorageService.DEFAULT_PROFILE_NAME) {
      this.ensureDir(this.rootStoragePath);
      this.recoverInterruptedImport(this.rootStoragePath);
      return this.rootStoragePath;
    }

    const profilePath = this.resolveProfilePath(profileName);
    this.ensureDir(profilePath);
    this.ensureProfileMeta(profilePath, profileName);
    this.recoverInterruptedImport(profilePath);
    return profilePath;
  }

  private resolveProfilePath(profileName: string): string {
    const profilesRoot = path.join(this.rootStoragePath, StorageService.PROFILE_ROOT_DIR);
    const profilePath = path.join(profilesRoot, this.toProfileDirectoryName(profileName));
    const legacyProfilePath = this.findLegacyProfilePath(profilesRoot, profileName, profilePath);
    return legacyProfilePath ?? profilePath;
  }

  private findLegacyProfilePath(profilesRoot: string, profileName: string, profilePath: string): string | null {
    const legacyDirName = this.toLegacyProfileDirectoryName(profileName);
    const legacyPath = path.join(profilesRoot, legacyDirName);
    if (legacyPath === profilePath || !fs.existsSync(legacyPath) || fs.existsSync(profilePath)) {
      return null;
    }

    const meta = this.readJson<{ name?: string } | null>(
      path.join(legacyPath, StorageService.PROFILE_META_FILE),
      null
    );
    if (meta?.name === profileName || (!meta?.name && path.basename(legacyPath) === legacyDirName)) {
      return legacyPath;
    }
    return null;
  }

  private ensureProfileMeta(profilePath: string, profileName: string): void {
    const metaPath = path.join(profilePath, StorageService.PROFILE_META_FILE);
    const current = this.readJson<{ name?: string } | null>(metaPath, null);
    if (current?.name && current.name !== profileName) {
      throw new Error(`Workspace profile "${profileName}" collides with existing profile "${current.name}".`);
    }
    if (current?.name === profileName) { return; }
    this.writeJsonFile(metaPath, { name: profileName });
  }

  private toProfileDirectoryName(profileName: string): string {
    const encoded = Buffer.from(profileName, 'utf-8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
    return `profile-${encoded || StorageService.DEFAULT_PROFILE_NAME}`;
  }

  private toLegacyProfileDirectoryName(profileName: string): string {
    const sanitized = profileName
      .replace(/[<>:"/\\|?*\u0000-\u001F]+/g, '-')
      .replace(/[. ]+$/g, '')
      .trim();
    return sanitized || StorageService.DEFAULT_PROFILE_NAME;
  }

  private ensureDir(targetPath: string): void {
    if (!fs.existsSync(targetPath)) {
      fs.mkdirSync(targetPath, { recursive: true });
    }
  }

  private resolveFilePath(fileName: string): string {
    return path.join(this.getActiveStoragePath(), fileName);
  }

  private readJson<T>(filePath: string, fallback: T, normalize?: (value: unknown) => T): T {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf-8');
        const parsed: unknown = JSON.parse(raw);
        const result = normalize ? normalize(parsed) : parsed as T;
        this.corruptJsonWarnings.delete(filePath);
        this.rememberSource(filePath, result, raw);
        return result;
      }
      this.corruptJsonWarnings.delete(filePath);
      this.rememberSource(filePath, fallback, null);
    } catch (err: unknown) {
      this.handleCorruptJson(filePath, err);
    }
    return fallback;
  }

  private rememberSource(filePath: string, value: unknown, raw: string | null): void {
    if (!value || typeof value !== 'object' || !StorageService.REVISION_TRACKED_FILES.has(path.basename(filePath))) { return; }
    this.sourceRevisions.set(value, { filePath, revision: this.contentRevision(raw) });
  }

  private contentRevision(raw: string | null): string {
    return raw === null ? 'missing' : createHash('sha256').update(raw).digest('hex');
  }

  // 읽은 뒤 다른 창이 저장한 파일을 오래된 복사본으로 덮지 않는다. 새로 만든 데이터는 검사 대상이 아니다.
  // 검사한 내용의 지문을 돌려주어 임시 파일을 쓰는 동안 바뀐 경우도 rename 직전에 걸러낸다.
  private requireCurrentSource(filePath: string, source: unknown): string | undefined {
    const read = source && typeof source === 'object' ? this.sourceRevisions.get(source) : undefined;
    if (!read) { return undefined; }
    const fingerprint = this.getFileFingerprint(filePath);
    const raw = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf-8') : null;
    if (read.filePath !== filePath || read.revision !== this.contentRevision(raw)) {
      throw new StorageFileChangedError(filePath);
    }
    return fingerprint;
  }

  private handleCorruptJson(filePath: string, err: unknown): void {
    if (this.corruptJsonWarnings.has(filePath)) { return; }
    this.corruptJsonWarnings.add(filePath);

    const backupPath = this.backupCorruptJson(filePath);
    const message = err instanceof Error ? err.message : String(err);
    vscode.window.showWarningMessage(LocalizationService.t('warn.storageJsonCorrupt', {
      file: path.basename(filePath),
      message,
      backup: backupPath ?? 'backup unavailable',
    }));
  }

  private backupCorruptJson(filePath: string): string | null {
    try {
      const backupPath = this.createCorruptBackupPath(filePath);
      fs.copyFileSync(filePath, backupPath, fs.constants.COPYFILE_EXCL);
      return backupPath;
    } catch {
      return null;
    }
  }

  private createCorruptBackupPath(filePath: string): string {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const basePath = `${filePath}.corrupt-${timestamp}`;
    let candidate = basePath;
    let index = 1;
    while (fs.existsSync(candidate)) {
      candidate = `${basePath}-${index}`;
      index++;
    }
    return candidate;
  }

  private writeJson(filePath: string, data: unknown, source: unknown = data, expected?: string): void {
    this.prepareDirectory(filePath);
    this.writeJsonFile(filePath, data, source, expected);
  }

  private prepareDirectory(filePath: string): void {
    const dirPath = path.dirname(filePath);
    this.ensureDir(dirPath);
    if (path.basename(filePath) !== StorageService.PROFILE_META_FILE && dirPath !== this.rootStoragePath) {
      const profileName = this.resolveRenamedProfile(this.getWorkspaceProfileName());
      if (profileName !== StorageService.DEFAULT_PROFILE_NAME) {
        this.ensureProfileMeta(dirPath, profileName);
      }
    }
  }

  private writeJsonFile(filePath: string, data: unknown, source: unknown = data, expected?: string): void {
    this.requireRecoveredJson(filePath);
    this.validateExistingStore(filePath);
    const checked = this.requireCurrentSource(filePath, source) ?? expected;
    // 완료된 참조는 값 property도 제외하며 pending의 복구용 원본은 유지한다.
    const contents = stringifySecretReferences(data);
    this.writeFileAtomically(filePath, contents, false, checked);
    this.rememberSource(filePath, source, contents);
  }

  private validateExistingStore(filePath: string): void {
    const normalize = this.getStoreNormalizer(filePath);
    if (!normalize) { return; }
    // 저장보다 먼저 읽는 호출 순서에 손상 보호를 의존하지 않는다.
    this.readJson(filePath, null, normalize);
    this.requireRecoveredJson(filePath);
  }

  private getStoreNormalizer(filePath: string): ((value: unknown) => unknown) | undefined {
    const normalizers: Record<string, (value: unknown) => unknown> = {
      'collections.json': value => this.normalizeCollectionArray(value, 'Collections'),
      'environments.json': value => this.normalizeEnvironmentArray(value, 'Environments'),
      'default-headers.json': value => this.normalizeKeyValueArray(value, 'Default headers'),
      'variables.json': value => this.normalizeVariableArray(value, 'Variables'),
      'tab-state.json': value => this.normalizeStoredTabState(value, 'Tab state'),
      'active-environment.json': value => {
        if (value !== null && typeof value !== 'string') { throw new Error('Active environment ID must be a string or null.'); }
        return value;
      },
    };
    return normalizers[path.basename(filePath)];
  }

  private writeFileAtomically(filePath: string, contents: string | Buffer, exclusive = false, expected?: string): void {
    const dirPath = path.dirname(filePath);
    this.ensureDir(dirPath);
    const tempPath = path.join(
      dirPath,
      `.${path.basename(filePath)}.${process.pid}.${Date.now().toString(36)}.tmp`
    );
    try {
      fs.writeFileSync(tempPath, contents, 'utf-8');
      if (exclusive) {
        fs.linkSync(tempPath, filePath);
        fs.unlinkSync(tempPath);
      } else {
        this.renameWithRetry(tempPath, filePath, expected);
      }
    } catch (err: unknown) {
      try {
        if (fs.existsSync(tempPath)) {
          fs.unlinkSync(tempPath);
        }
      } catch {
        // 임시 파일 정리 실패는 원래 쓰기 실패를 가리지 않는다.
      }
      throw err;
    }
  }

  /**
   * Windows는 백신·검색 색인·다른 창이 파일을 읽는 짧은 동안에도 rename을 거절한다.
   * 저장은 동기식이므로 합계 0.5초 안에서만 다시 시도하고, 계속 막히면 원래 오류를 그대로 전달한다.
   * 끝까지 막힌 대상은 한동안 기다리지 않고 한 번만 시도한다.
   * 대상이 expected(내용을 읽은 시점의 지문)와 달라졌으면 다른 창의 저장을 덮지 않도록 멈춘다.
   */
  private renameWithRetry(from: string, to: string, expected?: string): void {
    const identify = () => { try { return this.getFileFingerprint(to); } catch { return 'unreadable'; } };
    const target = expected ?? identify();
    for (let attempt = 0; ; attempt++) {
      if ((attempt > 0 || expected !== undefined) && identify() !== target) { throw new StorageFileChangedError(to); }
      try {
        fs.renameSync(from, to);
        this.blockedPaths.delete(to);
        return;
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException | null)?.code ?? '';
        if (process.platform !== 'win32' || !StorageService.TRANSIENT_RENAME_ERRORS.has(code)) { throw error; }
        if (attempt >= StorageService.RENAME_RETRY_DELAYS_MS.length) {
          this.blockedPaths.set(to, Date.now() + StorageService.BLOCKED_PATH_COOLDOWN_MS);
          throw error;
        }
        if (Date.now() < (this.blockedPaths.get(to) ?? 0)) { throw error; }
        this.pause(StorageService.RENAME_RETRY_DELAYS_MS[attempt]);
      }
    }
  }

  private pause(ms: number): void {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  }

  private requireRecoveredJson(filePath: string): void {
    if (this.corruptJsonWarnings.has(filePath)) {
      throw new Error(LocalizationService.t('error.storageJsonRecoveryRequired', { file: path.basename(filePath) }));
    }
  }

  private formatBackupTimestamp(date = new Date()): string {
    const pad = (value: number) => String(value).padStart(2, '0');
    return [
      date.getFullYear(),
      pad(date.getMonth() + 1),
      pad(date.getDate()),
      '-',
      pad(date.getHours()),
      pad(date.getMinutes()),
      pad(date.getSeconds()),
    ].join('');
  }

  private createPreImportBackup(tessraVersion?: string): string {
    const backup = this.exportWorkspaceBackup(tessraVersion);
    const backupDir = path.join(this.rootStoragePath, StorageService.WORKSPACE_BACKUP_DIR);
    const timestamp = this.formatBackupTimestamp();
    let backupPath = path.join(backupDir, `tessra-preimport-${timestamp}.tessra-backup.json`);
    let index = 1;
    while (fs.existsSync(backupPath)) {
      backupPath = path.join(backupDir, `tessra-preimport-${timestamp}-${index}.tessra-backup.json`);
      index++;
    }
    this.writeJsonFile(backupPath, backup);
    return backupPath;
  }

  private asObject(value: unknown, label: string): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`${label} must be an object.`);
    }
    return value as Record<string, unknown>;
  }

  private asArray<T>(value: unknown, label: string): T[] {
    if (!Array.isArray(value)) {
      throw new Error(`${label} must be an array.`);
    }
    return value as T[];
  }

  private asString(value: unknown, label: string): string {
    if (typeof value !== 'string') {
      throw new Error(`${label} must be a string.`);
    }
    return value;
  }

  private normalizeStringValue(value: unknown, label: string): string {
    if (typeof value === 'undefined' || value === null) { return ''; }
    if (typeof value === 'string') { return value; }
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
      return String(value);
    }
    throw new Error(`${label} must be a string-compatible value.`);
  }

  private normalizeEnabled(value: unknown, label = 'enabled'): boolean {
    if (typeof value === 'undefined' || value === null) { return true; }
    if (typeof value !== 'boolean') { throw new Error(`${label} must be a boolean.`); }
    return value;
  }

  private normalizeKeyValue(value: unknown, label: string): KeyValue {
    const item = this.asObject(value, label);
    const key = typeof item.key === 'string'
      ? item.key
      : typeof item.name === 'string'
        ? item.name
        : null;
    if (key === null) {
      throw new Error(`${label}.key or ${label}.name must be a string.`);
    }
    return {
      ...item,
      key,
      value: this.normalizeStringValue(item.value, `${label}.value`),
      enabled: this.normalizeEnabled(item.enabled, `${label}.enabled`),
    } as KeyValue;
  }

  private normalizeKeyValueArray(value: unknown, label: string): KeyValue[] {
    return this.asArray<unknown>(value, label).map((item, index) =>
      this.normalizeKeyValue(item, `${label}[${index}]`)
    );
  }

  private normalizeOptionalKeyValueArray(value: unknown, label: string): KeyValue[] {
    if (typeof value === 'undefined' || value === null) { return []; }
    return this.normalizeKeyValueArray(value, label);
  }

  private normalizeVariableArray(value: unknown, label: string): KeyValue[] {
    const seen = new Set<string>();
    return this.normalizeKeyValueArray(value, label).map((variable, index) => {
      if (variable.id !== undefined) {
        if (!StorageService.isStableVariableId(variable.id) || seen.has(variable.id)) {
          throw new Error(`${label}[${index}].id must be a unique UUID.`);
        }
        seen.add(variable.id);
      }
      for (const field of ['secretRef', 'secretPendingRef'] as const) {
        const ref = variable[field];
        if (ref !== undefined && (!ref || !StorageService.isStableVariableId(ref.id) || !variable.id)) {
          throw new Error(`${label}[${index}].${field} requires stable variable and secret IDs.`);
        }
      }
      return variable.secretRef && !variable.secretPendingRef ? { ...variable, value: '' } : variable;
    });
  }

  private normalizeCollectionArray(value: unknown, label: string): Collection[] {
    return this.asArray<unknown>(value, label).map((item, index) => {
      const collection = this.asObject(item, `${label}[${index}]`);
      return {
        ...collection,
        id: this.asString(collection.id, `${label}[${index}].id`),
        name: this.asString(collection.name, `${label}[${index}].name`),
        items: this.normalizeCollectionItems(collection.items, `${label}[${index}].items`),
      } as Collection;
    });
  }

  private normalizeCollectionItems(value: unknown, label: string): CollectionItem[] {
    if (typeof value === 'undefined' || value === null) { return []; }
    if (!Array.isArray(value)) { throw new Error(`${label} must be an array.`); }
    return value.map((item, index) => this.normalizeCollectionItem(item, `${label}[${index}]`));
  }

  private normalizeCollectionItem(value: unknown, label: string): CollectionItem {
    const item = this.asObject(value, label);
    const type = item.type;
    if (type !== 'request' && type !== 'folder') {
      throw new Error(`${label}.type must be "request" or "folder".`);
    }

    if (type === 'folder') {
      return {
        ...item,
        id: this.asString(item.id, `${label}.id`),
        type,
        name: this.asString(item.name, `${label}.name`),
        children: this.normalizeCollectionItems(item.children, `${label}.children`),
      } as CollectionItem;
    }

    return {
      ...item,
      id: this.asString(item.id, `${label}.id`),
      type,
      name: this.asString(item.name, `${label}.name`),
      request: this.normalizeCollectionRequest(item.request, `${label}.request`),
    } as CollectionItem;
  }

  private normalizeBodyType(value: unknown, label = 'bodyType'): RequestBodyType {
    if (typeof value === 'undefined' || value === null) { return 'none'; }
    const supported: RequestBodyType[] = ['none', 'json', 'xml', 'form', 'formdata', 'binary', 'raw', 'text'];
    if (typeof value !== 'string' || !supported.includes(value as RequestBodyType)) {
      throw new Error(`${label} has an unsupported value.`);
    }
    return value as RequestBodyType;
  }

  private normalizeAuth(value: unknown, label: string): AuthConfig {
    if (typeof value === 'undefined' || value === null) { return { type: 'none' }; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`${label} must be an object.`);
    }

    const auth = value as Record<string, unknown>;
    const type = auth.type;
    if (type === 'none' || typeof type === 'undefined' || type === null) {
      return { ...auth, type: 'none' } as AuthConfig;
    }
    if (type === 'basic') {
      const basic = auth.basic;
      if (typeof basic === 'undefined' || basic === null) {
        return { ...auth, type, basic: { username: '', password: '' } } as AuthConfig;
      }
      const config = this.asObject(basic, `${label}.basic`);
      return {
        ...auth,
        type,
        basic: {
          username: this.normalizeStringValue(config.username, `${label}.basic.username`),
          password: this.normalizeStringValue(config.password, `${label}.basic.password`),
        },
      } as AuthConfig;
    }
    if (type === 'bearer') {
      const bearer = auth.bearer;
      if (typeof bearer === 'undefined' || bearer === null) {
        return { ...auth, type, bearer: { token: '' } } as AuthConfig;
      }
      const config = this.asObject(bearer, `${label}.bearer`);
      return {
        ...auth,
        type,
        bearer: { token: this.normalizeStringValue(config.token, `${label}.bearer.token`) },
      } as AuthConfig;
    }
    if (type === 'apikey') {
      const apikey = auth.apikey;
      if (typeof apikey === 'undefined' || apikey === null) {
        return { ...auth, type, apikey: { key: '', value: '', addTo: 'header' } } as AuthConfig;
      }
      const config = this.asObject(apikey, `${label}.apikey`);
      const addTo = config.addTo === 'query' ? 'query' : 'header';
      return {
        ...auth,
        type,
        apikey: {
          key: this.normalizeStringValue(config.key, `${label}.apikey.key`),
          value: this.normalizeStringValue(config.value, `${label}.apikey.value`),
          addTo,
        },
      } as AuthConfig;
    }
    throw new Error(`${label}.type must be "none", "basic", "bearer", or "apikey".`);
  }

  private normalizeOptionalFormData(value: unknown, label: string): FormDataField[] {
    if (typeof value === 'undefined' || value === null) { return []; }
    return this.asArray<unknown>(value, label).map((raw, index) => {
      const field = this.asObject(raw, `${label}[${index}]`);
      const type = field.type === 'file' ? 'file' : field.type === 'text' || typeof field.type === 'undefined'
        ? 'text'
        : null;
      if (!type) { throw new Error(`${label}[${index}].type must be "text" or "file".`); }
      return {
        ...field,
        id: this.asString(field.id, `${label}[${index}].id`),
        key: this.normalizeStringValue(field.key, `${label}[${index}].key`),
        value: this.normalizeStringValue(field.value, `${label}[${index}].value`),
        enabled: this.normalizeEnabled(field.enabled, `${label}[${index}].enabled`),
        type,
      } as FormDataField;
    });
  }

  private normalizeOptionalPathVariableOverrides(value: unknown, label: string): Array<{ key: string; value: string }> {
    if (typeof value === 'undefined' || value === null) { return []; }
    return this.asArray<unknown>(value, label).map((raw, index) => {
      const override = this.asObject(raw, `${label}[${index}]`);
      return {
        ...override,
        key: this.asString(override.key, `${label}[${index}].key`),
        value: this.normalizeStringValue(override.value, `${label}[${index}].value`),
      };
    });
  }

  private normalizeOptionalScripts(value: unknown, label: string): { preRequest: string; test: string } | undefined {
    if (typeof value === 'undefined' || value === null) { return undefined; }
    const scripts = this.asObject(value, label);
    return {
      ...scripts,
      preRequest: this.normalizeStringValue(scripts.preRequest, `${label}.preRequest`),
      test: this.normalizeStringValue(scripts.test, `${label}.test`),
    };
  }

  private normalizeOptionalBoolean(value: unknown, label: string): boolean | undefined {
    if (typeof value === 'undefined' || value === null) { return undefined; }
    if (typeof value !== 'boolean') { throw new Error(`${label} must be a boolean.`); }
    return value;
  }

  private normalizeOptionalNumber(value: unknown, label: string): number | undefined {
    if (typeof value === 'undefined' || value === null) { return undefined; }
    if (typeof value !== 'number' || !Number.isFinite(value)) { throw new Error(`${label} must be a finite number.`); }
    return value;
  }

  private normalizeOptionalEnum<T extends string>(value: unknown, label: string, values: readonly T[]): T | undefined {
    if (typeof value === 'undefined' || value === null) { return undefined; }
    if (typeof value !== 'string' || !values.includes(value as T)) { throw new Error(`${label} has an unsupported value.`); }
    return value as T;
  }

  private normalizeRequest(value: unknown, label: string, includeName: boolean): Request {
    const request = this.asObject(value, label);
    const result: Record<string, unknown> = {
      ...request,
      id: this.asString(request.id, `${label}.id`),
      name: includeName ? this.asString(request.name, `${label}.name`) : this.normalizeStringValue(request.name, `${label}.name`),
      method: this.asString(request.method, `${label}.method`),
      url: this.asString(request.url, `${label}.url`),
      headers: this.normalizeOptionalKeyValueArray(request.headers, `${label}.headers`),
      params: this.normalizeOptionalKeyValueArray(request.params, `${label}.params`),
      pathVariableOverrides: this.normalizeOptionalPathVariableOverrides(request.pathVariableOverrides, `${label}.pathVariableOverrides`),
      body: this.normalizeStringValue(request.body, `${label}.body`),
      bodyType: this.normalizeBodyType(request.bodyType, `${label}.bodyType`),
      formData: this.normalizeOptionalFormData(request.formData, `${label}.formData`),
      binaryFilePath: this.normalizeStringValue(request.binaryFilePath, `${label}.binaryFilePath`),
      auth: this.normalizeAuth(request.auth, `${label}.auth`),
      scripts: this.normalizeOptionalScripts(request.scripts, `${label}.scripts`),
    };

    result.requestType = this.normalizeOptionalEnum(request.requestType, `${label}.requestType`, ['http', 'websocket'] as const);
    result.timeout = this.normalizeOptionalNumber(request.timeout, `${label}.timeout`);
    for (const [key, values] of [
      ['tlsValidation', ['default', 'strict', 'insecure'] as const],
      ['requestEditorTab', ['params', 'headers', 'body', 'auth', 'scripts', 'settings'] as const],
      ['jsonFormatStyle', ['pretty', 'compact'] as const],
      ['xmlFormatStyle', ['pretty', 'compact', 'inline'] as const],
      ['formatIndent', ['2', '4', 'tab'] as const],
    ] as const) {
      result[key] = this.normalizeOptionalEnum(request[key], `${label}.${key}`, values);
    }
    for (const key of [
      'autoName', 'followRedirects', 'saveToHistory', 'stopAfterHeaders', 'skipDefaultHeaders',
      'disableScripts', 'scriptsTrusted', 'webSocketKeepAliveEnabled', 'responseSearchCaseSensitive',
      'responseSearchRegex', 'scriptHelpCollapsed', 'pinned',
    ]) {
      result[key] = this.normalizeOptionalBoolean(request[key], `${label}.${key}`);
    }
    for (const key of [
      'maxResponseSizeKb', 'retryCount', 'retryDelayMs', 'webSocketKeepAliveIntervalSeconds',
      'requestSplitHeightPx', 'responseSearchIndex', 'requestStartedAt', 'requestEndedAt', 'durationMs',
    ]) {
      result[key] = this.normalizeOptionalNumber(request[key], `${label}.${key}`);
    }
    result.responseSearchQuery = typeof request.responseSearchQuery === 'undefined' || request.responseSearchQuery === null
      ? undefined
      : this.normalizeStringValue(request.responseSearchQuery, `${label}.responseSearchQuery`);
    result.webSocketKeepAliveMessage = typeof request.webSocketKeepAliveMessage === 'undefined' || request.webSocketKeepAliveMessage === null
      ? undefined
      : this.normalizeStringValue(request.webSocketKeepAliveMessage, `${label}.webSocketKeepAliveMessage`);
    return result as unknown as Request;
  }

  private normalizeCollectionRequest(value: unknown, label: string): Request {
    return this.normalizeRequest(value, label, true);
  }

  private normalizeEnvironmentArray(value: unknown, label: string): Environment[] {
    return this.asArray<unknown>(value, label).map((item, index) => {
      const environment = this.asObject(item, `${label}[${index}]`);
      return {
        ...environment,
        id: this.asString(environment.id, `${label}[${index}].id`),
        name: this.asString(environment.name, `${label}[${index}].name`),
        variables: this.normalizeVariableArray(environment.variables ?? [], `${label}[${index}].variables`),
      } as Environment;
    });
  }

  private normalizeHistoryResponse(value: unknown, label: string): { status: number; statusText: string; time: number } | null {
    if (value === null || typeof value === 'undefined') { return null; }
    const response = this.asObject(value, label);
    const status = response.status;
    const time = response.time;
    if (typeof status !== 'number' || !Number.isFinite(status)) {
      throw new Error(`${label}.status must be a finite number.`);
    }
    if (typeof time !== 'number' || !Number.isFinite(time)) {
      throw new Error(`${label}.time must be a finite number.`);
    }
    return {
      ...response,
      status,
      statusText: this.normalizeStringValue(response.statusText, `${label}.statusText`),
      time,
    };
  }

  private normalizeHistoryArray(value: unknown, label: string): HistoryEntry[] {
    return this.asArray<unknown>(value, label).map((raw, index) => {
      const entry = this.asObject(raw, `${label}[${index}]`);
      const timestamp = entry.timestamp;
      if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
        throw new Error(`${label}[${index}].timestamp must be a finite number.`);
      }
      return {
        ...entry,
        id: this.asString(entry.id, `${label}[${index}].id`),
        request: this.normalizeRequest(entry.request, `${label}[${index}].request`, true),
        response: this.normalizeHistoryResponse(entry.response, `${label}[${index}].response`),
        timestamp,
        startedAt: this.normalizeOptionalNumber(entry.startedAt, `${label}[${index}].startedAt`),
        endedAt: this.normalizeOptionalNumber(entry.endedAt, `${label}[${index}].endedAt`),
        durationMs: this.normalizeOptionalNumber(entry.durationMs, `${label}[${index}].durationMs`),
        pinned: this.normalizeOptionalBoolean(entry.pinned, `${label}[${index}].pinned`),
      } as HistoryEntry;
    });
  }

  private normalizeCompareSettings(value: unknown, label: string): CompareSettings | undefined {
    if (typeof value === 'undefined' || value === null) { return undefined; }
    const settings = this.asObject(value, label);
    const mode = settings.mode === 'raw' || settings.mode === 'pretty' || settings.mode === 'normalized'
      ? settings.mode
      : 'normalized';
    const normalizeList = (list: unknown, field: string): string[] => {
      if (typeof list === 'undefined' || list === null) { return []; }
      if (typeof list === 'string') { return list.split(',').map((item) => item.trim()).filter(Boolean); }
      return this.asArray<unknown>(list, field).map((item, index) =>
        this.normalizeStringValue(item, `${field}[${index}]`).trim()
      ).filter(Boolean);
    };
    return {
      ...settings,
      mode,
      includeMetadataSummary: settings.includeMetadataSummary !== false,
      foldUnchangedSections: settings.foldUnchangedSections !== false,
      ignoreHeaders: normalizeList(settings.ignoreHeaders, `${label}.ignoreHeaders`),
      ignoreJsonPaths: normalizeList(settings.ignoreJsonPaths, `${label}.ignoreJsonPaths`),
    } as CompareSettings;
  }

  private normalizeTabState(value: unknown, label: string): TabState {
    const tab = this.asObject(value, label);
    const timeout = this.normalizeOptionalNumber(tab.timeout, `${label}.timeout`) ?? 0;
    const normalized: Record<string, unknown> = {
      ...tab,
      name: this.asString(tab.name, `${label}.name`),
      autoName: this.normalizeOptionalBoolean(tab.autoName, `${label}.autoName`),
      requestType: this.normalizeOptionalEnum(tab.requestType, `${label}.requestType`, ['http', 'websocket'] as const),
      requestEditorTab: this.normalizeOptionalEnum(tab.requestEditorTab, `${label}.requestEditorTab`, ['params', 'headers', 'body', 'auth', 'scripts', 'settings'] as const),
      requestSplitHeightPx: this.normalizeOptionalNumber(tab.requestSplitHeightPx, `${label}.requestSplitHeightPx`),
      method: this.asString(tab.method, `${label}.method`),
      url: this.asString(tab.url, `${label}.url`),
      headers: this.normalizeOptionalKeyValueArray(tab.headers, `${label}.headers`),
      params: this.normalizeOptionalKeyValueArray(tab.params, `${label}.params`),
      pathVariableOverrides: this.normalizeOptionalPathVariableOverrides(tab.pathVariableOverrides, `${label}.pathVariableOverrides`),
      body: this.normalizeStringValue(tab.body, `${label}.body`),
      bodyType: this.normalizeBodyType(tab.bodyType, `${label}.bodyType`),
      formData: this.normalizeOptionalFormData(tab.formData, `${label}.formData`),
      binaryFilePath: this.normalizeStringValue(tab.binaryFilePath, `${label}.binaryFilePath`),
      auth: this.normalizeAuth(tab.auth, `${label}.auth`),
      scripts: this.normalizeOptionalScripts(tab.scripts, `${label}.scripts`),
      timeout,
      tlsValidation: this.normalizeOptionalEnum(tab.tlsValidation, `${label}.tlsValidation`, ['default', 'strict', 'insecure'] as const),
      jsonFormatStyle: this.normalizeOptionalEnum(tab.jsonFormatStyle, `${label}.jsonFormatStyle`, ['pretty', 'compact'] as const),
      xmlFormatStyle: this.normalizeOptionalEnum(tab.xmlFormatStyle, `${label}.xmlFormatStyle`, ['pretty', 'compact', 'inline'] as const),
      formatIndent: this.normalizeOptionalEnum(tab.formatIndent, `${label}.formatIndent`, ['2', '4', 'tab'] as const),
      responseSearchQuery: typeof tab.responseSearchQuery === 'undefined' || tab.responseSearchQuery === null
        ? undefined
        : this.normalizeStringValue(tab.responseSearchQuery, `${label}.responseSearchQuery`),
      responseSearchIndex: this.normalizeOptionalNumber(tab.responseSearchIndex, `${label}.responseSearchIndex`),
      requestStartedAt: this.normalizeOptionalNumber(tab.requestStartedAt, `${label}.requestStartedAt`),
      requestEndedAt: this.normalizeOptionalNumber(tab.requestEndedAt, `${label}.requestEndedAt`),
      durationMs: this.normalizeOptionalNumber(tab.durationMs, `${label}.durationMs`),
      requestId: typeof tab.requestId === 'undefined' || tab.requestId === null
        ? undefined
        : this.asString(tab.requestId, `${label}.requestId`),
      savedSnapshot: typeof tab.savedSnapshot === 'string' && tab.savedSnapshot ? tab.savedSnapshot : undefined,
      webSocketKeepAliveMessage: typeof tab.webSocketKeepAliveMessage === 'undefined' || tab.webSocketKeepAliveMessage === null
        ? undefined
        : this.normalizeStringValue(tab.webSocketKeepAliveMessage, `${label}.webSocketKeepAliveMessage`),
    };
    for (const key of [
      'followRedirects', 'saveToHistory', 'stopAfterHeaders', 'skipDefaultHeaders', 'disableScripts',
      'scriptsTrusted', 'webSocketKeepAliveEnabled', 'responseSearchCaseSensitive', 'responseSearchRegex',
      'scriptHelpCollapsed', 'pinned',
    ]) {
      normalized[key] = this.normalizeOptionalBoolean(tab[key], `${label}.${key}`);
    }
    for (const key of ['maxResponseSizeKb', 'retryCount', 'retryDelayMs', 'webSocketKeepAliveIntervalSeconds'] as const) {
      normalized[key] = this.normalizeOptionalNumber(tab[key], `${label}.${key}`);
    }
    return normalized as unknown as TabState;
  }

  private normalizeStoredTabState(value: unknown, label: string): StoredTabState | null {
    if (value === null || typeof value === 'undefined') { return null; }
    const state = this.asObject(value, label);
    const tabs = this.asArray<unknown>(state.tabs, `${label}.tabs`).map((tab, index) =>
      this.normalizeTabState(tab, `${label}.tabs[${index}]`)
    );
    const rawActiveIndex = typeof state.activeIndex === 'undefined' || state.activeIndex === null ? 0 : state.activeIndex;
    if (typeof rawActiveIndex !== 'number' || !Number.isFinite(rawActiveIndex)) {
      throw new Error(`${label}.activeIndex must be a finite number.`);
    }
    const activeIndex = tabs.length === 0 ? 0 : Math.min(tabs.length - 1, Math.max(0, Math.floor(rawActiveIndex)));
    return {
      ...state,
      tabs,
      activeIndex,
      compareSettings: this.normalizeCompareSettings(state.compareSettings, `${label}.compareSettings`),
    } as StoredTabState;
  }

  // === 컬렉션 ===

  getCollections(): Collection[] {
    return this.readJson<Collection[]>(this.resolveFilePath('collections.json'), [], (value) =>
      this.normalizeCollectionArray(value, 'Collections')
    );
  }

  saveCollections(collections: Collection[]): void {
    this.writeJson(this.resolveFilePath('collections.json'), collections);
  }

  // === 히스토리 ===

  getHistory(): HistoryEntry[] {
    return this.copyHistoryValue(this.getHistorySnapshot().entries) as HistoryEntry[];
  }

  getHistorySnapshot(): HistorySnapshot {
    const filePath = this.resolveFilePath('history.json');
    try {
      const fingerprint = this.getFileFingerprint(filePath);
      const cached = this.historySnapshots.get(filePath);
      if (cached?.fingerprint === fingerprint) { return cached.snapshot; }

      const history = this.readJson<HistoryEntry[]>(filePath, [], (value) =>
        this.normalizeHistoryArray(value, 'History')
      );
      const snapshot = this.createHistorySnapshot(filePath, history);
      // 읽는 동안 외부에서 교체한 파일의 새 metadata를 이전 내용에 연결하지 않는다.
      if (fingerprint === this.getFileFingerprint(filePath)) {
        this.historySnapshots.set(filePath, { fingerprint, snapshot });
      } else {
        this.historySnapshots.delete(filePath);
      }
      return snapshot;
    } catch (error: unknown) {
      this.historySnapshots.delete(filePath);
      this.handleCorruptJson(filePath, error);
      return this.createHistorySnapshot(filePath, []);
    }
  }

  /** 전체 목록을 바꾼다. 읽은 목록을 고쳐 저장할 때는 다른 창의 기록을 지키는 updateHistory()를 쓴다. */
  saveHistory(history: HistoryEntry[]): void {
    this.updateHistory(() => history);
  }

  /**
   * 최신 히스토리의 복사본에 변경을 적용해 저장한다. 읽기부터 교체까지 잠가 다른 창의 저장이 끼어들지 못하게 한다.
   * 잠금을 모르는 이전 버전이나 외부 프로그램이 파일을 바꿨으면 다시 읽어 적용하므로 change는 여러 번 불릴 수 있다.
   * null을 돌려주면 저장하지 않는다.
   */
  updateHistory(change: (history: HistoryEntry[]) => HistoryEntry[] | null): void {
    const release = this.lockHistory(this.resolveFilePath('history.json'));
    try { this.updateLockedHistory(change); }
    finally { release(); }
  }

  /**
   * 잠금을 얻지 못하면 잠금 없이 저장하지 않고 실패를 알린다. 끝까지 기다려도 풀리지 않은 잠금은
   * 한동안 짧게만 기다린다. 그동안에도 다른 창의 정상적인 저장과 겹친 정도는 넘긴다.
   */
  private lockHistory(filePath: string): () => void {
    this.prepareDirectory(filePath);
    const lockPath = path.join(path.dirname(filePath), StorageService.HISTORY_LOCK_FILE);
    const startedAt = Date.now();
    const blockedBefore = startedAt < (this.blockedPaths.get(lockPath) ?? 0);
    let lastHeldAt = startedAt;
    for (;;) {
      try {
        const release = tryFileLock(lockPath);
        this.blockedPaths.delete(lockPath);
        return release;
      } catch (error: unknown) {
        const reason = classifyFileLockError(error);
        const now = Date.now();
        if (reason === 'held') { lastHeldAt = now; }
        const waited = reason === 'held' ? now - startedAt : now - lastHeldAt;
        const limit = reason === 'held' && !blockedBefore
          ? StorageService.HISTORY_LOCK_WAIT_MS : StorageService.HISTORY_LOCK_SHORT_WAIT_MS;
        if (reason === 'failed' || waited >= limit) {
          if (reason === 'held' && !blockedBefore) {
            this.blockedPaths.set(lockPath, now + StorageService.BLOCKED_PATH_COOLDOWN_MS);
          }
          throw error;
        }
        this.pause(1 + Math.random() * 9);
      }
    }
  }

  private updateLockedHistory(change: (history: HistoryEntry[]) => HistoryEntry[] | null): void {
    for (let attempt = 1; ; attempt++) {
      const current = this.getHistorySnapshot();
      const history = change(this.copyHistoryValue(current.entries) as HistoryEntry[]);
      if (!history) { return; }
      // 외부 손상도 쓰기 전에 검증한다. 정상 복구/삭제가 읽혔을 때만 보호가 해제된다.
      this.requireRecoveredJson(current.filePath);
      this.normalizeHistoryArray(this.copyHistoryValue(history), 'History');
      const cached = this.historySnapshots.get(current.filePath);
      try {
        // 읽는 동안 파일이 바뀌면 지문을 보관하지 않으므로 그 내용으로는 저장하지 않는다.
        if (cached?.snapshot !== current) { throw new StorageFileChangedError(current.filePath); }
        this.writeJson(current.filePath, history, history, cached.fingerprint);
      } catch (error: unknown) {
        if (!(error instanceof StorageFileChangedError) || attempt >= StorageService.HISTORY_UPDATE_ATTEMPTS) { throw error; }
        // 두 창이 같은 간격으로 계속 부딪치지 않게 어긋나게 쉰다.
        this.pause(1 + Math.random() * 9);
        continue;
      }
      // 저장 직후 외부 교체가 가능하므로 다음 읽기에서 실제 내용과 metadata를 함께 검증한다.
      // 실패한 쓰기는 이전 snapshot을 유지한다.
      this.historySnapshots.delete(current.filePath);
      return;
    }
  }

  private getFileFingerprint(filePath: string): string {
    try {
      const stat = fs.statSync(filePath, { bigint: true });
      return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') { return 'missing'; }
      throw error;
    }
  }

  private createHistorySnapshot(filePath: string, entries: HistoryEntry[]): HistorySnapshot {
    this.freezeHistoryValue(entries);
    return Object.freeze({ filePath, entries, count: entries.length });
  }

  private freezeHistoryValue(value: unknown): void {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) { return; }
    Object.freeze(value);
    for (const child of Object.values(value)) { this.freezeHistoryValue(child); }
  }

  private copyHistoryValue<T>(value: T): T {
    if (Array.isArray(value)) { return value.map((child) => this.copyHistoryValue(child)) as T; }
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, this.copyHistoryValue(child)])) as T;
    }
    return value;
  }

  addHistoryEntry(entry: HistoryEntry): number {
    let removed = 0;
    this.updateHistory((history) => {
      // 읽기 경고는 이미 표시됐다. 요청 결과는 유지하되 빈 fallback으로 원본을 덮지 않는다.
      if (this.corruptJsonWarnings.has(this.resolveFilePath('history.json'))) { return null; }
      history.unshift(entry);
      removed = this.pruneHistory(history);
      return history;
    });
    return removed;
  }

  // 히스토리 자동 정리: pinned 아닌 항목만 maxItems에 세고 초과분을 오래된 순서로 삭제한다.
  // 삭제된 개수를 반환
  pruneHistory(history: HistoryEntry[]): number {
    const maxItems = vscode.workspace.getConfiguration('tessra').get<number>('historyMaxItems', 500);
    const excess = history.filter((entry) => !entry.pinned).length - maxItems;

    let removed = 0;
    // 뒤(오래된 것)부터 순회하며 pinned 아닌 항목 삭제
    for (let i = history.length - 1; i >= 0 && removed < excess; i--) {
      if (!history[i].pinned) {
        history.splice(i, 1);
        removed++;
      }
    }
    return removed;
  }

  setHistoryPin(id: string, pinned: boolean): void {
    this.updateHistory((history) => {
      const entry = history.find((e) => e.id === id);
      if (!entry) { return null; }
      entry.pinned = pinned;
      return history;
    });
  }

  // === 환경변수 ===

  getEnvironments(): Environment[] {
    return this.readJson<Environment[]>(this.resolveFilePath('environments.json'), [], (value) =>
      this.normalizeEnvironmentArray(value, 'Environments')
    );
  }

  saveEnvironments(environments: Environment[]): void {
    this.writeJson(this.resolveFilePath('environments.json'), this.normalizeEnvironmentArray(environments, 'Environments'), environments);
  }

  getEnvironment(id: string): Environment | undefined {
    return this.getEnvironments().find((e) => e.id === id);
  }

  updateEnvironmentVars(id: string, variables: KeyValue[]): void {
    const envs = this.getEnvironments();
    const env = envs.find((e) => e.id === id);
    if (env) {
      env.variables = variables;
      this.saveEnvironments(envs);
    }
  }

  applyEnvironmentVariableChanges(
    id: string,
    baseVariables: KeyValue[],
    nextVariables: KeyValue[]
  ): EnvironmentVariableChangesResult {
    const envs = this.getEnvironments();
    const environment = envs.find((candidate) => candidate.id === id);
    if (!environment) {
      return { changed: false, conflicts: [], appliedKeys: [] };
    }

    // 치환과 script는 같은 이름의 활성 행 중 마지막 값을 쓴다. 꺼 둔 행은 비교하지도 바꾸지도 않는다.
    const enabledValues = (variables: KeyValue[]): Map<string, string[]> => {
      const result = new Map<string, string[]>();
      for (const variable of variables) {
        if (!variable || typeof variable.key !== 'string' || !variable.key || variable.enabled === false) { continue; }
        const values = result.get(variable.key) ?? [];
        values.push(variable.value);
        result.set(variable.key, values);
      }
      return result;
    };
    const same = (left: string[] = [], right: string[] = []): boolean =>
      left.length === right.length && left.every((value, index) => value === right[index]);

    const baseline = enabledValues(baseVariables);
    const next = enabledValues(nextVariables);
    const current = enabledValues(environment.variables);
    const protectedKeys = new Set(environment.variables
      .filter((entry) => entry.secretRef || entry.secretPendingRef).map((entry) => entry.key));
    const conflicts: string[] = [];
    const changes = new Map<string, string[]>();
    for (const key of new Set<string>([...baseline.keys(), ...next.keys()])) {
      const before = baseline.get(key);
      const desired = next.get(key);
      if (same(before, desired)) { continue; }

      // 신뢰된 script에도 키체인 참조의 삭제/평문 교체 권한을 자동으로 부여하지 않는다.
      if (protectedKeys.has(key)) {
        conflicts.push(key);
        continue;
      }

      const now = current.get(key);
      if (same(now, desired)) { continue; }
      if (!same(now, before)) {
        conflicts.push(key);
        continue;
      }
      changes.set(key, desired ?? []);
    }

    if (changes.size === 0) {
      return { changed: false, conflicts, appliedKeys: [] };
    }

    let merged = environment.variables.map((variable) => ({ ...variable }));
    const appliedKeys: string[] = [];
    for (const [key, values] of changes) {
      const isEnabledRow = (variable: KeyValue) => variable.key === key && variable.enabled !== false;
      if (values.length === 0) {
        // 결과에 꺼진 행으로 남아 있으면 지우지 않고 끈다.
        const disabled = nextVariables.some((variable) => variable.key === key && variable.enabled === false)
          && !baseVariables.some((variable) => variable.key === key && variable.enabled === false);
        if (disabled) { merged.filter(isEnabledRow).forEach((variable) => { variable.enabled = false; }); }
        else { merged = merged.filter((variable) => !isEnabledRow(variable)); }
      } else {
        // 뒤쪽 활성 행부터 결과에 맞춘다. 줄어든 중복 행이 남으면 다음 변경이 충돌로 보인다.
        const rows = merged.filter(isEnabledRow);
        const surplus = new Set(rows.slice(0, Math.max(0, rows.length - values.length)));
        merged = merged.filter((variable) => !surplus.has(variable));
        const kept = rows.slice(surplus.size);
        kept.forEach((variable, index) => { variable.value = values[index]; });
        values.slice(kept.length).forEach((value) => merged.push({ key, value, enabled: true }));
      }
      appliedKeys.push(key);
    }
    environment.variables = merged;
    this.saveEnvironments(envs);
    return { changed: true, conflicts, appliedKeys };
  }

  getActiveEnvironmentId(): string | null {
    return this.readJson<string | null>(this.resolveFilePath('active-environment.json'), null, (value) => {
      if (value === null) { return null; }
      if (typeof value !== 'string') { throw new Error('Active environment ID must be a string or null.'); }
      return value;
    });
  }

  /** 직전 읽기에서 환경 파일을 해석하지 못했다. 이때 빈 목록은 환경이 삭제됐다는 뜻이 아니다. */
  isEnvironmentStoreUnreadable(): boolean {
    return this.corruptJsonWarnings.has(this.resolveFilePath('environments.json'));
  }

  saveActiveEnvironmentId(id: string | null): void {
    this.writeJson(this.resolveFilePath('active-environment.json'), id);
  }

  // === 기본 헤더 ===

  private static readonly DEFAULT_HEADERS: KeyValue[] = [
    { key: 'User-Agent', value: 'Tessra/1.0', enabled: true },
    { key: 'Accept', value: '*/*', enabled: true },
  ];

  getDefaultHeaders(): KeyValue[] {
    return this.readJson<KeyValue[]>(this.resolveFilePath('default-headers.json'), StorageService.DEFAULT_HEADERS.map((header) => ({ ...header })), (value) =>
      this.normalizeKeyValueArray(value, 'Default headers')
    );
  }

  saveDefaultHeaders(headers: KeyValue[]): void {
    this.writeJson(this.resolveFilePath('default-headers.json'), headers);
  }

  getVariables(): KeyValue[] {
    return this.readJson<KeyValue[]>(this.resolveFilePath('variables.json'), [], (value) =>
      this.normalizeVariableArray(value, 'Variables')
    );
  }

  saveVariables(variables: KeyValue[]): void {
    this.writeJson(this.resolveFilePath('variables.json'), this.normalizeVariableArray(variables, 'Variables'), variables);
  }

  private exportVariableReferences(variables: KeyValue[]): KeyValue[] {
    return variables.map((variable) => {
      const ref = variable.secretRef ?? variable.secretPendingRef;
      if (!ref) { return { ...variable }; }
      return { id: variable.id, key: variable.key, enabled: variable.enabled, value: '', secretRef: { ...ref } };
    });
  }

  private importVariableReferences(variables: KeyValue[]): KeyValue[] {
    return this.exportVariableReferences(variables).map((variable) => variable.secretRef
      // 이동한 backup을 현재 키체인 값에 자동으로 연결하지 않는다. 사용자가 값을 다시 입력한다.
      ? { ...variable, secretRef: { id: randomUUID() } }
      : variable);
  }

  exportWorkspaceBackup(tessraVersion?: string): WorkspaceBackup {
    const backup: WorkspaceBackup = {
      app: StorageService.WORKSPACE_BACKUP_APP,
      schemaVersion: StorageService.WORKSPACE_BACKUP_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      tessraVersion,
      profile: {
        name: this.getWorkspaceProfileName(),
      },
      data: {
        collections: this.getCollections(),
        environments: this.getEnvironments().map((environment) => ({
          ...environment,
          variables: this.exportVariableReferences(environment.variables),
        })),
        activeEnvironmentId: this.getActiveEnvironmentId(),
        defaultHeaders: this.getDefaultHeaders(),
        variables: this.exportVariableReferences(this.getVariables()),
        tabState: null,
        history: null,
      },
    };
    // 불완전한 fallback을 정상 백업으로 내보내거나 pre-import backup으로 사용하지 않는다.
    for (const fileName of ['collections.json', 'environments.json', 'active-environment.json', 'default-headers.json', 'variables.json']) {
      this.requireRecoveredJson(this.resolveFilePath(fileName));
    }
    return backup;
  }

  validateWorkspaceBackup(value: unknown): WorkspaceBackup {
    const root = this.asObject(value, 'Backup');
    if (root.app !== StorageService.WORKSPACE_BACKUP_APP) {
      throw new Error(LocalizationService.t('error.workspaceBackupInvalidApp'));
    }
    if (root.schemaVersion !== StorageService.WORKSPACE_BACKUP_SCHEMA_VERSION) {
      throw new Error(LocalizationService.t('error.workspaceBackupUnsupportedSchemaVersion', {
        version: String(root.schemaVersion),
      }));
    }
    const exportedAt = root.exportedAt;
    if (typeof exportedAt !== 'string' || !exportedAt.trim()) {
      throw new Error('Backup exportedAt must be a string.');
    }

    const profile = this.asObject(root.profile, 'Backup profile');
    const profileName = profile.name;
    if (typeof profileName !== 'string' || !profileName.trim()) {
      throw new Error('Backup profile.name must be a string.');
    }

    const data = this.asObject(root.data, 'Backup data');
    const activeEnvironmentId = data.activeEnvironmentId;
    if (activeEnvironmentId !== null && typeof activeEnvironmentId !== 'string') {
      throw new Error('Backup data.activeEnvironmentId must be a string or null.');
    }

    const history = data.history === null || typeof data.history === 'undefined'
      ? null
      : this.asArray<HistoryEntry>(data.history, 'Backup data.history');
    const tabState = data.tabState === null || typeof data.tabState === 'undefined'
      ? null
      : data.tabState as StoredTabState;

    return {
      app: StorageService.WORKSPACE_BACKUP_APP,
      schemaVersion: StorageService.WORKSPACE_BACKUP_SCHEMA_VERSION,
      exportedAt,
      tessraVersion: typeof root.tessraVersion === 'string' ? root.tessraVersion : undefined,
      profile: {
        name: profileName.trim(),
      },
      data: {
        collections: this.normalizeCollectionArray(data.collections, 'Backup data.collections'),
        environments: this.normalizeEnvironmentArray(data.environments, 'Backup data.environments'),
        activeEnvironmentId,
        defaultHeaders: this.normalizeKeyValueArray(data.defaultHeaders, 'Backup data.defaultHeaders'),
        variables: this.normalizeVariableArray(data.variables, 'Backup data.variables'),
        tabState,
        history,
      },
    };
  }

  importWorkspaceBackup(value: unknown, tessraVersion?: string): WorkspaceBackupImportResult {
    const backup = this.validateWorkspaceBackup(value);
    const preImportBackupPath = this.createPreImportBackup(tessraVersion);
    // 외부 백업의 신뢰 표시는 로컬 실행 승인을 대신하지 않는다.
    const importedItems = backup.data.collections.flatMap(collection => collection.items);
    while (importedItems.length > 0) {
      const item = importedItems.pop()!;
      for (const child of item.children ?? []) { importedItems.push(child); }
      const request = item.request;
      if (request?.scripts?.preRequest.trim() || request?.scripts?.test.trim()) {
        request.disableScripts = true;
        request.scriptsTrusted = false;
      }
    }
    const importedActiveEnvironmentId = backup.data.activeEnvironmentId;
    const activeEnvironmentRestored = typeof importedActiveEnvironmentId === 'string'
      && backup.data.environments.some((environment) => environment.id === importedActiveEnvironmentId);

    const replacements: Array<{ name: string; data: unknown }> = [
      { name: 'collections.json', data: backup.data.collections },
      { name: 'environments.json', data: backup.data.environments.map(environment => ({
        ...environment, variables: this.importVariableReferences(environment.variables),
      })) },
      { name: 'default-headers.json', data: backup.data.defaultHeaders },
      { name: 'variables.json', data: this.importVariableReferences(backup.data.variables) },
      { name: 'active-environment.json', data: activeEnvironmentRestored ? importedActiveEnvironmentId : null },
    ];
    const originals = replacements.map(replacement => {
      const filePath = this.resolveFilePath(replacement.name);
      return { filePath, contents: fs.existsSync(filePath) ? fs.readFileSync(filePath) : null };
    });
    const recoveryPath = path.join(path.dirname(originals[0].filePath), StorageService.IMPORT_RECOVERY_FILE);
    // 예외 처리 없이 종료되어도 다음 프로필 접근에서 원본을 복구할 수 있게 한다.
    this.writeFileAtomically(recoveryPath, JSON.stringify({ version: 1, ownerPid: process.pid, preImportBackupPath,
      files: originals.map(original => ({ name: path.basename(original.filePath), contents: original.contents?.toString('base64') ?? null })) }), true);
    try {
      for (const [index, replacement] of replacements.entries()) {
        this.writeJsonFile(originals[index].filePath, replacement.data);
      }
      fs.unlinkSync(recoveryPath);
    } catch (error: unknown) {
      try { this.recoverInterruptedImport(path.dirname(recoveryPath)); }
      catch {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`${message} Restore failed. Recovery backup: ${preImportBackupPath}`);
      }
      throw error;
    }

    return {
      collections: backup.data.collections.length,
      environments: backup.data.environments.length,
      activeEnvironmentRestored,
      preImportBackupPath,
    };
  }

  private recoverInterruptedImport(storagePath: string): void {
    const recoveryPath = path.join(storagePath, StorageService.IMPORT_RECOVERY_FILE);
    const recoveryLock = `${recoveryPath}.lock`;
    if (!fs.existsSync(recoveryPath) && !fs.existsSync(recoveryLock)) { return; }
    const locked = () => new Error(`Workspace backup recovery is locked at ${recoveryLock}. Preserve ${recoveryPath} and the pre-import backup. After confirming other Tessra hosts have stopped and the recovery marker is intact, preserve the lock contents and remove only the lock directory to retry recovery.`);
    const source = this.readImportRecoveryMarker(recoveryPath);
    if (!source) {
      // 확인하는 사이 다른 창이 가져오기나 복구를 끝냈다. 잠금만 남은 상태는 원본이 없으므로 그대로 알린다.
      if (!fs.existsSync(recoveryLock)) { return; }
      throw this.unreadableImportRecoveryMarker(recoveryPath);
    }
    const markerHash = createHash('sha256').update(source).digest('hex');
    const owner = this.claimImportRecovery(recoveryLock, markerHash, locked);
    let releaseLock = false;
    try {
      const contents = this.readImportRecoveryMarker(recoveryPath);
      if (!contents) {
        // 잠그는 사이 표식이 사라졌다. 다른 창이 끝낸 것이 확인되면 복구할 것이 없으므로 이 창의 잠금만 푼다.
        releaseLock = this.isImportSettled(storagePath, source);
        if (!releaseLock) { throw this.unreadableImportRecoveryMarker(recoveryPath); }
        return;
      }
      if (createHash('sha256').update(contents).digest('hex') !== markerHash) { throw locked(); }
      releaseLock = true;
      this.recoverImportFiles(storagePath, recoveryPath, contents);
    } finally {
      // 살아 있는 소유자는 인수할 수 없다. 정리 중 빈/불완전 lock도 새 소유자에게 넘기지 않는다.
      if (releaseLock) {
        for (const token of owner.tokens) { fs.unlinkSync(token); }
        fs.rmdirSync(owner.generationPath);
        fs.rmdirSync(recoveryLock);
      }
    }
  }

  /** 살아 있는 다른 창은 가져오기를 마친 뒤에만 표식을 지운다. 종료된 창의 것은 원본이 모두 복구됐는지 대조한다. */
  private isImportSettled(storagePath: string, source: Buffer): boolean {
    try {
      const recovery = this.asObject(JSON.parse(source.toString('utf8')), 'Import recovery');
      const ownerPid = Number(recovery.ownerPid);
      if (!Number.isSafeInteger(ownerPid) || ownerPid <= 0) { return false; }
      if (ownerPid !== process.pid) {
        try { process.kill(ownerPid, 0); return true; }
        catch (error: unknown) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') { return false; } }
      }
      const files = this.asArray<{ name?: unknown; contents?: unknown }>(recovery.files, 'Import recovery files');
      return files.length === StorageService.IMPORT_FILES.length && StorageService.IMPORT_FILES.every((name, index) => {
        const filePath = path.join(storagePath, name);
        const contents = fs.existsSync(filePath) ? fs.readFileSync(filePath).toString('base64') : null;
        return files[index].name === name && files[index].contents === contents;
      });
    } catch { return false; }
  }

  /** 표식이 없으면 null이다. 있는데 읽을 수 없으면 복구 원본을 보존하도록 알린다. */
  private readImportRecoveryMarker(recoveryPath: string): Buffer | null {
    try {
      const stat = fs.lstatSync(recoveryPath);
      if (!stat.isFile() || stat.isSymbolicLink()) { throw new Error('Recovery source is not a regular file.'); }
      return fs.readFileSync(recoveryPath);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return null; }
      throw this.unreadableImportRecoveryMarker(recoveryPath);
    }
  }

  private unreadableImportRecoveryMarker(recoveryPath: string): Error {
    const lockPath = `${recoveryPath}.lock`;
    const lockNotice = fs.existsSync(lockPath) ? `Workspace backup recovery is locked at ${lockPath}. ` : '';
    return new Error(`${lockNotice}Workspace backup recovery marker is missing or unreadable at ${recoveryPath}. Preserve the entire profile, lock contents and pre-import backup. Restore or verify the profile against the pre-import backup before proceeding.`);
  }

  private claimImportRecovery(recoveryLock: string, markerHash: string, locked: () => Error): { tokens: string[]; generationPath: string } {
    const nextOwner = { pid: process.pid, nonce: randomUUID(), markerHash };
    try {
      fs.mkdirSync(recoveryLock);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') { throw error; }
      const owner = this.readImportRecoveryOwner(recoveryLock, markerHash, locked);
      try { process.kill(owner.pid, 0); }
      catch (failure: unknown) {
        if ((failure as NodeJS.ErrnoException).code !== 'ESRCH') { throw locked(); }
        // 같은 죽은 소유자의 후속 경로는 고정된다. 완성 파일의 배타 hard link로 한 호스트만 인수한다.
        const successor = path.join(owner.generationPath, `next-${owner.nonce}.json`);
        const temporary = path.join(path.dirname(recoveryLock), `.import-owner-${process.pid}-${nextOwner.nonce}.tmp`);
        try {
          fs.writeFileSync(temporary, JSON.stringify(nextOwner), { flag: 'wx' });
          fs.linkSync(temporary, successor);
        } catch { throw locked(); }
        finally { if (fs.existsSync(temporary)) { fs.unlinkSync(temporary); } }
        const current = this.readImportRecoveryOwner(recoveryLock, markerHash, locked);
        if (current.nonce !== nextOwner.nonce) { throw locked(); }
        return current;
      }
      throw locked();
    }
    const generationPath = path.join(recoveryLock, `generation-${nextOwner.nonce}`);
    const rootToken = path.join(generationPath, 'owner.json');
    try {
      fs.mkdirSync(generationPath);
      fs.writeFileSync(rootToken, JSON.stringify(nextOwner), { flag: 'wx' });
    }
    catch (error: unknown) {
      try { fs.rmdirSync(recoveryLock); } catch { /* 불완전 lock은 보존한다. */ }
      throw error;
    }
    return { tokens: [rootToken], generationPath };
  }

  private readImportRecoveryOwner(recoveryLock: string, markerHash: string, locked: () => Error): { pid: number; nonce: string; tokens: string[]; generationPath: string } {
    try {
      if (fs.lstatSync(recoveryLock).isSymbolicLink()) { throw locked(); }
      const generations = fs.readdirSync(recoveryLock);
      if (generations.length !== 1 || !/^generation-[0-9a-f-]{36}$/i.test(generations[0])) { throw locked(); }
      const generationPath = path.join(recoveryLock, generations[0]);
      const generationStat = fs.lstatSync(generationPath);
      if (!generationStat.isDirectory() || generationStat.isSymbolicLink()) { throw locked(); }
      const entries = fs.readdirSync(generationPath);
      const tokens: string[] = [];
      let name = 'owner.json';
      let owner: { pid: number; nonce: string };
      do {
        const token = path.join(generationPath, name);
        const stat = fs.lstatSync(token);
        if (!stat.isFile() || stat.isSymbolicLink() || tokens.includes(token)) { throw locked(); }
        const raw = this.asObject(JSON.parse(fs.readFileSync(token, 'utf8')), 'Recovery owner');
        if (!Number.isSafeInteger(raw.pid) || Number(raw.pid) <= 0 || !StorageService.isStableVariableId(raw.nonce)
            || raw.markerHash !== markerHash) { throw locked(); }
        owner = { pid: Number(raw.pid), nonce: raw.nonce };
        tokens.push(token);
        name = `next-${owner.nonce}.json`;
      } while (entries.includes(name));
      if (tokens.length !== entries.length) { throw locked(); }
      return { ...owner, tokens, generationPath };
    } catch { throw locked(); }
  }

  private recoverImportFiles(storagePath: string, recoveryPath: string, contents: Buffer): void {
    // 파일 이름은 고정 목록으로 검증하여 복구 표식의 경로를 신뢰하지 않는다.
    const recovery = this.asObject(JSON.parse(contents.toString('utf8')), 'Import recovery');
    const files = this.asArray<{ name: unknown; contents: unknown }>(recovery.files, 'Import recovery files');
    if (recovery.version !== 1 || !Number.isSafeInteger(recovery.ownerPid) || Number(recovery.ownerPid) <= 0
      || files.length !== StorageService.IMPORT_FILES.length) {
      throw new Error(`Invalid import recovery data: ${recoveryPath}`);
    }
    if (recovery.ownerPid !== process.pid) {
      try {
        process.kill(Number(recovery.ownerPid), 0);
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') { throw error; }
        return this.restoreInterruptedImport(storagePath, recoveryPath, files);
      }
      throw new Error(`Workspace backup import is in progress: ${recoveryPath}`);
    }
    this.restoreInterruptedImport(storagePath, recoveryPath, files);
  }

  private restoreInterruptedImport(storagePath: string, recoveryPath: string, files: Array<{ name: unknown; contents: unknown }>): void {
    const originals = StorageService.IMPORT_FILES.map((name, index) => {
      const file = this.asObject(files[index], 'Import recovery file');
      if (file.name !== name || (file.contents !== null && typeof file.contents !== 'string')) {
        throw new Error(`Invalid import recovery data: ${recoveryPath}`);
      }
      const contents = file.contents === null ? null : Buffer.from(file.contents as string, 'base64');
      if (contents !== null && contents.toString('base64') !== file.contents) {
        throw new Error(`Invalid import recovery data: ${recoveryPath}`);
      }
      // 모든 복구 원본을 첫 쓰기 전에 검증한다. 실패하면 표식과 현재 파일을 보존한다.
      if (contents !== null) {
        try { this.getStoreNormalizer(name)!(JSON.parse(contents.toString('utf8'))); }
        catch { throw new Error(`Invalid import recovery original for ${name}: ${recoveryPath}`); }
      }
      return { filePath: path.join(storagePath, name), contents };
    });
    for (const original of originals) {
      if (fs.existsSync(original.filePath) && fs.lstatSync(original.filePath).isSymbolicLink()) {
        throw new Error(`Import recovery target is a symbolic link: ${original.filePath}`);
      }
    }
    for (const original of originals) {
      if (original.contents === null) {
        if (fs.existsSync(original.filePath)) { fs.unlinkSync(original.filePath); }
      } else {
        this.writeFileAtomically(original.filePath, original.contents);
      }
    }
    fs.unlinkSync(recoveryPath);
  }

  // === 탭 상태 ===

  validateTabState(value: unknown): StoredTabState | null {
    return this.normalizeStoredTabState(value, 'Tab state');
  }

  getTabState(): StoredTabState | null {
    return this.readJson<StoredTabState | null>(this.resolveFilePath('tab-state.json'), null, (value) =>
      this.normalizeStoredTabState(value, 'Tab state')
    );
  }

  saveTabState(tabs: TabState[], activeIndex: number, compareSettings?: CompareSettings): void {
    this.writeTabState(this.resolveFilePath('tab-state.json'), this.getWorkspaceProfileName(), { tabs, activeIndex, compareSettings });
  }

  /** 화면에 복원한 탭은 이 창의 탭이 된다. 이후 편집·닫기는 다른 창의 탭 삭제로 취급하지 않는다. */
  adoptTabState(profileName: string, state: StoredTabState | null): void {
    const owned = new Set(this.getTabOwnership(profileName));
    for (const tab of state?.tabs ?? []) { owned.add(this.tabFingerprint(tab)); }
    this.setTabOwnership(profileName, owned);
  }

  hasTabOwnership(profileName: string): boolean {
    return this.getTabOwnership(profileName) !== undefined;
  }

  private getTabOwnership(profileName: string): Set<string> | undefined {
    return this.readTabOwnership(this.resolveRenamedProfile(profileName));
  }

  private readTabOwnership(currentName: string): Set<string> | undefined {
    const cached = this.tabOwnership.get(currentName);
    if (cached) { return cached; }
    const stored = this.workspaceState?.get<unknown>(StorageService.TAB_OWNERSHIP_KEY + currentName);
    return Array.isArray(stored) ? new Set(stored.filter((value): value is string => typeof value === 'string')) : undefined;
  }

  private setTabOwnership(profileName: string, owned: Set<string>): void {
    const currentName = this.resolveRenamedProfile(profileName);
    const previous = this.getTabOwnership(currentName);
    this.tabOwnership.set(currentName, owned);
    if (previous && previous.size === owned.size && [...owned].every((value) => previous.has(value))) { return; }
    this.storeTabOwnership(currentName, owned);
  }

  private storeTabOwnership(profileName: string, owned: Set<string> | undefined): void {
    // 내용 해시만 저장한다. 실패하면 다음 창 로드에서 탭이 중복될 수 있지만 사라지지는 않는다.
    this.workspaceState?.update(StorageService.TAB_OWNERSHIP_KEY + profileName, owned && [...owned]).then(undefined, () => undefined);
  }

  private tabFingerprint(tab: TabState): string {
    return createHash('sha256').update(JSON.stringify([requestContentFingerprint(tab), tab.requestId ?? '', tab.name])).digest('hex');
  }

  private hasTabContent(tab: TabState): boolean {
    const filled = (rows?: Array<{ key: string; value: string }>) => (rows ?? []).some((row) => row.key || row.value);
    return Boolean(tab.requestId || tab.url || tab.body || tab.binaryFilePath || tab.scripts?.preRequest || tab.scripts?.test)
      || (tab.auth?.type ?? 'none') !== 'none' || filled(tab.headers) || filled(tab.params) || filled(tab.formData);
  }

  // 같은 프로필을 쓰는 다른 창의 탭은 이 창의 탭 뒤에 남긴다. 이 창이 이전에 저장한 탭은 최신 탭으로 교체한다.
  private writeTabState(filePath: string, profileName: string, state: StoredTabState): void {
    const stored = this.readJson<StoredTabState | null>(filePath, null, (value) => this.normalizeStoredTabState(value, 'Tab state'));
    this.requireRecoveredJson(filePath);
    const current = new Set(state.tabs.map((tab) => this.tabFingerprint(tab)));
    const known = new Set([...current, ...this.getTabOwnership(profileName) ?? []]);
    const otherTabs = (stored?.tabs ?? []).filter((tab) => {
      const fingerprint = this.tabFingerprint(tab);
      if (known.has(fingerprint) || !this.hasTabContent(tab)) { return false; }
      known.add(fingerprint);
      return true;
    });
    this.writeJsonFile(filePath, { ...state, tabs: [...state.tabs, ...otherTabs] });
    this.setTabOwnership(profileName, current);
    if (otherTabs.length > 0 && !this.sharedTabsNoticeShown) {
      this.sharedTabsNoticeShown = true;
      vscode.window.showInformationMessage(LocalizationService.t('info.otherWindowTabsKept'));
    }
  }

  saveTabStateForProfile(requestedName: string, tabs: TabState[], activeIndex: number, compareSettings?: CompareSettings): void {
    const profileName = this.resolveRenamedProfile(requestedName);
    const profilePath = profileName === StorageService.DEFAULT_PROFILE_NAME ? this.rootStoragePath : this.resolveProfilePath(profileName);
    this.ensureDir(profilePath);
    if (profileName !== StorageService.DEFAULT_PROFILE_NAME) { this.ensureProfileMeta(profilePath, profileName); }
    this.writeTabState(path.join(profilePath, 'tab-state.json'), profileName, { tabs, activeIndex, compareSettings });
  }

  static validateWorkspaceProfileName(name: string): string {
    const trimmed = String(name ?? '').trim();
    if (!trimmed) {
      throw new Error('Workspace profile name cannot be empty.');
    }
    if (trimmed === StorageService.DEFAULT_PROFILE_NAME) {
      throw new Error('Workspace profile name "default" is reserved.');
    }
    if (trimmed === '.' || trimmed === '..' || trimmed.startsWith('__')) {
      throw new Error(`Invalid workspace profile name "${trimmed}".`);
    }
    if (trimmed.length > 128) {
      throw new Error('Workspace profile name must be 128 characters or fewer.');
    }
    if (/[\u0000-\u001F\u007F\/\\]/.test(trimmed)) {
      throw new Error('Workspace profile name contains invalid characters or path separators.');
    }
    return trimmed;
  }

  private findExistingProfilePath(profileName: string): string | null {
    if (!profileName || profileName === StorageService.DEFAULT_PROFILE_NAME) {
      return null;
    }
    const profilesRoot = path.resolve(this.rootStoragePath, StorageService.PROFILE_ROOT_DIR);
    if (!fs.existsSync(profilesRoot)) {
      return null;
    }

    const candidates = [
      path.join(profilesRoot, this.toProfileDirectoryName(profileName)),
      path.join(profilesRoot, this.toLegacyProfileDirectoryName(profileName)),
    ];

    for (const candidate of candidates) {
      const resolved = path.resolve(candidate);
      if (!resolved.startsWith(profilesRoot + path.sep) || !fs.existsSync(resolved)) {
        continue;
      }
      const meta = this.readJson<{ name?: string } | null>(path.join(resolved, StorageService.PROFILE_META_FILE), null);
      if (!meta?.name || meta.name === profileName) {
        return resolved;
      }
    }

    for (const entry of fs.readdirSync(profilesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) { continue; }
      const resolved = path.resolve(profilesRoot, entry.name);
      if (!resolved.startsWith(profilesRoot + path.sep)) { continue; }
      const meta = this.readJson<{ name?: string } | null>(path.join(resolved, StorageService.PROFILE_META_FILE), null);
      if (meta?.name === profileName) {
        return resolved;
      }
    }

    return null;
  }

  private collectProfileSecretKeys(profilePath: string, profileId: string): string[] {
    if (!isSecretId(profileId)) { return []; }
    const keys: string[] = [];

    const collectFromVariables = (environmentId: string | null, variables: unknown): void => {
      if (!Array.isArray(variables)) { return; }
      for (const entry of variables) {
        if (!entry || typeof entry !== 'object') { continue; }
        const variable = entry as KeyValue;
        for (const ref of [variable.secretRef, variable.secretPendingRef]) {
          if (ref && isSecretId(ref.id) && isSecretId(variable.id)) {
            try {
              keys.push(secretStorageKey({ profileName: '', profileId, environmentId }, variable, ref.id));
            } catch {
              // 손상된 ID 형식은 건너뛴다.
            }
          }
        }
      }
    };

    try {
      const varsFile = path.join(profilePath, 'variables.json');
      if (fs.existsSync(varsFile)) {
        collectFromVariables(null, JSON.parse(fs.readFileSync(varsFile, 'utf-8')));
      }
    } catch {
      // 손상된 JSON이 있어도 프로필 삭제/정리는 계속 진행한다.
    }

    try {
      const envsFile = path.join(profilePath, 'environments.json');
      if (fs.existsSync(envsFile)) {
        const parsed: unknown = JSON.parse(fs.readFileSync(envsFile, 'utf-8'));
        if (Array.isArray(parsed)) {
          for (const envEntry of parsed) {
            if (!envEntry || typeof envEntry !== 'object') { continue; }
            const envObj = envEntry as { id?: unknown; variables?: unknown };
            if (typeof envObj.id === 'string' && envObj.id) {
              collectFromVariables(envObj.id, envObj.variables);
            }
          }
        }
      }
    } catch {
      // 손상된 JSON이 있어도 프로필 삭제/정리는 계속 진행한다.
    }

    return keys;
  }

  renameWorkspaceProfile(oldName: string, newName: string): { oldName: string; newName: string; oldPath: string; newPath: string } {
    if (oldName === StorageService.DEFAULT_PROFILE_NAME) {
      throw new Error('Cannot rename the default workspace profile.');
    }
    const validatedNewName = StorageService.validateWorkspaceProfileName(newName);
    if (validatedNewName === oldName) {
      throw new Error('New profile name must differ from the current name.');
    }

    const oldPath = this.findExistingProfilePath(oldName);
    if (!oldPath) {
      throw new Error(`Workspace profile "${oldName}" was not found.`);
    }

    const profilesRoot = path.resolve(this.rootStoragePath, StorageService.PROFILE_ROOT_DIR);
    if (this.listProfiles().includes(validatedNewName)) {
      throw new Error(`Workspace profile "${validatedNewName}" already exists.`);
    }

    const newPath = path.resolve(profilesRoot, this.toProfileDirectoryName(validatedNewName));
    if (!newPath.startsWith(profilesRoot + path.sep)) {
      throw new Error('Invalid target profile path.');
    }
    if (fs.existsSync(newPath) && path.resolve(oldPath) !== newPath) {
      throw new Error(`Target directory for profile "${validatedNewName}" already exists.`);
    }

    const metaPathOld = path.join(oldPath, StorageService.PROFILE_META_FILE);
    const existingMeta = this.readJson<{ name?: string; id?: string; previousNames?: unknown }>(metaPathOld, {}, raw => {
      const meta = this.asObject(raw, 'Workspace profile');
      if (meta.name !== undefined && (typeof meta.name !== 'string' || meta.name !== oldName)) {
        throw new Error('Workspace profile identity does not match.');
      }
      if (meta.id !== undefined && !StorageService.isStableVariableId(meta.id)) {
        throw new Error('Workspace profile identity is invalid.');
      }
      return meta as { name?: string; id?: string };
    });
    this.requireRecoveredJson(metaPathOld);

    this.ensureDir(profilesRoot);
    if (path.resolve(oldPath) !== newPath) {
      this.renameWithRetry(oldPath, newPath);
      // 다른 창이 저장하던 중이면 잠금 파일도 함께 옮겨지지만 그 창은 옛 경로만 지운다. 새 이름은 아직 아무도 쓰지 않는다.
      // Windows에서는 잠금을 쥔 동안 폴더를 옮길 수 없어 남지 않는다.
      fs.rmSync(path.join(newPath, StorageService.HISTORY_LOCK_FILE), { force: true });
    }

    const nextMeta = {
      ...existingMeta,
      name: validatedNewName,
      id: existingMeta.id ?? randomUUID(),
      // 옛 이름이 설정에 남은 다른 창이 이 프로필을 찾을 수 있게 한다.
      previousNames: [...new Set([...StorageService.readPreviousNames(existingMeta.previousNames), oldName])]
        .filter((name) => name !== validatedNewName),
    };
    const metaPathNew = path.join(newPath, StorageService.PROFILE_META_FILE);
    try {
      this.writeJsonFile(metaPathNew, nextMeta);
    } catch (error: unknown) {
      if (path.resolve(oldPath) !== newPath) {
        try { this.renameWithRetry(newPath, oldPath); }
        catch {
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`${message} The profile remains at ${newPath}; restore it to ${oldPath} before retrying.`);
        }
      }
      throw error;
    }

    this.recordProfileRename(oldName, validatedNewName);
    // 이 이름이 다른 프로필의 이전 이름이기도 하면 이제는 이 프로필을 가리킨다.
    try { this.releasePreviousProfileName(validatedNewName); }
    catch { /* 이름 변경은 끝났다. 남은 기록은 이 프로필의 폴더가 있는 동안 쓰이지 않는다. */ }
    return { oldName, newName: validatedNewName, oldPath, newPath };
  }

  private recordProfileRename(oldName: string, newName: string): void {
    const owned = this.readTabOwnership(oldName);
    this.tabOwnership.delete(oldName);
    this.storeTabOwnership(oldName, undefined);
    for (const rename of this.profileRenames.values()) {
      if (rename.newName === oldName) { rename.newName = newName; }
    }
    this.profileRenames.delete(newName);
    this.profileRenames.set(oldName, { newName, deactivated: this.getWorkspaceProfileName() !== oldName });
    if (owned) { this.setTabOwnership(newName, owned); }
  }

  async deleteWorkspaceProfile(
    profileName: string,
    deleteSecret?: (key: string) => PromiseLike<void>
  ): Promise<{ deletedName: string; deletedSecretsCount: number }> {
    if (profileName === StorageService.DEFAULT_PROFILE_NAME) {
      throw new Error('Cannot delete the default workspace profile.');
    }
    if (profileName === this.resolveRenamedProfile(this.getWorkspaceProfileName())) {
      throw new Error('Cannot delete the currently active workspace profile. Switch to another profile first.');
    }

    const targetPath = this.findExistingProfilePath(profileName);
    if (!targetPath) {
      throw new Error(`Workspace profile "${profileName}" was not found.`);
    }

    const profilesRoot = path.resolve(this.rootStoragePath, StorageService.PROFILE_ROOT_DIR);
    const resolvedTarget = path.resolve(targetPath);
    if (!resolvedTarget.startsWith(profilesRoot + path.sep)) {
      throw new Error('Refusing to delete directory outside workspace profiles storage.');
    }

    let deletedSecretsCount = 0;
    if (deleteSecret) {
      let profileId = '';
      try {
        const metaRaw = path.join(resolvedTarget, StorageService.PROFILE_META_FILE);
        if (fs.existsSync(metaRaw)) {
          const parsed = JSON.parse(fs.readFileSync(metaRaw, 'utf-8')) as { id?: unknown };
          if (StorageService.isStableVariableId(parsed?.id)) {
            profileId = parsed.id;
          }
        }
      } catch {
        profileId = '';
      }

      if (profileId) {
        const secretKeys = this.collectProfileSecretKeys(resolvedTarget, profileId);
        for (const secretKey of secretKeys) {
          try {
            await deleteSecret(secretKey);
            deletedSecretsCount++;
          } catch {
            // 개별 키체인 항목 정리 실패가 프로필 삭제를 영구 차단하지 않도록 한다.
          }
        }
      }
    }

    for (const warningPath of Array.from(this.corruptJsonWarnings)) {
      if (warningPath.startsWith(resolvedTarget + path.sep)) {
        this.corruptJsonWarnings.delete(warningPath);
      }
    }
    fs.rmSync(resolvedTarget, { recursive: true, force: true });
    this.tabOwnership.delete(profileName);
    this.storeTabOwnership(profileName, undefined);
    for (const [oldName, rename] of this.profileRenames) {
      if (rename.newName === profileName) { this.profileRenames.delete(oldName); }
    }

    return { deletedName: profileName, deletedSecretsCount };
  }
}
