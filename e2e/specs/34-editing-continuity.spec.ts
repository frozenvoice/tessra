import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { test, expect } from '../fixtures';
import { startWebSocketEchoServer } from '../fixtures/websocketServer';
import {
  clickSend,
  fillUrl,
  findCollectionRow,
  openBodyTab,
  openNewRequestPanel,
  openTessraActivity,
  waitForPassedTest,
  waitForRequestWebview,
  waitForResponseStatus,
} from '../helpers/webview';

test.describe('E2E #34 Script trust and editing continuity', () => {
  test('asks for trust inside the panel, keeps Cancel as the default, and sends only after approval', async ({ tessra }) => {
    await openTessraActivity(tessra.page);
    await findCollectionRow(tessra.page, 'GET Untrusted Scripts').click();
    const frame = await waitForRequestWebview(tessra.page);
    await expect(frame.locator('[data-testid="request-url"]')).toHaveValue('{{baseUrl}}/users');
    tessra.server.clearRequests();

    await clickSend(frame);
    const dialog = frame.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('[data-action="cancel"]')).toBeFocused();
    await tessra.page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    expect(tessra.server.requests).toHaveLength(0);

    await clickSend(frame);
    await frame.getByRole('dialog').locator('[data-action="trust"]').click();
    await waitForResponseStatus(frame, /^200/);
    await waitForPassedTest(frame, 'trusted script ran');
    expect(tessra.server.requests).toHaveLength(1);
  });

  test('keeps one copy of each tab across an editor reopen without mentioning another window', async ({ tessra }) => {
    const tabState = path.join(tessra.userDataDir, 'User/globalStorage/frozenvoice.tessra/tab-state.json');
    const savedUrls = () => (JSON.parse(fs.readFileSync(tabState, 'utf8')) as { tabs: Array<{ url: string }> }).tabs.map((tab) => tab.url);
    const url = `${tessra.baseUrl}/users`;
    let frame = await openNewRequestPanel(tessra.page);
    await fillUrl(frame, url);
    await expect.poll(() => fs.existsSync(tabState) && savedUrls(), { timeout: 15000 }).toEqual([url]);

    // 요청 화면 밖(편집기 탭)의 닫기 버튼으로 패널을 닫았다가 다시 연다. 새 요청 명령은 탭을 하나 더 연다.
    await tessra.page.locator('.tab', { hasText: 'Tessra' }).locator('.codicon-close').click();
    await tessra.page.locator('iframe.webview.ready').waitFor({ state: 'detached' });
    frame = await openNewRequestPanel(tessra.page);
    await expect(frame.locator('[data-testid="request-url"]')).toHaveValue(url, { timeout: 15000 });
    const tabCount = await frame.locator('#tabBar .req-tab').count();
    await fillUrl(frame, `${url}?edited=1`);
    await expect.poll(savedUrls, { timeout: 15000 }).toContain(`${url}?edited=1`);
    expect(savedUrls()).toHaveLength(tabCount);
    expect(savedUrls()).not.toContain(url);
    await expect(frame.locator('#tabBar .req-tab')).toHaveCount(tabCount);
    await expect(tessra.page.locator('.notification-toast', { hasText: /window/i })).toHaveCount(0);
  });

  test('keeps the focused editor while responses and WebSocket messages arrive', async ({ tessra }) => {
    const wsServer = await startWebSocketEchoServer();
    try {
      const frame = await openNewRequestPanel(tessra.page);
      // 편집기를 열자마자 고른 칸의 초점을, 뒤늦은 첫 칸 초점 이동이 빼앗지 않아야 한다.
      await expect(frame.locator('[data-testid="status-environment"]')).toContainText('vars');
      const keptFocus = await frame.locator('body').evaluate(async () => {
        document.querySelector<HTMLElement>('[data-testid="status-environment"]')!.click();
        const chosen = document.querySelectorAll<HTMLElement>('[data-testid="environment-var-rows"] .js-env-key')[2];
        chosen.focus();
        for (let frames = 0; frames < 5; frames++) { await new Promise((resolve) => requestAnimationFrame(resolve)); }
        return document.activeElement === chosen;
      });
      expect(keptFocus).toBe(true);
      // 키를 고치고 Tab으로 넘어가면 자동 저장 결과가 돌아와도 값 입력이 이어져야 한다.
      const envRow = frame.locator('[data-testid="environment-var-rows"] .env-variable-row').nth(2);
      const envValue = envRow.locator('.js-env-value');
      await envRow.locator('.js-env-key').fill('envNameRenamed');
      await tessra.page.keyboard.press('Tab');
      await expect(frame.locator('#envAutoSaved')).toHaveClass(/show/, { timeout: 10000 });
      // 저장된 뒤 host가 되돌려 보낸 갱신까지 반영된 상태에서 포커스가 남아 있어야 한다.
      const environments = path.join(tessra.userDataDir, 'User/globalStorage/frozenvoice.tessra/environments.json');
      await expect.poll(() => fs.readFileSync(environments, 'utf8')).toContain('envNameRenamed');
      await frame.locator('body').evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
      await expect(envValue).toBeFocused();
      // 같은 프로필을 쓰는 다른 창이 그 사이에 추가한 변수는 이 창의 저장 뒤에도 남아야 한다.
      const saved = JSON.parse(fs.readFileSync(environments, 'utf8'));
      const edited = saved.find((env: { variables: Array<{ key: string }> }) => env.variables.some(({ key }) => key === 'envNameRenamed'));
      edited.variables.push({ id: randomUUID(), key: 'addedElsewhere', value: 'other-window', enabled: true });
      fs.writeFileSync(environments, JSON.stringify(saved, null, 2));
      await tessra.page.keyboard.press('End');
      await tessra.page.keyboard.type('-typed');
      await expect(envValue).toHaveValue('e2e-typed');
      await expect.poll(() => fs.readFileSync(environments, 'utf8')).toContain('e2e-typed');
      expect(fs.readFileSync(environments, 'utf8')).toContain('addedElsewhere');
      await expect(frame.locator('[data-testid="environment-var-rows"] .js-env-key').last()).toHaveValue('addedElsewhere');
      await expect(envValue).toBeFocused();
      await frame.locator('[data-testid="environment-disclosure-close"]').click();

      const body = frame.locator('[data-testid="request-body-editor"]');
      await fillUrl(frame, `${tessra.baseUrl}/slow`);
      await openBodyTab(frame);
      await frame.locator('[data-testid="body-type"]').selectOption('raw');
      await clickSend(frame);
      await body.click();
      await tessra.page.keyboard.type('before ');
      await waitForResponseStatus(frame, /^200/);
      await expect(body).toBeFocused();
      await tessra.page.keyboard.type('after');
      await expect(body).toHaveValue('before after');

      await fillUrl(frame, wsServer.url);
      await clickSend(frame);
      await expect(frame.locator('.ws-summary')).toHaveClass(/ws-status-open/, { timeout: 20000 });
      await openBodyTab(frame);
      await body.fill('hello');
      await tessra.page.keyboard.press('Control+Enter');
      await expect(frame.locator('.ws-message.in .ws-payload').filter({ hasText: 'hello' })).toBeVisible({ timeout: 15000 });
      await expect(body).toBeFocused();
      // 연결이 남아 있으면 fixture 서버의 close()가 끝나지 않는다.
      await frame.locator('.js-ws-disconnect').click();
      await expect(frame.locator('.ws-summary')).toHaveClass(/ws-status-closed/, { timeout: 15000 });
    } finally {
      await wsServer.close().catch(() => undefined);
    }
  });
});
