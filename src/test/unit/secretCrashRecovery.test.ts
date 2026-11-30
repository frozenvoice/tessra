import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';

// 별도 프로세스가 실제 JSON과 synthetic 키체인 파일을 갱신한다.
// 부모가 IPC 경계에서 kill하므로 서비스의 catch/finally는 실행되지 않는다.
const worker = String.raw`
const fs = require('fs'), path = require('path'), Module = require('module');
const ts = require('typescript');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpile(fs.readFileSync(file, 'utf8'), {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true
}), file);
const nativeLoad = Module._load;
Module._load = function(name, ...args) {
  if (name === 'vscode') return { workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
    window: { showWarningMessage() {} } };
  return nativeLoad.call(this, name, ...args);
};
const { SecretVariableService } = require(process.argv[4]);
const { StorageService } = require(process.argv[5]);
const directory = process.argv[1], operation = process.argv[2], boundary = process.argv[3];
const scope = JSON.parse(fs.readFileSync(path.join(directory, 'scope.json'), 'utf8'));
const storage = new StorageService({ globalStorageUri: { fsPath: directory } });
const keyFile = path.join(directory, 'synthetic-keychain.json');
const keys = () => JSON.parse(fs.readFileSync(keyFile, 'utf8'));
const writeKeys = value => { fs.writeFileSync(keyFile + '.tmp', JSON.stringify(value)); fs.renameSync(keyFile + '.tmp', keyFile); };
const pause = name => {
  if (name !== boundary) return Promise.resolve();
  process.on('message', () => {});
  process.send({ checkpoint: name });
  return new Promise(() => {});
};
const service = new SecretVariableService({
  async get(key) { return keys()[key]; },
  async store(key, value) { const all = keys(); all[key] = value; writeKeys(all); await pause('keychain'); },
  async delete(key) {
    await pause('before-delete');
    const all = keys(); delete all[key]; writeKeys(all);
    await pause('keychain');
  },
}, {
  getVariables: storage.getScopedVariables.bind(storage),
  compareAndSave: storage.compareAndSaveScopedVariables.bind(storage),
});
const variable = storage.getScopedVariables(scope)[0];
(async () => {
  if (operation === 'inspect') {
    const rows = storage.getScopedVariables(scope);
    let value, error;
    if (rows[0]?.secretRef) {
      try { value = await service.reveal(scope, rows[0].id); } catch (e) { error = e.code; }
    }
    process.send({ rows, value, error, keyCount: Object.keys(keys()).length });
    process.disconnect();
    return;
  }
  if (operation === 'replace') await service.replace(scope, variable.id, 'synthetic-replacement');
  else if (operation === 'remove') await service.remove(scope, variable.id);
  else if (operation === 'cancel') await service.cancelConversion(scope, variable.id);
  else await service.convert(scope, variable.id);
  process.send({ completed: true }); process.disconnect();
})().catch(error => { process.send({ failure: error.message }); process.disconnect(); process.exitCode = 1; });
`;

describe('SecretStorage process termination consistency', () => {
  let directory: string;

  beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-secret-crash-')); });
  afterEach(() => {
    assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(directory, { recursive: true, force: true });
  });

  function seed(kind: 'plain' | 'secret' | 'pending', value = 'synthetic-original'): void {
    const profileId = randomUUID(), id = randomUUID(), referenceId = randomUUID();
    fs.writeFileSync(path.join(directory, 'profile.json'), JSON.stringify({ name: 'default', id: profileId }));
    fs.writeFileSync(path.join(directory, 'scope.json'), JSON.stringify({ profileName: 'default', profileId, environmentId: null }));
    const reference = kind === 'secret' ? { secretRef: { id: referenceId } }
      : kind === 'pending' ? { secretPendingRef: { id: referenceId } } : {};
    fs.writeFileSync(path.join(directory, 'variables.json'), JSON.stringify([
      { id, key: 'token', value: kind === 'secret' ? '' : value, enabled: true, ...reference },
    ]));
    const key = `tessra.secret.v1/${profileId}/workspace/${id}/${referenceId}`;
    fs.writeFileSync(path.join(directory, 'synthetic-keychain.json'), JSON.stringify(kind === 'plain' ? {} : { [key]: value }));
  }

  async function run(operation: string, boundary: 'none' | 'keychain' | 'before-delete' = 'none'): Promise<Record<string, any>> {
    const kill = boundary !== 'none';
    const child = spawn(process.execPath, ['--max-old-space-size=96', '-e', worker, directory, operation, boundary,
      require.resolve('../../services/SecretVariableService'), require.resolve('../../services/StorageService')], {
      cwd: process.cwd(), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    let stderr = '';
    child.stderr!.on('data', chunk => { stderr = (stderr + chunk).slice(-2048); });
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { child.kill(); reject(new Error('Synthetic secret worker timed out')); }, 8000);
      let message: Record<string, any> | undefined;
      child.on('message', value => {
        message = value as Record<string, any>;
        if (kill && message.checkpoint === boundary) { child.kill('SIGKILL'); }
      });
      child.on('error', reject);
      child.on('exit', (code, signal) => {
        clearTimeout(timeout);
        if (message?.failure || !message || (kill ? message.checkpoint !== boundary || !signal : code !== 0)) {
          reject(new Error(message?.failure || stderr || `Worker exited ${code} / ${signal}`));
        } else { resolve(message); }
      });
    });
  }

  it('keeps every active secret reference readable after termination during explicit deletion', async () => {
    seed('secret');
    await run('remove', 'keychain');
    const restarted = await run('inspect');
    assert.ok(restarted.rows.length === 0 || restarted.value === 'synthetic-original',
      'restart must not leave an active reference whose sole keychain value was deleted');
  });

  it('leaves only an unreferenced key when deletion stops before the keychain changes', async () => {
    seed('secret');
    await run('remove', 'before-delete');
    const restarted = await run('inspect');
    assert.deepStrictEqual(restarted.rows, []);
    assert.strictEqual(restarted.keyCount, 1);
  });

  for (const value of ['synthetic-original', '']) {
    it(`retains the original ${value ? 'nonempty' : 'empty'} value after termination during replacement`, async () => {
      seed('secret', value);
      await run('replace', 'keychain');
      const restarted = await run('inspect');
      assert.strictEqual(restarted.value, value);
      assert.strictEqual(restarted.keyCount, 2, 'an interrupted replacement can retain its unreferenced new key');
    });
  }

  for (const operation of ['convert', 'cancel']) {
    it(`retains the durable pending original after termination during ${operation}`, async () => {
      seed(operation === 'convert' ? 'plain' : 'pending');
      await run(operation, 'keychain');
      const restarted = await run('inspect');
      assert.strictEqual(restarted.rows[0].value, 'synthetic-original');
      assert.ok(restarted.rows[0].secretPendingRef);
      assert.strictEqual(restarted.error, undefined);
    });
  }
});
