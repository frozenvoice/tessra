import * as assert from 'assert';
import { ChildProcess, spawn } from 'child_process';
import { once } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Module = require('module');
import type { HistoryEntry } from '../../models/types';
import type { StorageService } from '../../services/StorageService';
import { classifyFileLockError, STALE_LOCK_MS, tryFileLock } from '../../services/fileLock';

const servicePath = require.resolve('../../services/StorageService');
const lockModulePath = require.resolve('../../services/fileLock');
// 자식 프로세스도 실제 저장 코드를 쓴다. vscode 모듈만 대신한다.
const CHILD_PRELUDE = `
  const Module = require('module'); const load = Module._load;
  Module._load = function(name, ...args) {
    if (name === 'vscode') return { workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) }, window: { showWarningMessage() {} } };
    return load.call(this, name, ...args);
  };
  const { StorageService } = require(process.argv[1]); const directory = process.argv[2];
  const storage = new StorageService({ globalStorageUri: { fsPath: directory } });
  const entry = id => ({ id, timestamp: 1, response: null, request: { id, name: id, method: 'GET', url: 'http://fixture.invalid/',
    headers: [], params: [], body: '', bodyType: 'none', auth: { type: 'none' } } });
`;

function entry(id: string): HistoryEntry {
  return { id, timestamp: 1, response: null, request: { id, name: id, method: 'GET', url: 'http://fixture.invalid/',
    headers: [], params: [], body: '', bodyType: 'none', auth: { type: 'none' } } };
}

const isHeld = (error: unknown) => classifyFileLockError(error) === 'held';

