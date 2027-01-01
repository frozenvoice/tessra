import { test, expect, type FrameLocator, type Locator } from '@playwright/test';
import { launchPromoHarness, ScreenRecorder } from '../capture/harness';
import { fillUrl, getRequestWebview, waitForRequestWebview } from '../../../e2e/helpers/webview';

// 실제 확장을 조작하면서 시각과 위치를 함께 남긴다. film.js가 이 기록으로 배경색, 카메라, 포인터를 맞춘다.
test('record promo v3 footage', async () => {
  const h = await launchPromoHarness({
    scale: 2,
    extraRequests: [
      { id: 'req-replace', name: 'Replace user', method: 'PUT', url: '{{baseUrl}}/users/12', body: '{\n  "name": "Katherine Johnson",\n  "role": "admin",\n  "active": true\n}' },
      { id: 'req-update', name: 'Update role', method: 'PATCH', url: '{{baseUrl}}/users/7', body: '{\n  "role": "admin"\n}' },
    ],
  });
  const { page } = h;
  const rec = new ScreenRecorder(page);
  const pause = (ms: number) => page.waitForTimeout(ms);
  const GLIDE = 500;

  async function click(target: Locator, name: string, button: 'left' | 'right' = 'left'): Promise<void> {
    const box = await target.boundingBox();
    if (!box) throw new Error(`no box for ${name}`);
    rec.mark(name, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await pause(GLIDE);
    rec.mark(`${name}:down`);
    await target.click({ button });
  }
  async function type(target: Locator, text: string, delay: number): Promise<void> {
    for (const ch of text) {
      rec.key();
      await target.press(ch === ' ' ? 'Space' : ch);
      await pause(delay);
    }
  }
  async function press(key: string, target?: Locator): Promise<void> {
    rec.key();
    await (target ? target.press(key) : page.keyboard.press(key));
  }
  async function region(name: string, targets: Locator[]): Promise<void> {
    const boxes = (await Promise.all(targets.map((t) => t.first().boundingBox()))).filter((b) => b !== null);
    if (!boxes.length) throw new Error(`no visible region for ${name}`);
    const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
    rec.region(name, {
      x, y,
      width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
      height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
    });
  }
  const tab = (f: FrameLocator, name: string) => f.locator('.req-tab').filter({ hasText: name }).first();
  const send = (f: FrameLocator) => f.locator('[data-testid="send-request"]');
  const urlOf = (f: FrameLocator) => f.locator('[data-testid="request-url"]');

  // --- 준비(녹화하지 않음): 저장된 요청 네 개를 탭으로 연다 ---
  await page.locator('.activitybar [aria-label*="Tessra"]').first().click();
  const collection = page.locator('.monaco-list-row').filter({ hasText: 'Demo API' }).first();
  await collection.waitFor();
  for (const name of ['Create user', 'Replace user', 'Update role', 'Remove user']) {
    const row = page.locator('.monaco-list-row').filter({ hasText: name }).first();
    if (!(await row.isVisible().catch(() => false))) await collection.click();
    await row.click();
    await expect(tab(await waitForRequestWebview(page), name)).toHaveClass(/active/);
  }
  const frame = await waitForRequestWebview(page);
  // 패널이 열릴 때 생긴 빈 탭이 목록 맨 위에 있다. 그 탭에서 첫 요청을 작성한다.
  await tab(frame, 'New Request').click();
  await expect(frame.locator('.req-tab')).toHaveCount(5);
  // 요청 줄과 응답이 한 화면에 크게 들어오도록 응답 영역을 미리 넓혀 둔다.
  const rail = (await frame.locator('.divider').first().boundingBox())!;
  await page.mouse.move(rail.x + rail.width / 2, rail.y + rail.height / 2);
  await page.mouse.down();
  await page.mouse.move(rail.x + rail.width / 2, 318, { steps: 12 });
  await page.mouse.up();
  await page.mouse.move(1200, 860);
  await pause(1500);
  await region('panel', [frame.locator('#tabBar'), frame.locator('.split')]);
  await region('tabs', [frame.locator('#tabBar')]);

  await rec.start();
  await pause(600);

  // --- 1. 작성하고 보낸다 ---
  const url = urlOf(frame);
  await click(url, 'click-url');
  await type(url, '{{ba', 110);
  await pause(600);
  await press('Tab', url);
  await type(url, '/users/', 90);
  await type(url, '{{us', 110);
  await pause(500);
  await press('Tab', url);
  await region('request', [frame.locator('.url-bar'), url]);
  await pause(600);
  await click(send(frame), 'send-1');
  await expect(frame.locator('[data-testid="response-status"]')).toContainText('200');
  await expect(frame.locator('html')).toHaveAttribute('data-busy', 'false');
  rec.mark('arrive-1');
  const response = [frame.locator('[data-testid="response-status"]'), frame.locator('[data-testid="response-body-tree"], [data-testid="response-body"]')];
  await region('response', response);
  await pause(2200);

  // --- 2. 메서드 색을 따라 탭을 옮겨 다닌 뒤 배치를 바꾼다 ---
  rec.mark('tabs-start');
  for (const [name, method] of [['Create user', 'POST'], ['Replace user', 'PUT'], ['Update role', 'PATCH'], ['Remove user', 'DELETE']] as const) {
    await click(tab(frame, name), `tab-${method}`);
    await expect(frame.locator('html')).toHaveAttribute('data-line', method);
    rec.mark(`line-${method}`);
    await pause(450);
  }
  await pause(300);
  await click(frame.locator('[data-testid="request-tab-layout"]'), 'layout');
  await expect(frame.locator('html')).toHaveAttribute('data-tab-layout', 'horizontal');
  rec.mark('layout-horizontal');
  await pause(1500);
  rec.mark('tabs-end');

  // 컷 사이: 세로 배치와 첫 요청으로 되돌린다.
  await frame.locator('[data-testid="request-tab-layout"]').click();
  await expect(frame.locator('html')).toHaveAttribute('data-tab-layout', 'vertical');
  await frame.locator('.req-tab').first().click();
  await expect(frame.locator('html')).toHaveAttribute('data-line', 'GET');
  await page.mouse.move(1000, 420);
  await pause(900);

  // --- 3. 환경을 바꿔 같은 요청을 다시 보낸다 ---
  rec.mark('env-start');
  await pause(300);
  rec.mark('palette');
  await press('Control+Shift+P');
  const quick = page.locator('.quick-input-widget .input');
  await quick.waitFor({ state: 'visible' });
  await type(quick, 'Tessra: Switch Env', 55);
  await pause(400);
  await press('Enter');
  const staging = page.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'staging' }).first();
  await staging.waitFor();
  await pause(500);
  await region('palette', [page.locator('.quick-input-widget')]);
  await click(staging, 'pick-staging');
  await expect(frame.locator('[data-testid="status-environment"]')).toContainText('staging');
  rec.mark('env-switched');
  await pause(800);
  await click(send(frame), 'send-2');
  await expect(frame.locator('[data-testid="response-body-tree"], [data-testid="response-body"]').first()).toContainText('staging');
  rec.mark('arrive-2');
  await pause(2000);

  // --- 4. 컬렉션을 실행하고 실패한 것만 다시 실행한다 ---
  rec.mark('runner-start');
  await click(collection, 'menu', 'right');
  const runAll = page.locator('.context-view a.action-menu-item').filter({ hasText: /^\s*Run All Requests\s*$/ }).first();
  await runAll.waitFor({ state: 'visible' });
  await pause(300);
  await runAll.hover();
  const box = await runAll.boundingBox();
  if (box) rec.mark('menu-run', { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await pause(GLIDE);
  rec.mark('menu-run:down');
  await press('Enter').catch(() => undefined);
  const runner = getRequestWebview(page);
  await runner.locator('[data-testid="runner-start"]').waitFor({ state: 'visible' });
  await page.mouse.move(150, 270, { steps: 4 });
  await page.mouse.move(1100, 760, { steps: 8 });
  rec.mark('runner-open');
  await pause(1200);
  await click(runner.locator('[data-testid="runner-start"]'), 'runner-go');
  await expect(runner.locator('[data-testid="runner-failed"]')).toHaveText('1', { timeout: 30000 });
  await expect(runner.locator('.js-runner-rerun')).toBeVisible({ timeout: 30000 });
  rec.mark('runner-failed');
  await region('runner', [runner.locator('.runner-header'), runner.locator('[data-testid="runner-summary"]'), runner.locator('.js-runner-list')]);
  await pause(1500);
  await click(runner.locator('.js-runner-rerun'), 'rerun');
  await expect(runner.locator('[data-testid="runner-failed"]')).toHaveText('0', { timeout: 30000 });
  rec.mark('runner-passed');
  await pause(1500);

  // --- 5. 스트림을 받는다(탭을 열고 URL을 넣는 과정은 컷 사이) ---
  await runner.locator('[data-testid="runner-close"]').click();
  await expect(runner.locator('.runner-overlay')).toHaveCount(0);
  await frame.locator('#addTabBtn').click();
  const sse = await waitForRequestWebview(page);
  await fillUrl(sse, '{{baseUrl}}/events');
  await page.mouse.move(1000, 420);
  await pause(800);
  rec.mark('sse-start');
  await pause(300);
  await click(send(sse), 'sse-send');
  await expect(sse.locator('[data-testid="sse-event"]').first()).toBeVisible();
  rec.mark('sse-first');
  await expect(sse.locator('[data-testid="sse-state"]')).toContainText(/completed/i, { timeout: 20000 });
  rec.mark('sse-done');
  await region('sse', [sse.locator('[data-testid="response-status"]'), sse.locator('[data-testid="sse-response"]')]);
  await pause(1800);

  console.log('frames in', await rec.stop('session-v3', 60));
  await h.dispose();
});
