import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import Module = require('module');
import { INCOMING_WEBVIEW_MESSAGE_TYPES } from '../../panels/requestPanel/messages';
import {
  getNextRequestTabIndex,
  getPanelWidthClasses,
  getRequestTabRevealScroll,
  getResponseTone,
  normalizeRequestTabLayout,
  resolveRequestTabLayout,
} from '../../webview/client/requestTabLayout';

type SettingModule = typeof import('../../panels/requestPanel/requestTabLayoutSetting');
interface Inspected { globalValue?: string; workspaceValue?: string; workspaceFolderValue?: string }

/** 설정 모듈이 실제로 읽고 쓰는 키와 범위를 기록한다. */
function loadSettingModule(inspected: Inspected, value?: string) {
  const read: string[] = [];
  const written: unknown[][] = [];
  const vscode = {
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    workspace: { getConfiguration: (section: string) => ({
      get: (key: string) => { read.push(`${section}.${key}`); return value; },
      inspect: (key: string) => { read.push(`${section}.${key}`); return inspected; },
      update: async (...args: unknown[]) => { written.push(args); },
    }) },
  };
  const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
  const originalLoad = loader._load;
  const modulePath = require.resolve('../../panels/requestPanel/requestTabLayoutSetting');
  loader._load = function(name: unknown, ...args: unknown[]) {
    return name === 'vscode' ? vscode : originalLoad.apply(this, [name, ...args]);
  };
  delete require.cache[modulePath];
  try {
    return { setting: require(modulePath) as SettingModule, read, written };
  } finally {
    loader._load = originalLoad;
    delete require.cache[modulePath];
  }
}

