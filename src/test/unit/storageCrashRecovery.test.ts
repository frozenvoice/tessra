import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, spawnSync } from 'child_process';

describe('Workspace backup process interruption', () => {
  it('keeps another host from rolling back a live import or a live recovery', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-import-hosts-'));
    const modulePath = require.resolve('../../services/StorageService');
    const bootstrap = `
      const fs = require('fs'), path = require('path'), Module = require('module');
      require.extensions['.ts'] = (m, p) => m._compile(require('typescript').transpile(fs.readFileSync(p, 'utf8'), { module: 1, target: 7, esModuleInterop: true }), p);
      const load = Module._load;
      Module._load = function(name, ...args) { return name === 'vscode' ? { workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) }, window: { showWarningMessage() {} } } : load.call(this, name, ...args); };
      const Storage = require(process.argv[2]).StorageService;
      const storage = new Storage({ globalStorageUri: { fsPath: process.argv[1] } });
      const waitForReader = file => {
        const cell = new Int32Array(new SharedArrayBuffer(4));
        const deadline = Date.now() + 10000;
        while (!fs.existsSync(path.join(process.argv[1], file))) {
          if (Date.now() >= deadline) throw Error('Timed out waiting for reader: ' + file);
          Atomics.wait(cell, 0, 0, 15);
        }
      };
    `;
    const importer = bootstrap + `
      storage.saveCollections([{ id: 'old', name: 'Original', items: [] }]);
      const incoming = storage.exportWorkspaceBackup();
      incoming.data.collections = [{ id: 'new', name: 'Imported', items: [] }];
      const rename = fs.renameSync;
      fs.renameSync = function(from, to) {
        rename(from, to);
        if (path.basename(to) === 'collections.json') {
          fs.writeFileSync(path.join(process.argv[1], 'holding'), 'ready');
          if (process.argv[3] === 'crash') { process.kill(process.pid, 'SIGKILL'); }
          waitForReader('import-observed');
        }
      };
      storage.importWorkspaceBackup(incoming);
    `;
    const reader = bootstrap + 'console.log(JSON.stringify(storage.getCollections()));';
    const args = (program: string, mode = '') => ['--max-old-space-size=128', '-e', program, directory, modulePath, mode];
    const child = spawn(process.execPath, args(importer), { cwd: process.cwd(), stdio: 'ignore', windowsHide: true });
    const exited = new Promise<number | null>(resolve => child.on('exit', resolve));
    try {
      const deadline = Date.now() + 8000;
      while (!fs.existsSync(path.join(directory, 'holding'))) {
        assert.ok(Date.now() < deadline && child.exitCode === null, 'import must reach the held replacement');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      const other = spawnSync(process.execPath, args(reader), { cwd: process.cwd(), encoding: 'utf8', timeout: 5000, windowsHide: true });
      assert.notStrictEqual(other.status, 0);
      assert.match(other.stderr, /import is in progress/);
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(directory, 'collections.json'), 'utf8'))[0].id, 'new');
      fs.writeFileSync(path.join(directory, 'import-observed'), '');
      assert.strictEqual(await exited, 0);
      const completed = spawnSync(process.execPath, args(reader), { cwd: process.cwd(), encoding: 'utf8', timeout: 5000, windowsHide: true });
      assert.strictEqual(completed.status, 0, completed.stderr);
      assert.strictEqual(JSON.parse(completed.stdout)[0].id, 'new');
      const crashed = spawnSync(process.execPath, args(importer, 'crash'), { cwd: process.cwd(), encoding: 'utf8', timeout: 5000, windowsHide: true });
      assert.notStrictEqual(crashed.status, 0, crashed.stderr);
      const recoveryReader = bootstrap + `
        const rename = fs.renameSync;
        fs.renameSync = function(from, to) {
          rename(from, to);
          if (path.basename(to) === 'collections.json') {
            fs.writeFileSync(path.join(process.argv[1], 'recover-holding'), 'ready');
            if (process.argv[3] === 'crash') { process.kill(process.pid, 'SIGKILL'); }
            waitForReader('recovery-observed');
          }
        };
        storage.getCollections();
      `;
      const recovering = spawn(process.execPath, args(recoveryReader), { cwd: process.cwd(), stdio: 'ignore', windowsHide: true });
      const recoveryExited = new Promise<number | null>(resolve => recovering.on('exit', resolve));
      try {
        const recoveryDeadline = Date.now() + 8000;
        while (!fs.existsSync(path.join(directory, 'recover-holding'))) {
          assert.ok(Date.now() < recoveryDeadline && recovering.exitCode === null);
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        const competing = spawnSync(process.execPath, args(reader), { cwd: process.cwd(), encoding: 'utf8', timeout: 5000, windowsHide: true });
        assert.notStrictEqual(competing.status, 0);
        assert.match(competing.stderr, /recovery is locked/);
        fs.writeFileSync(path.join(directory, 'recovery-observed'), '');
        assert.strictEqual(await recoveryExited, 0);
      } finally {
        if (recovering.exitCode === null) { recovering.kill('SIGKILL'); await recoveryExited; }
      }
      const restored = spawnSync(process.execPath, args(reader), { cwd: process.cwd(), encoding: 'utf8', timeout: 5000, windowsHide: true });
      assert.strictEqual(restored.status, 0, restored.stderr);
      assert.strictEqual(JSON.parse(restored.stdout)[0].id, 'old');
      // 복구 자체도 중단한 뒤 잠금 해제 안내와 수동 재시도를 실제 파일로 확인한다.
      const crash = (program: string) => spawnSync(process.execPath, args(program, 'crash'), {
        cwd: process.cwd(), encoding: 'utf8', timeout: 5000, windowsHide: true,
      });
      assert.notStrictEqual(crash(importer).status, 0);
      assert.notStrictEqual(crash(recoveryReader).status, 0);
      const locked = spawnSync(process.execPath, args(reader), { cwd: process.cwd(), encoding: 'utf8', timeout: 5000, windowsHide: true });
      assert.notStrictEqual(locked.status, 0);
      assert.match(locked.stderr, /recovery is locked/);
      const marker = path.join(directory, '.workspace-import-recovery.json');
      assert.ok(fs.existsSync(marker));
      fs.rmdirSync(marker + '.lock');
      const reopened = spawnSync(process.execPath, args(reader), { cwd: process.cwd(), encoding: 'utf8', timeout: 5000, windowsHide: true });
      assert.strictEqual(reopened.status, 0, reopened.stderr);
      assert.strictEqual(JSON.parse(reopened.stdout)[0].id, 'old');
      assert.ok(!fs.existsSync(marker));
    } finally {
      if (child.exitCode === null) { child.kill('SIGKILL'); await exited; }
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }).timeout(25000);
  for (const checkpoint of ['collections.json', 'environments.json', 'default-headers.json', 'variables.json', 'active-environment.json']) {
    for (const populated of [false, true]) {
      it(`recovers ${populated ? 'existing' : 'absent'} files after termination at ${checkpoint}`, () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-import-crash-'));
        const modulePath = require.resolve('../../services/StorageService');
        const program = `
          const fs = require('fs'), Module = require('module');
          require.extensions['.ts'] = (m, p) => m._compile(require('typescript').transpile(fs.readFileSync(p, 'utf8'), { module: 1, target: 7, esModuleInterop: true }), p);
          const load = Module._load;
          Module._load = function(name, ...args) { return name === 'vscode' ? { workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) }, window: { showWarningMessage() {} } } : load.call(this, name, ...args); };
          const Storage = require(process.argv[2]).StorageService;
          const storage = new Storage({ globalStorageUri: { fsPath: process.argv[1] } });
          const names = ['collections.json', 'environments.json', 'default-headers.json', 'variables.json', 'active-environment.json'];
          if (process.argv[3] === 'crash') {
            if (process.argv[5] === 'true') {
              storage.saveCollections([{ id: 'old', name: 'Original', items: [] }]);
              storage.saveEnvironments([{ id: 'old-env', name: 'Original', variables: [] }]);
              storage.saveActiveEnvironmentId('old-env');
              storage.saveDefaultHeaders([]);
              storage.saveVariables([]);
            }
            fs.writeFileSync(require('path').join(process.argv[1], 'expected.json'), JSON.stringify(names.map(name => {
              const file = require('path').join(process.argv[1], name);
              return fs.existsSync(file) ? fs.readFileSync(file, 'base64') : null;
            })));
            const incoming = storage.exportWorkspaceBackup();
            incoming.data.collections = [{ id: 'new', name: 'Imported', items: [] }];
            incoming.data.environments = [{ id: 'new-env', name: 'Imported', variables: [] }];
            const rename = fs.renameSync;
            fs.renameSync = function(from, to) {
              rename(from, to);
              if (require('path').basename(to) === process.argv[4]) {
                fs.writeFileSync(require('path').join(process.argv[1], 'terminated-at.json'), JSON.stringify(process.argv[4]));
                process.kill(process.pid, 'SIGKILL');
              }
            };
            storage.importWorkspaceBackup(incoming);
            throw Error('Expected termination');
          }
          storage.getCollections();
          console.log(JSON.stringify(names.map(name => {
            const file = require('path').join(process.argv[1], name);
            return fs.existsSync(file) ? fs.readFileSync(file, 'base64') : null;
          })));
        `;
        try {
          const run = (mode: string) => spawnSync(process.execPath, ['--max-old-space-size=128', '-e', program, directory, modulePath, mode, checkpoint, String(populated)], { cwd: process.cwd(), encoding: 'utf8', timeout: 10000, windowsHide: true });
          const crashed = run('crash');
          assert.notStrictEqual(crashed.status, 0, crashed.stderr);
          assert.strictEqual(JSON.parse(fs.readFileSync(path.join(directory, 'terminated-at.json'), 'utf8')), checkpoint, crashed.stderr);
          assert.ok(fs.existsSync(path.join(directory, 'backups')), 'pre-import backup must exist before replacement');
          const restarted = run('read');
          assert.strictEqual(restarted.status, 0, restarted.stderr);
          assert.deepStrictEqual(JSON.parse(restarted.stdout.trim()), JSON.parse(fs.readFileSync(path.join(directory, 'expected.json'), 'utf8')));
        } finally {
          fs.rmSync(directory, { recursive: true, force: true });
        }
      }).timeout(25000);
    }
  }
});
