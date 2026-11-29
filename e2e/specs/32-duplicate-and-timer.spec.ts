import { test, expect } from '../fixtures';
import {
  clickSend,
  fillUrl,
  openNewRequestPanel,
  waitForResponseStatus,
} from '../helpers/webview';

test.describe('E2E #32 Tab duplication & elapsed timer lifecycle', () => {
  test('duplicating a tab preserves pathVariableOverrides/UI state while isolating edits from the original', async ({ tessra }) => {
    const frame = await openNewRequestPanel(tessra.page);

    await fillUrl(frame, '{{baseUrl}}/items/{{itemId}}');
    await frame.locator('[data-testid="path-variable-value"]').fill('101');
    await expect(frame.locator('[data-testid="path-variable-value"]')).toHaveValue('101');

    // Add a request header
    await frame.locator('.js-req-tabs [data-tab="headers"]').click();
    await frame.locator('.js-add-header').click();
    await frame.locator('.js-header-rows .kv-row').first().locator('input[type="text"]').first().fill('X-Origin-Tab');
    await frame.locator('.js-header-rows .kv-row').first().locator('.js-kv-value').fill('orig');

    // Collapse the active request editor tab to verify UI preference preserves across duplicate
    await frame.locator('.js-req-tabs [data-tab="headers"]').click();
    await expect(frame.locator('.js-req-tabs [data-tab="headers"]')).toHaveAttribute('aria-expanded', 'false');

    // Open tab context menu on the first tab and click Duplicate
    const firstTab = frame.locator('#tabBar .req-tab').first();
    await firstTab.click({ button: 'right' });
    await frame.locator('#tabCtxMenu [data-action="duplicate"]').click();

    await expect(frame.locator('#tabBar .req-tab')).toHaveCount(2);
    await expect(frame.locator('[data-testid="path-variable-value"]')).toHaveValue('101');
    await expect(frame.locator('.js-req-tabs [data-tab="headers"]')).toHaveAttribute('aria-expanded', 'false');

    // Expand headers in duplicate and mutate both path override & header
    await frame.locator('.js-req-tabs [data-tab="headers"]').click();
    await expect(frame.locator('.js-req-tabs [data-tab="headers"]')).toHaveAttribute('aria-expanded', 'true');
    await frame.locator('.js-header-rows .kv-row').first().locator('.js-kv-value').fill('dup-changed');
    await frame.locator('[data-testid="path-variable-value"]').fill('202');

    // Switch back to original tab and assert zero bleed-over
    await firstTab.click();
    await expect(frame.locator('[data-testid="path-variable-value"]')).toHaveValue('101');
    await expect(frame.locator('.js-req-tabs [data-tab="headers"]')).toHaveAttribute('aria-expanded', 'false');
    await frame.locator('.js-req-tabs [data-tab="headers"]').click();
    await expect(frame.locator('.js-header-rows .kv-row').first().locator('.js-kv-value')).toHaveValue('orig');
  });

  test('elapsed timer clears cleanly on cancel + immediate resend and stays accurate across tab switches', async ({ tessra }) => {
    const frame = await openNewRequestPanel(tessra.page);

    await fillUrl(frame, `${tessra.baseUrl}/held`);
    await clickSend(frame);
    await tessra.server.waitForRequest((r) => r.pathname === '/held');

    // Wait past 3000ms for elapsed timer to appear
    const timer = frame.locator('.js-elapsed-timer');
    await expect(timer).toBeVisible({ timeout: 8000 });
    await expect(timer).toHaveText(/\d+\.\ds/);

    // Switch away to a fresh tab and back -> timer keeps ticking without leaking to tab 2
    await frame.locator('#addTabBtn').click();
    await expect(frame.locator('.js-elapsed-timer')).toHaveCount(0);
    await frame.locator('#tabBar .req-tab').first().click();
    await expect(timer).toBeVisible();

    // Stop the slow request and immediately resend
    await frame.locator('[data-testid="stop-request"]').click();
    await expect(frame.locator('[data-testid="send-request"]')).toBeVisible({ timeout: 10000 });

    tessra.server.clearRequests();
    await clickSend(frame);
    await tessra.server.waitForRequest((r) => r.pathname === '/held');

    // Immediately after resend (< 3s), elapsed timer from Request #1 must NOT reappear prematurely
    await expect(frame.locator('.js-elapsed-timer')).toHaveCount(0);

    // Release held requests and confirm clean 200 completion
    tessra.server.releaseHeldRequests();
    await waitForResponseStatus(frame, /200/);
    await expect(frame.locator('.js-elapsed-timer')).toHaveCount(0);
  });
});
