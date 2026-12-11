import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { chromium, expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distPath = path.resolve(__dirname, '../dist');
const fixtureHtml = fs.readFileSync(path.resolve(__dirname, 'fixtures/store.html'), 'utf8');

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/**
 * Generates a real valid 240x280 RGB PNG (> 2 KB) depicting a crisp striped blue shirt
 * on a white studio backdrop so image fetching, transcoding, IDB blobs, and thumbnails execute for real.
 */
function createSyntheticProductPng(width = 240, height = 280): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const inTorso = x >= 55 && x <= 185 && y >= 32 && y <= 248;
      const inSleeves = x >= 18 && x <= 222 && y >= 42 && y <= 106;
      const idx = rowStart + 1 + x * 3;
      if (inTorso || inSleeves) {
        const stripe = ((x + Math.floor(y / 6)) % 12) < 4 ? 18 : 0;
        const noise = ((x * 37 + y * 17) % 11) - 5;
        raw[idx] = Math.min(255, Math.max(0, 178 + stripe + noise));
        raw[idx + 1] = Math.min(255, Math.max(0, 198 + stripe + noise));
        raw[idx + 2] = Math.min(255, Math.max(0, 224 + stripe + noise));
      } else {
        raw[idx] = 250;
        raw[idx + 1] = 250;
        raw[idx + 2] = 250;
      }
    }
  }

  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const PRODUCT_PNG = createSyntheticProductPng();
const SIZE_GUIDE_IFRAME_HTML = `<!doctype html>
<html lang="en">
  <body>
    <table border="1">
      <tr><th>Size</th><th>Chest Width (cm)</th><th>Length (cm)</th></tr>
      <tr><td>XL</td><td>68</td><td>80</td></tr>
    </table>
  </body>
</html>`;

function startFixtureServer(): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url ?? '/').split('?')[0];
      if (reqPath === '/images/poplin-shirt.png') {
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': String(PRODUCT_PNG.length),
        });
        res.end(PRODUCT_PNG);
        return;
      }
      if (reqPath === '/size-guide-frame.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(SIZE_GUIDE_IFRAME_HTML);
        return;
      }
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

