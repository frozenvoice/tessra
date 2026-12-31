import * as assert from 'assert';
import { spawn } from 'child_process';
import { once } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Module = require('module');
import type { HistoryEntry } from '../../models/types';
import type { StorageService } from '../../services/StorageService';

const nativeFs = require('fs') as {
  readFileSync: typeof fs.readFileSync;
  statSync: typeof fs.statSync;
  renameSync: typeof fs.renameSync;
  writeFileSync: typeof fs.writeFileSync;
};
const settings = { profile: 'default', maxItems: 500 };
const warnings: string[] = [];
let Storage: typeof StorageService;

function entry(id: string, pinned = false): HistoryEntry {
  return {
    id, timestamp: 1700000000000, pinned,
    request: {
      id: `request-${id}`, name: id, method: 'GET', url: `http://fixture.invalid/${id}`,
      headers: [{ key: 'X-Fixture', value: 'original', enabled: true }], params: [],
      body: '', bodyType: 'none', auth: { type: 'bearer', bearer: { token: 'synthetic' } },
    },
    response: { status: 200, statusText: 'OK', time: 1 },
  };
}

describe('History storage snapshots', () => {
  let directory: string;
  let historyPath: string;
  let storage: StorageService;
  let originalLoad: (...args: unknown[]) => unknown;

  before(() => {
    const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
    originalLoad = loader._load;
    loader._load = function(name: unknown, ...args: unknown[]) {
      if (name === 'vscode') {
        return {
          workspace: { getConfiguration: () => ({ get: (key: string, fallback: unknown) =>
            key === 'workspaceProfile' ? settings.profile : key === 'historyMaxItems' ? settings.maxItems : fallback }) },
          window: { showWarningMessage: (message: string) => warnings.push(message) },
        };
      }
      return originalLoad.apply(this, [name, ...args]);
    };
    delete require.cache[require.resolve('../../services/StorageService')];
    Storage = require('../../services/StorageService').StorageService;
  });

  after(() => { (Module as unknown as { _load: (...args: unknown[]) => unknown })._load = originalLoad; });

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-history-snapshots-'));
    historyPath = path.join(directory, 'history.json');
    settings.profile = 'default'; settings.maxItems = 500; warnings.length = 0;
    storage = new Storage({ globalStorageUri: { fsPath: directory } } as never);
  });

  afterEach(() => { fs.rmSync(directory, { recursive: true, force: true }); });

  function write(entries: HistoryEntry[]): void { fs.writeFileSync(historyPath, JSON.stringify(entries), 'utf8'); }

  function saveAndReplace(entries: HistoryEntry[], externalRaw: string, timing: 'before-return' | 'after-return'): void {
    const replacement = path.join(directory, 'external-history.json');
    fs.writeFileSync(replacement, externalRaw, 'utf8');
    const realRename = nativeFs.renameSync;
    let replaced = false;
    nativeFs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
      realRename(from, to);
      if (timing === 'before-return' && to === historyPath && !replaced) {
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(historyPath, 'utf8')), entries);
        // 실제 로컬 rename 완료와 저장 후 metadata 조회 사이에 외부 writer를 실행한다.
        realRename(replacement, historyPath);
        replaced = true;
      }
    }) as typeof fs.renameSync;
    try {
      storage.saveHistory(entries);
    } finally { nativeFs.renameSync = realRename; }
    if (timing === 'after-return') {
      realRename(replacement, historyPath);
      replaced = true;
    }
    assert.ok(replaced, 'external replacement must actually reach the filesystem');
    assert.strictEqual(fs.readFileSync(historyPath, 'utf8'), externalRaw);
  }

  for (const timing of ['before-return', 'after-return'] as const) {
    it(`reads an external replacement ${timing} and preserves its unique entry on the next completion`, () => {
      storage.saveHistory([entry('history-a')]);
      const initial = storage.getHistorySnapshot();
      const local = [entry('history-b')];
      const external = [entry('external-c'), ...local];
      saveAndReplace(local, JSON.stringify(external), timing);

      const replaced = storage.getHistorySnapshot();
      assert.notStrictEqual(replaced, initial);
      const mutable = storage.getHistory();
      storage.addHistoryEntry(entry('local-d'));
      const persisted = JSON.parse(fs.readFileSync(historyPath, 'utf8')) as HistoryEntry[];
      assert.deepStrictEqual(persisted.map((item) => item.id), ['local-d', 'external-c', 'history-b']);
      assert.deepStrictEqual(replaced.entries.map((item) => item.id), ['external-c', 'history-b'],
        'the snapshot must contain C, not stale B');
      assert.strictEqual(replaced.entries[0].request.url, external[0].request.url);
      assert.deepStrictEqual(mutable, replaced.entries);
    });

    for (const [kind, broken] of [['invalid JSON', '{invalid'], ['invalid structure', '[{"id":"broken"}]']]) {
      it(`detects ${kind} replaced ${timing}, preserves it and blocks writes until recovery`, () => {
        storage.saveHistory([entry('healthy')]);
        const healthy = storage.getHistorySnapshot();
        saveAndReplace([entry('local-b')], broken, timing);

        const corrupted = storage.getHistorySnapshot();
        assert.notStrictEqual(corrupted, healthy);
        assert.deepStrictEqual(corrupted.entries, [], 'stale healthy history must not hide corruption');
        assert.strictEqual(warnings.length, 1);
        assert.match(warnings[0], /history\.json/);
        const backups = fs.readdirSync(directory).filter((name) => name.startsWith('history.json.corrupt-'));
        assert.strictEqual(backups.length, 1);
        assert.strictEqual(fs.readFileSync(path.join(directory, backups[0]), 'utf8'), broken);
        assert.strictEqual(storage.getHistorySnapshot(), corrupted);
        assert.throws(() => storage.saveHistory([]), /history\.json/);
        assert.strictEqual(storage.addHistoryEntry(entry('blocked')), 0);
        assert.strictEqual(fs.readFileSync(historyPath, 'utf8'), broken);
        assert.strictEqual(warnings.length, 1, 'cached corrupt reads must not duplicate warnings');

        write([entry('recovered')]);
        assert.strictEqual(storage.getHistory()[0].id, 'recovered');
        storage.addHistoryEntry(entry('after-recovery'));
        assert.deepStrictEqual((JSON.parse(fs.readFileSync(historyPath, 'utf8')) as HistoryEntry[])
          .map((item) => item.id), ['after-recovery', 'recovered']);
        assert.strictEqual(fs.readFileSync(path.join(directory, backups[0]), 'utf8'), broken);
      });
    }
  }

  it('reuses the identical snapshot without reads or parses while the file stays unchanged', () => {
    write([entry('unchanged')]);
    const snapshot = storage.getHistorySnapshot();
    const realRead = nativeFs.readFileSync;
    const realParse = JSON.parse;
    let reads = 0;
    let parses = 0;
    nativeFs.readFileSync = ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (file === historyPath) reads++;
      return (realRead as (...args: unknown[]) => unknown)(file, ...args);
    }) as typeof fs.readFileSync;
    JSON.parse = ((...args: Parameters<typeof JSON.parse>) => { parses++; return realParse(...args); }) as typeof JSON.parse;
    try {
      for (let index = 0; index < 10; index++) assert.strictEqual(storage.getHistorySnapshot(), snapshot);
      assert.strictEqual(reads, 0);
      assert.strictEqual(parses, 0);
    } finally { nativeFs.readFileSync = realRead; JSON.parse = realParse; }
  });

  it('reads/parses a cold file and each completed save once, reusing all intervening reads', () => {
    write([entry('initial')]);
    const realRead = nativeFs.readFileSync;
    const realParse = JSON.parse;
    let reads = 0;
    let parses = 0;
    nativeFs.readFileSync = ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (file === historyPath) reads++;
      return (realRead as (...args: unknown[]) => unknown)(file, ...args);
    }) as typeof fs.readFileSync;
    JSON.parse = ((...args: Parameters<typeof JSON.parse>) => { parses++; return realParse(...args); }) as typeof JSON.parse;
    try {
      assert.strictEqual(storage.getHistorySnapshot().count, 1);
      assert.strictEqual(reads, 1);
      assert.strictEqual(parses, 1);
      for (let index = 0; index < 5; index++) {
        storage.addHistoryEntry(entry(`completed-${index}`));
        assert.strictEqual(reads, index + 1, 'saving reuses the current validated snapshot');
        assert.strictEqual(parses, index + 1);
        const snapshot = storage.getHistorySnapshot();
        assert.strictEqual(snapshot.count, index + 2);
        assert.strictEqual(reads, index + 2, 'the first read after saving must validate disk contents');
        assert.strictEqual(parses, index + 2);
        assert.strictEqual(storage.getHistorySnapshot(), snapshot);
        assert.strictEqual(storage.getHistory()[0].id, `completed-${index}`);
        assert.strictEqual(reads, index + 2, 'unchanged snapshots and mutable copies must reuse the cache');
        assert.strictEqual(parses, index + 2);
        const persisted = realParse(realRead(historyPath, 'utf8')) as HistoryEntry[];
        assert.strictEqual(persisted[0].id, `completed-${index}`, 'completion has already reached disk');
      }
      assert.strictEqual(reads, 6);
      assert.strictEqual(parses, 6);
    } finally {
      nativeFs.readFileSync = realRead;
      JSON.parse = realParse;
    }
  });

  it('owns deep-frozen snapshots without freezing inputs or leaking mutable getHistory copies', () => {
    const input = entry('owned');
    const supplied = [input];
    storage.saveHistory(supplied);
    const snapshot = storage.getHistorySnapshot();
    assert.ok(Object.isFrozen(snapshot) && Object.isFrozen(snapshot.entries));
    assert.ok(Object.isFrozen(snapshot.entries[0].request.auth.bearer));
    assert.ok(!Object.isFrozen(supplied) && !Object.isFrozen(input.request.headers));
    input.request.headers[0].value = 'caller edited';
    input.request.auth.bearer!.token = 'caller edited';
    const mutable = storage.getHistory();
    mutable[0].request.headers[0].value = 'copy edited';
    mutable[0].request.auth.bearer!.token = 'copy edited';
    mutable.pop();
    assert.throws(() => { snapshot.entries[0].request.headers[0].value = 'forbidden'; }, TypeError);
    assert.strictEqual(storage.getHistorySnapshot(), snapshot);
    assert.strictEqual(snapshot.entries[0].request.headers[0].value, 'original');
    assert.strictEqual(snapshot.entries[0].request.auth.bearer!.token, 'synthetic');
    assert.strictEqual((JSON.parse(fs.readFileSync(historyPath, 'utf8')) as HistoryEntry[])[0].request.headers[0].value, 'original');
  });

  it('detects equal-size external edits even when mtime is restored', () => {
    write([entry('alpha')]);
    const previous = storage.getHistorySnapshot();
    const stat = fs.statSync(historyPath);
    write([entry('bravo')]);
    fs.utimesSync(historyPath, stat.atime, stat.mtime);
    assert.strictEqual(fs.statSync(historyPath).size, stat.size);
    const changed = storage.getHistorySnapshot();
    assert.notStrictEqual(changed, previous);
    assert.strictEqual(changed.entries[0].id, 'bravo');
  });

  it('detects atomic external replacement, deletion and restoration on the same path', () => {
    write([entry('alpha')]);
    const previous = storage.getHistorySnapshot();
    const stat = fs.statSync(historyPath);
    const replacement = path.join(directory, 'external.json');
    fs.writeFileSync(replacement, JSON.stringify([entry('bravo')]), 'utf8');
    fs.utimesSync(replacement, stat.atime, stat.mtime);
    fs.renameSync(replacement, historyPath);
    assert.notStrictEqual(storage.getHistorySnapshot(), previous);
    assert.strictEqual(storage.getHistory()[0].id, 'bravo');
    fs.unlinkSync(historyPath);
    assert.deepStrictEqual(storage.getHistory(), []);
    write([entry('restored')]);
    assert.strictEqual(storage.getHistory()[0].id, 'restored');
  });

  it('keeps profile paths independent when switching, editing an inactive profile and returning', () => {
    storage.saveHistory([entry('default')]);
    settings.profile = 'custom/a';
    storage.saveHistory([entry('custom')]);
    const customPath = storage.getHistorySnapshot().filePath;
    assert.notStrictEqual(customPath, historyPath);
    settings.profile = 'default';
    assert.strictEqual(storage.getHistory()[0].id, 'default');
    fs.writeFileSync(customPath, JSON.stringify([entry('external-custom')]), 'utf8');
    settings.profile = 'custom/a';
    assert.strictEqual(storage.getHistory()[0].id, 'external-custom');
    settings.profile = 'default';
    assert.strictEqual(storage.getHistory()[0].id, 'default');
  });

  it('preserves order through delete/pin/unpin and never prunes pinned entries beyond the configured limit', () => {
    settings.maxItems = 50;
    const initial = Array.from({ length: 70 }, (_, index) => entry(`item-${index}`, index < 60));
    storage.saveHistory(initial);
    assert.strictEqual(storage.addHistoryEntry(entry('latest')), 0, 'pinned entries do not use the retention limit');
    assert.strictEqual(storage.getHistory().length, 71);
    for (let index = 0; index < 40; index++) { storage.addHistoryEntry(entry(`new-${index}`)); }
    const retained = storage.getHistory();
    assert.strictEqual(retained.filter((item) => item.pinned).length, 60);
    assert.strictEqual(retained.filter((item) => !item.pinned).length, 50);
    assert.ok(retained.some((item) => item.id === 'item-68'), 'only the excess is removed');
    assert.ok(!retained.some((item) => item.id === 'item-69'), 'the oldest unpinned entry is removed first');
    storage.saveHistory(retained.filter((item) => item.pinned));
    storage.setHistoryPin('item-0', false);
    assert.strictEqual(storage.getHistory()[0].pinned, false);
    storage.setHistoryPin('item-0', true);
    storage.saveHistory(storage.getHistory().filter((item) => item.id !== 'item-1'));
    assert.deepStrictEqual(storage.getHistory().map((item) => item.id), initial.slice(0, 60).filter((item) => item.id !== 'item-1').map((item) => item.id));
  });

  it('never publishes a failed atomic save and removes its temporary file', () => {
    storage.saveHistory([entry('original')]);
    const previous = storage.getHistorySnapshot();
    const raw = fs.readFileSync(historyPath, 'utf8');
    const realRename = nativeFs.renameSync;
    nativeFs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
      if (to === historyPath) throw Object.assign(new Error('Synthetic rename failure'), { code: 'EACCES' });
      realRename(from, to);
    }) as typeof fs.renameSync;
    try {
      assert.throws(() => storage.addHistoryEntry(entry('failed')), /Synthetic rename failure/);
    } finally { nativeFs.renameSync = realRename; }
    assert.strictEqual(fs.readFileSync(historyPath, 'utf8'), raw);
    assert.strictEqual(storage.getHistorySnapshot(), previous);
    assert.deepStrictEqual(fs.readdirSync(directory), ['history.json']);
  });

  it('keeps a successful atomic save successful when its following stat fails', () => {
    storage.saveHistory([entry('original')]);
    const realStat = nativeFs.statSync;
    const realRename = nativeFs.renameSync;
    let renamed = false;
    nativeFs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
      realRename(from, to);
      if (to === historyPath) renamed = true;
    }) as typeof fs.renameSync;
    nativeFs.statSync = ((file: fs.PathLike, ...args: unknown[]) => {
      if (file === historyPath && renamed) throw Object.assign(new Error('Synthetic stat failure'), { code: 'EACCES' });
      return (realStat as (...args: unknown[]) => unknown)(file, ...args);
    }) as typeof fs.statSync;
    try {
      assert.doesNotThrow(() => storage.addHistoryEntry(entry('saved')));
    } finally { nativeFs.statSync = realStat; nativeFs.renameSync = realRename; }
    assert.strictEqual(storage.getHistory()[0].id, 'saved');
    assert.strictEqual((JSON.parse(fs.readFileSync(historyPath, 'utf8')) as HistoryEntry[])[0].id, 'saved');
  });

  it('protects a cached healthy file that is externally corrupted before a direct save', () => {
    storage.saveHistory([entry('healthy')]);
    const broken = '[{"id":"broken"}]';
    fs.writeFileSync(historyPath, broken, 'utf8');
    assert.throws(() => storage.saveHistory([entry('replacement')]), /history.json/);
    assert.strictEqual(storage.addHistoryEntry(entry('skipped')), 0);
    assert.strictEqual(fs.readFileSync(historyPath, 'utf8'), broken);
    assert.strictEqual(warnings.length, 1);
    assert.strictEqual(fs.readdirSync(directory).filter((name) => name.startsWith('history.json.corrupt-')).length, 1);
    assert.deepStrictEqual(storage.getHistory(), []);
    write([entry('recovered')]);
    storage.saveHistory([entry('saved-after-recovery')]);
    assert.strictEqual(storage.getHistory()[0].id, 'saved-after-recovery');
  });

  it('retains corruption write protection across cached-empty reads and releases it after deletion is observed', () => {
    fs.writeFileSync(historyPath, '{invalid', 'utf8');
    const corrupted = storage.getHistorySnapshot();
    assert.strictEqual(corrupted.count, 0);
    assert.strictEqual(storage.getHistorySnapshot(), corrupted);
    assert.throws(() => storage.saveHistory([]), /history.json/);
    assert.strictEqual(fs.readFileSync(historyPath, 'utf8'), '{invalid');
    settings.profile = 'other'; storage.saveHistory([entry('other-profile')]);
    settings.profile = 'default';
    assert.throws(() => storage.saveHistory([]), /history.json/);
    fs.unlinkSync(historyPath);
    assert.deepStrictEqual(storage.getHistory(), []);
    storage.saveHistory([entry('after-deletion')]);
    assert.strictEqual(storage.getHistory()[0].id, 'after-deletion');
    assert.strictEqual(warnings.length, 1);
  });

  /** history.json을 바꾸려는 rename을 정한 횟수만큼 거절하고, 시도한 횟수를 돌려준다. */
  function rejectRenames(platform: string, times: number, run: () => void, onReject: () => void = () => undefined): number {
    const realRename = nativeFs.renameSync;
    const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    let attempts = 0;
    Object.defineProperty(process, 'platform', { ...realPlatform, value: platform });
    nativeFs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
      if (to === historyPath && ++attempts <= times) {
        onReject();
        throw Object.assign(new Error('Synthetic sharing violation'), { code: 'EPERM' });
      }
      realRename(from, to);
    }) as typeof fs.renameSync;
    try { run(); } finally { nativeFs.renameSync = realRename; Object.defineProperty(process, 'platform', realPlatform); }
    return attempts;
  }

  it('retries a save that Windows briefly refuses because the file is open elsewhere', () => {
    storage.saveHistory([entry('original')]);
    assert.strictEqual(rejectRenames('win32', 3, () => { storage.addHistoryEntry(entry('saved')); }), 4);
    assert.deepStrictEqual(storage.getHistory().map((item) => item.id), ['saved', 'original']);
    assert.deepStrictEqual(fs.readdirSync(directory), ['history.json']);
  });

  it('reports a refused save after a bounded wait and does not retry on other platforms', () => {
    storage.saveHistory([entry('original')]);
    const failToSave = () => { assert.throws(() => storage.addHistoryEntry(entry('failed')), { code: 'EPERM' }); };
    const startedAt = Date.now();
    assert.strictEqual(rejectRenames('win32', Infinity, failToSave), 9);
    assert.ok(Date.now() - startedAt < 3000);
    assert.strictEqual(rejectRenames('linux', Infinity, failToSave), 1);
    assert.deepStrictEqual(storage.getHistory().map((item) => item.id), ['original']);
    assert.deepStrictEqual(fs.readdirSync(directory), ['history.json']);
  });

  it('keeps entries that another window saved while the save was waiting', () => {
    storage.saveHistory([entry('original')]);
    assert.strictEqual(rejectRenames('win32', 1, () => { storage.addHistoryEntry(entry('late')); },
      () => { write([entry('other-window'), entry('original')]); }), 2);
    assert.deepStrictEqual(storage.getHistory().map((item) => item.id), ['late', 'other-window', 'original']);
  });

  /** 임시 파일을 쓰는 순간, 즉 목록을 읽은 뒤 교체하기 전에 다른 창의 저장을 끼워 넣는다. */
  function duringNextWrite(otherWindow: () => void, run: () => void): void {
    const realWrite = nativeFs.writeFileSync;
    nativeFs.writeFileSync = ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (String(file).endsWith('.tmp')) { nativeFs.writeFileSync = realWrite; otherWindow(); }
      (realWrite as (...args: unknown[]) => void)(file, ...args);
    }) as typeof fs.writeFileSync;
    try { run(); } finally { nativeFs.writeFileSync = realWrite; }
  }

  it('reapplies a change to the entries another window saved after this window read the list', () => {
    storage.saveHistory([entry('original')]);
    duringNextWrite(() => write([entry('other-window'), entry('original')]), () => { storage.addHistoryEntry(entry('mine')); });
    assert.deepStrictEqual(storage.getHistory().map((item) => item.id), ['mine', 'other-window', 'original']);
    duringNextWrite(() => write([entry('newer'), ...storage.getHistory()]), () => { storage.setHistoryPin('original', true); });
    assert.deepStrictEqual(storage.getHistory().map((item) => [item.id, !!item.pinned]),
      [['newer', false], ['mine', false], ['other-window', false], ['original', true]]);
    assert.deepStrictEqual(fs.readdirSync(directory), ['history.json']);
  });

  it('refuses to overwrite collections that another window saved while this save was being written', () => {
    const file = path.join(directory, 'collections.json');
    storage.saveCollections([]);
    const collections = storage.getCollections();
    const other = JSON.stringify([{ id: 'other', name: 'Other window', requests: [], folders: [] }]);
    duringNextWrite(() => fs.writeFileSync(file, other, 'utf8'),
      () => { assert.throws(() => storage.saveCollections(collections), /collections\.json/); });
    assert.strictEqual(fs.readFileSync(file, 'utf8'), other);
  });

  it('waits only once for a file that stays blocked, and waits again after a save succeeds', () => {
    storage.saveHistory([entry('original')]);
    const failToSave = () => { assert.throws(() => storage.addHistoryEntry(entry('failed')), { code: 'EPERM' }); };
    assert.strictEqual(rejectRenames('win32', Infinity, failToSave), 9);
    assert.strictEqual(rejectRenames('win32', Infinity, failToSave), 1);
    storage.addHistoryEntry(entry('unblocked'));
    assert.strictEqual(rejectRenames('win32', 2, () => { storage.addHistoryEntry(entry('retried')); }), 3);
    assert.deepStrictEqual(storage.getHistory().map((item) => item.id), ['retried', 'unblocked', 'original']);
  });

  it('saves while another process is reading the file on Windows', async function() {
    if (process.platform !== 'win32') { this.skip(); }
    storage.saveHistory([entry('original')]);
    const reader = spawn(process.execPath, ['-e',
      'const fs = require("fs"); const file = fs.openSync(process.argv[1], "r"); process.stdout.write("open"); setTimeout(() => fs.closeSync(file), 150);',
      historyPath], { stdio: ['ignore', 'pipe', 'inherit'] });
    await once(reader.stdout, 'data');
    storage.addHistoryEntry(entry('saved'));
    assert.deepStrictEqual(storage.getHistory().map((item) => item.id), ['saved', 'original']);
    await once(reader, 'exit');
  });
});
