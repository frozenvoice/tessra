import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Module = require('module');
import type { KeyValue } from '../../models/types';
import type { RequestPanel } from '../../panels/RequestPanel';
import type { StorageService } from '../../services/StorageService';

interface HeadersPanel {
  loadDefaultHeaders(): void;
  saveDefaultHeaders(headers: KeyValue[], canSave: () => boolean): Promise<void>;
}

describe('Default headers edited in two windows', () => {
  let root: string;
  let Panel: typeof RequestPanel;
  let previousStorage: StorageService;
  let previousModule: NodeModule | undefined;
  let here: StorageService;
  let elsewhere: StorageService;
  let panel: HeadersPanel;
  let posted: Array<{ headers: KeyValue[] }>;
  let questions: number;
  let answer: (actions: string[]) => string | undefined;
  const header = (value: string): KeyValue[] => [{ key: 'X-Team', value, enabled: true }];
  const modulePath = require.resolve('../../panels/RequestPanel');

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-default-headers-'));
    posted = []; questions = 0; answer = () => undefined;
    const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
    const originalLoad = loader._load;
    loader._load = function(name: unknown, ...args: unknown[]) {
      if (name !== 'vscode') { return originalLoad.apply(this, [name, ...args]); }
      return { workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) }, window: {
        showInformationMessage() {},
        showWarningMessage: async (_message: string, _options: unknown, ...actions: string[]) => { questions++; return answer(actions); },
      } };
    };
    previousModule = require.cache[modulePath];
    delete require.cache[modulePath];
    try {
      Panel = require(modulePath).RequestPanel;
      const Storage = require('../../services/StorageService').StorageService;
      [here, elsewhere] = [0, 1].map(() => new Storage({ globalStorageUri: { fsPath: root } }));
    } finally { loader._load = originalLoad; }
    previousStorage = Panel.storage;
    Panel.storage = here;
    panel = Object.assign(Object.create(Panel.prototype), { postMessage: (message: typeof posted[number]) => { posted.push(message); } });
    here.saveDefaultHeaders(header('original'));
    panel.loadDefaultHeaders();
  });

  afterEach(() => {
    Panel.storage = previousStorage;
    if (previousModule) { require.cache[modulePath] = previousModule; } else { delete require.cache[modulePath]; }
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('saves without a question while nobody else changed the headers', async () => {
    await panel.saveDefaultHeaders(header('first'), () => true);
    await panel.saveDefaultHeaders(header('second'), () => true);
    assert.deepStrictEqual(elsewhere.getDefaultHeaders(), header('second'));
    assert.strictEqual(questions, 0);
  });

  it('keeps the saved headers and the open edits when the overwrite is canceled', async () => {
    elsewhere.saveDefaultHeaders(header('theirs'));
    await panel.saveDefaultHeaders(header('mine'), () => true);
    assert.deepStrictEqual(here.getDefaultHeaders(), header('theirs'));
    assert.deepStrictEqual([questions, posted.length], [1, 1]);
  });

  it('loads the saved headers on request', async () => {
    elsewhere.saveDefaultHeaders(header('theirs'));
    answer = actions => actions[1];
    await panel.saveDefaultHeaders(header('mine'), () => true);
    assert.deepStrictEqual(posted[posted.length - 1].headers, header('theirs'));
    await panel.saveDefaultHeaders(header('mine'), () => true);
    assert.deepStrictEqual(elsewhere.getDefaultHeaders(), header('mine'));
    assert.strictEqual(questions, 1);
  });

  it('asks again when the headers change behind the question', async () => {
    elsewhere.saveDefaultHeaders(header('theirs'));
    answer = actions => {
      if (questions === 1) { elsewhere.saveDefaultHeaders(header('later')); }
      return questions < 3 ? actions[0] : undefined;
    };
    await panel.saveDefaultHeaders(header('mine'), () => true);
    assert.strictEqual(questions, 2);
    assert.deepStrictEqual(here.getDefaultHeaders(), header('mine'));
  });

  it('does not save after the panel or profile changed behind the question', async () => {
    elsewhere.saveDefaultHeaders(header('theirs'));
    answer = actions => actions[0];
    await panel.saveDefaultHeaders(header('mine'), () => false);
    assert.deepStrictEqual(here.getDefaultHeaders(), header('theirs'));
  });
});
