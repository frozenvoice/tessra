import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, spawnSync } from 'child_process';

const recoveryWorker = String.raw`
const fs = require('fs'), path = require('path'), Module = require('module');
require.extensions['.ts'] = (m, p) => m._compile(require('typescript').transpileModule(fs.readFileSync(p, 'utf8'), {
  compilerOptions: { module: 1, target: 7, esModuleInterop: true }
}).outputText, p);
const load = Module._load;
Module._load = function(name, ...args) {
  return name === 'vscode'
    ? { workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) }, window: { showWarningMessage() {} } }
    : load.call(this, name, ...args);
};
const directory = process.argv[1], mode = process.argv[3], checkpoint = process.argv[4];
const names = ['collections.json', 'environments.json', 'default-headers.json', 'variables.json', 'active-environment.json'];
const storage = new (require(process.argv[2]).StorageService)({ globalStorageUri: { fsPath: directory } });
const marker = path.join(directory, '.workspace-import-recovery.json');
const crash = () => {
  fs.writeFileSync(path.join(directory, 'checkpoint.json'), JSON.stringify({ mode, checkpoint }));
  process.kill(process.pid, 'SIGKILL');
};
if (mode === 'seed') {
  if (process.argv[5] === 'true') {
    storage.saveCollections([{ id: 'old', name: 'Original', items: [] }]);
    storage.saveEnvironments([{ id: 'old-env', name: 'Original', variables: [] }]);
    storage.saveDefaultHeaders([{ key: 'Original', value: 'kept', enabled: true }]);
    storage.saveVariables([{ key: 'original', value: '한글', enabled: true }]);
    storage.saveActiveEnvironmentId('old-env');
  }
  fs.writeFileSync(path.join(directory, 'expected.json'), JSON.stringify(names.map(name => {
    const file = path.join(directory, name);
    return fs.existsSync(file) ? fs.readFileSync(file, 'base64') : null;
  })));
  const incoming = storage.exportWorkspaceBackup();
  incoming.data.collections = [{ id: 'new', name: 'Imported', items: [] }];
  incoming.data.environments = [{ id: 'new-env', name: 'Imported', variables: [] }];
  incoming.data.activeEnvironmentId = 'new-env';
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    rename(from, to);
    if (path.basename(to) === 'active-environment.json') crash();
  };
  storage.importWorkspaceBackup(incoming);
} else if (mode === 'recover-crash') {
  const rename = fs.renameSync, unlink = fs.unlinkSync;
  fs.renameSync = (from, to) => {
    rename(from, to);
    if (path.basename(to) === checkpoint) crash();
  };
  fs.unlinkSync = file => {
    if (file === marker && checkpoint === 'before-marker-removal') crash();
    unlink(file);
    if (file === marker && checkpoint === 'after-marker-removal') crash();
    if (path.basename(file) === checkpoint) crash();
  };
  storage.getCollections();
} else if (mode === 'compete') {
  const link = fs.linkSync;
  const wait = file => {
    const deadline = Date.now() + 10000, cell = new Int32Array(new SharedArrayBuffer(4));
    while (!fs.existsSync(path.join(directory, file))) {
      if (Date.now() > deadline) throw Error('Timed out waiting for ' + file);
      Atomics.wait(cell, 0, 0, 10);
    }
  };
  fs.linkSync = (from, to) => {
    if (path.dirname(path.dirname(to)) === marker + '.lock') {
      fs.writeFileSync(path.join(directory, process.pid + '.ready'), '');
      wait('start-claims');
      link(from, to);
      fs.writeFileSync(path.join(directory, 'winner'), String(process.pid));
      wait('finish-recovery');
    } else link(from, to);
  };
  storage.getCollections();
} else {
  storage.getCollections();
}
`;

