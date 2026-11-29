import * as fs from 'fs';
import * as path from 'path';
import { test, expect } from '../fixtures';
import { clickSend, fillUrl, openBodyTab, openNewRequestPanel, waitForResponseStatus } from '../helpers/webview';

test.describe('E2E #31 Form-Data multipart integrity', () => {
  test('collects active text/file rows, excludes disabled/empty rows, and preserves row state across tabs', async ({ tessra }) => {
    const uploadDir = path.join(tessra.userDataDir, 'uploads');
    fs.mkdirSync(uploadDir, { recursive: true });
    const enabledFilePath = path.join(uploadDir, 'enabled.txt');
    const disabledFilePath = path.join(uploadDir, 'disabled.txt');
    fs.writeFileSync(enabledFilePath, 'enabled-file-payload', 'utf8');
    fs.writeFileSync(disabledFilePath, 'disabled-file-secret', 'utf8');

    const frame = await openNewRequestPanel(tessra.page);
    await frame.locator('[data-testid="request-method"]').selectOption('POST');
    await fillUrl(frame, `${tessra.baseUrl}/echo`);
    await openBodyTab(frame);
    await frame.locator('[data-testid="body-type"]').selectOption('formdata');

    const rows = frame.locator('.js-formdata-rows .formdata-row');

    // Row 0: enabled text field
    await frame.locator('.js-add-formdata-text').click();
    await rows.nth(0).locator('.js-formdata-key').fill('greeting');
    await rows.nth(0).locator('.js-formdata-value').fill('hello');

    // Row 1: disabled text field
    await frame.locator('.js-add-formdata-text').click();
    await rows.nth(1).locator('.js-formdata-key').fill('secretText');
    await rows.nth(1).locator('.js-formdata-value').fill('do-not-send');
    await rows.nth(1).locator('input[type="checkbox"]').uncheck();

    // Row 2: enabled file field
    await frame.locator('.js-add-formdata-file').click();
    await rows.nth(2).locator('.js-formdata-key').fill('attachment');
    await rows.nth(2).locator('.js-formdata-value').fill(enabledFilePath);
    await expect(rows.nth(2).locator('.js-formdata-file-chip')).toContainText('enabled.txt');

    // Row 3: disabled file field
    await frame.locator('.js-add-formdata-file').click();
    await rows.nth(3).locator('.js-formdata-key').fill('secretFile');
    await rows.nth(3).locator('.js-formdata-value').fill(disabledFilePath);
    await rows.nth(3).locator('input[type="checkbox"]').uncheck();

    // Row 4: completely empty row
    await frame.locator('.js-add-formdata-text').click();

    await expect(frame.locator('.js-formdata-summary')).toContainText('2 fields');
    await expect(frame.locator('.js-formdata-summary')).toContainText('1 file');
    await expect(frame.locator('.js-formdata-summary')).toContainText('1 text');

    const originalRowIds = await rows.evaluateAll((els) =>
      els.slice(0, 4).map((el) => (el as HTMLElement).dataset.rowId || '')
    );
    expect(originalRowIds.every((id) => id.length > 0)).toBe(true);
    expect(new Set(originalRowIds).size).toBe(4);

    tessra.server.clearRequests();
    await clickSend(frame);
    const received = await tessra.server.waitForRequest((r) => r.pathname === '/echo' && r.method === 'POST');
    await waitForResponseStatus(frame, /200/);

    expect(String(received.headers['content-type'] || '')).toMatch(/^multipart\/form-data;\s*boundary=/i);
    expect(received.body).toContain('name="greeting"');
    expect(received.body).toContain('hello');
    expect(received.body).toContain('name="attachment"; filename="enabled.txt"');
    expect(received.body).toContain('enabled-file-payload');

    expect(received.body).not.toContain('secretText');
    expect(received.body).not.toContain('do-not-send');
    expect(received.body).not.toContain('secretFile');
    expect(received.body).not.toContain('disabled-file-secret');
    expect(received.body).not.toContain('disabled.txt');

    // Switch to a second tab and back; empty row is pruned while the 4 populated rows keep IDs & states.
    await frame.locator('#addTabBtn').click();
    await frame.locator('#tabBar .req-tab').first().click();
    await openBodyTab(frame);

    const restoredRows = frame.locator('.js-formdata-rows .formdata-row');
    await expect(restoredRows).toHaveCount(4);
    await expect(restoredRows.nth(0).locator('input[type="checkbox"]')).toBeChecked();
    await expect(restoredRows.nth(1).locator('input[type="checkbox"]')).not.toBeChecked();
    await expect(restoredRows.nth(2).locator('input[type="checkbox"]')).toBeChecked();
    await expect(restoredRows.nth(3).locator('input[type="checkbox"]')).not.toBeChecked();

    const restoredRowIds = await restoredRows.evaluateAll((els) =>
      els.map((el) => (el as HTMLElement).dataset.rowId || '')
    );
    expect(restoredRowIds).toEqual(originalRowIds);

    // Body conversion: formdata -> json rejects while an enabled file row exists.
    await frame.locator('[data-testid="body-type"]').selectOption('json');
    await frame.locator('[data-testid="body-convert-confirm"]').click();
    await expect(frame.locator('[data-testid="body-type"]')).toHaveValue('formdata');
  });

  test('executes saved multipart request in Collection Runner without leaking disabled fields or files', async ({ tessra }) => {
    const uploadDir = path.join(tessra.userDataDir, 'uploads-runner');
    fs.mkdirSync(uploadDir, { recursive: true });
    const activeFile = path.join(uploadDir, 'runner-active.txt');
    const disabledFile = path.join(uploadDir, 'runner-disabled.txt');
    fs.writeFileSync(activeFile, 'runner-active-bytes', 'utf8');
    fs.writeFileSync(disabledFile, 'runner-secret-bytes', 'utf8');

    const storageRoot = path.join(tessra.userDataDir, 'User', 'globalStorage', 'frozenvoice.tessra');
    const collectionsPath = path.join(storageRoot, 'collections.json');
    const collections = JSON.parse(fs.readFileSync(collectionsPath, 'utf8'));
    collections.push({
      id: 'col-multipart-runner',
      name: 'Multipart Runner',
      items: [
        {
          id: 'req-mp-runner',
          type: 'request',
          name: 'POST Multipart Echo',
          request: {
            id: 'req-mp-runner',
            name: 'POST Multipart Echo',
            method: 'POST',
            url: '{{baseUrl}}/echo',
            headers: [],
            params: [],
            body: '',
            bodyType: 'formdata',
            formData: [
              { id: 'fd_1', key: 'activeText', value: 'visible', enabled: true, type: 'text' },
              { id: 'fd_2', key: 'disabledText', value: 'hidden-text', enabled: false, type: 'text' },
              { id: 'fd_3', key: 'activeFile', value: activeFile, enabled: true, type: 'file' },
              { id: 'fd_4', key: 'disabledFile', value: disabledFile, enabled: false, type: 'file' },
            ],
            auth: { type: 'none' },
          },
        },
      ],
    });
    fs.writeFileSync(collectionsPath, JSON.stringify(collections, null, 2), 'utf8');

    await tessra.page.reload({ waitUntil: 'domcontentloaded' });
    const { runCollectionFromSidebar } = await import('../helpers/webview');
    const runnerFrame = await runCollectionFromSidebar(tessra.page, 'Multipart Runner');

    tessra.server.clearRequests();
    await runnerFrame.locator('[data-testid="runner-start"]').click();
    const received = await tessra.server.waitForRequest((r) => r.pathname === '/echo' && r.method === 'POST');
    expect(received.body).toContain('name="activeText"');
    expect(received.body).toContain('visible');
    expect(received.body).toContain('name="activeFile"; filename="runner-active.txt"');
    expect(received.body).toContain('runner-active-bytes');
    expect(received.body).not.toContain('disabledText');
    expect(received.body).not.toContain('hidden-text');
    expect(received.body).not.toContain('disabledFile');
    expect(received.body).not.toContain('runner-secret-bytes');
  });
});
