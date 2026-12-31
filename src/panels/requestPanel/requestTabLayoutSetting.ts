import * as vscode from 'vscode';
import { normalizeRequestTabLayout, type RequestTabLayout } from '../../webview/client/requestTabLayout';

export function getConfiguredRequestTabLayout(): RequestTabLayout {
  return normalizeRequestTabLayout(vscode.workspace.getConfiguration('tessra').get<string>('requestTabLayout'));
}

/** 이미 값을 정해 둔 범위에 저장한다. 폴더·작업 영역 값이 있는데 사용자 설정에 쓰면 고른 배치가 되돌아간다. */
export async function saveRequestTabLayout(layout: unknown): Promise<void> {
  const configuration = vscode.workspace.getConfiguration('tessra');
  const inspected = configuration.inspect<string>('requestTabLayout');
  await configuration.update('requestTabLayout', normalizeRequestTabLayout(layout),
    inspected?.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder
      : inspected?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global);
}