describe('Repeated workspace backup recovery interruption', () => {
  const names = ['collections.json', 'environments.json', 'default-headers.json', 'variables.json', 'active-environment.json'];

  it('preserves restored files and requests backup verification if termination occurs after marker removal', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-recovery-cleanup-'));
    const marker = path.join(directory, '.workspace-import-recovery.json');
    const run = (mode: string, checkpoint = '') => spawnSync(process.execPath, [
      '--max-old-space-size=128', '-e', recoveryWorker, directory,
      require.resolve('../../services/StorageService'), mode, checkpoint, 'true',
    ], { cwd: process.cwd(), encoding: 'utf8', timeout: 10000, windowsHide: true });
    try {
      assert.notStrictEqual(run('seed').status, 0);
      const interrupted = run('recover-crash', 'after-marker-removal');
      assert.notStrictEqual(interrupted.status, 0);
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(directory, 'checkpoint.json'), 'utf8')),
        { mode: 'recover-crash', checkpoint: 'after-marker-removal' });
      const expected = JSON.parse(fs.readFileSync(path.join(directory, 'expected.json'), 'utf8'));
      assert.deepStrictEqual(names.map(name => fs.readFileSync(path.join(directory, name), 'base64')), expected);
      assert.ok(!fs.existsSync(marker));
      assert.ok(fs.existsSync(marker + '.lock'));
      const reopened = run('read');
      assert.notStrictEqual(reopened.status, 0);
      assert.match(reopened.stderr, /marker is missing or unreadable/);
      assert.doesNotMatch(reopened.stderr, /remove.*lock directory/);
      assert.deepStrictEqual(names.map(name => fs.readFileSync(path.join(directory, name), 'base64')), expected);
      assert.ok(fs.existsSync(marker + '.lock'));
      assert.ok(fs.readdirSync(path.join(directory, 'backups')).length > 0);
    } finally {
      assert.strictEqual(path.dirname(directory), os.tmpdir());
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }).timeout(15000);

  it('lets only one of two restarted hosts claim the same dead recovery owner', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-recovery-claims-'));
    const modulePath = require.resolve('../../services/StorageService');
    const marker = path.join(directory, '.workspace-import-recovery.json');
    const args = (mode: string, checkpoint = '') => ['--max-old-space-size=128', '-e', recoveryWorker,
      directory, modulePath, mode, checkpoint, 'true'];
    const run = (mode: string, checkpoint = '') => spawnSync(process.execPath, args(mode, checkpoint), {
      cwd: process.cwd(), encoding: 'utf8', timeout: 10000, windowsHide: true,
    });
    const contenders: Array<{ child: ReturnType<typeof spawn>; exited: Promise<{ code: number | null; stderr: string }> }> = [];
    try {
      assert.notStrictEqual(run('seed').status, 0);
      assert.notStrictEqual(run('recover-crash', 'collections.json').status, 0);
      const source = fs.readFileSync(marker, 'utf8');
      for (let index = 0; index < 2; index++) {
        const child = spawn(process.execPath, args('compete'), { cwd: process.cwd(), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
        const exited = new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
          let stderr = '';
          child.stderr!.on('data', data => { stderr = (stderr + data).slice(-4096); });
          child.once('error', reject);
          child.once('exit', code => resolve({ code, stderr }));
        });
        contenders.push({ child, exited });
      }
      const waitFor = async (condition: () => boolean) => {
        const deadline = Date.now() + 10000;
        while (!condition()) {
          assert.ok(Date.now() < deadline, 'both contenders must reach the exclusive claim');
          await new Promise(resolve => setTimeout(resolve, 10));
        }
      };
      await waitFor(() => fs.readdirSync(directory).filter(name => name.endsWith('.ready')).length === 2);
      fs.writeFileSync(path.join(directory, 'start-claims'), '');
      await waitFor(() => fs.existsSync(path.join(directory, 'winner')));
      assert.strictEqual(fs.readFileSync(marker, 'utf8'), source);
      fs.writeFileSync(path.join(directory, 'finish-recovery'), '');
      const completed = await Promise.all(contenders.map(contender => contender.exited));
      assert.strictEqual(completed.filter(result => result.code === 0).length, 1, JSON.stringify(completed));
      assert.match(completed.find(result => result.code !== 0)!.stderr, /recovery is locked/);
      const expected = JSON.parse(fs.readFileSync(path.join(directory, 'expected.json'), 'utf8'));
      assert.deepStrictEqual(names.map(name => fs.readFileSync(path.join(directory, name), 'base64')), expected);
      assert.ok(!fs.existsSync(marker));
      assert.ok(!fs.existsSync(marker + '.lock'));
    } finally {
      for (const contender of contenders) {
        if (contender.child.exitCode === null) { contender.child.kill('SIGKILL'); }
      }
      await Promise.all(contenders.map(contender => contender.exited));
      assert.strictEqual(path.dirname(directory), os.tmpdir());
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }).timeout(30000);

  for (const populated of [true, false]) {
    for (const legacyLock of [false, true]) {
      it(`preserves the recovery source across every resumed ${populated ? 'replacement' : 'removal'} and completes with ${legacyLock ? 'legacy manual unlocking' : 'automatic dead-owner takeover'}`, () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-repeated-recovery-'));
        const modulePath = require.resolve('../../services/StorageService');
        const marker = path.join(directory, '.workspace-import-recovery.json');
        const snapshot = () => names.map(name => {
          const file = path.join(directory, name);
          return fs.existsSync(file) ? fs.readFileSync(file, 'base64') : null;
        });
        const run = (mode: string, checkpoint = '') => spawnSync(process.execPath, [
          '--max-old-space-size=128', '-e', recoveryWorker, directory, modulePath, mode, checkpoint, String(populated),
        ], { cwd: process.cwd(), encoding: 'utf8', timeout: 10000, windowsHide: true });
        try {
          assert.notStrictEqual(run('seed').status, 0);
          const source = fs.readFileSync(marker, 'utf8');
          const backupDir = path.join(directory, 'backups');
          const backups = fs.readdirSync(backupDir).map(name => ({ name, data: fs.readFileSync(path.join(backupDir, name), 'base64') }));
          for (const checkpoint of [...names, 'before-marker-removal']) {
            const crashed = run('recover-crash', checkpoint);
            assert.notStrictEqual(crashed.status, 0, crashed.stderr);
            assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(directory, 'checkpoint.json'), 'utf8')), { mode: 'recover-crash', checkpoint });
            const partial = snapshot();
            assert.strictEqual(fs.readFileSync(marker, 'utf8'), source);
            if (legacyLock) {
              // 구버전의 빈 lock을 재현한다. 알려진 자식이 종료한 뒤 토큰만 제거한다.
              assert.strictEqual(path.dirname(marker + '.lock'), directory);
              fs.rmSync(marker + '.lock', { recursive: true, force: true });
              fs.mkdirSync(marker + '.lock');
              const blocked = run('read');
              assert.notStrictEqual(blocked.status, 0);
              assert.match(blocked.stderr, /recovery is locked/);
              assert.deepStrictEqual(snapshot(), partial);
              assert.strictEqual(fs.readFileSync(marker, 'utf8'), source);
              fs.rmdirSync(marker + '.lock');
            }
          }
          const completed = run('read');
          assert.strictEqual(completed.status, 0, completed.stderr);
          assert.deepStrictEqual(snapshot(), JSON.parse(fs.readFileSync(path.join(directory, 'expected.json'), 'utf8')));
          assert.ok(!fs.existsSync(marker));
          assert.ok(!fs.existsSync(marker + '.lock'));
          assert.deepStrictEqual(fs.readdirSync(backupDir).map(name => ({ name, data: fs.readFileSync(path.join(backupDir, name), 'base64') })), backups);
        } finally {
          assert.strictEqual(path.dirname(directory), os.tmpdir());
          fs.rmSync(directory, { recursive: true, force: true });
        }
      }).timeout(30000);
    }
  }
});
