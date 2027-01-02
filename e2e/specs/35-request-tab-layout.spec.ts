import * as fs from 'fs';
import * as path from 'path';
import type { FrameLocator } from '@playwright/test';
import { test, expect } from '../fixtures';
import { captureWindow, type TessraHarness } from '../helpers/vscode';
import {
  clickSend, fillUrl, openBodyTab, openNewRequestPanel, openParamsTab, runCommand, selectMethod, waitForResponseStatus,
} from '../helpers/webview';

const screenshots = process.env.TESSRA_E2E_SHOTS;

async function shot(tessra: TessraHarness, name: string): Promise<void> {
  if (!screenshots) { return; }
  fs.mkdirSync(screenshots, { recursive: true });
  await captureWindow(tessra.app, path.join(screenshots, `${name}.png`));
}

async function setWindowWidth(tessra: TessraHarness, width: number): Promise<void> {
  const window = await tessra.app.browserWindow(tessra.page);
  await window.evaluate((win, w) => win.setBounds({ x: 40, y: 40, width: w, height: 900 }), width);
  await tessra.page.setViewportSize({ width, height: 900 });
}

function layoutOf(frame: FrameLocator): Promise<string | undefined> {
  return frame.locator('html').evaluate((root) => (root as HTMLElement).dataset.tabLayout);
}

/** 활성 탭의 이름과 닫기 버튼이 실제로 눌리는 자리에 있는지 본다. */
function activeTabIsReachable(frame: FrameLocator): Promise<boolean> {
  return frame.locator('.req-tab.active').evaluate((tab) => [tab.querySelector('.tab-name')!, tab.querySelector('.close-tab')!].every((part) => {
    const box = part.getBoundingClientRect();
    return tab.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  }));
}

/** 화면에 보이고 다른 요소에 가리지 않아 마우스로 누를 수 있는지 본다. 스크롤해서 맞추지 않는다. */
function isClickable(frame: FrameLocator, selector: string): Promise<boolean> {
  return frame.locator(selector).evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return !!hit && element.contains(hit);
  });
}

async function openTabs(frame: FrameLocator, total: number): Promise<void> {
  for (let count = await frame.locator('.req-tab').count(); count < total; count += 1) {
    await frame.locator('#addTabBtn').click();
    await expect(frame.locator('.req-tab')).toHaveCount(count + 1);
  }
}