describe('request tab layout', () => {
  it('defaults to vertical tabs and falls back to horizontal only when there is no room', () => {
    for (const value of [undefined, null, '', 'default', 'bold-color', 'vertical']) {
      assert.strictEqual(normalizeRequestTabLayout(value), 'vertical');
    }
    assert.strictEqual(normalizeRequestTabLayout('horizontal'), 'horizontal');
    assert.strictEqual(resolveRequestTabLayout('vertical', true), 'vertical');
    assert.strictEqual(resolveRequestTabLayout('vertical', false), 'horizontal');
    assert.strictEqual(resolveRequestTabLayout('horizontal', true), 'horizontal');
  });

  it('splits width steps without a gap at fractional widths', () => {
    assert.strictEqual(getPanelWidthClasses(640)['w-max-640'], true);
    assert.strictEqual(getPanelWidthClasses(640.6)['w-max-640'], true);
    assert.strictEqual(getPanelWidthClasses(641)['w-max-640'], false);
    assert.deepStrictEqual([...new Set(Object.values(getPanelWidthClasses(2000)))], [false]);
  });

  it('keeps the scroll position while the tab is already visible', () => {
    const visible = { start: 100, size: 30, scroll: 80, view: 200 };
    assert.strictEqual(getRequestTabRevealScroll(visible), 80);
    assert.strictEqual(getRequestTabRevealScroll({ ...visible, start: 40 }), 40);
    assert.strictEqual(getRequestTabRevealScroll({ ...visible, start: 300 }), 130);
    assert.strictEqual(getRequestTabRevealScroll({ ...visible, start: 90, lead: 30 }), 60);
    assert.strictEqual(getRequestTabRevealScroll({ ...visible, start: 250, tail: 30 }), 110);
    assert.strictEqual(getRequestTabRevealScroll({ ...visible, start: 10, lead: 30 }), 0);
  });

  it('moves with the arrow keys that match the layout', () => {
    assert.strictEqual(getNextRequestTabIndex('ArrowDown', 2, 3, 'vertical'), 0);
    assert.strictEqual(getNextRequestTabIndex('ArrowUp', 0, 3, 'vertical'), 2);
    assert.strictEqual(getNextRequestTabIndex('ArrowRight', 0, 3, 'vertical'), -1);
    assert.strictEqual(getNextRequestTabIndex('ArrowRight', 0, 3, 'horizontal'), 1);
    assert.strictEqual(getNextRequestTabIndex('ArrowDown', 0, 3, 'horizontal'), -1);
    assert.strictEqual(getNextRequestTabIndex('Home', 2, 3, 'vertical'), 0);
    assert.strictEqual(getNextRequestTabIndex('End', 0, 3, 'horizontal'), 2);
    assert.strictEqual(getNextRequestTabIndex('End', -1, 3, 'horizontal'), -1);
  });

  it('colors the response by the result that is actually on screen', () => {
    const at = (status: number) => getResponseTone({ response: { status } }, false);
    assert.deepStrictEqual([200, 304, 404, 500, 101].map(at), ['2xx', '3xx', 'error', 'error', 'other']);
    assert.strictEqual(getResponseTone(undefined, false), '');
    assert.strictEqual(getResponseTone({ loading: true, response: { status: 200 } }, false), '');
    assert.strictEqual(getResponseTone({ error: 'ECONNREFUSED' }, false), 'error');
    assert.strictEqual(getResponseTone({ websocketStatus: 'open' }, true), '2xx');
    assert.strictEqual(getResponseTone({ websocketStatus: 'error' }, true), 'error');
    const stream = (state: string, status: number) => getResponseTone({ sseView: { summary: { state, status } } }, false);
    assert.deepStrictEqual([stream('timeout', 200), stream('completed', 500), stream('receiving', 500)], ['error', 'error', 'error']);
    assert.deepStrictEqual([stream('completed', 200), stream('receiving', 200), stream('aborted', 200)], ['2xx', '', '']);
  });

  it('reads only its own setting, so leftover theme values cannot affect the panel', () => {
    const { setting, read } = loadSettingModule({}, undefined);
    assert.strictEqual(setting.getConfiguredRequestTabLayout(), 'vertical');
    assert.deepStrictEqual(read, ['tessra.requestTabLayout']);
  });

  it('saves the layout in the scope that already defines it', async () => {
    const cases: Array<[Inspected, number]> = [
      [{}, 1],
      [{ globalValue: 'vertical' }, 1],
      [{ globalValue: 'vertical', workspaceValue: 'vertical' }, 2],
      [{ workspaceValue: 'vertical', workspaceFolderValue: 'vertical' }, 3],
    ];
    for (const [inspected, target] of cases) {
      const { setting, written } = loadSettingModule(inspected);
      await setting.saveRequestTabLayout('horizontal');
      assert.deepStrictEqual(written, [['requestTabLayout', 'horizontal', target]]);
    }
    const { setting, written } = loadSettingModule({});
    await setting.saveRequestTabLayout({ injected: true });
    assert.deepStrictEqual(written, [['requestTabLayout', 'vertical', 1]]);
    assert.ok(INCOMING_WEBVIEW_MESSAGE_TYPES.has('setRequestTabLayout'));
  });

  it('closes the tabs that come after the chosen one on screen, not in creation order', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../../../src/panels/requestPanel/requestPanelClientScript.ts'), 'utf8');
    const helper = source.match(/function getTabsInDisplayOrder\(\) \{[\s\S]*?\r?\n\}/);
    assert.ok(helper);
    const menu = source.match(/const displayed = getTabsInDisplayOrder\(\);[\s\S]*?const rightClosable = [^\n]*/);
    assert.ok(menu);
    const closableAfter = (tabId: string) => vm.runInNewContext(
      `${helper[0]}; const tab = tabs.find(t => t.id === tabId); ${menu[0]}; rightClosable.map(t => t.id).join()`,
      { tabId, tabs: [{ id: 'a' }, { id: 'b', pinned: true }, { id: 'c' }] });
    assert.deepStrictEqual(['a', 'b', 'c'].map(closableAfter), ['c', 'a,c', '']);
  });
});
