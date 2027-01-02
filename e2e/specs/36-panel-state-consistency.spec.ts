import * as fs from 'fs';
import * as path from 'path';
import { test, expect } from '../fixtures';
import { startWebSocketEchoServer } from '../fixtures/websocketServer';
import {
  clickSend,
  fillUrl,
  findCollectionRow,
  openBodyTab,
  openHeadersTab,
  openNewRequestPanel,
  openTessraActivity,
  runCollectionFromSidebar,
  waitForRequestWebview,
  waitForResponseStatus,
} from '../helpers/webview';

const undo = process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z';

test.describe('E2E #36 Panel state consistency', () => {
  test('keeps edits, tab height, and field state where the user left them', async ({ tessra }) => {
    await openTessraActivity(tessra.page);
    await findCollectionRow(tessra.page, 'E2E Basics').click();
    await findCollectionRow(tessra.page, 'GET Users').click();
    let frame = await waitForRequestWebview(tessra.page);
    await expect(frame.locator('[data-testid="request-url"]')).toHaveValue('{{baseUrl}}/users');
    await fillUrl(frame, '{{baseUrl}}/users?edited=1');

    // 민감한 값의 보기 상태는 값을 입력하는 동안 유지된다.
    await openHeadersTab(frame);
    await frame.locator('.js-add-header').click();
    const header = frame.locator('.js-header-rows .kv-row').last();
    await header.locator('input[type="text"]').first().fill('Authorization');
    const headerValue = header.locator('.js-kv-value');
    await expect(headerValue).toHaveAttribute('type', 'password');
    await header.locator('.kv-reveal').click();
    await headerValue.pressSequentially('abc');
    await expect(headerValue).toHaveAttribute('type', 'text');

    // 구분선을 옮긴 높이는 그 탭에만 적용된다.
    const requestArea = frame.locator('.req-area');
    const height = () => requestArea.evaluate((element) => Math.round(element.getBoundingClientRect().height));
    const divider = (await frame.locator('.divider').boundingBox())!;
    const before = await height();
    await tessra.page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2);
    await tessra.page.mouse.down();
    await tessra.page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2 + 90, { steps: 6 });
    await tessra.page.mouse.up();
    const adjusted = await height();
    expect(Math.abs(adjusted - before)).toBeGreaterThan(30);
    const tabCount = await frame.locator('#tabBar .req-tab').count();
    await frame.locator('#addTabBtn').click();
    await expect(frame.locator('#tabBar .req-tab')).toHaveCount(tabCount + 1);
    expect(Math.abs(await height() - adjusted)).toBeGreaterThan(10);

    // 손대지 않은 새 탭은 묻지 않고 닫힌다.
    await frame.locator('#tabBar .req-tab.active .close-tab').click();
    await expect(frame.locator('#tabBar .req-tab')).toHaveCount(tabCount);
    await expect(frame.locator('#dirtyConfirmOverlay')).toHaveCount(0);
    await frame.locator('#tabBar .req-tab', { hasText: 'GET Users' }).click();
    await expect.poll(height).toBe(adjusted);

    // 저장한 요청의 미저장 편집은 다시 연 뒤에도 닫기 전에 확인을 받는다.
    const tabState = path.join(tessra.userDataDir, 'User/globalStorage/frozenvoice.tessra/tab-state.json');
    await expect.poll(() => fs.existsSync(tabState) && fs.readFileSync(tabState, 'utf8'), { timeout: 15000 }).toContain('savedSnapshot');
    await tessra.page.locator('.tab', { hasText: 'Tessra' }).locator('.codicon-close').click();
    await tessra.page.locator('iframe.webview.ready').waitFor({ state: 'detached' });
    frame = await openNewRequestPanel(tessra.page);
    const restored = frame.locator('#tabBar .req-tab', { hasText: 'GET Users' });
    await restored.click();
    await expect(frame.locator('[data-testid="request-url"]')).toHaveValue('{{baseUrl}}/users?edited=1');
    await restored.locator('.close-tab').click();
    await expect(frame.locator('#dirtyConfirmOverlay')).toBeVisible();

    // 저장에 실패한 탭은 다른 탭을 저장해도 닫히지 않는다.
    await frame.locator('#dirtyConfirmOverlay').evaluate((overlay) => {
      overlay.remove();
      const post = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data }));
      const script = window as unknown as { _pendingCloseAfterSave: string | null };
      if (!('_pendingCloseAfterSave' in script)) { throw new Error('Pending close state is not reachable'); }
      script._pendingCloseAfterSave = document.querySelector<HTMLElement>('#tabBar .req-tab.active .close-tab')!.dataset.id!;
      post({ type: 'saveRequestResult', tabId: 'another-tab', saved: true });
    });
    await expect(restored).toHaveCount(1);
  });

  test('ends the socket when the tab stops being a WebSocket request', async ({ tessra }) => {
    const wsServer = await startWebSocketEchoServer();
    const frame = await openNewRequestPanel(tessra.page);
    await fillUrl(frame, wsServer.url);
    await clickSend(frame);
    await expect(frame.locator('.ws-summary')).toHaveClass(/ws-status-open/, { timeout: 20000 });
    await openBodyTab(frame);
    await frame.locator('[data-testid="request-body-editor"]').fill('{{missingInMessage}}');
    await expect(frame.locator('[data-testid="status-variable-usage"]')).toHaveClass(/is-warn/);
    await fillUrl(frame, `${tessra.baseUrl}/users`);
    await expect(frame.locator('.ws-console')).toHaveCount(0);
    // 연결이 남아 있으면 fixture 서버의 close()가 끝나지 않는다.
    const closed = await Promise.race([
      wsServer.close().then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10000)),
    ]);
    expect(closed).toBe(true);
  });

  test('expands the whole JSON tree and keeps the chosen response tab while searching', async ({ tessra }) => {
    const frame = await openNewRequestPanel(tessra.page);
    await fillUrl(frame, `${tessra.baseUrl}/tree`);
    await clickSend(frame);
    await waitForResponseStatus(frame, /^200/);
    await frame.locator('.js-expand-all').click();
    await expect(frame.locator('.js-res-tree .jt-str', { hasText: '"leaf-29-29"' })).toBeVisible();
    await expect(frame.locator('.js-res-tree .jt-children[data-lazy-node]')).toHaveCount(0);
    await expect(frame.locator('.js-res-tree button.jt-toggle[aria-expanded="false"]')).toHaveCount(0);

    await frame.locator('.js-response-search').fill('leaf-3-');
    await expect(frame.locator('.js-response-search-count')).toContainText('30');
    await frame.locator('.js-res-tabs .tab[data-tab="resHeaders"]').click();
    await frame.locator('#addTabBtn').click();
    await frame.locator('#tabBar .req-tab').first().click();
    await expect(frame.locator('.js-response-search')).toHaveValue('leaf-3-');
    await expect(frame.locator('.js-res-tabs .tab.active')).toHaveAttribute('data-tab', 'resHeaders');
    await expect(frame.locator('.js-res-tree')).toBeHidden();
    await expect(frame.locator('[data-testid="response-body"]')).toBeHidden();

    // Body 종류를 form-data로 바꾼 직후 포커스를 옮기지 않고 되돌릴 수 있다.
    await openBodyTab(frame);
    await frame.locator('[data-testid="body-type"]').selectOption('json');
    await frame.locator('[data-testid="request-body-editor"]').fill('{"title":"kept"}');
    await frame.locator('[data-testid="body-type"]').selectOption('formdata');
    await frame.locator('[data-testid="body-convert-confirm"]').click();
    await expect(frame.locator('.js-formdata-rows .js-formdata-key').first()).toHaveValue('title');
    await expect(frame.locator('[data-testid="body-type"]')).toBeFocused();
    await tessra.page.keyboard.press(undo);
    await expect(frame.locator('[data-testid="body-type"]')).toHaveValue('json');
    await expect(frame.locator('[data-testid="request-body-editor"]')).toHaveValue('{"title":"kept"}');
  });

  test('returns from Workspace variables to the active environment and overrides empty or unusual path variables', async ({ tessra }) => {
    const environments = path.join(tessra.userDataDir, 'User/globalStorage/frozenvoice.tessra/environments.json');
    const saved = JSON.parse(fs.readFileSync(environments, 'utf8'));
    saved[0].variables.push({ key: 'blank', value: '', enabled: true });
    fs.writeFileSync(environments, JSON.stringify(saved, null, 2));

    const frame = await openNewRequestPanel(tessra.page);
    await expect(frame.locator('[data-testid="status-environment"]')).toContainText('vars');
    await frame.locator('[data-testid="status-environment"]').click();
    await expect(frame.locator('#envEditorName')).toContainText('Tessra E2E Environment');
    await frame.locator('[data-testid="workspace-variables-open"]').click();
    await expect(frame.locator('#workspaceVariablesNote')).toBeVisible();
    await frame.locator('[data-testid="status-environment"]').click();
    await expect(frame.locator('#workspaceVariablesNote')).toBeHidden();
    await expect(frame.locator('#envEditorName')).toContainText('Tessra E2E Environment');
    await frame.locator('[data-testid="environment-disclosure-close"]').click();

    await fillUrl(frame, '{{baseUrl}}/items/{{blank}}');
    await frame.locator('[data-testid="path-variable-override"]').click();
    const value = frame.locator('[data-testid="path-variable-value"]');
    await expect(value).toBeFocused();
    await tessra.page.keyboard.type('77');
    await expect(value).toHaveValue('77');
    await clickSend(frame);
    await tessra.server.waitForRequest((request) => request.pathname === '/items/77');

    await fillUrl(frame, '{{baseUrl}}/odd/{{we"ird}}');
    await value.click();
    await tessra.page.keyboard.type('88');
    await expect(value).toHaveValue('88');
    await expect(value).toBeFocused();
  });

  test('asks before another collection replaces a run in progress', async ({ tessra }) => {
    const frame = await runCollectionFromSidebar(tessra.page, 'E2E Runner');
    await frame.locator('.js-runner-delay').fill('60000');
    await frame.locator('[data-testid="runner-start"]').click();
    await expect(frame.locator('.runner-row')).toHaveCount(1, { timeout: 20000 });

    const proceed = tessra.page.getByRole('button', { name: 'Stop Run and Continue' });
    const reopened = runCollectionFromSidebar(tessra.page, 'E2E Basics', { skipNewRequest: true });
    await expect(proceed).toBeVisible({ timeout: 20000 });
    await expect(frame.locator('[data-testid="runner-stop"]')).toBeVisible();
    await proceed.click();
    await reopened;
    await expect(frame.locator('[data-testid="runner-request-check"]')).toHaveCount(3);
    await expect(frame.locator('.runner-row')).toHaveCount(0);
  });
});
