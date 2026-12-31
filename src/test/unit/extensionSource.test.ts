import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

function readExtensionSource(): string {
  return fs.readFileSync(
    path.resolve(__dirname, '../../../../src/extension.ts'),
    'utf8'
  );
}

describe('extension source', () => {
  let source: string;

  before(() => {
    source = readExtensionSource();
  });

  it('updates tree view titles from the Tessra display language setting', () => {
    assert.match(source, /function updateLocalizedViewTitles\(\): void \{/);
    assert.match(source, /collectionTreeView\.title = t\('view\.collections'\);/);
    assert.match(source, /environmentTreeView\.title = t\('view\.environments'\);/);
    assert.match(source, /historyTreeView\.title = t\('view\.history'\);/);
    assert.match(source, /updateLocalizedViewTitles\(\);/);
    assert.match(source, /const displayLanguageChanged = event\.affectsConfiguration\('tessra\.displayLanguage'\);/);
    assert.match(source, /if \(displayLanguageChanged\) \{[\s\S]*updateLocalizedViewTitles\(\);/);
  });

  it('resolves active environment variables before copying collection requests as cURL', () => {
    assert.match(source, /RequestExportService\.resolve\(node\.item\.request, previewVariables\(environmentProvider\.getActiveVariables\(\)\), \{/);
    assert.match(source, /defaultHeaders:\s*storage\.getDefaultHeaders\(\)/);
    assert.match(source, /skipDefaultHeaders:\s*node\.item\.request\.skipDefaultHeaders === true/);
  });

  it('registers dedicated import picker, OpenAPI import, and workspace profile commands', () => {
    assert.match(source, /registerCommand\('tessra\.importData'/);
    assert.match(source, /picker\.selectImportAction/);
    assert.match(source, /picker\.importWorkspaceBackup/);
    assert.match(source, /executeCommand\(selected\.command\)/);
    assert.match(source, /registerCommand\('tessra\.importOpenApi'/);
    assert.match(source, /ImportExportService\.importOpenApiDocuments\(openApiDocuments\)/);
    assert.match(source, /registerCommand\('tessra\.importEnvironment'/);
    assert.match(source, /ImportExportService\.importPostmanEnvironmentDocument\(item\)/);
    assert.match(source, /DotEnvService\.classifyEnvironmentImport\(/);
    assert.match(source, /DotEnvService\.parse\(/);
    assert.match(source, /DotEnvService\.createUniqueEnvironmentName\(/);
    assert.match(source, /Does not change the active environment/);
    assert.doesNotMatch(source, /setActiveEnvironment\([^\)]*imported/);
    assert.match(source, /registerCommand\('tessra\.changeWorkspaceProfile'/);
    assert.match(source, /picker\.workspaceProfileDefaultDescription/);
    assert.match(source, /info\.workspaceProfileCreated/);
    assert.match(source, /info\.workspaceProfileFirstCreated/);
    assert.match(source, /RequestPanel\.flushCurrentPanelState\(\)/);
    assert.match(source, /update\(\s*'workspaceProfile'/);
  });

  it('supports collection and environment exports from tree context or Command Palette', () => {
    assert.match(source, /registerCommand\('tessra\.exportCollection', exportCollectionCommand\)/);
    assert.match(source, /registerCommand\('tessra\.exportEnvironment', exportEnvironmentCommand\)/);
    assert.match(source, /registerCommand\('tessra\.exportPostmanCollection', exportCollectionCommand\)/);
    assert.match(source, /registerCommand\('tessra\.exportPostmanEnvironment', exportEnvironmentCommand\)/);
    assert.match(source, /function isCollectionExportNode/);
    assert.match(source, /function isEnvironmentExportTarget/);
    assert.match(source, /picker\.selectCollectionToExport/);
    assert.match(source, /picker\.selectEnvironmentToExport/);
    assert.match(source, /info\.noCollectionsToExport/);
    assert.match(source, /info\.noEnvironmentsToExport/);
    assert.match(source, /ImportExportService\.exportCollection\(collection\)/);
    assert.match(source, /ImportExportService\.exportEnvironment\(env\)/);
  });

  it('registers workspace backup export and import commands with validation and refresh', () => {
    assert.match(source, /registerCommand\('tessra\.exportWorkspaceBackup'/);
    assert.match(source, /storage\.exportWorkspaceBackup\(getTessraVersion\(\)\)/);
    assert.match(source, /getWorkspaceBackupDefaultName\(\)/);
    assert.match(source, /warn\.workspaceBackupSecrets/);
    assert.match(source, /registerCommand\('tessra\.importWorkspaceBackup'/);
    assert.match(source, /storage\.validateWorkspaceBackup\(backup\)/);
    assert.match(source, /warn\.workspaceBackupImportConfirm/);
    assert.match(source, /storage\.importWorkspaceBackup\(backup, getTessraVersion\(\)\)/);
    assert.match(source, /refreshWorkspaceScopedState\(\{ reloadPanel: true \}\)/);
    assert.match(source, /info\.importedWorkspaceBackup/);
  });

  it('opens the Tessra history retention setting from a dedicated command', () => {
    assert.match(source, /registerCommand\('tessra\.openHistorySettings'/);
    assert.match(source, /executeCommand\('workbench\.action\.openSettings', 'tessra\.historyMaxItems'\)/);
  });

  it('marks imported scripts as untrusted until the user reviews them', () => {
    assert.match(source, /function hasImportedScripts\(scripts: RequestScripts\): boolean \{/);
    assert.match(source, /const scripts = normalizeImportedScripts\(value\.scripts\);/);
    assert.match(source, /const hasScripts = hasImportedScripts\(scripts\);/);
    assert.match(source, /disableScripts: hasScripts,/);
    assert.match(source, /scriptsTrusted: hasScripts \? false : true,/);
  });

  it('leaves saved values of the removed request panel theme setting untouched', () => {
    // 팀이 공유하는 settings.json일 수 있으므로 읽지도 지우지도 않는다.
    assert.doesNotMatch(source, /requestPanelTheme/i);
  });

  it('moves request tabs without redrawing the editor and reloads storage when the workspace profile changes', () => {
    assert.match(source, /if \(event\.affectsConfiguration\('tessra\.requestTabLayout'\)\) \{ RequestPanel\.refreshRequestTabLayout\(\); \}/);
    assert.match(source, /if \(!displayLanguageChanged && !insecureCertificatesChanged && !workspaceProfileChanged\) \{ return; \}/);
    assert.match(source, /if \(displayLanguageChanged \|\| insecureCertificatesChanged\) \{\s*RequestPanel\.refreshCurrentPanel\(\);/);
    assert.match(source, /event\.affectsConfiguration\('tessra\.workspaceProfile'\)/);
    assert.match(source, /refreshWorkspaceScopedState\(\{ reloadPanel: true \}\);/);
    assert.match(source, /RequestPanel\.reloadCurrentPanelForStorageChange\(\)/);
  });
});
