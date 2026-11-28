import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distPath = path.resolve(__dirname, '../dist');
const fixtureHtml = fs.readFileSync(path.resolve(__dirname, 'fixtures/store.html'), 'utf8');

function startFixtureServer(): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fixtureHtml);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 4179;
      resolve({
        url: `http://127.0.0.1:${port}/product/oversized-poplin-shirt`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

test('Atelier 3D MV3 extension renders 3D studio, saves lookbook, and captures mocked store item', async () => {
  const fixture = await startFixtureServer();
  const customExec = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

  const context = await chromium.launchPersistentContext('', {
    ...(customExec ? { executablePath: customExec } : { channel: 'chromium' }),
    headless: false,
    args: [
      '--headless=new',
      `--disable-extensions-except=${distPath}`,
      `--load-extension=${distPath}`,
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--no-sandbox',
    ],
  });

  try {
    // 1. Wait for MV3 background service worker and resolve extension ID
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    }
    const extensionId = new URL(sw.url()).host;

    // 2. Intercept Gemini API calls at the BrowserContext level (intercepts Service Worker fetches!)
    await context.route('https://generativelanguage.googleapis.com/**', async (route) => {
      const mockedExtraction = {
        brand: 'Maison Fixture',
        title: 'Oversized Poplin Shirt',
        priceAmount: 185,
        priceCurrency: 'USD',
        category: 'top',
        subType: 'shirt',
        fitIntent: 'oversized',
        neckline: 'collar',
        sleeveStyle: 'long',
        fabric: 'cotton',
        primaryHex: '#dde6f0',
        secondaryHex: null,
        liningHex: null,
        patternType: 'solid',
        bestFlatLayImageIndex: null,
        bestBackImageIndex: null,
        bestSwatchImageIndex: null,
        swatchCropHint: null,
        measurementSource: 'exact_garment',
        detectedUnit: 'cm',
        widthMeasurementMode: 'flat_lay_half',
        sleeveMeasureStyle: 'seam_to_cuff',
        sizes: [
          {
            sizeLabel: 'S',
            chestGarment: 56,
            waistGarment: null,
            hipGarment: null,
            shoulder: 49,
            length: 71,
            sleeveLength: 60,
            bicepGarment: null,
            cuffGarment: null,
            rise: null,
            inseam: null,
            thighGarment: null,
            kneeGarment: null,
            hemWidth: null,
            bodyChestMin: null,
            bodyChestMax: null,
            bodyWaistMin: null,
            bodyWaistMax: null,
            bodyHipMin: null,
            bodyHipMax: null,
          },
          {
            sizeLabel: 'M',
            chestGarment: 60,
            waistGarment: null,
            hipGarment: null,
            shoulder: 51,
            length: 74,
            sleeveLength: 62,
            bicepGarment: null,
            cuffGarment: null,
            rise: null,
            inseam: null,
            thighGarment: null,
            kneeGarment: null,
            hemWidth: null,
            bodyChestMin: null,
            bodyChestMax: null,
            bodyWaistMin: null,
            bodyWaistMax: null,
            bodyHipMin: null,
            bodyHipMax: null,
          },
        ],
      };

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify(mockedExtraction) }],
              },
            },
          ],
        }),
      });
    });

    // 3. Open the golden store fixture page in Tab 1
    const storePage = await context.newPage();
    await storePage.goto(fixture.url, { waitUntil: 'domcontentloaded' });

    // 4. Open the Extension Side Panel in Tab 2
    const panel = await context.newPage();
    const consoleErrors: string[] = [];
    panel.on('pageerror', (err) => consoleErrors.push(err.message));

    await panel.goto(`chrome-extension://${extensionId}/src/sidepanel/index.html`, {
      waitUntil: 'domcontentloaded',
    });

    // Verify 3D WebGL canvas mounts cleanly
    await expect(panel.getByTestId('viewport-3d')).toBeVisible();
    await expect(panel.locator('canvas')).toBeVisible({ timeout: 10_000 });

    // Adjust body slider & switch to Fit tab to test Tuck & Fit Heatmap
    await panel.getByTestId('tab-body').click();
    await expect(panel.getByTestId('body-slider-chestCm')).toBeVisible();

    await panel.getByTestId('tab-fit').click();
    await panel.getByTestId('toggle-heatmap-btn').click();
    await panel.getByTestId('toggle-tuck-btn').click();

    // Save Lookbook & verify persistence across reload
    await panel.getByTestId('tab-lookbook').click();
    await panel.getByTestId('lookbook-name-input').fill('E2E Studio Look');
    await panel.getByTestId('save-look-btn').click();
    await expect(panel.getByText('E2E Studio Look', { exact: true })).toBeVisible();

    await panel.reload({ waitUntil: 'domcontentloaded' });
    await panel.getByTestId('tab-lookbook').click();
    await expect(panel.getByText('E2E Studio Look', { exact: true })).toBeVisible();

    // Configure BYOK key in Settings & run full Capture Item flow through Background SW!
    await panel.getByTestId('open-settings-btn').click();
    await panel.getByTestId('settings-api-key-input').fill('test-gemini-key');
    await panel.getByTestId('settings-save-btn').click();

    await panel.getByTestId('capture-item-btn').click();
    await expect(panel.getByText('Oversized Poplin Shirt', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(panel.getByText('Exact Garment Spec', { exact: true })).toBeVisible();

    if (process.env.E2E_SCREENSHOT_PATH) {
      await panel.setViewportSize({ width: 440, height: 860 });
      await panel.waitForTimeout(400);
      await panel.screenshot({ path: process.env.E2E_SCREENSHOT_PATH });
    }

    expect(consoleErrors).toEqual([]);
  } finally {
    await context.close();
    await fixture.close();
  }
});