test.describe('E2E #35 Request panel design and tab layout', () => {
  test.use({ userSettings: { 'tessra.requestPanelTheme': 'bold-color' } });

  test('opens the single design with vertical tabs even when a removed theme value is still saved', async ({ tessra }) => {
    const refused: string[] = [];
    tessra.page.on('console', (message) => {
      if (/Content Security Policy|Refused to/i.test(message.text())) { refused.push(message.text()); }
    });
    const settingsFile = path.join(tessra.userDataDir, 'User/settings.json');
    const frame = await openNewRequestPanel(tessra.page);
    await fillUrl(frame, `${tessra.baseUrl}/users`);
    expect(await layoutOf(frame)).toBe('vertical');
    await expect(frame.locator('#tabBar')).toHaveAttribute('aria-orientation', 'vertical');
    await expect(frame.locator('body')).not.toHaveAttribute('data-panel-theme', /.*/);

    const rail = (await frame.locator('#tabBar').boundingBox())!;
    const url = (await frame.locator('[data-testid="request-url"]').boundingBox())!;
    expect(rail.height).toBeGreaterThan(rail.width);
    expect(rail.x + rail.width).toBeLessThanOrEqual(url.x);
    // VS Code가 웹뷰 body에 넣는 기본 여백이 남으면 색면이 화면 끝에 닿지 않는다.
    const edges = await frame.locator('.url-bar').evaluate((bar) => {
      const box = bar.getBoundingClientRect();
      return { left: box.left, right: box.right, tabs: document.getElementById('tabBar')!.getBoundingClientRect().right, width: window.innerWidth };
    });
    expect(edges.left).toBeCloseTo(edges.tabs, 0);
    expect(edges.right).toBeCloseTo(edges.width, 0);

    const lineColor = () => frame.locator('body').evaluate((body) => getComputedStyle(body).getPropertyValue('--line').trim());
    const getColor = await lineColor();
    expect(getColor).not.toBe('');
    await selectMethod(frame, 'DELETE');
    await expect(frame.locator('html')).toHaveAttribute('data-line', 'DELETE');
    await expect.poll(lineColor).not.toBe(getColor);
    await selectMethod(frame, 'GET');

    // 환경 서랍은 URL 줄 아래에 그려지므로 Tab도 상태 스트립 → URL → 서랍 → 요청 편집 순서로 간다.
    const environment = frame.locator('.status-strip-seg').first();
    await environment.click();
    await expect(frame.locator('#envEditor')).toBeVisible();
    // 서랍은 열린 뒤 첫 칸에 초점을 준다. 그보다 먼저 초점을 옮기면 되돌아간다.
    await expect(frame.locator('#envEditor input[type="text"]').first()).toBeFocused();
    await frame.locator('.req-tab.active').focus();
    const visited: string[] = [];
    for (let press = 0; press < 40 && !visited.includes('editor'); press += 1) {
      await tessra.page.keyboard.press('Tab');
      const area = await frame.locator('html').evaluate(() => {
        const focused = document.activeElement!;
        return focused.closest('.tab-bar') ? 'tabs' : focused.closest('.status-strip') ? 'strip' : focused.closest('.url-bar') ? 'url'
          : focused.closest('.env-editor') ? 'drawer' : focused.closest('.split') ? 'editor' : 'other';
      });
      if (visited[visited.length - 1] !== area) { visited.push(area); }
    }
    expect(visited).toEqual(['tabs', 'strip', 'url', 'drawer', 'editor']);
    await tessra.page.keyboard.press('Shift+Tab');
    expect(await frame.locator('#envEditor').evaluate((drawer) => drawer.contains(document.activeElement))).toBe(true);
    await environment.click();

    await clickSend(frame);
    await waitForResponseStatus(frame, /^200/);
    await expect(frame.locator('html')).toHaveAttribute('data-arrival', '2xx');
    await expect(frame.locator('html')).toHaveAttribute('data-busy', 'false');
    await shot(tessra, 'vertical-200');

    // 아이콘은 data: SVG 마스크다. CSP가 막으면 버튼이 빈 칸으로 보인다.
    const icon = await frame.locator('[data-testid="request-tab-layout"]').evaluate((button) => {
      const style = [getComputedStyle(button, '::before'), getComputedStyle(button, '::after'), getComputedStyle(button)]
        .map((item) => item.getPropertyValue('mask-image') || item.getPropertyValue('-webkit-mask-image'));
      return { mask: style.join(' '), hasSvg: !!button.querySelector('svg'), width: button.getBoundingClientRect().width };
    });
    expect(icon.width).toBeGreaterThan(0);
    expect(icon.hasSvg || /url\(/.test(icon.mask)).toBe(true);
    expect(refused).toEqual([]);

    // 탭을 모두 닫아 안내 화면이 나와도 서랍은 그 위에 남고, Tab도 같은 순서로 간다.
    await environment.click();
    await expect(frame.locator('#envEditor input[type="text"]').first()).toBeFocused();
    await frame.locator('.req-tab.active .close-tab').click();
    await frame.locator('.dirty-btn-discard').click();
    await expect(frame.locator('.req-tab')).toHaveCount(0);
    const drawer = (await frame.locator('#envEditor').boundingBox())!;
    const empty = (await frame.locator('#mainContent > .empty-state').boundingBox())!;
    expect(drawer.y + drawer.height).toBeLessThanOrEqual(empty.y + 1);
    await shot(tessra, 'empty-with-drawer');
    await frame.locator('.empty-state-action').first().focus();
    await tessra.page.keyboard.press('Shift+Tab');
    expect(await frame.locator('#envEditor').evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await tessra.page.keyboard.press('Tab');
    await expect(frame.locator('.empty-state-action').first()).toBeFocused();

    // 남은 값은 팀이 공유하는 설정일 수 있으므로 건드리지 않는다.
    expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8'))['tessra.requestPanelTheme']).toBe('bold-color');
  });

  test('switches the tab layout without replacing the editor and saves the choice', async ({ tessra }) => {
    const settingsFile = path.join(tessra.userDataDir, 'User/settings.json');
    const saved = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'))['tessra.requestTabLayout'];
    const frame = await openNewRequestPanel(tessra.page);
    await selectMethod(frame, 'POST');
    await fillUrl(frame, `${tessra.baseUrl}/users`);
    await openBodyTab(frame);
    await frame.locator('[data-testid="body-type"]').selectOption('raw');
    const body = frame.locator('[data-testid="request-body-editor"]');
    await body.click();
    await tessra.page.keyboard.type('keep me');
    await body.evaluate((element) => { (element as HTMLElement & { marker?: string }).marker = 'same'; });

    const toggle = frame.locator('[data-testid="request-tab-layout"]');
    await toggle.click();
    await expect.poll(() => layoutOf(frame)).toBe('horizontal');
    await expect.poll(saved, { timeout: 15000 }).toBe('horizontal');
    await expect(frame.locator('#tabBar')).toHaveAttribute('aria-orientation', 'horizontal');
    const bar = (await frame.locator('#tabBar').boundingBox())!;
    expect(bar.width).toBeGreaterThan(bar.height);
    await shot(tessra, 'horizontal');
    expect(await body.evaluate((element) => (element as HTMLElement & { marker?: string }).marker)).toBe('same');
    await body.click();
    await tessra.page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await expect(body).not.toHaveValue('keep me');
    await tessra.page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+Shift+z');
    await expect(body).toHaveValue('keep me');

    // 설정 화면이나 settings.json에서 바꿔도 열린 요청 화면에 바로 반영된다.
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    fs.writeFileSync(settingsFile, JSON.stringify({ ...settings, 'tessra.requestTabLayout': 'vertical' }, null, 2));
    await expect.poll(() => layoutOf(frame), { timeout: 15000 }).toBe('vertical');
    expect(await body.evaluate((element) => (element as HTMLElement & { marker?: string }).marker)).toBe('same');
    await expect(body).toHaveValue('keep me');

    // 고른 배치는 VS Code가 화면을 다시 만들거나 요청 화면을 닫았다 열어도 남는다.
    await toggle.click();
    await expect.poll(saved, { timeout: 15000 }).toBe('horizontal');
    await frame.locator('html').evaluate((root) => { root.dataset.beforeReload = 'true'; });
    // runCommand가 누르는 지점에 Body 종류 선택칸이 있으면 열린 목록이 단축키를 가로챈다.
    await openParamsTab(frame);
    await runCommand(tessra.page, 'Developer: Reload Webviews');
    await expect(frame.locator('html:not([data-before-reload]) [data-testid="request-url"]')).toHaveValue(`${tessra.baseUrl}/users`, { timeout: 20000 });
    await expect.poll(() => layoutOf(frame)).toBe('horizontal');
    await tessra.page.locator('.tab', { hasText: 'Tessra' }).locator('.codicon-close').click();
    await tessra.page.locator('iframe.webview.ready').waitFor({ state: 'detached' });
    const reopened = await openNewRequestPanel(tessra.page);
    await expect(reopened.locator('[data-testid="request-url"]')).toBeVisible();
    expect(await layoutOf(reopened)).toBe('horizontal');
  });

  test('keeps the active tab reachable with many tabs and shows them on top while the panel is narrow', async ({ tessra }) => {
    const frame = await openNewRequestPanel(tessra.page);
    await fillUrl(frame, `${tessra.baseUrl}/users`);
    await openTabs(frame, 32);
    const bar = frame.locator('#tabBar');
    expect(await bar.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
    expect(await activeTabIsReachable(frame)).toBe(true);
    await shot(tessra, 'vertical-many');

    // 이미 보이는 탭을 눌렀을 때 목록이 처음으로 튀지 않아야 한다.
    const visible = await bar.evaluate((element) => {
      element.scrollTop = Math.round(element.scrollHeight / 3);
      const box = element.getBoundingClientRect();
      const tabs = Array.from(element.querySelectorAll('.req-tab'));
      return tabs.findIndex((tab) => tab.getBoundingClientRect().top > box.top + box.height / 3 && !tab.classList.contains('active'));
    });
    const before = await bar.evaluate((element) => element.scrollTop);
    expect(before).toBeGreaterThan(0);
    await frame.locator('.req-tab').nth(visible).locator('.tab-name').click();
    await expect(frame.locator('.req-tab').nth(visible)).toHaveClass(/active/);
    expect(await bar.evaluate((element) => element.scrollTop)).toBe(before);

    await frame.locator('.req-tab').nth(visible).focus();
    await tessra.page.keyboard.press('ArrowDown');
    await expect(frame.locator('.req-tab').nth(visible + 1)).toBeFocused();
    await tessra.page.keyboard.press('End');
    await expect(frame.locator('.req-tab').last()).toBeFocused();
    await tessra.page.keyboard.press('Enter');
    await expect(frame.locator('.req-tab').last()).toHaveClass(/active/);
    expect(await activeTabIsReachable(frame)).toBe(true);

    await setWindowWidth(tessra, 800);
    await expect.poll(() => layoutOf(frame)).toBe('horizontal');
    await expect(frame.locator('[data-testid="request-tab-layout"]')).toBeHidden();
    await expect.poll(() => activeTabIsReachable(frame)).toBe(true);
    expect(await frame.locator('html').evaluate((root) => root.scrollWidth <= root.clientWidth)).toBe(true);
    await shot(tessra, 'narrow-many');
    await setWindowWidth(tessra, 1600);
    await expect.poll(() => layoutOf(frame)).toBe('vertical');
    await expect.poll(() => activeTabIsReachable(frame)).toBe(true);
    const settings = JSON.parse(fs.readFileSync(path.join(tessra.userDataDir, 'User/settings.json'), 'utf8'));
    expect(settings['tessra.requestTabLayout']).toBeUndefined();
  });

  test('keeps the URL row and the editor in place while long environment and header lists are open', async ({ tessra }) => {
    const storage = path.join(tessra.userDataDir, 'User/globalStorage/frozenvoice.tessra');
    const rows = (prefix: string) => Array.from({ length: 30 }, (_, index) => ({ key: `${prefix}${index}`, value: `value-${index}`, enabled: true }));
    fs.writeFileSync(path.join(storage, 'environments.json'), JSON.stringify([{ id: 'env-e2e', name: 'Dev', variables: [{ key: 'userId', value: '42', enabled: true }, ...rows('VAR_')] }]));
    fs.writeFileSync(path.join(storage, 'default-headers.json'), JSON.stringify(rows('X-Header-')));
    const frame = await openNewRequestPanel(tessra.page);
    await fillUrl(frame, `${tessra.baseUrl}/users/{{userId}}`);
    const window = await tessra.app.browserWindow(tessra.page);
    await window.evaluate((win) => win.setBounds({ x: 40, y: 40, width: 1600, height: 720 }));
    await tessra.page.setViewportSize({ width: 1600, height: 720 });

    // 경로 변수의 출처와 버튼은 값 옆에 붙어 있어야 한 줄로 읽힌다.
    const gap = await frame.locator('[data-testid="path-variable-row"]').evaluate((row) => {
      const value = row.querySelector('[data-testid="path-variable-env-value"]')!.getBoundingClientRect();
      return row.querySelector('[data-testid="path-variable-override"]')!.getBoundingClientRect().left - value.right;
    });
    expect(gap).toBeGreaterThan(0);
    expect(gap).toBeLessThan(160);

    const urlTop = (await frame.locator('.url-bar').boundingBox())!.y;
    const expectPanelInPlace = async (selectors: string[]) => {
      for (const selector of ['.status-strip', '[data-testid="request-url"]', '[data-testid="send-request"]', ...selectors]) {
        await expect.poll(() => isClickable(frame, selector), { message: selector }).toBe(true);
      }
      expect((await frame.locator('.url-bar').boundingBox())!.y).toBe(urlTop);
      expect((await frame.locator('.split').boundingBox())!.height).toBeGreaterThan(100);
    };
    const environment = ['#envCloseBtn', '#addEnvVarBtn'];
    await frame.locator('.status-strip-seg').first().click();
    await expect(frame.locator('#envEditor input[type="text"]').first()).toBeFocused();
    await expectPanelInPlace(environment);
    await shot(tessra, 'long-environment');

    await frame.locator('#addEnvVarBtn').click();
    await expect(frame.locator('.env-variable-row')).toHaveCount(32);
    await expect.poll(() => isClickable(frame, '.env-variable-row:last-child .js-env-key')).toBe(true);

    // 두 서랍을 함께 열어도 편집 칸이 남는다.
    await frame.locator('.status-strip-seg', { hasText: 'Default headers' }).click();
    await expect(frame.locator('#defaultHeaderRows input[type="text"]').first()).toBeFocused();
    const headers = ['#defaultHeadersCloseBtn', '#defaultHeadersSaveBtn', '#addDefaultHeaderBtn'];
    await expectPanelInPlace([...environment, ...headers]);
    await shot(tessra, 'long-both');
    await frame.locator('#envCloseBtn').click();
    await expectPanelInPlace(headers);
    await frame.locator('#addDefaultHeaderBtn').click();
    await expect.poll(() => isClickable(frame, '#defaultHeaderRows > :last-child .js-kv-value')).toBe(true);
    await shot(tessra, 'long-headers');
    await frame.locator('#defaultHeadersCloseBtn').click();

    // 좁으면 주소가 첫 줄을 다 쓰고 전송 버튼은 둘째 줄로 내려간다.
    await setWindowWidth(tessra, 760);
    await expect(frame.locator('html')).toHaveClass(/w-max-460/);
    const url = (await frame.locator('[data-testid="request-url"]').boundingBox())!;
    const send = (await frame.locator('[data-testid="send-request"]').boundingBox())!;
    expect(url.width).toBeGreaterThan((await frame.locator('.url-bar').boundingBox())!.width * 0.6);
    expect(send.y).toBeGreaterThanOrEqual(url.y + url.height);
    await shot(tessra, 'narrow-url');
  });
});
