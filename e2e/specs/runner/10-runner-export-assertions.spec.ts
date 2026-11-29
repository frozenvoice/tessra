import * as fs from 'fs';
import * as path from 'path';
import { expect, test } from '../../fixtures';
import { fillUrl, openNewRequestPanel, runCollectionFromSidebar, setScriptEditors } from '../../helpers/webview';

test.describe('E2E #10 Collection Runner assertion breakdown & export controls', () => {
  test('renders per-assertion pass/fail details on click and exposes JSON/Markdown export actions after completion', async ({
    tessra,
  }) => {
    const frame = await openNewRequestPanel(tessra.page);
    await fillUrl(frame, `${tessra.server.baseUrl}/users?assertProbe=1`);

    await setScriptEditors(frame, {
      test: [
        'pm.test("returns 200", function () { pm.expect(pm.response.code).to.equal(200); });',
        'pm.test("fails intentionally", function () { pm.expect(pm.response.code).to.equal(201); });',
      ].join('\n'),
    });

    await frame.getByTestId('request-overflow').click();
    await frame.locator('.js-save').click();
    await tessra.page.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'E2E Runner' }).click();
    const nameInput = tessra.page.locator('.quick-input-widget .input');
    await nameInput.fill('GET Assert Breakdown Fixture');
    await nameInput.press('Enter');
    await expect(nameInput).not.toBeVisible();

    const storageRoot = path.join(tessra.userDataDir, 'User/globalStorage/frozenvoice.tessra');
    await expect.poll(() => {
      const cols = JSON.parse(fs.readFileSync(path.join(storageRoot, 'collections.json'), 'utf8'));
      const runnerCol = cols.find((c: { name: string }) => c.name === 'E2E Runner');
      return !!runnerCol?.items?.some((item: { name: string }) => item.name === 'GET Assert Breakdown Fixture');
    }).toBe(true);

    const runnerFrame = await runCollectionFromSidebar(tessra.page, 'E2E Runner', { skipNewRequest: true });
    await runnerFrame.getByTestId('runner-clear-selection').click();
    await runnerFrame.locator('.runner-request-row', { hasText: 'GET Assert Breakdown Fixture' })
      .locator('[data-testid="runner-request-check"]')
      .check();

    await runnerFrame.getByTestId('runner-start').click();
    await expect(runnerFrame.getByTestId('runner-failed')).toHaveText('1', { timeout: 60000 });
    await expect(runnerFrame.getByTestId('runner-export-json')).toBeVisible();
    await expect(runnerFrame.getByTestId('runner-export-md')).toBeVisible();
    await expect(runnerFrame.getByTestId('runner-row-tests')).toHaveText('1/2');

    await runnerFrame.locator('.runner-row').first().click();
    const detail = runnerFrame.getByTestId('runner-detail');
    await expect(detail).toBeVisible();
    await expect(runnerFrame.getByTestId('runner-detail-error')).toContainText('Tests failed: 1');
    const assertions = runnerFrame.getByTestId('runner-assertion-row');
    await expect(assertions).toHaveCount(2);
    await expect(assertions.nth(0)).toContainText('returns 200');
    await expect(assertions.nth(1)).toContainText('fails intentionally');

    await runnerFrame.getByTestId('runner-close').click();
  });
});