describe('여러 창의 히스토리 잠금', () => {
  let directory: string;
  let lockPath: string;
  let storage: StorageService;
  let children: ChildProcess[];

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-history-lock-'));
    lockPath = path.join(directory, '.history.json.lock');
    children = [];
    const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
    const originalLoad = loader._load;
    loader._load = function(name: unknown, ...args: unknown[]) {
      if (name === 'vscode') {
        return { workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) },
          window: { showWarningMessage: () => undefined } };
      }
      return originalLoad.apply(this, [name, ...args]);
    };
    delete require.cache[servicePath];
    try {
      const { StorageService: Storage } = require(servicePath) as { StorageService: typeof StorageService };
      storage = new Storage({ globalStorageUri: { fsPath: directory } } as never);
    } finally { loader._load = originalLoad; }
  });

  afterEach(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  function run(script: string, ...args: string[]): ChildProcess {
    const child = spawn(process.execPath, ['-e', script, ...args], { stdio: ['pipe', 'pipe', 'inherit'] });
    children.push(child);
    return child;
  }

  it('동시에 저장하는 프로세스들이 저장에 성공한 항목을 하나도 잃지 않는다', async function() {
    this.timeout(60_000);
    const names = ['a', 'b', 'c'];
    const results = path.join(directory, 'results');
    fs.mkdirSync(results);
    const writers = names.map((name) => run(`${CHILD_PRELUDE}
      process.stdout.write('ready');
      process.stdin.once('data', () => {
        const saved = [];
        for (let index = 0; index < 40; index++) {
          // 느린 컴퓨터에서 대기 한도를 넘긴 저장은 실패로 알려지므로 유실이 아니다.
          try { storage.addHistoryEntry(entry('${name}' + index)); saved.push('${name}' + index); } catch {}
        }
        require('fs').writeFileSync(process.argv[3], JSON.stringify(saved));
        process.exit(0);
      });`, servicePath, directory, path.join(results, name)));
    await Promise.all(writers.map((writer) => once(writer.stdout!, 'data')));
    const exits = writers.map((writer) => once(writer, 'exit'));
    for (const writer of writers) { writer.stdin!.write('go'); }
    assert.deepStrictEqual((await Promise.all(exits)).map(([code]) => code), [0, 0, 0]);
    const saved = names.map((name) => JSON.parse(fs.readFileSync(path.join(results, name), 'utf8')) as string[]);
    for (const ids of saved) { assert.ok(ids.length > 0); }
    assert.deepStrictEqual(storage.getHistory().map((item) => item.id).sort(), saved.flat().sort());
    assert.deepStrictEqual(fs.readdirSync(directory).sort(), ['history.json', 'results']);
  });

  it('다른 창이 잠금을 쥔 동안 기다렸다가 저장한다', async function() {
    this.timeout(20_000);
    storage.saveHistory([entry('original')]);
    const holder = run(`const release = require(process.argv[1]).tryFileLock(process.argv[2]);
      process.stdout.write('held'); setTimeout(release, 300);`, lockModulePath, lockPath);
    await once(holder.stdout!, 'data');
    storage.addHistoryEntry(entry('waited'));
    assert.deepStrictEqual(storage.getHistory().map((item) => item.id), ['waited', 'original']);
  });

  it('잠금이 풀리지 않으면 덮어쓰지 않고 실패하며, 다음 저장은 오래 기다리지 않는다', () => {
    storage.saveHistory([entry('original')]);
    const release = tryFileLock(lockPath);
    try {
      assert.throws(() => storage.addHistoryEntry(entry('blocked')), isHeld);
      const startedAt = Date.now();
      assert.throws(() => storage.addHistoryEntry(entry('blocked')), isHeld);
      assert.ok(Date.now() - startedAt < 1_500);
    } finally { release(); }
    storage.addHistoryEntry(entry('released'));
    assert.deepStrictEqual(storage.getHistory().map((item) => item.id), ['released', 'original']);
  });

  it('변경이 실패하거나 저장할 내용이 없어도 잠금을 푼다', () => {
    assert.throws(() => storage.updateHistory(() => { throw new Error('Synthetic change failure'); }), /Synthetic/);
    storage.updateHistory(() => null);
    storage.addHistoryEntry(entry('saved'));
    assert.deepStrictEqual(fs.readdirSync(directory), ['history.json']);
  });

  it('Windows에서는 저장 중 강제 종료된 창의 잠금이 바로 풀린다', async function() {
    if (process.platform !== 'win32') { this.skip(); }
    this.timeout(20_000);
    const holder = run(`require(process.argv[1]).tryFileLock(process.argv[2]);
      process.stdout.write('held'); setInterval(() => undefined, 1000);`, lockModulePath, lockPath);
    await once(holder.stdout!, 'data');
    assert.throws(() => tryFileLock(lockPath), isHeld);
    holder.kill('SIGKILL'); await once(holder, 'exit');
    storage.addHistoryEntry(entry('after-crash'));
    assert.deepStrictEqual(fs.readdirSync(directory), ['history.json']);
  });

  it('잠금 파일 방식은 살아 있는 잠금을 지키고, 종료된 창이 남긴 오래된 잠금만 정리한다', () => {
    const expired = new Date(Date.now() - STALE_LOCK_MS - 1_000);
    const release = tryFileLock(lockPath, false);
    assert.throws(() => tryFileLock(lockPath, false), { code: 'EEXIST' });
    assert.ok(fs.existsSync(lockPath));
    release();
    assert.deepStrictEqual(fs.readdirSync(directory), []);

    const leave = (file: string, time: Date) => { fs.writeFileSync(file, ''); fs.utimesSync(file, time, time); };
    // 시계가 뒤로 조정되면 남은 잠금의 시각이 미래가 된다.
    for (const time of [expired, new Date(Date.now() + 3_600_000)]) {
      leave(lockPath, time);
      tryFileLock(lockPath, false)();
      assert.deepStrictEqual(fs.readdirSync(directory), []);
    }
    // 정리하던 창까지 종료된 경우는 다음 시도에서 풀린다.
    leave(lockPath, expired); leave(`${lockPath}.takeover`, expired);
    assert.throws(() => tryFileLock(lockPath, false), { code: 'EEXIST' });
    tryFileLock(lockPath, false)();
    assert.deepStrictEqual(fs.readdirSync(directory), []);
  });

  it('파일 서버와 시계가 달라도 살아 있는 잠금을 오래된 것으로 보지 않는다', () => {
    const release = tryFileLock(lockPath, false);
    const realNow = Date.now;
    Date.now = () => realNow() + STALE_LOCK_MS * 2;
    try { assert.throws(() => tryFileLock(lockPath, false), { code: 'EEXIST' }); }
    finally { Date.now = realNow; }
    release();
    assert.deepStrictEqual(fs.readdirSync(directory), []);
  });

  it('잠금을 쥔 사이 시계가 뒤로 조정되면 다른 창이 새로 만든 잠금을 지우지 않는다', () => {
    const realNow = Date.now;
    const ahead = () => realNow() + 3_600_000;
    Date.now = ahead;
    let releaseFirst: () => void;
    try { releaseFirst = tryFileLock(lockPath, false); }
    finally { Date.now = realNow; }
    fs.utimesSync(lockPath, new Date(ahead()), new Date(ahead()));
    const releaseSecond = tryFileLock(lockPath, false);
    releaseFirst();
    assert.throws(() => tryFileLock(lockPath, false), { code: 'EEXIST' });
    releaseSecond();
    assert.deepStrictEqual(fs.readdirSync(directory), []);
  });

  it('권한 오류는 다른 창의 잠금과 구분한다', () => {
    assert.strictEqual(classifyFileLockError({ code: 'EACCES' }, false), 'failed');
    assert.strictEqual(classifyFileLockError({ code: 'EPERM' }, true), 'denied');
    assert.strictEqual(classifyFileLockError({ code: 'ENOSPC' }, true), 'failed');
  });

  it('이름을 바꾸는 프로필에 남은 잠금 파일은 새 이름으로 따라가지 않는다', () => {
    storage.getWorkspaceProfileName = () => 'before';
    storage.saveHistory([entry('original')]);
    fs.writeFileSync(path.join(path.dirname(storage.getHistorySnapshot().filePath), '.history.json.lock'), '');
    const renamed = storage.renameWorkspaceProfile('before', 'after');
    assert.ok(!fs.existsSync(path.join(renamed.newPath, '.history.json.lock')));
  });
});