test('Atelier 3D MV3 extension captures real image, snaps size guide modal, toggles styling, persists lookbook, and cleans deleted slots with zero console errors', async () => {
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

    let captureImagePartCount = 0;
    let sizeGuideRequestSawModalText = false;
    let photorealRequestCount = 0;
    let photorealSawInputImages = false;
    let tripoUploadCount = 0;
    let tripoCreateCount = 0;
    let tripoPollCount = 0;
    const realGlbFixture = fs.readFileSync(
      path.resolve(process.cwd(), 'public/models/mannequin-neutral.glb'),
    );

    const emptyRow = (sizeLabel: string, overrides: Record<string, number | null>) => ({
      sizeLabel,
      chestGarment: null,
      waistGarment: null,
      hipGarment: null,
      shoulder: null,
      length: null,
      sleeveLength: null,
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
      ...overrides,
    });

    // 2a. Intercept Cloudflare Workers AI FLUX.2 Render Look requests
    await context.route('https://api.cloudflare.com/client/v4/accounts/**/ai/run/**', async (route) => {
      photorealRequestCount += 1;
      const bodyStr = route.request().postDataBuffer()?.toString('latin1') ?? '';
      photorealSawInputImages =
        bodyStr.includes('name="input_image_0"') && bodyStr.includes('name="input_image_1"');
      const mockPng = createSyntheticProductPng(96, 128).toString('base64');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          result: { image: mockPng },
        }),
      });
    });

    // 2a-ii. Intercept Tripo3D v3 Image-to-3D GLB endpoints + mock GLB CDN
    await context.route('https://openapi.tripo3d.ai/v3/**', async (route) => {
      const url = route.request().url();
      if (url.endsWith('/v3/files')) {
        tripoUploadCount += 1;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ data: { file_token: 'e2e_file_tok' } }),
        });
        return;
      }
      if (url.endsWith('/v3/generation/image-to-model')) {
        tripoCreateCount += 1;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ data: { task_id: 'e2e_task_1' } }),
        });
        return;
      }
      if (url.includes('/v3/tasks/e2e_task_1')) {
        tripoPollCount += 1;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: {
              status: 'success',
              progress: 100,
              output: { pbr_model: 'https://mock-tripo-cdn.example/look.glb' },
            },
          }),
        });
        return;
      }
      await route.abort();
    });

    await context.route('https://mock-tripo-cdn.example/look.glb', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'model/gltf-binary',
        body: realGlbFixture,
      });
    });

    // 2b. Intercept Gemini API calls at BrowserContext level (Capture & Size Guide Snap)
    await context.route('https://generativelanguage.googleapis.com/**', async (route) => {
      const reqBody = JSON.parse(route.request().postData() ?? '{}') as {
        contents?: Array<{ parts?: Array<{ text?: string; inlineData?: { mimeType?: string; data?: string } }> }>;
        generationConfig?: {
          responseSchema?: { properties?: Record<string, unknown> };
        };
      };
      const parts = reqBody.contents?.[0]?.parts ?? [];
      const promptText = parts.find((p) => typeof p.text === 'string')?.text ?? '';
      const imageParts = parts.filter((p) => Boolean(p.inlineData?.data));
      const isGarmentCapture = Boolean(reqBody.generationConfig?.responseSchema?.properties?.['brand']);

      if (isGarmentCapture) {
        captureImagePartCount = imageParts.length;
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
          bestFlatLayImageIndex: 0,
          bestBackImageIndex: null,
          bestSwatchImageIndex: 0,
          swatchCropHint: { x: 0.35, y: 0.35, w: 0.3, h: 0.3 },
          graphicDecalCropHint: null,
          measurementSource: 'exact_garment',
          detectedUnit: 'cm',
          widthMeasurementMode: 'flat_lay_half',
          sleeveMeasureStyle: 'seam_to_cuff',
          sizes: [
            emptyRow('S', { chestGarment: 56, shoulder: 49, length: 71, sleeveLength: 60 }),
            emptyRow('M', { chestGarment: 60, shoulder: 51, length: 74, sleeveLength: 62 }),
          ],
        };

        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(mockedExtraction) }] } }],
          }),
        });
        return;
      }

      // Step 2: SNAP_SIZE_GUIDE
      sizeGuideRequestSawModalText =
        promptText.includes('Detailed Garment Size Guide') && promptText.includes('XL');

      const mockedSizeGuide = {
        measurementSource: 'exact_garment',
        detectedUnit: 'cm',
        widthMeasurementMode: 'flat_lay_half',
        sleeveMeasureStyle: 'seam_to_cuff',
        sizes: [
          emptyRow('M', { waistGarment: 58 }),
          emptyRow('L', { chestGarment: 64, waistGarment: 62, length: 77 }),
          emptyRow('XL', { chestGarment: 68, waistGarment: 66, length: 80 }),
        ],
      };

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(mockedSizeGuide) }] } }],
        }),
      });
    });

    // 3. Open the golden store fixture page in Tab 1
    const storePage = await context.newPage();
    await storePage.goto(fixture.url, { waitUntil: 'load' });

    // 4. Open the Extension Side Panel in Tab 2 & capture BOTH pageerror and console.error
    const panel = await context.newPage();
    const consoleErrors: string[] = [];
    panel.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
    panel.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(`console.error: ${msg.text()}`);
      }
    });

    await panel.goto(`chrome-extension://${extensionId}/src/sidepanel/index.html`, {
      waitUntil: 'domcontentloaded',
    });

    // Verify 3D WebGL canvas mounts cleanly
    await expect(panel.getByTestId('viewport-3d')).toBeVisible();
    await expect(panel.locator('canvas')).toBeVisible({ timeout: 10_000 });

    // Configure BYOK Capture key + Free Cloudflare Workers AI Render + Tripo3D v3 Mesh credentials in Settings
    await panel.getByTestId('open-settings-btn').click();
    await panel.getByTestId('settings-api-key-input').fill('test-gemini-key');
    await panel.getByTestId('settings-render-cf-account-input').fill('cf-test-account-id');
    await panel.getByTestId('settings-render-api-key-input').fill('cf-test-token');
    await panel.getByTestId('settings-mesh3d-api-key-input').fill('tsk_e2e_tripo');
    await panel.getByTestId('settings-save-btn').click();

    // 5. Run full Capture Item flow with real fetched PNG product image
    await panel.getByTestId('capture-item-btn').click();
    await expect(panel.getByText('Oversized Poplin Shirt', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(panel.getByText('Exact Garment Spec', { exact: true })).toBeVisible();
    expect(captureImagePartCount).toBeGreaterThanOrEqual(1);

    // Verify extraction notes are rendered in Fit Inspector
    await expect(panel.getByTestId('garment-notes-list')).toBeVisible();

    // Verify real image thumbnail renders in Wardrobe Drawer (loaded from IDB blob)
    await panel.getByTestId('tab-wardrobe').click();
    const capturedCard = panel.locator('[data-testid^="wardrobe-item-"]', {
      hasText: 'Oversized Poplin Shirt',
    });
    await expect(capturedCard).toBeVisible();
    const capturedThumb = capturedCard.locator('img[data-testid^="wardrobe-thumb-"]');
    await expect(capturedThumb).toBeVisible({ timeout: 5_000 });
    const thumbNaturalWidth = await capturedThumb.evaluate((el: HTMLImageElement) => el.naturalWidth);
    expect(thumbNaturalWidth).toBeGreaterThan(0);

    // 6. Toggle Tuck ON & 1-click Solid PBR / Photo Swatch toggle, then open Size Guide modal & click Snap Guide
    await panel.getByTestId('tab-fit').click();
    await panel.getByTestId('toggle-tuck-btn').click();
    await expect(panel.getByTestId('toggle-tuck-btn')).toHaveText('Tucked In');
    const texBtn = panel.getByTestId('toggle-solid-texture-btn');
    await expect(texBtn).toBeVisible();
    const initialTexLabel = (await texBtn.textContent())?.trim();
    const flippedTexLabel =
      initialTexLabel === 'Texture: Solid PBR' ? 'Texture: Photo Swatch' : 'Texture: Solid PBR';
    await texBtn.click();
    await expect(texBtn).toHaveText(flippedTexLabel);
    await texBtn.click();
    await expect(texBtn).toHaveText(initialTexLabel ?? 'Texture: Photo Swatch');
    await expect(panel.getByTestId('size-pill-XL')).toHaveCount(0);

    await storePage.locator('#open-size-guide-btn').click();
    await expect(storePage.locator('#size-guide-modal')).toBeVisible();

    await panel.bringToFront();
    await panel.getByTestId('snap-size-guide-btn').click();

    // Verify merged size rows (original S preserved + new L & XL merged) and tucked toggle preserved!
    await expect(panel.getByTestId('size-pill-XL')).toBeVisible({ timeout: 15_000 });
    await expect(panel.getByTestId('size-pill-S')).toBeVisible();
    await expect(panel.getByTestId('size-pill-M')).toBeVisible();
    await expect(panel.getByTestId('size-pill-L')).toBeVisible();
    await expect(panel.getByTestId('toggle-tuck-btn')).toHaveText('Tucked In');
    expect(sizeGuideRequestSawModalText).toBe(true);

    // 7. Switch sizes & verify Manual Swatch Crop editor renders with source preview
    await panel.getByTestId('size-pill-XL').click();
    await panel.getByTestId('size-pill-L').click();
    await panel.getByTestId('toggle-overrides-btn').click();
    await expect(panel.getByTestId('manual-swatch-crop-editor')).toBeVisible();
    await expect(panel.getByTestId('crop-overlay-rect')).toBeVisible();

    // 8. Toggle Outerwear open-front styling & Fit Heatmap
    await panel.getByTestId('slot-pill-outerwear').click();
    await expect(panel.getByTestId('toggle-open-front-btn')).toHaveText('Open Front (Lined)');
    await panel.getByTestId('toggle-open-front-btn').click();
    await expect(panel.getByTestId('toggle-open-front-btn')).toHaveText('Closed Front');
    await panel.getByTestId('toggle-open-front-btn').click();
    await expect(panel.getByTestId('toggle-open-front-btn')).toHaveText('Open Front (Lined)');
    await panel.getByTestId('toggle-heatmap-btn').click();

    // 9. Adjust a body slider in Body tab
    await panel.getByTestId('tab-body').click();
    const chestSlider = panel.getByTestId('body-slider-chestCm');
    await expect(chestSlider).toBeVisible();
    await chestSlider.fill('102');
    await expect(panel.getByText('102.0 cm')).toBeVisible();

    // 9.5. Trigger Fit-Locked Photoreal "Render Look" via Cloudflare Workers AI FLUX.2, verify overlay + cache hit
    await panel.getByTestId('render-look-btn').click();
    await expect(panel.getByTestId('photoreal-overlay')).toBeVisible({ timeout: 15_000 });
    await expect(panel.getByTestId('photoreal-render-image')).toBeVisible();
    expect(photorealRequestCount).toBe(1);
    expect(photorealSawInputImages).toBe(true);
    await panel.getByTestId('photoreal-wipe-slider').fill('50');
    await panel.getByTestId('photoreal-contour-btn').click();
    await expect(panel.getByTestId('fit-contour-ghost')).toBeVisible();
    await panel.getByTestId('photoreal-close-btn').click();
    await expect(panel.getByTestId('photoreal-overlay')).toHaveCount(0);
    // Clicking Render Look again on the same outfit+angle must serve instantaneously from IndexedDB cache
    await panel.getByTestId('render-look-btn').click();
    await expect(panel.getByTestId('photoreal-cache-badge')).toBeVisible({ timeout: 5_000 });
    expect(photorealRequestCount).toBe(1);

    // 9.6. Convert Photoreal Render -> Interactive 360° AI 3D Mesh (.glb) via Tripo3D v3
    await panel.getByTestId('convert-to-3d-btn').click();
    await expect(panel.getByTestId('ai-mesh-badge')).toBeVisible({ timeout: 15_000 });
    await expect(panel.getByTestId('ai-mesh-badge')).toContainText('tripo');
    await expect(panel.getByTestId('download-ai-glb-btn')).toBeVisible();
    expect(tripoUploadCount).toBe(1);
    expect(tripoCreateCount).toBe(1);
    expect(tripoPollCount).toBe(1);
    // Return to live parametric 3D mannequin
    await panel.getByTestId('exit-ai-mesh-btn').click();
    await expect(panel.getByTestId('ai-mesh-badge')).toHaveCount(0);
    await expect(panel.getByTestId('render-look-btn')).toBeVisible();

    // 10. Save Lookbook, reload, and verify persistence
    await panel.getByTestId('tab-lookbook').click();
    await panel.getByTestId('lookbook-name-input').fill('E2E Studio Look');
    await panel.getByTestId('save-look-btn').click();
    const lookCard = panel.locator('[data-testid^="saved-look-"]', { hasText: 'E2E Studio Look' });
    await expect(lookCard).toBeVisible();
    await expect(lookCard).toContainText('Oversized Poplin Shirt');

    await panel.reload({ waitUntil: 'domcontentloaded' });
    await expect(panel.locator('canvas')).toBeVisible({ timeout: 10_000 });
    await panel.getByTestId('tab-lookbook').click();
    const reloadedLookCard = panel.locator('[data-testid^="saved-look-"]', {
      hasText: 'E2E Studio Look',
    });
    await expect(reloadedLookCard).toBeVisible();
    await expect(reloadedLookCard).toContainText('Oversized Poplin Shirt');

    // 11. Delete captured garment in Wardrobe and verify Lookbook slot reference is cleaned up
    await panel.getByTestId('tab-wardrobe').click();
    const cardToDelete = panel.locator('[data-testid^="wardrobe-item-"]', {
      hasText: 'Oversized Poplin Shirt',
    });
    await expect(cardToDelete).toBeVisible();
    await cardToDelete.locator('[data-testid^="delete-garment-"]').click();
    await expect(cardToDelete).toHaveCount(0);

    await panel.getByTestId('tab-lookbook').click();
    await expect(reloadedLookCard).toBeVisible();
    await expect(reloadedLookCard).not.toContainText('Oversized Poplin Shirt');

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
