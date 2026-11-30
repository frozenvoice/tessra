import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Module = require('module');
import { spawn } from 'child_process';
import type { StorageService } from '../../services/StorageService';

describe('Storage failure recovery', () => {
  let directory: string;
  let storage: StorageService;
  let Storage: typeof StorageService;
  let profile: string;
  const files = ['collections.json', 'environments.json', 'default-headers.json', 'variables.json', 'active-environment.json'];

  before(() => {
    const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
    const original = loader._load;
    const modulePath = require.resolve('../../services/StorageService');
    const cached = require.cache[modulePath];
    loader._load = function(name, ...args) {
      if (name === 'vscode') {
        return {
          workspace: { getConfiguration: () => ({ get: (key: string, fallback: unknown) => key === 'workspaceProfile' ? profile : fallback }) },
          window: { showWarningMessage() {} },
        };
      }
      return original.call(this, name, ...args);
    };
    try {
      delete require.cache[modulePath];
      Storage = require('../../services/StorageService').StorageService;
    } finally {
      loader._load = original;
      if (cached) { require.cache[modulePath] = cached; }
      else { delete require.cache[modulePath]; }
    }
  });

  beforeEach(() => {
    profile = 'default';
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-storage-recovery-'));
    storage = new Storage({ globalStorageUri: { fsPath: directory } } as never);
  });

  afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

  it('preserves the original store while Windows denies sharing the file', async function () {
    if (process.platform !== 'win32') { this.skip(); }
    storage.saveCollections([{ id: 'old', name: 'Original', items: [] }]);
    const incoming = storage.exportWorkspaceBackup();
    incoming.data.collections = [{ id: 'new', name: 'Imported', items: [] }];
    const target = path.join(directory, 'collections.json');
    const before = fs.readFileSync(target);
    const ready = path.join(directory, 'file-lock-ready');
    const script = `try {
      $stream = [IO.File]::Open($env:TESSRA_LOCK_FILE, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
      [IO.File]::WriteAllText($env:TESSRA_LOCK_READY, 'ready')
      [Threading.Thread]::Sleep(2000)
    } finally { if ($stream) { $stream.Dispose() } }`;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, TESSRA_LOCK_FILE: target, TESSRA_LOCK_READY: ready }, stdio: 'ignore', windowsHide: true,
    });
    const exited = new Promise<number | null>(resolve => child.on('exit', resolve));
    try {
      const deadline = Date.now() + 5000;
      while (!fs.existsSync(ready)) {
        assert.ok(Date.now() < deadline && child.exitCode === null, 'Windows file lock must be acquired');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.throws(() => fs.readFileSync(target), error => ['EBUSY', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? ''));
      assert.throws(() => storage.importWorkspaceBackup(incoming));
      assert.strictEqual(await exited, 0);
      assert.deepStrictEqual(fs.readFileSync(target), before);
      assert.deepStrictEqual(storage.getCollections().map(collection => collection.id), ['old']);
    } finally {
      if (child.exitCode === null) { child.kill('SIGKILL'); await exited; }
    }
  }).timeout(10000);

  for (const name of files.concat('tab-state.json')) {
    it(`preserves unread malformed ${name} before a direct save`, () => {
      const target = path.join(directory, name);
      const original = '{"unexpected":"shape"}';
      fs.writeFileSync(target, original);
      const saves: Record<string, () => void> = {
        'collections.json': () => storage.saveCollections([]),
        'environments.json': () => storage.saveEnvironments([]),
        'default-headers.json': () => storage.saveDefaultHeaders([]),
        'variables.json': () => storage.saveVariables([]),
        'active-environment.json': () => storage.saveActiveEnvironmentId(null),
        'tab-state.json': () => storage.saveTabStateForProfile('default', [], 0),
      };
      assert.throws(saves[name]);
      assert.strictEqual(fs.readFileSync(target, 'utf8'), original);
      assert.ok(fs.readdirSync(directory).some(file => file.startsWith(`${name}.corrupt-`)));
    });
  }

  for (const populated of [false, true]) {
    it(`restores every original file after an import rename fails with ${populated ? 'existing' : 'missing'} stores`, () => {
      const incoming = storage.exportWorkspaceBackup();
      incoming.data.collections = [{ id: 'new', name: 'New', items: [] }];
      incoming.data.environments = [{ id: 'new-env', name: 'New environment', variables: [] }];
      if (populated) {
        storage.saveCollections([{ id: 'old', name: 'Old', items: [] }]);
        storage.saveEnvironments([{ id: 'old-env', name: 'Old environment', variables: [] }]);
        storage.saveDefaultHeaders([]);
        storage.saveVariables([]);
        storage.saveActiveEnvironmentId('old-env');
      }
      const before = files.map(file => fs.existsSync(path.join(directory, file)) ? fs.readFileSync(path.join(directory, file)) : null);
      const nativeFs = require('fs') as typeof fs;
      const rename = nativeFs.renameSync;
      let failed = false;
      nativeFs.renameSync = (from, to) => {
        if (!failed && String(to) === path.join(directory, 'environments.json')) {
          failed = true;
          throw new Error('Synthetic import rename failure');
        }
        return rename(from, to);
      };
      try { assert.throws(() => storage.importWorkspaceBackup(incoming), /Synthetic import rename failure/); }
      finally { nativeFs.renameSync = rename; }
      files.forEach((file, index) => {
        const fullPath = path.join(directory, file);
        if (before[index]) { assert.deepStrictEqual(fs.readFileSync(fullPath), before[index], file); }
        else { assert.strictEqual(fs.existsSync(fullPath), false, file); }
      });
      assert.ok(fs.readdirSync(path.join(directory, 'backups')).length > 0);
      assert.ok(!fs.readdirSync(directory).some(file => file.endsWith('.tmp')));
    });
  }

  for (const stage of ['store', 'recovery marker']) {
    it(`preserves the original after a partial temporary ${stage} write reports ENOSPC`, () => {
      storage.saveCollections([{ id: 'old', name: 'Original', items: [] }]);
      const incoming = storage.exportWorkspaceBackup();
      incoming.data.collections = [{ id: 'new', name: 'Imported', items: [] }];
      const contents = fs.readFileSync(path.join(directory, 'collections.json'));
      const nativeFs: typeof fs = require('fs');
      const write = nativeFs.writeFileSync;
      const prefix = stage === 'store' ? '.collections.json.' : '..workspace-import-recovery.json.';
      let interrupted = false;
      try {
        nativeFs.writeFileSync = (target, data, options) => {
          if (!interrupted && typeof target === 'string' && path.basename(target).startsWith(prefix)) {
            interrupted = true;
            write(target, '{', options);
            throw Object.assign(new Error('Synthetic partial write'), { code: 'ENOSPC' });
          }
          write(target, data, options);
        };
        assert.throws(() => storage.importWorkspaceBackup(incoming), { code: 'ENOSPC' });
      } finally { nativeFs.writeFileSync = write; }
      assert.ok(interrupted);
      assert.deepStrictEqual(fs.readFileSync(path.join(directory, 'collections.json')), contents);
      assert.deepStrictEqual(fs.readdirSync(directory).filter(name => name.endsWith('.tmp') || name.includes('workspace-import-recovery')), []);
    });
  }

  for (const code of ['ENOSPC', 'EPERM', 'EACCES', 'EBUSY']) {
    it(`preserves files when a replacement fails with ${code} and retries recovery after a second failure`, () => {
      storage.saveCollections([{ id: 'old', name: 'Original', items: [] }]);
      storage.saveEnvironments([]);
      const incoming = storage.exportWorkspaceBackup();
      incoming.data.collections = [{ id: 'new', name: 'Imported', items: [] }];
      const before = fs.readFileSync(path.join(directory, 'collections.json'));
      const nativeFs = require('fs') as typeof fs;
      const rename = nativeFs.renameSync;
      let failed = false;
      nativeFs.renameSync = (from, to) => {
        if (String(to) === path.join(directory, 'environments.json') || (failed && String(to) === path.join(directory, 'collections.json'))) {
          failed = true;
          throw Object.assign(new Error(`Synthetic ${code}`), { code });
        }
        return rename(from, to);
      };
      try {
        assert.throws(() => storage.importWorkspaceBackup(incoming), /Restore failed/);
        assert.throws(() => storage.getCollections(), /Synthetic/);
      } finally { nativeFs.renameSync = rename; }
      const restarted = new Storage({ globalStorageUri: { fsPath: directory } } as never);
      assert.deepStrictEqual(restarted.getCollections().map(collection => collection.id), ['old']);
      assert.deepStrictEqual(fs.readFileSync(path.join(directory, 'collections.json')), before);
    });
  }

  it('preserves data and reports a retained recovery lock on every access', () => {
    storage.saveCollections([{ id: 'old', name: 'Original', items: [] }]);
    const target = path.join(directory, 'collections.json');
    const before = fs.readFileSync(target);
    const marker = path.join(directory, '.workspace-import-recovery.json');
    fs.writeFileSync(marker, 'retained recovery data');
    fs.mkdirSync(`${marker}.lock`);
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.throws(() => storage.getCollections(), /Preserve.*pre-import backup/);
      assert.deepStrictEqual(fs.readFileSync(target), before);
      assert.strictEqual(fs.readFileSync(marker, 'utf8'), 'retained recovery data');
    }
  });

  it('preserves original files when recovery metadata names an unexpected destination', () => {
    storage.saveCollections([{ id: 'old', name: 'Original', items: [] }]);
    const target = path.join(directory, 'collections.json');
    const before = fs.readFileSync(target);
    const marker = path.join(directory, '.workspace-import-recovery.json');
    fs.writeFileSync(marker, JSON.stringify({ version: 1, ownerPid: process.pid,
      files: files.map((name, index) => ({ name: index === 4 ? 'other.json' : name, contents: null })) }));
    assert.throws(() => storage.getCollections(), /Invalid import recovery data/);
    assert.deepStrictEqual(fs.readFileSync(target), before);
    assert.ok(fs.existsSync(marker));
  });

  for (const malformed of ['{"name":"alpha","id":"invalid"}', '{"name":"alpha","id":null}', '["alpha"]', '{']) {
    it(`preserves malformed profile metadata during rename and allows recovery: ${malformed}`, () => {
      profile = 'alpha';
      const id = storage.getWorkspaceProfileId();
      const originalPath = storage.getStoragePath();
      const metaPath = path.join(originalPath, 'profile.json');
      const healthy = fs.readFileSync(metaPath);
      fs.writeFileSync(metaPath, malformed);

      assert.throws(() => storage.renameWorkspaceProfile('alpha', 'beta'));
      assert.strictEqual(fs.readFileSync(metaPath, 'utf8'), malformed);
      const backups = fs.readdirSync(originalPath).filter(file => file.startsWith('profile.json.corrupt-'));
      assert.strictEqual(backups.length, 1);
      assert.strictEqual(fs.readFileSync(path.join(originalPath, backups[0]), 'utf8'), malformed);
      assert.deepStrictEqual(fs.readdirSync(path.join(directory, 'profiles')), [path.basename(originalPath)]);

      fs.writeFileSync(metaPath, healthy);
      storage.getWorkspaceProfileId();
      storage.renameWorkspaceProfile('alpha', 'beta');
      profile = 'beta';
      assert.strictEqual(storage.getWorkspaceProfileId(), id);
    });
  }

  it('restores the original profile directory when updating renamed metadata fails', () => {
    profile = 'alpha';
    const id = storage.getWorkspaceProfileId();
    storage.saveCollections([{ id: 'original', name: 'Original', items: [] }]);
    const originalPath = storage.getStoragePath();
    const originalMeta = fs.readFileSync(path.join(originalPath, 'profile.json'));
    const nativeFs = require('fs') as typeof fs;
    const rename = nativeFs.renameSync;
    let failed = false;
    nativeFs.renameSync = (from, to) => {
      if (!failed && path.basename(String(to)) === 'profile.json') {
        failed = true;
        throw new Error('Synthetic profile metadata failure');
      }
      return rename(from, to);
    };
    try { assert.throws(() => storage.renameWorkspaceProfile('alpha', 'beta'), /Synthetic profile metadata failure/); }
    finally { nativeFs.renameSync = rename; }
    assert.strictEqual(fs.existsSync(originalPath), true);
    assert.deepStrictEqual(fs.readFileSync(path.join(originalPath, 'profile.json')), originalMeta);
    assert.strictEqual(storage.getWorkspaceProfileId(), id);
    assert.deepStrictEqual(storage.getCollections().map(c => c.id), ['original']);
    assert.deepStrictEqual(storage.listProfiles(), ['default', 'alpha']);
  });
});
