import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Module = require('module');

function loadStorageServiceWithProfile(getProfile: () => string) {
  const originalLoad = (Module as unknown as { _load: (id: string, parent: unknown, isMain: boolean) => unknown })._load;
  const vscodeMock = {
    workspace: {
      getConfiguration: () => ({
        get: (key: string, fallback: unknown) => (key === 'workspaceProfile' ? getProfile() : fallback),
      }),
    },
    window: {
      showWarningMessage: () => undefined,
    },
    env: { language: 'en' },
  };
  (Module as unknown as { _load: (id: string, parent: unknown, isMain: boolean) => unknown })._load = function (
    id: string,
    parent: unknown,
    isMain: boolean
  ) {
    if (id === 'vscode') { return vscodeMock; }
    return originalLoad.call(this, id, parent, isMain);
  };

  try {
    delete require.cache[require.resolve('../../services/StorageService')];
    return require('../../services/StorageService') as typeof import('../../services/StorageService');
  } finally {
    (Module as unknown as { _load: typeof originalLoad })._load = originalLoad;
  }
}

describe('Phase 4-2 Workspace profile rename & delete', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-profile-mgmt-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('validates workspace profile names against reserved names and traversal characters', () => {
    const { StorageService } = loadStorageServiceWithProfile(() => 'default');
    assert.strictEqual(StorageService.validateWorkspaceProfileName('  team-staging  '), 'team-staging');
    assert.throws(() => StorageService.validateWorkspaceProfileName(''), /empty/i);
    assert.throws(() => StorageService.validateWorkspaceProfileName('default'), /reserved/i);
    assert.throws(() => StorageService.validateWorkspaceProfileName('..'), /invalid/i);
    assert.throws(() => StorageService.validateWorkspaceProfileName('a/b'), /invalid characters/i);
    assert.throws(() => StorageService.validateWorkspaceProfileName('__create__'), /invalid/i);
  });

  it('renames a custom profile preserving profileId, collections, and environments while moving directory cleanly', () => {
    let activeProfile = 'alpha';
    const { StorageService } = loadStorageServiceWithProfile(() => activeProfile);
    const storage = new StorageService({ globalStorageUri: { fsPath: tmpRoot } } as never);

    const originalId = storage.getWorkspaceProfileId('alpha');
    storage.saveCollections([{ id: 'col-1', name: 'Alpha Col', items: [] }]);
    storage.saveEnvironments([{ id: 'env-1', name: 'Alpha Env', variables: [{ key: 'k', value: 'v', enabled: true }] }]);

    const renamed = storage.renameWorkspaceProfile('alpha', 'beta');
    assert.strictEqual(renamed.oldName, 'alpha');
    assert.strictEqual(renamed.newName, 'beta');
    assert.strictEqual(fs.existsSync(renamed.oldPath), false);
    assert.strictEqual(fs.existsSync(renamed.newPath), true);

    activeProfile = 'beta';
    assert.strictEqual(storage.getWorkspaceProfileId('beta'), originalId);
    assert.deepStrictEqual(storage.getCollections().map((c) => c.name), ['Alpha Col']);
    assert.deepStrictEqual(storage.getEnvironments().map((e) => e.name), ['Alpha Env']);
    assert.ok(storage.listProfiles().includes('beta'));
    assert.ok(!storage.listProfiles().includes('alpha'));
  });

  it('keeps work under the old name inside the renamed profile until the setting changes', () => {
    let activeProfile = 'alpha';
    const { StorageService } = loadStorageServiceWithProfile(() => activeProfile);
    const storage = new StorageService({ globalStorageUri: { fsPath: tmpRoot } } as never);
    const scope = storage.getVariableScope(null, 'alpha');
    const renamed = storage.renameWorkspaceProfile('alpha', 'beta');

    // 설정이 아직 옛 이름을 가리키는 짧은 구간과, 바뀐 뒤 옛 이름으로 끝나는 저장을 모두 확인한다.
    storage.saveCollections([{ id: 'c', name: 'Between', items: [] }]);
    assert.strictEqual(storage.getWorkspaceProfileId('alpha'), scope.profileId);
    activeProfile = 'beta';
    storage.saveTabStateForProfile('alpha', [], 0);
    assert.deepStrictEqual(storage.getScopedVariables(scope), []);
    assert.deepStrictEqual(storage.getCollections().map(c => c.name), ['Between']);
    assert.deepStrictEqual(storage.getTabState()?.tabs, []);
    assert.strictEqual(fs.existsSync(renamed.oldPath), false);
    assert.deepStrictEqual(storage.listProfiles(), ['default', 'beta']);

    // 나중에 같은 옛 이름으로 만든 새 프로필은 이름을 바꾼 프로필과 분리되어야 한다.
    activeProfile = 'alpha';
    assert.deepStrictEqual(storage.getCollections(), []);
    assert.notStrictEqual(storage.getWorkspaceProfileId('alpha'), scope.profileId);
    storage.saveTabStateForProfile('alpha', [], 0);
    assert.deepStrictEqual(storage.listProfiles(), ['default', 'alpha', 'beta']);
  });

  it('follows consecutive renames and can rename back to the original name', () => {
    let activeProfile = 'alpha';
    const { StorageService } = loadStorageServiceWithProfile(() => activeProfile);
    const storage = new StorageService({ globalStorageUri: { fsPath: tmpRoot } } as never);
    storage.saveCollections([{ id: 'c', name: 'Mine', items: [] }]);
    storage.renameWorkspaceProfile('alpha', 'beta');
    activeProfile = 'beta';
    storage.renameWorkspaceProfile('beta', 'gamma');
    activeProfile = 'gamma';
    storage.saveTabStateForProfile('alpha', [], 0);
    assert.deepStrictEqual(storage.listProfiles(), ['default', 'gamma']);
    storage.renameWorkspaceProfile('gamma', 'alpha');
    activeProfile = 'alpha';
    assert.deepStrictEqual(storage.getCollections().map(c => c.name), ['Mine']);
    storage.saveTabStateForProfile('gamma', [], 0);
    assert.deepStrictEqual(storage.listProfiles(), ['default', 'alpha']);
  });

  it('lets a window that still uses the old name find a profile renamed elsewhere', () => {
    let nameInB = 'alpha';
    const context = { globalStorageUri: { fsPath: tmpRoot } } as never;
    const a = new (loadStorageServiceWithProfile(() => 'default').StorageService)(context);
    const b = new (loadStorageServiceWithProfile(() => nameInB).StorageService)(context);
    b.saveCollections([{ id: 'c', name: 'Alpha', items: [] }]);
    const id = b.getWorkspaceProfileId();

    a.renameWorkspaceProfile('alpha', 'beta');
    a.renameWorkspaceProfile('beta', 'gamma');
    b.saveTabStateForProfile('alpha', [], 0);
    assert.strictEqual(b.getCurrentWorkspaceProfileName(), 'gamma');
    assert.strictEqual(b.getWorkspaceProfileId(), id);
    assert.deepStrictEqual(b.getCollections().map(({ name }) => name), ['Alpha']);
    assert.deepStrictEqual(a.listProfiles(), ['default', 'gamma']);

    // 다시 시작한 창도 디스크의 기록으로 찾는다.
    const restarted = new (loadStorageServiceWithProfile(() => 'beta').StorageService)(context);
    assert.strictEqual(restarted.getCurrentWorkspaceProfileName(), 'gamma');

    // 다른 프로필이 옛 이름을 가져가면 그 이름은 새 주인을 가리킨다.
    nameInB = 'other'; b.saveCollections([]); nameInB = 'gamma';
    a.renameWorkspaceProfile('other', 'alpha');
    a.renameWorkspaceProfile('alpha', 'omega');
    const later = new (loadStorageServiceWithProfile(() => 'alpha').StorageService)(context);
    assert.strictEqual(later.getCurrentWorkspaceProfileName(), 'omega');
  });

  it('refuses renaming default or colliding with existing profile names', () => {
    const { StorageService } = loadStorageServiceWithProfile(() => 'alpha');
    const storage = new StorageService({ globalStorageUri: { fsPath: tmpRoot } } as never);
    storage.getWorkspaceProfileId('alpha');

    assert.throws(() => storage.renameWorkspaceProfile('default', 'renamed'), /default/i);
    assert.throws(() => storage.renameWorkspaceProfile('alpha', 'alpha'), /differ/i);
    assert.throws(() => storage.renameWorkspaceProfile('missing', 'newname'), /not found/i);
  });

  it('deletes an inactive custom profile, removes associated secret keys, and blocks deleting active or default profile', async () => {
    let activeProfile = 'alpha';
    const { StorageService } = loadStorageServiceWithProfile(() => activeProfile);
    const storage = new StorageService({ globalStorageUri: { fsPath: tmpRoot } } as never);

    storage.getWorkspaceProfileId('alpha');
    const betaId = storage.getWorkspaceProfileId('beta');
    activeProfile = 'beta';
    storage.saveEnvironments([
      {
        id: 'env-beta',
        name: 'Beta Env',
        variables: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            key: 'API_SECRET',
            value: '',
            enabled: true,
            secretRef: { id: '22222222-2222-4222-8222-222222222222' },
          },
        ],
      },
    ]);

    // Switch back to alpha before deleting beta
    activeProfile = 'alpha';

    await assert.rejects(() => storage.deleteWorkspaceProfile('default'), /default/i);
    await assert.rejects(() => storage.deleteWorkspaceProfile('alpha'), /currently active/i);

    const deletedSecretKeys: string[] = [];
    const res = await storage.deleteWorkspaceProfile('beta', async (key) => {
      deletedSecretKeys.push(key);
    });

    assert.strictEqual(res.deletedName, 'beta');
    assert.strictEqual(res.deletedSecretsCount, 1);
    assert.strictEqual(
      deletedSecretKeys[0],
      `tessra.secret.v1/${betaId}/environment/env-beta/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222`
    );
    assert.ok(!storage.listProfiles().includes('beta'));
  });
});
