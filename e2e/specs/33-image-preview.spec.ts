import * as http from 'http';
import { test, expect } from '../fixtures';
import { openNewRequestPanel, fillUrl, clickSend } from '../helpers/webview';

const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
);

test.describe('E2E #33 Safe Raster Image Preview', () => {
  test('renders verified PNG responses inside Preview tab and rejects spoofed SVG responses', async ({ tessra }) => {
    const server = http.createServer((req, res) => {
      if (req.url === '/pixel.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(VALID_1X1_PNG);
        return;
      }
      if (req.url === '/fake.png') {
        res.writeHead(202, { 'Content-Type': 'image/png' });
        res.end('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    try {
      const frame = await openNewRequestPanel(tessra.page);
      await fillUrl(frame, `http://127.0.0.1:${port}/pixel.png`);
      await clickSend(frame);

      await expect(frame.getByTestId('response-image-preview')).toBeVisible({ timeout: 15000 });
      const img = frame.getByTestId('response-image-el');
      await expect(img).toBeVisible();
      const src = await img.getAttribute('src');
      expect(src).toMatch(/^data:image\/png;base64,/);
      expect(await img.evaluate(async (element: HTMLImageElement) => {
        await element.decode();
        return [element.naturalWidth, element.naturalHeight];
      })).toEqual([1, 1]);

      // Verify Body tab still accessible with binary message intact
      await frame.locator('.js-res-tabs .tab[data-tab="resBody"]').click();
      await expect(frame.getByTestId('response-body')).toBeVisible();

      // Now request spoofed SVG claiming image/png -> no Preview tab should appear
      await fillUrl(frame, `http://127.0.0.1:${port}/fake.png`);
      await clickSend(frame);

      await expect(frame.getByTestId('response-status')).toHaveText(/202/, { timeout: 15000 });
      await expect(frame.locator('.js-res-tabs .tab[data-tab="resPreview"]')).toHaveCount(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
