import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { CAPTURE_DIR, launchPromoHarness } from '../capture/harness';
import { fillUrl, getRequestWebview, openBodyTab, waitForRequestWebview } from '../../../e2e/helpers/webview';

// README와 프로젝트 페이지에 쓰는 정지 화면 네 장. 영상과 같은 VSIX와 데모 데이터를 쓴다.
const WINDOW = { width: 1360, height: 765 };

test('capture stills', async () => {
  const h = await launchPromoHarness({
    scale: 2,
    extraRequests: [
      { id: 'req-replace', name: 'Replace user', method: 'PUT', url: '{{baseUrl}}/users/12', body: '{\n  "name": "Katherine Johnson",\n  "role": "admin",\n  "active": true\n}' },
      { id: 'req-update', name: 'Update role', method: 'PATCH', url: '{{baseUrl}}/users/7', body: '{\n  "role": "admin"\n}' },
    ],
  });
  const { app, page } = h;
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), WINDOW);
  const out = path.join(CAPTURE_DIR, 'stills');
  fs.mkdirSync(out, { recursive: true });
  const shot = async (name: string) => {
    // 포커스 테두리와 사이드바 말풍선이 찍히지 않게 정리한다.
    await getRequestWebview(page).locator('body').evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(150, 330, { steps: 4 });
    await page.mouse.move(WINDOW.width - 4, WINDOW.height - 40, { steps: 8 });
    await page.waitForTimeout(1200);
    await page.screenshot({ path: path.join(out, `screenshot-${name}.png`) });
  };

  await page.locator('.activitybar [aria-label*="Tessra"]').first().click();
  const row = (name: string) => page.locator('.monaco-list-row').filter({ hasText: name }).first();
  const collection = row('Demo API');
  await collection.waitFor();
  const open = async (name: string) => {
    if (!(await row(name).isVisible().catch(() => false))) await collection.click();
    await row(name).click();
    const frame = await waitForRequestWebview(page);
    await expect(frame.locator('.req-tab').filter({ hasText: name }).first()).toHaveClass(/active/);
    return frame;
  };
  const send = async (status: string) => {
    const frame = getRequestWebview(page);
    await frame.locator('[data-testid="send-request"]').click();
    await expect(frame.locator('[data-testid="response-status"]')).toContainText(status);
    await expect(frame.locator('html')).toHaveAttribute('data-busy', 'false');
  };

  // 패널이 열릴 때 생긴 빈 탭은 HTML 미리보기에 쓴다.
  for (const name of ['List users', 'Create user', 'Replace user', 'Update role']) await open(name);
  const frame = getRequestWebview(page);
  const divide = async (y: number) => {
    const at = (await frame.locator('.divider').first().boundingBox())!;
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(at.x + at.width / 2, y, { steps: 12 });
    await page.mouse.up();
  };
  await send('200');
  await open('List users');
  await divide(290);
  await send('200');
  await shot('main');

  await open('Create user');
  await openBodyTab(frame);
  await divide(430);
  await send('201');
  await shot('request-compose');

  await frame.locator('.req-tab').first().click();
  await fillUrl(frame, '{{baseUrl}}/welcome');
  await divide(250);
  await send('200');
  await expect(frame.locator('#responsePreviewPanel')).toBeVisible();
  await shot('html-preview');

  await collection.click({ button: 'right' });
  const runAll = page.locator('.context-view a.action-menu-item').filter({ hasText: /^\s*Run All Requests\s*$/ }).first();
  await runAll.waitFor({ state: 'visible' });
  await runAll.hover();
  await page.waitForTimeout(300);
  await page.keyboard.press('Enter');
  await frame.locator('[data-testid="runner-start"]').click();
  await expect(frame.locator('[data-testid="runner-failed"]')).toHaveText('1', { timeout: 30000 });
  await expect(frame.locator('.js-runner-rerun')).toBeVisible({ timeout: 30000 });
  await shot('history');
  await h.dispose();
});
