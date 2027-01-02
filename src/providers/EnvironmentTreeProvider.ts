import * as vscode from 'vscode';
import { StorageService } from '../services/StorageService';
import { Environment } from '../models/types';
import { LocalizationService } from '../services/LocalizationService';

const ENV_MIME = 'application/vnd.tessra.environment';

// Environment TreeView provider with drag-and-drop support.
export class EnvironmentTreeProvider
  implements vscode.TreeDataProvider<Environment>, vscode.TreeDragAndDropController<Environment>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  readonly dragMimeTypes = [ENV_MIME];
  readonly dropMimeTypes = [ENV_MIME];

  // Current active environment ID.
  private _activeEnvId: string | null;
  private activeEnvRestorePending = false;
  private _onDidRestoreActiveEnvironment = new vscode.EventEmitter<void>();
  /** 읽을 수 없던 환경 파일이 복구되어 저장된 활성 환경을 다시 적용했다. */
  readonly onDidRestoreActiveEnvironment = this._onDidRestoreActiveEnvironment.event;

  constructor(private storage: StorageService) {
    this._activeEnvId = null;
    this.reloadFromStorage();
  }

  reloadFromStorage(): void {
    const savedId = this.storage.getActiveEnvironmentId();
    this._activeEnvId = savedId && this.storage.getEnvironment(savedId) ? savedId : null;
    // 환경 파일을 읽을 수 없는 동안에는 선택을 지우지 않고, 파일이 복구되면 다시 적용한다.
    this.activeEnvRestorePending = savedId !== this._activeEnvId && this.storage.isEnvironmentStoreUnreadable();
    if (savedId !== this._activeEnvId && !this.activeEnvRestorePending) {
      this.storage.saveActiveEnvironmentId(this._activeEnvId);
    }
  }

  get activeEnvId(): string | null {
    // 파일을 밖에서 고친 직후의 전송도 저장된 환경을 쓰도록 사용하는 시점에 다시 확인한다.
    this.retryActiveEnvironment();
    return this._activeEnvId;
  }

  set activeEnvId(value: string | null) {
    // 저장에 실패하면 화면과 전송도 이전 환경을 유지한다.
    this.storage.saveActiveEnvironmentId(value);
    this._activeEnvId = value;
    this.activeEnvRestorePending = false;
  }

  // Start drag by passing environment IDs.
  handleDrag(source: readonly Environment[], dataTransfer: vscode.DataTransfer): void {
    if (source.length === 0) { return; }
    dataTransfer.set(ENV_MIME, new vscode.DataTransferItem(source.map((e) => e.id)));
  }

  // Drop environments to reorder them.
  handleDrop(target: Environment | undefined, dataTransfer: vscode.DataTransfer): void {
    const raw = dataTransfer.get(ENV_MIME);
    if (!raw) { return; }
    const draggedIds: string[] = raw.value;
    if (target && draggedIds.includes(target.id)) { return; }

    const envs = this.storage.getEnvironments();
    // Collect dragged items.
    const dragged: Environment[] = [];
    for (const id of draggedIds) {
      const idx = envs.findIndex((e) => e.id === id);
      if (idx >= 0) {
        dragged.push(...envs.splice(idx, 1));
      }
    }
    if (dragged.length === 0) { return; }

    // Decide insertion position.
    if (!target) {
      // Append at root when there is no target.
      envs.push(...dragged);
    } else {
      const targetIdx = envs.findIndex((e) => e.id === target.id);
      if (targetIdx >= 0) {
        envs.splice(targetIdx + 1, 0, ...dragged);
      } else {
        envs.push(...dragged);
      }
    }

    this.storage.saveEnvironments(envs);
    this.refresh();
  }

  /** 읽지 못한 환경 파일이 복구됐으면 저장된 선택을 다시 적용한다. */
  private retryActiveEnvironment(): void {
    if (!this.activeEnvRestorePending) { return; }
    this.reloadFromStorage();
    if (this._activeEnvId) { this._onDidRestoreActiveEnvironment.fire(); }
  }

  refresh(): void {
    this.retryActiveEnvironment();
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(env: Environment): vscode.TreeItem {
    const isActive = env.id === this.activeEnvId;
    const varsLabel = LocalizationService.t('environment.vars', { count: env.variables.length });
    const item = new vscode.TreeItem(
      env.name,
      vscode.TreeItemCollapsibleState.None
    );
    item.description = isActive
      ? LocalizationService.t('environment.active')
      : LocalizationService.t('environment.vars', { count: env.variables.length });
    item.description = isActive
      ? `${LocalizationService.t('environment.active')} | ${varsLabel}`
      : varsLabel;
    item.iconPath = new vscode.ThemeIcon(
      isActive ? 'pass-filled' : 'symbol-variable',
      isActive ? new vscode.ThemeColor('charts.green') : new vscode.ThemeColor('charts.blue')
    );
    item.description = isActive
      ? `${LocalizationService.t('environment.active')} | ${LocalizationService.t('environment.vars', { count: env.variables.length })}`
      : LocalizationService.t('environment.vars', { count: env.variables.length });
    item.tooltip = isActive
      ? `${env.name}\n${LocalizationService.t('environment.active')} | ${varsLabel}`
      : `${env.name}\n${varsLabel}`;
    item.description = isActive
      ? `${LocalizationService.t('environment.active')} | ${varsLabel}`
      : varsLabel;
    item.tooltip = isActive
      ? `${env.name}\n${LocalizationService.t('environment.active')} | ${varsLabel}`
      : `${env.name}\n${varsLabel}`;
    item.contextValue = isActive ? 'environment-active' : 'environment';

    // Single click edits variables; double click toggles active state.
    item.command = {
      command: 'tessra.onEnvironmentClick',
      title: LocalizationService.t('environment.clickTitle'),
      arguments: [env],
    };

    return item;
  }

  getChildren(): Environment[] {
    return this.storage.getEnvironments();
  }

  // Create a new environment.
  async createEnvironment(): Promise<void> {
    const profileId = this.storage.getWorkspaceProfileId();
    const name = await vscode.window.showInputBox({
      prompt: LocalizationService.t('environment.name.prompt'),
      placeHolder: LocalizationService.t('environment.name.placeholder'),
    });
    if (!name || this.storage.getWorkspaceProfileId() !== profileId) { return; }

    const envs = this.storage.getEnvironments();
    envs.push({
      id: Date.now().toString(36) + Math.random().toString(36).substring(2, 8),
      name,
      variables: [],
    });
    this.storage.saveEnvironments(envs);
    this.refresh();
  }

  // Rename an environment.
  async renameEnvironment(env: Environment): Promise<void> {
    const profileId = this.storage.getWorkspaceProfileId();
    const newName = await vscode.window.showInputBox({
      prompt: LocalizationService.t('environment.rename.prompt'),
      value: env.name,
    });
    if (!newName || newName === env.name || this.storage.getWorkspaceProfileId() !== profileId) { return; }

    const envs = this.storage.getEnvironments();
    const target = this.findChangeTarget(envs, env);
    if (!target) { return; }
    target.name = newName;
    this.storage.saveEnvironments(envs);
    this.refresh();
  }

  // Delete an environment.
  async deleteEnvironment(env: Environment): Promise<void> {
    const profileId = this.storage.getWorkspaceProfileId();
    const confirm = await vscode.window.showWarningMessage(
      LocalizationService.t('environment.delete.confirm', { name: env.name }),
      { modal: true },
      LocalizationService.t('warn.delete')
    );
    if (confirm !== LocalizationService.t('warn.delete') || this.storage.getWorkspaceProfileId() !== profileId) { return; }

    const envs = this.storage.getEnvironments();
    const target = this.findChangeTarget(envs, env);
    if (!target) { return; }
    // ID가 중복되면 첫 번째 환경이 활성 환경으로 쓰인다. 뒤의 사본을 지울 때는 활성 상태를 유지한다.
    const deletesActive = this.activeEnvId === env.id && envs.find((candidate) => candidate.id === env.id) === target;
    envs.splice(envs.indexOf(target), 1);
    this.storage.saveEnvironments(envs);

    // Deactivate if the active environment was deleted.
    if (deletesActive) {
      this.activeEnvId = null;
    }
    this.refresh();
  }

  // ID가 중복된 환경은 트리에 표시된 내용으로 고른다. 내용까지 같은 사본은 어느 쪽을 바꿔도 결과가 같다.
  private findChangeTarget(environments: Environment[], selected: Environment): Environment | undefined {
    const matches = environments.filter(environment => environment.id === selected.id);
    if (matches.length <= 1) { return matches[0]; }
    const expected = JSON.stringify(selected);
    const target = matches.find(environment => JSON.stringify(environment) === expected);
    if (!target) {
      vscode.window.showWarningMessage(LocalizationService.t('environment.ambiguousIdentity'));
    }
    return target;
  }

  // Return variables from the active environment.
  getActiveVariables(): import('../models/types').KeyValue[] {
    if (!this.activeEnvId) { return []; }
    const env = this.storage.getEnvironment(this.activeEnvId);
    return env?.variables ?? [];
  }

  getActiveEnvironmentName(): string | null {
    if (!this.activeEnvId) { return null; }
    const env = this.storage.getEnvironment(this.activeEnvId);
    return env?.name ?? null;
  }
}
