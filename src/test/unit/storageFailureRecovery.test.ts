import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Module = require('module');
import { spawn, spawnSync } from 'child_process';
import { createHash, randomUUID } from 'crypto';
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

  it('keeps an orphan lock and partial files blocked when the recovery source is missing', () => {
    storage.saveCollections([{ id: 'current', name: 'Partially imported', items: [] }]);
    const target = path.join(directory, 'collections.json');
    const before = fs.readFileSync(target);
    const lock = path.join(directory, '.workspace-import-recovery.json.lock');
    fs.mkdirSync(lock);
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.throws(() => storage.getCollections(), error => {
        const message = (error as Error).message;
        assert.match(message, /marker is missing or unreadable/);
        assert.doesNotMatch(message, /remove.*lock directory/);
        return true;
      });
      assert.deepStrictEqual(fs.readFileSync(target), before);
      assert.ok(fs.existsSync(lock));
    }
  });

  it('rejects a non-file recovery source before reading its contents', () => {
    const marker = path.join(directory, '.workspace-import-recovery.json');
    fs.mkdirSync(marker);
    const nativeFs: typeof fs = require('fs');
    const read = nativeFs.readFileSync;
    let markerReads = 0;
    try {
      nativeFs.readFileSync = ((target: fs.PathOrFileDescriptor, ...args: unknown[]) => {
        if (target === marker) { markerReads++; }
        return (read as (...params: unknown[]) => unknown)(target, ...args);
      }) as typeof fs.readFileSync;
      assert.throws(() => storage.getCollections(), /marker is missing or unreadable/);
      assert.strictEqual(markerReads, 0);
      assert.ok(fs.statSync(marker).isDirectory());
    } finally { nativeFs.readFileSync = read; }
  });

  it('retains the ownership evidence when the source disappears after claiming recovery', () => {
    storage.saveCollections([{ id: 'current', name: 'Current', items: [] }]);
    const target = path.join(directory, 'collections.json');
    const before = fs.readFileSync(target);
    const marker = path.join(directory, '.workspace-import-recovery.json');
    fs.writeFileSync(marker, JSON.stringify({ version: 1, ownerPid: process.pid,
      files: files.map(name => ({ name, contents: name === 'collections.json' ? Buffer.from('[]').toString('base64') : null })) }));
    const nativeFs: typeof fs = require('fs');
    const write = nativeFs.writeFileSync;
    try {
      nativeFs.writeFileSync = (file, data, options) => {
        write(file, data, options);
        if (typeof file === 'string' && path.basename(file) === 'owner.json') { fs.unlinkSync(marker); }
      };
      assert.throws(() => storage.getCollections(), /marker is missing or unreadable/);
    } finally { nativeFs.writeFileSync = write; }
    assert.deepStrictEqual(fs.readFileSync(target), before);
    assert.ok(fs.existsSync(marker + '.lock'));
    assert.throws(() => storage.getCollections(), /marker is missing or unreadable/);
    assert.deepStrictEqual(fs.readFileSync(target), before);
  });

  for (const finishedBy of ['restored originals', 'a running window'] as const) {
    it(`continues without a leftover lock when another window finished the import: ${finishedBy}`, () => {
      storage.saveCollections([{ id: 'current', name: 'Current', items: [] }]);
      const target = path.join(directory, 'collections.json');
      const before = fs.readFileSync(target);
      const marker = path.join(directory, '.workspace-import-recovery.json');
      const running = finishedBy === 'a running window';
      fs.writeFileSync(marker, JSON.stringify({ version: 1, ownerPid: running ? process.ppid : process.pid,
        files: files.map(name => ({ name, contents: name === 'collections.json'
          ? (running ? Buffer.from('[]') : before).toString('base64') : null })) }));
      const nativeFs: typeof fs = require('fs');
      const write = nativeFs.writeFileSync;
      try {
        nativeFs.writeFileSync = (file, data, options) => {
          write(file, data, options);
          if (typeof file === 'string' && path.basename(file) === 'owner.json') { fs.unlinkSync(marker); }
        };
        assert.deepStrictEqual(storage.getCollections().map(collection => collection.id), ['current']);
      } finally { nativeFs.writeFileSync = write; }
      assert.deepStrictEqual(fs.readFileSync(target), before);
      assert.ok(!fs.existsSync(marker + '.lock'));
    });
  }

  it('keeps reading when a window finishes its import between the two marker checks', () => {
    storage.saveCollections([{ id: 'current', name: 'Current', items: [] }]);
    const marker = path.join(directory, '.workspace-import-recovery.json');
    fs.writeFileSync(marker, 'finishing');
    const nativeFs = require('fs') as { lstatSync: unknown };
    const lstat = nativeFs.lstatSync as (...params: unknown[]) => unknown;
    let finished = false;
    try {
      nativeFs.lstatSync = (file: unknown, ...args: unknown[]) => {
        if (file === marker && !finished) { finished = true; fs.unlinkSync(marker); }
        return lstat(file, ...args);
      };
      assert.deepStrictEqual(storage.getCollections().map(collection => collection.id), ['current']);
    } finally { nativeFs.lstatSync = lstat; }
    assert.ok(finished);
    assert.ok(!fs.existsSync(marker + '.lock'));
  });

  it('never writes or removes the source when a stale claimant meets a new recovery generation', () => {
    storage.saveCollections([{ id: 'current', name: 'Current', items: [] }]);
    const target = path.join(directory, 'collections.json');
    const before = fs.readFileSync(target);
    const marker = path.join(directory, '.workspace-import-recovery.json');
    const lock = marker + '.lock';
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(dead.status, 0);
    const previousSource = JSON.stringify({ version: 1, ownerPid: process.pid, files: files.map(name => ({
      name, contents: name === 'collections.json' ? before.toString('base64') : null,
    })) });
    fs.writeFileSync(marker, previousSource);
    fs.mkdirSync(lock);
    const previousOwner = { pid: Number(dead.stdout), nonce: randomUUID(), markerHash: hash(previousSource) };
    const previousGeneration = path.join(lock, `generation-${previousOwner.nonce}`);
    fs.mkdirSync(previousGeneration);
    fs.writeFileSync(path.join(previousGeneration, 'owner.json'), JSON.stringify(previousOwner));
    const nextSource = JSON.stringify({ ...JSON.parse(previousSource), generation: 'new' });
    const nextOwner = { pid: Number(dead.stdout), nonce: randomUUID(), markerHash: hash(nextSource) };
    const nextGeneration = path.join(lock, `generation-${nextOwner.nonce}`);
    const nativeFs: typeof fs = require('fs');
    const link = nativeFs.linkSync;
    let interleaved = false;
    try {
      nativeFs.linkSync = (from, to) => {
        if (typeof to === 'string' && path.dirname(to) === previousGeneration) {
          interleaved = true;
          // 이전 복구가 완료되고 다른 import가 새 표식을 공개한 정확한 경계를 고정한다.
          fs.renameSync(lock, lock + '.completed');
          fs.mkdirSync(lock);
          fs.writeFileSync(marker, nextSource);
          fs.mkdirSync(nextGeneration);
          fs.writeFileSync(path.join(nextGeneration, 'owner.json'), JSON.stringify(nextOwner));
        }
        link(from, to);
      };
      assert.throws(() => storage.getCollections(), /recovery is locked/);
    } finally { nativeFs.linkSync = link; }
    assert.ok(interleaved);
    assert.deepStrictEqual(fs.readFileSync(target), before);
    assert.strictEqual(fs.readFileSync(marker, 'utf8'), nextSource);
    assert.deepStrictEqual(fs.readdirSync(lock), [path.basename(nextGeneration)]);
    assert.deepStrictEqual(fs.readdirSync(nextGeneration), ['owner.json']);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(nextGeneration, 'owner.json'), 'utf8')), nextOwner);
    assert.deepStrictEqual(storage.getCollections(), [{ id: 'current', name: 'Current', items: [] }]);
    assert.ok(!fs.existsSync(marker));
    assert.ok(!fs.existsSync(lock));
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

  for (const damaged of ['{', '{}']) {
    it(`preserves the recovery source and every store after manual unlocking with incomplete original data ${damaged}`, () => {
      storage.saveCollections([{ id: 'current', name: 'Partially imported', items: [] }]);
      storage.saveEnvironments([{ id: 'current-env', name: 'Current', variables: [] }]);
      storage.saveDefaultHeaders([]);
      storage.saveVariables([]);
      storage.saveActiveEnvironmentId('current-env');
      const before = files.map(name => fs.readFileSync(path.join(directory, name)));
      const marker = path.join(directory, '.workspace-import-recovery.json');
      const original = files.map((name, index) => ({ name, contents: (index === 0
        ? Buffer.from('[{"id":"original","name":"Original","items":[]}]')
        : index === 3 ? Buffer.from(damaged) : before[index]).toString('base64') }));
      const recovery = JSON.stringify({ version: 1, ownerPid: process.pid, files: original });
      fs.writeFileSync(marker, recovery);
      fs.mkdirSync(marker + '.lock');
      assert.throws(() => storage.getCollections(), /recovery is locked/);
      fs.rmdirSync(marker + '.lock');
      for (let attempt = 0; attempt < 2; attempt++) {
        assert.throws(() => storage.getCollections());
        assert.strictEqual(fs.readFileSync(marker, 'utf8'), recovery);
        assert.deepStrictEqual(files.map(name => fs.readFileSync(path.join(directory, name))), before);
        assert.ok(!fs.existsSync(marker + '.lock'));
      }
    });
  }

  it('keeps the recovery source after an unlocked restore fails and finishes only after every original is restored', () => {
    storage.saveCollections([{ id: 'current', name: 'Partially imported', items: [] }]);
    storage.saveEnvironments([{ id: 'current-env', name: 'Current', variables: [] }]);
    storage.saveDefaultHeaders([]);
    storage.saveVariables([]);
    storage.saveActiveEnvironmentId('current-env');
    const originals = files.map(name => fs.readFileSync(path.join(directory, name)));
    originals[0] = Buffer.from('[{"id":"old","name":"Original","items":[]}]');
    const marker = path.join(directory, '.workspace-import-recovery.json');
    const recovery = JSON.stringify({ version: 1, ownerPid: process.pid,
      files: files.map((name, index) => ({ name, contents: originals[index].toString('base64') })) });
    fs.writeFileSync(marker, recovery);
    fs.mkdirSync(marker + '.lock');
    fs.rmdirSync(marker + '.lock');
    const nativeFs: typeof fs = require('fs');
    const rename = nativeFs.renameSync;
    try {
      nativeFs.renameSync = (from, to) => {
        if (String(to) === path.join(directory, 'environments.json')) {
          throw Object.assign(new Error('Synthetic locked original'), { code: 'EACCES' });
        }
        return rename(from, to);
      };
      assert.throws(() => storage.getCollections(), { code: 'EACCES' });
      assert.strictEqual(fs.readFileSync(marker, 'utf8'), recovery);
      assert.deepStrictEqual(fs.readFileSync(path.join(directory, 'collections.json')), originals[0]);
    } finally { nativeFs.renameSync = rename; }
    assert.deepStrictEqual(storage.getCollections(), [{ id: 'old', name: 'Original', items: [] }]);
    assert.deepStrictEqual(files.map(name => fs.readFileSync(path.join(directory, name))), originals);
    assert.ok(!fs.existsSync(marker));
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
