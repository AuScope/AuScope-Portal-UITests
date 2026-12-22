import { test, expect, Page } from '@playwright/test';
import { defineConfig } from '@playwright/test';
//import path from 'path';
import knownLayers from "./dynamicData.json";
import pixelmatch from 'pixelmatch';
import * as fs from 'fs';
import { PNG } from 'pngjs';
import path from 'path';
import { detectMapFeaturesWithYolo } from './yoloDetector';

export default defineConfig({
  fullyParallel: true,
  // 0 means do not stop the suite on test failures
  maxFailures: 0,
  timeout: 50000, // Stops any test that takes longer than 30 seconds
  expect: {
    timeout: 10000, // Stops any assertion that takes longer than 5 seconds
  },
});

const portalUrl = 'https://auportal-dev.geoanalytics.group/';
//const portalUrl = 'https://portal.auscope.org.au/';
//const portalUrl = 'http://localhost:4200/';
//const fs = require('fs');
//const PNG = require('pngjs').PNG;
// Convert require to ESM imports here:

const NVCL_Boreholes2 = [
  { "NSW": "North Parkes - D2000 Drilling: DMNPDDH7" }
];
const NVCL_Boreholes = [
  { "state": "NSW", "name": "North Parkes - D2000 Drilling: DMNPDDH7", "scalar": "Grp2 ujCLST" },
  { "state": "SA", "name": "MSDP04", "scalar": "Grp1 uTSAS" },
  { "state": "WA", "name": "JLS14DD003", "scalar": "Grp2 uTSAS" },
  { "state": "VIC", "name": "South Cherry - Ardlethan Tin Mine: B1103", "scalar": "Min1 uTSAS" },
  { "state": "QLD", "name": "UOD FLINTON 1", "scalar": "" }, // has no scalar data
  { "state": "NT", "name": "Jamison 1", "scalar": "Grp3 uTSAT" },
  { "state": "TAS", "name": "GV1", "scalar": "Grp1 djCLST" },
  { "tate": "ACT", "name": "", "scalar": "" }
];


test.describe('API-Driven Tests', () => {

  test.describe.configure({ mode: 'parallel' });

  let sharedPage: Page;

  async function createPortalPage(browser: any): Promise<Page> {
    const page = await browser.newPage();

    await page.addInitScript(() => {
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        type: string,
        attrs?: any
      ) {
        if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
          attrs = { ...attrs, preserveDrawingBuffer: true };
        }
        return origGetContext.call(this, type, attrs);
      } as any;
    });

    if (process.env.CI) {
      await page.addInitScript(() => {
        const origRAF = window.requestAnimationFrame;
        window.requestAnimationFrame = function (cb: FrameRequestCallback) {
          return window.setTimeout(() => origRAF(cb), 100) as unknown as number;
        };
      });
    }

    await page.goto(portalUrl, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveTitle(/AuScope Discovery Portal/);
    await page.getByTitle('Open active layers').click();
    await page.getByRole('button', { name: 'Reset map view' }).click();
    await page.waitForTimeout(3000);
    return page;
  }

  test.beforeAll(async ({ browser }, testInfo) => {
    testInfo.setTimeout(90000);
    sharedPage = await createPortalPage(browser);
  });


  test.afterAll(async () => {
    await sharedPage?.close();
  });

  test.afterEach(async ({ browser }, testInfo) => {
    const workerId = testInfo.workerIndex;
    const tempFiles = [
      path.resolve(`img0-worker-${workerId}.png`),
      path.resolve(`img1-worker-${workerId}.png`),
      path.resolve(`diff-worker-${workerId}.png`),
      path.resolve(`diff_debug_target-worker-${workerId}.png`)
    ];

    if (testInfo.status !== testInfo.expectedStatus) {
      // On failure: save artifacts into ./test-failures/ before cleaning up worker files
      const failureDir = path.resolve('test-failures');
      fs.mkdirSync(failureDir, { recursive: true });

      const safeName = testInfo.title.replace(/[^a-zA-Z0-9_-]+/g, '_');
      const screenshotPath = path.join(failureDir, `${safeName}_FAILED.png`);

      if (sharedPage && !sharedPage.isClosed()) {
        // 1. Save pure Cesium canvas PNG into auscope_dataset/images/train/ for YOLO active learning
        const failCanvasBuf = await captureCesiumCanvas(sharedPage).catch(() => null);
        if (failCanvasBuf) {
          const trainDir = path.resolve('auscope_dataset/images/train');
          const labelPath = path.resolve(`auscope_dataset/labels/train/${safeName}.txt`);
          const jsonPath = path.join(trainDir, `${safeName}.json`);

          // Never overwrite an image that already has human-drawn annotations!
          if (!fs.existsSync(labelPath) && !fs.existsSync(jsonPath)) {
            fs.mkdirSync(trainDir, { recursive: true });
            fs.writeFileSync(path.join(trainDir, `${safeName}.png`), failCanvasBuf);
            console.log(`[ACTIVE LEARNING] Saved new failed canvas image to: auscope_dataset/images/train/${safeName}.png`);
          }
        }

        // 2. Save full-page browser screenshot for debugging
        await sharedPage.screenshot({ path: screenshotPath, fullPage: true, timeout: 5000 }).catch(() => { });
        await testInfo.attach('failure-screenshot', { path: screenshotPath, contentType: 'image/png' }).catch(() => { });
      }

      const workerDiffFile = path.resolve(`diff_debug_target-worker-${workerId}.png`);
      if (fs.existsSync(workerDiffFile)) {
        const savedDiffPath = path.join(failureDir, `${safeName}_DIFF_TARGET.png`);
        fs.copyFileSync(workerDiffFile, savedDiffPath);
        await testInfo.attach('crosshair-diff', { path: savedDiffPath, contentType: 'image/png' }).catch(() => { });
      }

      console.log(`[FAILURE ARTIFACT] Saved failure screenshot to: ${screenshotPath}`);

      // Close the broken/hung tab and create a fresh page so subsequent tests on this shard don't domino-fail
      await sharedPage?.close().catch(() => { });
      sharedPage = await createPortalPage(browser);
    }

    // Save ~1 in every 7 passing tests (up to 45 images) for YOLO training variety
    if (testInfo.status === 'passed') {
      const workerImg1 = path.resolve(`img1-worker-${workerId}.png`);
      if (fs.existsSync(workerImg1)) {
        const trainDir = path.resolve('auscope_dataset', 'images', 'train');
        fs.mkdirSync(trainDir, { recursive: true });
        const existingCount = fs.readdirSync(trainDir).length;
        if (existingCount < 45 && Math.random() < 0.15) {
          const safeName = testInfo.title.replace(/[^a-zA-Z0-9_-]+/g, '_');
          fs.copyFileSync(workerImg1, path.join(trainDir, `${safeName}.png`));
        }
      }
    }

    // Remove temporary worker PNGs after both passing and failing tests
    for (const filePath of tempFiles) {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    }

    if (process.env.CI) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  });



  // Shared helper that navigates, opens the layer, runs the layer check, and cleans up
  async function executeLayerWorkflow(
    page: Page,
    layerGroup: string,
    layerName: string,
    testName: string,
    borehole?: { state: string; name: string; scalar: string }
  ) {
    const startDate: Date = new Date();
    test.setTimeout(210_000); 
    
    await page.goto(portalUrl);
    await expect(page).toHaveTitle(/AuScope Discovery Portal/);

    await page.getByTitle('Open active layers').click();
    await page.getByRole('button', { name: 'Reset map view' }).click();
    await page.getByRole('combobox', { name: 'Enter search term here...' }).click();
    await page.waitForTimeout(4000);

    // Wait until the Cesium globe camera finishes settling (two consecutive frames match)
    let imgBuffer0: Buffer | undefined;
    const boxBaseline = await page.locator('.cesium-widget > canvas').boundingBox();
    if (!boxBaseline) {
      throw new Error('Unable to capture the baseline map screenshot.');
    }

    for (let settleAttempt = 0; settleAttempt < 6; settleAttempt++) {
      const snapA = await page.screenshot({ clip: boxBaseline });
      await page.waitForTimeout(1500);
      const snapB = await page.screenshot({ clip: boxBaseline });

      const pngA = PNG.sync.read(snapA);
      const pngB = PNG.sync.read(snapB);
      const settleDiff = new PNG({ width: pngA.width, height: pngA.height });
      const movingPixels = pixelmatch(pngA.data, pngB.data, settleDiff.data, pngA.width, pngA.height, { threshold: 0.02 });

      if (500 > movingPixels) {
        imgBuffer0 = snapB;
        break;
      }
      imgBuffer0 = snapB;
    }

    if (!imgBuffer0) {
      throw new Error('Unable to capture the baseline map screenshot.');
    }

    await page.getByRole('button', { name: 'Browse featured layers Browse' }).click();
    await page.getByText('Featured Layer Groups');

    await page.locator('a').filter({ hasText: layerGroup }).first().selectText();
    await page.locator('a').filter({ hasText: layerGroup }).first().click();

    const layerElement = page.locator('a').filter({ has: page.getByText(layerName, { exact: true }) });
    const layerCount = await layerElement.count();
    if (layerCount > 1) {
      console.log('found ' + layerCount + ' layers; will use the first!');
    }
    await page.locator('a').filter({ has: page.getByText(layerName, { exact: true }) }).first().selectText();
    await page.waitForTimeout(2 * 1000);

    const isLayerOk = await page
      .locator('a')
      .filter({ has: page.getByText('Add ' + layerName, { exact: true }) })
      .getByRole('button')
      .first()
      .isVisible();

    await page.waitForTimeout(2 * 1000);
    if (isLayerOk) {
      // Wait for Cesium's initial camera animation to finish before capturing baseline
      await page.waitForTimeout(3000);
      const preAddBox = await page.locator('.cesium-widget > canvas').boundingBox();
      const freshBaselineBuffer = await captureCesiumCanvas(page);

      await page.locator('a').filter({ hasText: 'Add ' + layerName }).getByRole('button').first().click({ force: true });
      await page.waitForTimeout(1500);

      // If adding the layer shifted the canvas box (e.g., Browse -> Active Layers drawer transition),
      // recapture the baseline before features finish streaming in
      const postAddBox = await page.locator('.cesium-widget > canvas').boundingBox();
      const boxShifted =
        preAddBox &&
        postAddBox &&
        (Math.abs(preAddBox.x - postAddBox.x) > 2 || Math.abs(preAddBox.width - postAddBox.width) > 2);

      const alignedBaselineBuffer = boxShifted ? await captureCesiumCanvas(page) : freshBaselineBuffer;

      if (borehole) {
        await testSingleNvclBorehole(page, borehole);
      } else {
        await checkForFeatures(page, alignedBaselineBuffer, testName);
      }

      // Re-open Active Layers sidebar if clicking the map collapsed it, then remove the layer
      const openActiveLayersBtn = page.getByTitle('Open active layers');
      if (await openActiveLayersBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
        await openActiveLayersBtn.click();
        await page.waitForTimeout(300);
      }

      const removeBtn = page.locator('div').filter({ hasText: layerName }).getByRole('button', { name: 'Remove layer' }).last();
      if (await removeBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await removeBtn.click({ force: true, timeout: 5000 });
      }
    } else {
      console.log(`[SKIP] Layer "${layerName}" is disabled/unavailable in the portal (no + Add button).`);
      test.skip(true, `Layer "${layerName}" is marked unavailable (🚫) in the portal UI.`);
      return;
    }


    const endDate: Date = new Date();
    const totalSeconds = Math.floor((endDate.getTime() - startDate.getTime()) / 1000);
    console.log('elapsed time: ' + totalSeconds + ' seconds');
  }

  let i = 0;
  knownLayers.forEach((layer) => {
    i++;

    const layerName = typeof layer?.name === 'string' ? layer.name : '';
    const layerGroup = typeof layer?.group === 'string' ? layer.group : '';
    if (!layerName || !layerGroup) {
      console.warn(`Skipping invalid layer entry at index ${i}: ${JSON.stringify(layer)}`);
      return;
    }

    if (layerGroup.startsWith('Boreholes') && layerName.startsWith('National Virtual Core Library V-2.0')) {
      // Create one independent test per populated NVCL state borehole
      for (const borehole of NVCL_Boreholes) {
        if (!borehole.name) continue; // Skips empty ACT record

        const boreholeTestName = `test ${i} (${borehole.state}): select ${layerGroup} - ${layerName} - ${borehole.name}`;
        test(boreholeTestName, async () => {
          await executeLayerWorkflow(sharedPage, layerGroup, layerName, boreholeTestName, borehole);
        });
      }
    } else {
      const testName = `test ${i}: select ${layerGroup} - ${layerName}`;
      test(testName, async () => {
        await executeLayerWorkflow(sharedPage, layerGroup, layerName, testName);
      });
    }
  });
});


async function testSingleNvclBorehole(
  page: Page,
  borehole: { state: string; name: string; scalar: string }
) {
  const { state, name, scalar } = borehole;
  const workerId = test.info().workerIndex;

  console.log(`NVCL Borehole Layer: ${state} - ${name} - ${scalar}`);

  await page
    .locator('fieldset')
    .filter({ hasText: 'Optional FiltersName Identifier Length (greater than) Length (less than)' })
    .locator('select')
    .selectOption('0: Object');

  // Capture clean pre-filter baseline in case slider transition lags
  const preFilterBox = await page.locator('.cesium-widget > canvas').boundingBox();
  //const preFilterBuf = preFilterBox ? await page.screenshot({ clip: preFilterBox }) : undefined;
  const preFilterBuf = await captureCesiumCanvas(page);

  await page.locator('#card-tab-content').first().locator('input[type="text"]').click();
  await page.locator('#card-tab-content').first().locator('input[type="text"]').fill(name);
  await page.getByText('Apply Filter').first().click();
  await page.waitForTimeout(3 * 1000);

  // Hide the feature to capture clean baseline (img0)
  console.log('Hiding feature to capture baseline...');
  const slider = page.getByRole('slider').last();
  await slider.fill('0');
  await slider.dispatchEvent('input');
  await slider.dispatchEvent('change');
  await page.waitForTimeout(2 * 1000);

  let imgBuffer0: Buffer | undefined;
  const boxBaseline = await page.locator('.cesium-widget > canvas').boundingBox();
  if (boxBaseline) {
    //imgBuffer0 = await page.screenshot({ clip: boxBaseline });
    imgBuffer0 = await captureCesiumCanvas(page);
  }
  if (!imgBuffer0) {
    throw new Error('Unable to capture baseline screenshot.');
  }
  const img0 = PNG.sync.read(imgBuffer0);
  fs.writeFileSync(`img0-worker-${workerId}.png`, PNG.sync.write(img0));

  // Reveal the feature to capture layer state (img1)
  console.log('Revealing feature to capture layer dot...');
  await slider.fill('100');
  await slider.dispatchEvent('input');
  await slider.dispatchEvent('change');
  await page.waitForTimeout(2 * 1000);

  const boxFeatures = await page.locator('.cesium-widget > canvas').boundingBox();
  if (!boxFeatures) {
    throw new Error('Unable to capture the map screenshot after applying the NVCL filter.');
  }

  const { width, height } = img0;
  let numDiffPixels = 0;
  let diff!: PNG;
  let latestImg1!: PNG;

  for (let attempt = 0; attempt < 10; attempt++) {
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => { });
    await page.waitForTimeout(1000);

    //const imgBuffer1 = await page.screenshot({ clip: boxFeatures });
    const imgBuffer1 = await captureCesiumCanvas(page);
    latestImg1 = PNG.sync.read(imgBuffer1);
    diff = new PNG({ width, height });

    numDiffPixels = pixelmatch(img0.data, latestImg1.data, diff.data, width, height, { threshold: 0.05 });
    if (numDiffPixels > 0) break;
  }

  // Fallback against pre-filter screenshot if slider lagged
  if (numDiffPixels === 0 && preFilterBuf) {
    const preImg = PNG.sync.read(preFilterBuf);
    //const curBuf = await page.screenshot({ clip: boxFeatures });
    const curBuf = await captureCesiumCanvas(page);
    latestImg1 = PNG.sync.read(curBuf);
    if (preImg.width === latestImg1.width && preImg.height === latestImg1.height) {
      diff = new PNG({ width, height });
      numDiffPixels = pixelmatch(preImg.data, latestImg1.data, diff.data, width, height, { threshold: 0.05 });
    }
  }

  console.log('numDiffPixels = ', numDiffPixels);
  if (numDiffPixels === 0) {
    console.log('No changes detected.');
    throw new Error(`No map changes detected after applying the NVCL filter for ${state} - ${name}.`);
  }

  fs.writeFileSync(`diff-worker-${workerId}.png`, PNG.sync.write(diff));
  fs.writeFileSync(`img1-worker-${workerId}.png`, PNG.sync.write(latestImg1));

  // Loop through diff buffer to find the bounding box of changes
  let minX = width, minY = height, maxX = 0, maxY = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (width * y + x) << 2;
      const isRed = diff.data[idx] === 255 && diff.data[idx + 1] === 0 && diff.data[idx + 2] === 0;

      if (isRed) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const changeCoordinates = {
    topLeft: { x: minX, y: minY },
    bottomRight: { x: maxX, y: maxY },
    width: maxX - minX,
    height: maxY - minY
  };
  console.log('Change Coordinates:', changeCoordinates);

  const box = await page.locator('.cesium-widget > canvas').boundingBox();
  if (!box) {
    throw new Error('Unable to determine the map canvas position.');
  }
  const devicePixelRatio = await page.evaluate(() => window.devicePixelRatio || 1);
  console.log(`Bounding box (x,y) (${box.x}, ${box.y}) , height(w,h) (${box.width}, ${box.height})`);

  const absoluteCentreX = box.x + box.width / 2;
  const absoluteCentreY = box.y + box.height / 2;

  const cssMinX = minX / devicePixelRatio;
  const cssMaxX = maxX / devicePixelRatio;
  const cssMinY = minY / devicePixelRatio;
  const cssMaxY = maxY / devicePixelRatio;

  const featureX = cssMinX + (cssMaxX - cssMinX) / 2;
  const featureY = cssMinY + (cssMaxY - cssMinY) / 2;

  const absoluteFeatureX = box.x + featureX;
  const absoluteFeatureY = box.y + featureY;

  console.log(`Corrected Absolute Drag: From (${absoluteFeatureX}, ${absoluteFeatureY}) To (${absoluteCentreX}, ${absoluteCentreY})`);

  await page.mouse.move(absoluteFeatureX, absoluteFeatureY);
  await page.waitForTimeout(150);
  await page.mouse.down();
  await page.waitForTimeout(150);
  await page.mouse.move(absoluteCentreX, absoluteCentreY, { steps: 7 });
  await page.waitForTimeout(200);
  await page.mouse.up();

  await page.waitForTimeout(2000);

  // Zoom steps
  const zoomButton = page.getByRole('button', { name: 'Zoom In' });
  for (let i = 0; i < 4; i++) {
    await zoomButton.click();
    await page.waitForTimeout(300);
  }
  await page.waitForTimeout(1500);

  const liveCanvasBox = await page.locator('.cesium-widget > canvas').boundingBox();
  if (!liveCanvasBox) throw new Error('Lost canvas context during zoom execution tracking.');

  const zoomedPoint = await locateFeatureCoordinates(page, liveCanvasBox, devicePixelRatio, name, 'zoomed');

  console.log(`Clicking precisely on shifted borehole at absolute coordinates: (${zoomedPoint.absoluteX}, ${zoomedPoint.absoluteY})`);
  await page.mouse.click(zoomedPoint.absoluteX, zoomedPoint.absoluteY);

  await page.waitForTimeout(2500);

  await page.getByRole('heading', { name: 'Feature Information' }).isVisible();

  if (!(await page.getByText("It looks like there aren't any results where you have clicked.").isVisible())) {
    console.log('Dialog(Feature Information).open');
    await featureInfo(page, scalar);
  } else {
    console.log('Dialog(Feature Information).no results...');
    await page.locator('div').filter({ hasText: 'Feature InformationTip: Drag' }).nth(5).getByRole('button', { name: 'Close' }).click();
    throw new Error(`No feature results found after clicking NVCL borehole ${state} - ${name}.`);
  }

  console.log(`NVCL Borehole Layer: ${state} - ${name} completed.`);
}


async function featureInfo(page: Page, scalar?: string) {
  console.log("featureInfo().Dialog(Feature Information).open(features found)");
  await page.waitForTimeout(5 * 1000);

  const imageButton = page.getByRole('button', { name: 'Image' });
  const hasImageButton = await imageButton.waitFor({ state: 'visible', timeout: 1500 })
    .then(() => true)
    .catch(() => false);

  if (hasImageButton) {
    await page.getByRole('button', { name: 'Image' }).click();
    await page.waitForTimeout(1 * 1000);
    const arrow = page.locator('.ng-arrow-wrapper');
    const hasArrow = await arrow.waitFor({ state: 'visible', timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    if (hasArrow) {

      await page.locator('.ng-arrow-wrapper').click(); // seems to need this to make image display and scalars work
      await page.waitForTimeout(1 * 1000);
      // await arrowWrapper.click();
      await page.waitForTimeout(200);
      await page.getByRole('button', { name: 'Scalar' }).click();
      await page.waitForTimeout(1 * 1000);
      if (scalar && (scalar?.length > 0)) {
        //await page.getByRole('row', { name: 'Grp1 uTSAS Definition' }).getByLabel('').check();
        await page.getByRole('row', { name: scalar }).getByLabel('').check();
        await page.locator('.ti-bar-chart-alt').click();
        await page.waitForTimeout(1 * 1000);
        await page.getByText('value').click();
        await page.getByText('scatter').click();
        await page.waitForTimeout(1 * 1000);
      }
    } else {
      console.log("WARNING: Image page failed to load");
    }
  } else {
    console.log("WARNING: No Image button found");
  }
  await page.getByRole('button', { name: 'Close' }).click();
  await page.waitForTimeout(1 * 1000);
}


/**
 * Universally scans the map canvas box by toggling feature opacity.
 * Returns absolute screen coordinates (CSS pixels) for clicking or dragging targets.
 */
async function locateFeatureCoordinates(
  page: Page,
  canvasBox: { x: number; y: number; width: number; height: number },
  devicePixelRatio: number,
  boreholeName: string,
  stageLabel: 'initial' | 'zoomed'
): Promise<{ absoluteX: number; absoluteY: number; minX: number; minY: number; maxX: number; maxY: number }> {

  // Establish flat viewport center as baseline fallback coordinates
  const absoluteCentreX = canvasBox.x + (canvasBox.width / 2);
  const absoluteCentreY = canvasBox.y + (canvasBox.height / 2);

  console.log(`Running ${stageLabel} canvas scan for: ${boreholeName}`);

  // 1. Capture clean baseline state image frame
  await page.getByRole('slider').fill('0');
  await page.waitForTimeout(600); // Settle opacity transition

  //const imgBuffer0 = await page.screenshot({ clip: canvasBox });
  const imgBuffer0 = await captureCesiumCanvas(page);
  const img0 = PNG.sync.read(imgBuffer0);

  // 2. Capture active layer feature frame
  await page.getByRole('slider').fill('100');
  await page.waitForTimeout(600); // Settle point visibility

  //const imgBuffer1 = await page.screenshot({ clip: canvasBox });
  const imgBuffer1 = await captureCesiumCanvas(page);
  const img1 = PNG.sync.read(imgBuffer1);
  const diff = new PNG({ width: img0.width, height: img0.height });

  // 3. Process image variation differences
  pixelmatch(
    img0.data,
    img1.data,
    diff.data,
    img0.width,
    img0.height,
    { threshold: stageLabel === 'zoomed' ? 0.1 : 0.2 } // High sensitivity tuning for zoomed views
  );

  // 4. Trace bounding coordinates of changed cluster pixels
  let minX = img0.width, minY = img0.height, maxX = 0, maxY = 0;
  for (let y = 0; y < img0.height; y++) {
    for (let x = 0; x < img0.width; x++) {
      const idx = (img0.width * y + x) << 2;
      const isRed = diff.data[idx] === 255 && diff.data[idx + 1] === 0 && diff.data[idx + 2] === 0;
      if (isRed) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // 5. Build coordinate profile
  if (minX === img0.width) {
    console.warn(`[WARN] Target features missed delta thresholds during ${stageLabel} scan.`);
    return {
      absoluteX: absoluteCentreX,
      absoluteY: absoluteCentreY,
      minX, minY, maxX, maxY
    };
  }

  // Convert raw hardware bitmap points down to Web CSS spatial targets
  const cssFeatureX = (minX + ((maxX - minX) / 2)) / devicePixelRatio;
  const cssFeatureY = (minY + ((maxY - minY) / 2)) / devicePixelRatio;

  return {
    absoluteX: canvasBox.x + cssFeatureX,
    absoluteY: canvasBox.y + cssFeatureY,
    minX, minY, maxX, maxY
  };
}

async function checkForFeatures(page: Page, imgBuffer0: Buffer<ArrayBufferLike>, testName: string) {
  const MAX_RETRIES = 12;
  let featuresFound = false;
  let retryCount = 0;
  const workerId = test.info().workerIndex;

  if (!imgBuffer0) {
    throw new Error('Baseline map screenshot is unavailable.');
  }

  const img0 = PNG.sync.read(imgBuffer0);
  fs.writeFileSync(`img0-worker-${workerId}.png`, PNG.sync.write(img0));

  while (!featuresFound && retryCount < MAX_RETRIES) {
    let imgBuffer1;
    const boxFeatures = await page.locator('.cesium-widget > canvas').boundingBox();
    if (boxFeatures) {
      //imgBuffer1 = await page.screenshot({ clip: boxFeatures });
      imgBuffer1 = await captureCesiumCanvas(page);
    }
    if (!imgBuffer1) {
      await page.waitForTimeout(1000);
      retryCount++;
      continue;
    }

    const img1 = PNG.sync.read(imgBuffer1);
    if (img1.width !== img0.width || img1.height !== img0.height) {
      await page.waitForTimeout(1000);
      retryCount++;
      continue;
    }

    const { width, height } = img0;
    const diff = new PNG({ width, height });

    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => { });

    pixelmatch(
      img0.data,
      img1.data,
      diff.data,
      width,
      height,
      { threshold: 0.02 }
    );

    // Count changed map pixels ONLY inside the active map region (excluding top search bar & right toolbar)
    const maxMapX = Math.floor(width * 0.90);
    const maxMapY = height - 35;
    let mapDiffPixels = 0;
    for (let y = 56; y < maxMapY; y++) {
      for (let x = 45; x < maxMapX; x++) {
        const idx = (width * y + x) << 2;
        if (diff.data[idx] === 255 && diff.data[idx + 2] === 0) {
          mapDiffPixels++;
        }
      }
    }

    fs.writeFileSync(`diff-worker-${workerId}.png`, PNG.sync.write(diff));
    fs.writeFileSync(`img1-worker-${workerId}.png`, PNG.sync.write(img1));

    if (mapDiffPixels < 3) {
      if (retryCount < MAX_RETRIES) {
        await page.waitForTimeout(1000);
        retryCount++;
        continue;
      } else {
        console.log('No map feature changes detected after ' + retryCount + ' tries.');
        throw new Error('Failed to find any features after loading the layer. ' + retryCount + ' tries.');
      }
    }

    featuresFound = true;
    await page.waitForTimeout(1000);

    console.log('Scanning canvas and opening feature info dialog...');

    const devicePixelRatio = await page.evaluate(() => window.devicePixelRatio || 1);
    const canvasBox = await page.locator('.cesium-widget > canvas').boundingBox();
    if (!canvasBox) {
      throw new Error('Lost tracking window reference profiles.');
    }

    // 1. Run fast pixel-diff Pass 1 first (< 80ms)
    const densestCluster = await getDensestFeatureCluster(
      page,
      canvasBox,
      devicePixelRatio,
      testName,
      imgBuffer0
    );

    // 2. Only invoke YOLO11n WASM inference (~25s on CI) when pixel-diff is noisy, tiny, or label-only
    const needsYolo =
      !densestCluster.found ||
      densestCluster.isLabelOnly ||
      densestCluster.nodeCount < 15 ||
      (densestCluster.totalRawNodes ?? 0) > 20000;

    let yoloDetections: Awaited<ReturnType<typeof detectMapFeaturesWithYolo>> = [];

    if (needsYolo) {
      const liveCanvasBuf = await captureCesiumCanvas(page);
      yoloDetections = await detectMapFeaturesWithYolo(liveCanvasBuf, canvasBox, 0.12);
      if (yoloDetections.length > 0) {
        console.log(
          `[YOLO11n] Detected ${yoloDetections.length} map feature(s). Top conf: ${(yoloDetections[0].conf * 100).toFixed(1)}%`
        );
      }
    }

    let activeDiffData: any = densestCluster.diffData;
    let isBillboardLayer = false;

    if (yoloDetections.length < 3) {
      if (densestCluster.found && densestCluster.isLabelOnly) {        console.log(`[TEST] Label-only view detected. Progressively zooming into left edge (${densestCluster.absoluteX}, ${densestCluster.absoluteY})...`);
        await page.mouse.move(densestCluster.absoluteX, densestCluster.absoluteY);

        let revealedFeatures = false;
        for (let zoomStep = 1; zoomStep <= 4; zoomStep++) {
          await page.mouse.wheel(0, -220);
          await page.waitForTimeout(1800);

          activeDiffData = await captureLayerDiff(page, canvasBox);
          if (activeDiffData.candidateSeeds.length > 0) {
            console.log(`[TEST] Features appeared after ${zoomStep} zoom step(s) (${activeDiffData.candidateSeeds.length} delta pixels).`);
            revealedFeatures = true;
            break;
          }
        }
        if (!revealedFeatures) {
          throw new Error(`FAIL: Layer "${testName}" only displayed a text label and no clickable features appeared after zooming into its left edge.`);
        }
      } else if (
        densestCluster.found &&
        (501 > densestCluster.nodeCount || (5001 > densestCluster.nodeCount && 15001 > (densestCluster.totalRawNodes ?? 0)))
      ) {
        // Probe how the layer responds to the opacity slider BEFORE zooming:
        // Cesium billboard/entity layers ignore the opacity slider (fewer than 30 delta pixels),
        // so skipping zoom preserves Pass 1's exact marker coordinates without camera drift.
        const opacityProbe = await captureLayerDiff(page, canvasBox);

        if (250 > opacityProbe.candidateSeeds.length && 2500 > (densestCluster.totalRawNodes ?? 0)) {
          console.log(`[TEST] Layer ignored opacity slider (${opacityProbe.candidateSeeds.length} pixels). Scanning map for compact billboard icons.`);
          isBillboardLayer = true;

          const liveBuf = await captureCesiumCanvas(page);
          const liveImg = PNG.sync.read(liveBuf);
          const liveDiff = new PNG({ width: liveImg.width, height: liveImg.height });
          const markerSeeds: Pixel[] = [];

          const minY = Math.round(105 * devicePixelRatio);
          const maxY = liveImg.height - Math.round(35 * devicePixelRatio);
          const minX = Math.round(145 * devicePixelRatio);
          const maxX = Math.floor(liveImg.width * 0.90);

          let y = minY;
          while (maxY >= y) {
            let x = minX;
            while (maxX >= x) {
              const idx = (liveImg.width * y + x) << 2;
              const r = liveImg.data[idx];
              const g = liveImg.data[idx + 1];
              const b = liveImg.data[idx + 2];

              const max = Math.max(r, g, b);
              const min = Math.min(r, g, b);
              const saturation = max === 0 ? 0 : (max - min) / max;
              const value = max / 255;

              // Exclude shallow cyan/turquoise ocean water (b > g with low red)
              const isShallowOcean = b > g && r <= 130 && saturation <= 0.72;
              const isVividMarker = !isShallowOcean && saturation > 0.52 && value > 0.60;
              // Pure white outer ring of circular station markers (SKIPPY, KIMBA98, SOC, SEAL)
              const isPureWhiteRing = r >= 245 && g >= 245 && b >= 245;

              if (isVividMarker || isPureWhiteRing) {
                markerSeeds.push({ x, y });
                liveDiff.data[idx] = 255;
                liveDiff.data[idx + 1] = 0;
                liveDiff.data[idx + 2] = 0;
                liveDiff.data[idx + 3] = 255;
              }
              x += 1;
            }
            y += 1;
          }

          activeDiffData = markerSeeds.length > 0
            ? { img0: liveImg, diff: liveDiff, candidateSeeds: markerSeeds }
            : opacityProbe;
        } else {
          console.log(`Zooming into feature cluster (${densestCluster.nodeCount} nodes) at (${densestCluster.absoluteX}, ${densestCluster.absoluteY})...`);
          await page.mouse.move(densestCluster.absoluteX, densestCluster.absoluteY);

          for (let z = 0; 2 > z; z++) {
            await page.mouse.wheel(0, -180);
            await page.waitForTimeout(300);
          }
          await page.waitForTimeout(2500);

          const zoomedDiff = await captureLayerDiff(page, canvasBox);
          activeDiffData = zoomedDiff.candidateSeeds.length > 29 ? zoomedDiff : opacityProbe;
        }
      } else if (densestCluster.found) {
        console.log(`Large polygon layer (${densestCluster.nodeCount} nodes). Skipping zoom and reusing Pass 1 diff.`);
      }
    }
    // Try up to 3 detected features using the cached diff data
    const MAX_CLICK_ATTEMPTS = 3;
    let validFeatureLoaded = false;

    const previousClicks: Array<{ x: number; y: number }> = [];

    for (let clickAttempt = 1; clickAttempt <= MAX_CLICK_ATTEMPTS; clickAttempt++) {
      const yoloPick = yoloDetections[clickAttempt - 1];
      const targetCoords = yoloPick
        ? { absoluteX: yoloPick.absoluteX, absoluteY: yoloPick.absoluteY }
        : clickAttempt === 1 && (densestCluster.isLabelOnly || isBillboardLayer)
          ? { absoluteX: densestCluster.absoluteX, absoluteY: densestCluster.absoluteY }
          : densestCluster.found
            ? await getRandomZoomedFeatureCoordinates(
              page,
              canvasBox,
              devicePixelRatio,
              testName,
              densestCluster,
              clickAttempt - 1,
              activeDiffData,
              isBillboardLayer
            )
            : { absoluteX: densestCluster.absoluteX, absoluteY: densestCluster.absoluteY };

      // If Pass 2 returned the exact same coordinate as a previous missed attempt, spiral-offset by ±6px
      const alreadyTried = previousClicks.some(
        (prev) => prev.x === targetCoords.absoluteX && prev.y === targetCoords.absoluteY
      );
      if (alreadyTried) {
        const offset = clickAttempt === 2 ? 6 : -6;
        targetCoords.absoluteX += offset;
        targetCoords.absoluteY += offset;
      }
      previousClicks.push({ x: targetCoords.absoluteX, y: targetCoords.absoluteY });

      console.log(`Attempt ${clickAttempt}/${MAX_CLICK_ATTEMPTS}: Clicking feature at (${targetCoords.absoluteX}, ${targetCoords.absoluteY})`);
      await page.mouse.click(targetCoords.absoluteX, targetCoords.absoluteY);
      await page.waitForTimeout(6000);

      const featureHeader = page.getByText('Feature Information', { exact: false }).first();
      const dialogOpened = await featureHeader.isVisible({ timeout: 7000 }).catch(() => false);
      const noResults = await page
        .getByText("aren't any results where you have clicked", { exact: false })
        .isVisible({ timeout: 1000 })
        .catch(() => false);

      if (dialogOpened && !noResults) {
        validFeatureLoaded = true;
        break;
      }

      // Close the empty "no results" dialog before trying the next feature
      if (dialogOpened) {
        const dialogContainer = featureHeader.locator('xpath=ancestor::*[self::div or self::section][.//button]');
        const closeBtn = dialogContainer
          .locator('button[aria-label*="Close" i], button[title*="Close" i], button.close, button:has-text("Close"), button:has-text("×")')
          .first();

        if (await closeBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
          await closeBtn.click({ force: true });
        } else {
          await page.keyboard.press('Escape');
        }
        await page.waitForTimeout(500);
      }

      if (yoloPick && clickAttempt === 1) {
        console.log(`[YOLO11n] Attempt 1 missed at (${targetCoords.absoluteX}, ${targetCoords.absoluteY}). Zooming into YOLO target and rescanning...`);
        await page.mouse.move(targetCoords.absoluteX, targetCoords.absoluteY);
        for (let z = 0; z < 2; z++) {
          await page.mouse.wheel(0, -180);
          await page.waitForTimeout(300);
        }
        await page.waitForTimeout(2000);
        const zoomedBuf = await captureCesiumCanvas(page);
        const zoomedYolo = await detectMapFeaturesWithYolo(zoomedBuf, canvasBox, 0.12);
        if (zoomedYolo.length > 0) {
          console.log(`[YOLO11n] Zoomed scan detected ${zoomedYolo.length} feature(s). Top conf: ${(zoomedYolo[0].conf * 100).toFixed(1)}%`);
          // Replace remaining attempts with the zoomed-in detections
          yoloDetections.splice(clickAttempt, yoloDetections.length - clickAttempt, ...zoomedYolo);
        }
      }

      console.log(`[WARN] Attempt ${clickAttempt} missed feature ("no results"). Retrying another point...`);
    }

    if (!validFeatureLoaded) {
      throw new Error(`FAIL: Could not hit a valid feature on "${testName}" after ${MAX_CLICK_ATTEMPTS} attempts.`);
    }

    // Verify and test CSV download if available for this layer
    const downloadButton = page.getByRole('button', { name: 'Download CSV' });
    const hasDownloadButton = await downloadButton
      .waitFor({ state: 'visible', timeout: 1500 })
      .then(() => true)
      .catch(() => false);

    if (hasDownloadButton) {
      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Download CSV' }).click({ force: true });
      const download = await downloadPromise;

      const failure = await download.failure();
      expect(failure).toBeNull();

      const suggestedFilename = download.suggestedFilename();
      console.log(`Downloaded file detected: ${suggestedFilename}`);
      expect(suggestedFilename).toContain('.csv');

      const localPath = test.info().outputPath(suggestedFilename);
      await download.saveAs(localPath);
      const fileExists = fs.existsSync(localPath);
      expect(fileExists).toBeTruthy();

      const fileStats = fs.statSync(localPath);
      expect(fileStats.size).toBeGreaterThan(0);
      console.log(`File verified on disk. Size: ${fileStats.size} bytes.`);
    } else {
      console.log('Download button not found. Skipping download verification.');
    }

    // Close the Feature Information dialog cleanly
    const featureHeader = page.getByText('Feature Information', { exact: false }).first();
    if (await featureHeader.isVisible({ timeout: 3000 }).catch(() => false)) {
      const dialogContainer = featureHeader.locator('xpath=ancestor::*[self::div or self::section][.//button]');
      const closeBtn = dialogContainer
        .locator('button[aria-label*="Close" i], button[title*="Close" i], button.close, button:has-text("Close"), button:has-text("×")')
        .first();

      if (await closeBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await closeBtn.click({ force: true, timeout: 3000 }).catch(() => page.keyboard.press('Escape'));
        console.log('Closed Feature Information dialog via button.');
      } else {
        await page.keyboard.press('Escape');
        console.log('Sent Escape key to close Feature Information dialog.');
      }
    }
  } // <-- Closes: while (!featuresFound && retryCount < MAX_RETRIES)

  if (featuresFound && retryCount > 0) {
    console.log('Features loaded after ' + retryCount + ' tries/seconds.');
  }
  if (!featuresFound) {
    throw new Error('Failed to find any features after loading the layer. ' + retryCount + ' tries.');
  }
} // <-- Closes: async function checkForFeatures(...)







type Pixel = { x: number; y: number };





interface LayerDiffData {
  img0: PNG;
  diff: PNG;
  candidateSeeds: Pixel[];
}
/**
 * Helper: Toggles the layer opacity slider (0 -> 100) to capture a clean diff.
 */
/**
 * Helper: Toggles the layer opacity slider (0 -> 100) to capture a clean diff,
 * with a direct feature-color fallback for Cesium billboard/WFS layers that ignore opacity.
 */
async function captureLayerDiff(
  page: Page,
  canvasBox: { x: number; y: number; width: number; height: number }
): Promise<LayerDiffData> {
  const openLayersBtn = page.getByTitle('Open active layers');
  if (await openLayersBtn.isVisible({ timeout: 500 }).catch(() => false)) {
    await openLayersBtn.click({ force: true });
    await page.waitForTimeout(300);
  }

  await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => { });

  const opacitySlider = page.getByRole('slider').last();
  await opacitySlider.fill('0', { force: true });
  await opacitySlider.dispatchEvent('input');
  await opacitySlider.dispatchEvent('change');
  await page.waitForTimeout(500);

  const imgBuffer0 = await captureCesiumCanvas(page);
  const img0 = PNG.sync.read(imgBuffer0);

  await opacitySlider.fill('100', { force: true });
  await opacitySlider.dispatchEvent('input');
  await opacitySlider.dispatchEvent('change');

  let diff!: PNG;
  let candidateSeeds: Pixel[] = [];
  let prevZoomCount = -1;

  for (let attempt = 0; attempt < 5; attempt++) {
    await page.waitForTimeout(attempt === 0 ? 600 : 400);

    const imgBuffer1 = await captureCesiumCanvas(page);
    const img1 = PNG.sync.read(imgBuffer1);
    diff = new PNG({ width: img0.width, height: img0.height });

    pixelmatch(img0.data, img1.data, diff.data, img0.width, img0.height, { threshold: 0.01 });

    candidateSeeds = [];
    for (let y = 80; y < img0.height - 45; y += 2) {
      for (let x = 45; x < img0.width - 45; x += 2) {
        const idx = (img0.width * y + x) << 2;
        if (diff.data[idx] === 255 && diff.data[idx + 2] === 0) {
          candidateSeeds.push({ x, y });
        }
      }
    }

    if (attempt >= 1 && candidateSeeds.length >= 15 && Math.abs(candidateSeeds.length - prevZoomCount) <= 5) {
      break;
    }
    prevZoomCount = candidateSeeds.length;
  }

  // Generic fallback for Cesium billboard/entity layers that ignore the opacity slider:
  if (candidateSeeds.length === 0) {
    const imgBuffer1 = await captureCesiumCanvas(page);
    const img1 = PNG.sync.read(imgBuffer1);
    const maxY = img1.height - 46;
    const maxX = img1.width - 46;
    let y = 80;
    while (maxY >= y) {
      let x = 45;
      while (maxX >= x) {
        const idx = (img1.width * y + x) << 2;
        const r = img1.data[idx];
        const g = img1.data[idx + 1];
        const b = img1.data[idx + 2];

        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const saturation = max === 0 ? 0 : (max - min) / max;
        const value = max / 255;

        const isHighSatMarker = saturation > 0.68 && value > 0.55;

        if (isHighSatMarker) {
          candidateSeeds.push({ x, y });
          diff.data[idx] = 255;
          diff.data[idx + 1] = 0;
          diff.data[idx + 2] = 0;
          diff.data[idx + 3] = 255;
        }
        x += 1;
      }
      y += 1;
    }
  }

  return { img0, diff, candidateSeeds };
}


async function diffAgainstBaseline(
  page: Page,
  canvasBox: { x: number; y: number; width: number; height: number },
  baselineBuffer: Buffer
): Promise<LayerDiffData> {
  await page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => { });
  await page.waitForTimeout(1000);

  const img0 = PNG.sync.read(baselineBuffer);
  //const imgBuffer1 = await page.screenshot({ clip: canvasBox });
  const imgBuffer1 = await captureCesiumCanvas(page);
  const img1 = PNG.sync.read(imgBuffer1);

  // If the Active Layers sidebar opened/resized and changed the canvas width,
  // fall back to captureLayerDiff so img0 and img1 have identical dimensions
  if (img0.width !== img1.width || img0.height !== img1.height) {
    console.log(`Canvas dimensions changed (${img0.width}x${img0.height} -> ${img1.width}x${img1.height}). Using live opacity diff.`);
    return await captureLayerDiff(page, canvasBox);
  }

  const diff = new PNG({ width: img0.width, height: img0.height });
  pixelmatch(img0.data, img1.data, diff.data, img0.width, img0.height, { threshold: 0.01 });

  const candidateSeeds: Pixel[] = [];
  const skipEdgeMargin = 45;

  for (let y = 5; y < img0.height - skipEdgeMargin; y += 2) {
    for (let x = skipEdgeMargin; x < img0.width - skipEdgeMargin; x += 2) {
      const idx = (img0.width * y + x) << 2;
      if (diff.data[idx] === 255 && diff.data[idx + 2] === 0) {
        candidateSeeds.push({ x, y });
      }
    }
  }

  // Fallback: If pixelmatch saw 0 diff (e.g., billboard layer with identical baseline),
  // scan img1 directly for the bright purple/magenta seismic station markers
  if (candidateSeeds.length < 20) {
    candidateSeeds.length = 0;
    for (let y = 56; y < img1.height - skipEdgeMargin; y += 2) {
      for (let x = skipEdgeMargin; x < img1.width - skipEdgeMargin; x += 2) {
        const idx = (img1.width * y + x) << 2;
        const r = img1.data[idx];
        const g = img1.data[idx + 1];
        const b = img1.data[idx + 2];

        const isPurpleMarker = r > 115 && g < 85 && b > 155;
        if (isPurpleMarker) {
          candidateSeeds.push({ x, y });
          // Paint synthetic red into diff so downstream core filters work seamlessly
          diff.data[idx] = 255;
          diff.data[idx + 1] = 0;
          diff.data[idx + 2] = 0;
          diff.data[idx + 3] = 255;
        }
      }
    }
  }
  // Only switch to live opacity diff if > 110,000 pixels changed AND the layer actually responds to the opacity slider
  if (candidateSeeds.length > 110000) {
    const liveDiff = await captureLayerDiff(page, canvasBox);
    if (liveDiff.candidateSeeds.length >= 250) {
      console.log(`Camera auto-zoomed (${candidateSeeds.length} delta nodes). Switching to live opacity diff at new view.`);
      return liveDiff;
    }
  }

  // Only run the synthetic color scan if pixelmatch saw virtually NO changes (< 5 pixels),
  // and preserve any real pixelmatch diff pixels instead of wiping them out!
  if (candidateSeeds.length < 15) {
    let y = 80;
    while (y <= img1.height - skipEdgeMargin) {
      let x = skipEdgeMargin;
      while (x <= img1.width - skipEdgeMargin) {
        const idx = (img1.width * y + x) << 2;
        const r = img1.data[idx];
        const g = img1.data[idx + 1];
        const b = img1.data[idx + 2];

        // Match bright purple/magenta markers AND thin magenta/orange tenement outlines
        const isPurpleOrMagenta = r > 115 && g <= 95 && b > 125;
        if (isPurpleOrMagenta) {
          candidateSeeds.push({ x, y });
          diff.data[idx] = 255;
          diff.data[idx + 1] = 0;
          diff.data[idx + 2] = 0;
          diff.data[idx + 3] = 255;
        }
        x += 1;
      }
      y += 1;
    }
  }

  return { img0, diff, candidateSeeds };
}



/**
 * PASS 1: Finds the densest solid non-label feature cluster, or detects label-only
 * scale-dependent layers and targets the left anchor edge of the label banner.
 */
async function getDensestFeatureCluster(
  page: Page,
  canvasBox: { x: number; y: number; width: number; height: number },
  devicePixelRatio: number,
  layerName: string,
  baselineBuffer: Buffer
): Promise<{
  absoluteX: number;
  absoluteY: number;
  found: boolean;
  isLabelOnly: boolean;
  nodeCount: number;
  totalRawNodes: number;
  diffData: LayerDiffData;
}> {
  console.log(`Pass 1: Finding densest feature cluster for "${layerName}"...`);
  const diffData = await diffAgainstBaseline(page, canvasBox, baselineBuffer);
  const { img0, diff, candidateSeeds } = diffData;

  if (candidateSeeds.length === 0) {
    console.log(`[WARN] Pass 1 found 0 changed pixels.`);
    return {
      absoluteX: canvasBox.x + canvasBox.width / 2,
      absoluteY: canvasBox.y + canvasBox.height / 2,
      found: false,
      isLabelOnly: false,
      nodeCount: 0,
      totalRawNodes: 0,
      diffData
    };
  }

  // The floating "Browse" button extends ~135px past the canvas left edge, and the top toolbar extends ~72px down
  const leftMarginPx = Math.round(155 * devicePixelRatio);
  const topMarginPx = Math.round(115 * devicePixelRatio);

  // Strip UI overlays and bottom status bar
  const bottomLimitPx = img0.height - Math.round(35 * devicePixelRatio);
  const mapSeeds = candidateSeeds.filter(seed => {
    if (seed.x <= leftMarginPx - 1 || seed.x >= img0.width * 0.90) return false;
    if (seed.y <= topMarginPx - 1 || seed.y >= bottomLimitPx) return false;
    return true;
  });


  if (mapSeeds.length === 0) {
    console.log(`[WARN] Pass 1 found 0 map pixels outside UI margins.`);
    return {
      absoluteX: canvasBox.x + canvasBox.width / 2,
      absoluteY: canvasBox.y + canvasBox.height / 2,
      found: false,
      isLabelOnly: false,
      nodeCount: 0,
      totalRawNodes: candidateSeeds.length,
      diffData
    };
  }

  const activeSeeds = mapSeeds;

  const stride = activeSeeds.length > 3000 ? Math.ceil(activeSeeds.length / 3000) : 1;
  const sampledSeeds = stride === 1 ? activeSeeds : activeSeeds.filter((_, idx) => idx % stride === 0);

  // Fast O(N) spatial grid clustering (cell size = 6px keeps icons separate from text banners)
  const cellSize = 3;
  const grid = new Map<string, number[]>();

  sampledSeeds.forEach((p, idx) => {
    const key = `${Math.floor(p.x / cellSize)},${Math.floor(p.y / cellSize)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key)!.push(idx);
  });

  const clusters: Pixel[][] = [];
  const visited = new Set<number>();

  for (let i = 0; i < sampledSeeds.length; i++) {
    if (visited.has(i)) continue;
    const cluster: Pixel[] = [];
    const queue: number[] = [i];
    visited.add(i);

    while (queue.length > 0) {
      const currIdx = queue.shift()!;
      const curr = sampledSeeds[currIdx];
      cluster.push(curr);

      const gx = Math.floor(curr.x / cellSize);
      const gy = Math.floor(curr.y / cellSize);

      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const bucket = grid.get(`${gx + dx},${gy + dy}`);
          if (!bucket) continue;
          for (const neighborIdx of bucket) {
            if (!visited.has(neighborIdx)) {
              const next = sampledSeeds[neighborIdx];
              if (Math.abs(curr.x - next.x) <= cellSize && Math.abs(curr.y - next.y) <= cellSize) {
                visited.add(neighborIdx);
                queue.push(neighborIdx);
              }
            }
          }
        }
      }
    }
    clusters.push(cluster);
  }

  // Separate real feature clusters from wide, flat text-banner clusters
  const nonBannerClusters: Pixel[][] = [];
  const bannerClusters: Pixel[][] = [];

  for (const cluster of clusters) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of cluster) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const w = maxX - minX + 1;
    const h = maxY - minY + 1;
    if (w > 95 && w / h > 3.0) {
      bannerClusters.push(cluster);
    } else {
      nonBannerClusters.push(cluster);
    }
  }

  // Case A: Only a text label is visible at national zoom (scale-dependent layer).
  // Return the LEFT EDGE of the label banner so checkForFeatures can zoom in there.
  if (nonBannerClusters.length === 0 && bannerClusters.length > 0) {
    bannerClusters.sort((a, b) => b.length - a.length);
    const labelCluster = bannerClusters.at(0)!;

    let minX = Infinity;
    let sumY = 0;
    for (const p of labelCluster) {
      if (p.x < minX) minX = p.x;
      sumY += p.y;
    }
    const anchorY = Math.round(sumY / labelCluster.length);
    const anchorX = Math.max(leftMarginPx, minX + 4);

    console.log(`Pass 1 detected label-only layer. Targeting label left edge at (${anchorX}, ${anchorY}) to zoom in...`);

    return {
      absoluteX: canvasBox.x + anchorX / devicePixelRatio,
      absoluteY: canvasBox.y + anchorY / devicePixelRatio,
      found: true,
      isLabelOnly: true,
      nodeCount: labelCluster.length,
      totalRawNodes: candidateSeeds.length,
      diffData
    };
  }

  // Case B: Prefer clusters with solid 6x6px icon/polygon cores so short text fragments
  // (< 160px wide) never beat actual circle/square markers
  const hasSolidCore = (cluster: Pixel[]): boolean => {
    for (let i = 0; i < cluster.length; i += 3) {
      const seed = cluster[i];
      let redCount = 0;
      let totalCount = 0;
      for (let dy = -3; dy <= 3; dy += 2) {
        for (let dx = -3; dx <= 3; dx += 2) {
          const cx = seed.x + dx;
          const cy = seed.y + dy;
          if (cx < 0 || cx >= img0.width || cy < 0 || cy >= img0.height) continue;
          totalCount++;
          const idx = (img0.width * cy + cx) << 2;
          if (diff.data[idx] === 255 && diff.data[idx + 1] === 0 && diff.data[idx + 2] === 0) {
            redCount++;
          }
        }
      }
      if (totalCount > 0 && redCount / totalCount >= 0.85) return true;
    }
    return false;
  };

  const solidClusters = nonBannerClusters.filter(hasSolidCore);
  const rankedClusters = solidClusters.length > 0 ? solidClusters : nonBannerClusters;
  rankedClusters.sort((a, b) => b.length - a.length);

  // Filter out 1–3 pixel noise specks; if no multi-pixel feature exists, report found: false
  const multiPixelClusters = rankedClusters.filter(c => c.length >= 4);
  if (multiPixelClusters.length === 0) {
    return {
      absoluteX: canvasBox.x + canvasBox.width / 2,
      absoluteY: canvasBox.y + canvasBox.height / 2,
      found: false,
      isLabelOnly: false,
      nodeCount: 0,
      totalRawNodes: candidateSeeds.length,
      diffData
    };
  }
  const densestCluster = multiPixelClusters.at(0)!;


  // Pick the pixel with the highest local neighbor density (dead center of the icon/feature)
  let bestPixel = densestCluster.at(0)!;
  let maxNeighbors = -1;
  const step = densestCluster.length > 300 ? Math.ceil(densestCluster.length / 300) : 1;

  for (let i = 0; i < densestCluster.length; i += step) {
    const candidate = densestCluster.at(i)!;
    let neighborCount = 0;
    for (let j = 0; j < densestCluster.length; j += step) {
      const other = densestCluster.at(j)!;
      if (Math.abs(candidate.x - other.x) <= 10 && Math.abs(candidate.y - other.y) <= 10) {
        neighborCount++;
      }
    }
    if (neighborCount > maxNeighbors) {
      maxNeighbors = neighborCount;
      bestPixel = candidate;
    }
  }

  console.log(`Pass 1 locked onto densest solid icon/cluster (${densestCluster.length} nodes) at (${bestPixel.x}, ${bestPixel.y}).`);

  return {
    absoluteX: canvasBox.x + bestPixel.x / devicePixelRatio,
    absoluteY: canvasBox.y + bestPixel.y / devicePixelRatio,
    found: true,
    isLabelOnly: false,
    nodeCount: densestCluster.length,
    totalRawNodes: candidateSeeds.length,
    diffData
  };
}







/**
 * PASS 2: Scans the view, strips UI overlays and horizontal label banners first,
 * detects polygons, points, or thin seismic lines, and selects the densest core pixel.
 */
async function getRandomZoomedFeatureCoordinates(
  page: Page,
  canvasBox: { x: number; y: number; width: number; height: number },
  devicePixelRatio: number,
  layerName: string,
  fallbackCoords: { absoluteX: number; absoluteY: number },
  attemptIndex: number = 0,
  cachedDiff?: LayerDiffData,
  isBillboardLayer: boolean = false
): Promise<{ absoluteX: number; absoluteY: number }> {
  console.log(`Pass 2: Scanning view for individual features on "${layerName}"...`);

  const { img0, diff, candidateSeeds } =
    cachedDiff && Array.isArray(cachedDiff.candidateSeeds)
      ? cachedDiff
      : await captureLayerDiff(page, canvasBox);

  console.log(`Pass 2 using ${candidateSeeds.length} raw delta pixels${cachedDiff ? ' (cached from Pass 1)' : ''}.`);

  // Subsample FIRST so pixel-walk filters run on at most ~2,500 points (< 20ms)
  const preStride = candidateSeeds.length > 2500 ? Math.ceil(candidateSeeds.length / 2500) : 1;
  const sampledSeeds =
    preStride === 1 ? candidateSeeds : candidateSeeds.filter((_, idx) => idx % preStride === 0);

  // The floating "Browse" button extends ~135px past the canvas left edge, and the top toolbar extends ~72px down
  const leftMarginPx = Math.round(145 * devicePixelRatio);
  const topMarginPx = Math.round(105 * devicePixelRatio);

  // 1. Exclude left sidebar, top search/toolbar strip, and bottom scale/coordinate bar
  const bottomLimitPx = img0.height - Math.round(35 * devicePixelRatio);
  const isCoveredByUI = (x: number, y: number): boolean => {
    if (x < leftMarginPx || x > img0.width * 0.90) return true;
    if (y < topMarginPx || y > bottomLimitPx) return true;
    return false;
  };

  // 2. Reject any pixel belonging to a wide, short horizontal label bar (even if it clips the right screen edge)
  const isInsideHorizontalLabelBar = (x: number, y: number): boolean => {
    // Fix 1: Only match actual red/yellow pixelmatch diff pixels (never white background terrain)
    const isBannerRowPixel = (px: number, py: number): boolean => {
      if (px < 0 || px >= img0.width || py < 0 || py >= img0.height) return false;
      const idx = (img0.width * py + px) << 2;
      return diff.data[idx] === 255 && diff.data[idx + 2] === 0;
    };

    let leftSpan = 0;
    let rightSpan = 0;
    let hitsRightEdge = false;

    for (let lx = x; lx >= 0; lx -= 4) {
      if (!isBannerRowPixel(lx, y) && !isBannerRowPixel(lx, y - 3) && !isBannerRowPixel(lx, y + 3)) break;
      leftSpan += 4;
      if (leftSpan > 260) break;
    }

    for (let rx = x; rx < img0.width; rx += 4) {
      if (!isBannerRowPixel(rx, y) && !isBannerRowPixel(rx, y - 3) && !isBannerRowPixel(rx, y + 3)) break;
      rightSpan += 4;
      if (rx >= img0.width - 8) hitsRightEdge = true;
      if (leftSpan + rightSpan > 260) break;
    }

    const totalWidth = leftSpan + rightSpan;
    if (totalWidth <= 95 && !(hitsRightEdge && totalWidth > 70)) return false;

    // Confirm it is a thin label strip (< 50px tall) rather than a tall state-wide polygon
    let upSpan = 0;
    let downSpan = 0;
    for (let uy = y; uy >= 0; uy -= 2) {
      const idx = (img0.width * uy + x) << 2;
      if (!(diff.data[idx] === 255 && diff.data[idx + 2] === 0)) break;
      upSpan += 2;
      if (upSpan + downSpan >= 50) return false;
    }
    for (let dy = y; dy < img0.height; dy += 2) {
      const idx = (img0.width * dy + x) << 2;
      if (!(diff.data[idx] === 255 && diff.data[idx + 2] === 0)) break;
      downSpan += 2;
      if (upSpan + downSpan >= 50) return false;
    }

    return true;
  };

  // 3. Measure uninterrupted vertical pure-red height (stops at yellow text or background)
  const getVerticalRedSpan = (x: number, y: number): number => {
    let up = 0;
    let down = 0;
    for (let uy = y; uy >= 0; uy -= 2) {
      const idx = (img0.width * uy + x) << 2;
      if (!(diff.data[idx] === 255 && diff.data[idx + 1] === 0 && diff.data[idx + 2] === 0)) break;
      up += 2;
    }
    for (let dy = y; dy < img0.height; dy += 2) {
      const idx = (img0.width * dy + x) << 2;
      if (!(diff.data[idx] === 255 && diff.data[idx + 1] === 0 && diff.data[idx + 2] === 0)) break;
      down += 2;
    }
    return up + down;
  };

  // Inside getRandomZoomedFeatureCoordinates (right after defining isCoveredByUI and isInsideHorizontalLabelBar):
  const fallbackPxX = Math.round((fallbackCoords.absoluteX - canvasBox.x) * devicePixelRatio);
  const fallbackPxY = Math.round((fallbackCoords.absoluteY - canvasBox.y) * devicePixelRatio);
  const maxRadiusPx = Math.round(140 * devicePixelRatio);
  // Only restrict Pass 2 to ±140px when Pass 1 locked onto a real multi-pixel cluster (>= 10 nodes)
  // rather than a 1-node corner noise pixel!
  const enforceRadius = !isBillboardLayer && cachedDiff && cachedDiff.candidateSeeds.length <= 15000;

  // Strip UI overlays and wide horizontal label bars FIRST
  const nonLabelSeeds = sampledSeeds.filter(seed => {
    if (isCoveredByUI(seed.x, seed.y)) return false;
    if (isInsideHorizontalLabelBar(seed.x, seed.y)) return false;
    if (enforceRadius && (Math.abs(seed.x - fallbackPxX) > maxRadiusPx || Math.abs(seed.y - fallbackPxY) > maxRadiusPx)) {
      return false;
    }
    return true;
  });

  if (nonLabelSeeds.length < 30) {
    console.log(`Only ${nonLabelSeeds.length} non-label pixels found. Running 1px fine scan for thin lines/points...`);
    const existingSeeds = [...nonLabelSeeds];
    const fineSeeds: Pixel[] = [];

    const maxY = Math.floor(img0.height * 0.90);
    for (let y = topMarginPx; y < maxY; y += 1) {
      for (let x = leftMarginPx; x < img0.width - 45; x += 1) {
        const idx = (img0.width * y + x) << 2;
        if (diff.data[idx] === 255 && diff.data[idx + 2] === 0) {
          if (!isInsideHorizontalLabelBar(x, y)) {
            fineSeeds.push({ x, y });
          }
        }
      }
    }

    // Only replace nonLabelSeeds if the 1px fine scan recovered MORE pixels
    if (fineSeeds.length > existingSeeds.length) {
      nonLabelSeeds.length = 0;
      nonLabelSeeds.push(...fineSeeds);
    }
    console.log(`Using ${nonLabelSeeds.length} non-label feature pixel(s).`);
  }

  // Check for solid 24x24px polygon blocks ONLY on the remaining non-label pixels
  const hasPolygonBlocks = nonLabelSeeds.some((seed, idx) => {
    if (idx % 10 !== 0) return false;
    for (let dy = -12; dy <= 12; dy += 4) {
      for (let dx = -12; dx <= 12; dx += 4) {
        const cx = seed.x + dx;
        const cy = seed.y + dy;
        if (cx < 0 || cx >= img0.width || cy < 0 || cy >= img0.height) return false;
        const i = (img0.width * cy + cx) << 2;
        if (!(diff.data[i] === 255 && diff.data[i + 1] === 0 && diff.data[i + 2] === 0)) return false;
      }
    }
    return true;
  });

  // Apply 6x6 solid core check ONLY if true polygons exist; otherwise keep thin seismic lines and points intact
  const featurePixels = hasPolygonBlocks
    ? nonLabelSeeds.filter(seed => {
      if (getVerticalRedSpan(seed.x, seed.y) < 26) return false;
      let redCount = 0;
      let totalCount = 0;
      for (let dy = -3; dy <= 3; dy += 2) {
        for (let dx = -3; dx <= 3; dx += 2) {
          const cx = seed.x + dx;
          const cy = seed.y + dy;
          if (cx < 0 || cx >= img0.width || cy < 0 || cy >= img0.height) return false;
          totalCount++;
          const idx = (img0.width * cy + cx) << 2;
          if (diff.data[idx] === 255 && diff.data[idx + 1] === 0 && diff.data[idx + 2] === 0) {
            redCount++;
          }
        }
      }
      return totalCount > 0 && redCount / totalCount >= 0.85;
    })
    : nonLabelSeeds;

  const pool = featurePixels.length > 0 ? featurePixels : nonLabelSeeds;

  // Default to Pass 1's verified feature pixel if Pass 2 finds 0 non-label pixels
  let targetPixelX = Math.round((fallbackCoords.absoluteX - canvasBox.x) * devicePixelRatio);
  let targetPixelY = Math.round((fallbackCoords.absoluteY - canvasBox.y) * devicePixelRatio);

  if (pool.length > 0) {
    // Fast O(N) spatial grid clustering (cell size = 8px)
    const cellSize = 8;
    const grid = new Map<string, number[]>();

    pool.forEach((p, idx) => {
      const key = `${Math.floor(p.x / cellSize)},${Math.floor(p.y / cellSize)}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key)!.push(idx);
    });

    const features: Pixel[][] = [];
    const visited = new Set<number>();

    for (let i = 0; i < pool.length; i++) {
      if (visited.has(i)) continue;
      const cluster: Pixel[] = [];
      const queue: number[] = [i];
      visited.add(i);

      while (queue.length > 0) {
        const currIdx = queue.shift()!;
        const curr = pool[currIdx];
        cluster.push(curr);

        const gx = Math.floor(curr.x / cellSize);
        const gy = Math.floor(curr.y / cellSize);

        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const bucket = grid.get(`${gx + dx},${gy + dy}`);
            if (!bucket) continue;
            for (const neighborIdx of bucket) {
              if (!visited.has(neighborIdx)) {
                const next = pool[neighborIdx];
                if (Math.abs(curr.x - next.x) <= cellSize && Math.abs(curr.y - next.y) <= cellSize) {
                  visited.add(neighborIdx);
                  queue.push(neighborIdx);
                }
              }
            }
          }
        }
      }
      features.push(cluster);
    }

    // Sort largest/densest features first
    features.sort((a, b) => b.length - a.length);

    if (isBillboardLayer) {
      const circularIcons = features.filter(cluster => {
        let cMinX = Infinity, cMaxX = -Infinity, cMinY = Infinity, cMaxY = -Infinity;
        for (const p of cluster) {
          if (p.x < cMinX) cMinX = p.x;
          if (p.x > cMaxX) cMaxX = p.x;
          if (p.y < cMinY) cMinY = p.y;
          if (p.y > cMaxY) cMaxY = p.y;
        }
        const w = cMaxX - cMinX + 1;
        const h = cMaxY - cMinY + 1;
        return w >= 8 && w <= 26 && h >= 8 && h <= 26 && Math.abs(w - h) <= 4;
      });
      if (circularIcons.length > 0) {
        features.length = 0;
        features.push(...circularIcons);
      }
    }

    console.log(`Pass 2 detected ${features.length} distinct feature(s). Largest has ${features[0].length} nodes.`);

    const chosenFeature = features.at(attemptIndex % features.length)!;


    // Calculate bounding box of the chosen feature
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of chosenFeature) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const featW = maxX - minX + 1;
    const featH = maxY - minY + 1;

    // For compact point markers or hollow rings (<= 32x32px), click the exact geometric center
    // so hollow rings ("O") are hit dead-center instead of grazing their outer rim!
    if (featW <= 32 && featH <= 32) {
      // Case 1: Compact point marker or hollow ring — refine bounding box at 1px resolution
      let trueMinX = minX, trueMaxX = maxX, trueMinY = minY, trueMaxY = maxY;
      const scanMinX = Math.max(0, minX - 10);
      const scanMaxX = Math.min(diff.width - 1, maxX + 10);
      const scanMinY = Math.max(0, minY - 10);
      const scanMaxY = Math.min(diff.height - 1, maxY + 10);

      for (let sy = scanMinY; sy <= scanMaxY; sy++) {
        for (let sx = scanMinX; sx <= scanMaxX; sx++) {
          const idx = (diff.width * sy + sx) << 2;
          if (diff.data[idx] === 255 && diff.data[idx + 2] === 0) {
            if (sx < trueMinX) trueMinX = sx;
            if (sx > trueMaxX) trueMaxX = sx;
            if (sy < trueMinY) trueMinY = sy;
            if (sy > trueMaxY) trueMaxY = sy;
          }
        }
      }

      targetPixelX = Math.round((trueMinX + trueMaxX) / 2);
      targetPixelY = Math.round((trueMinY + trueMaxY) / 2);

      if (featW <= 32 && featH <= 32) {
        // Case 1: Compact point marker or hollow ring — refine bounding box at 1px resolution
        let trueMinX = minX, trueMaxX = maxX, trueMinY = minY, trueMaxY = maxY;
        const scanMinX = Math.max(0, minX - 10);
        const scanMaxX = Math.min(diff.width - 1, maxX + 10);
        const scanMinY = Math.max(0, minY - 10);
        const scanMaxY = Math.min(diff.height - 1, maxY + 10);

        for (let sy = scanMinY; sy <= scanMaxY; sy++) {
          for (let sx = scanMinX; sx <= scanMaxX; sx++) {
            const idx = (diff.width * sy + sx) << 2;
            if (diff.data[idx] === 255 && diff.data[idx + 2] === 0) {
              if (sx < trueMinX) trueMinX = sx;
              if (sx > trueMaxX) trueMaxX = sx;
              if (sy < trueMinY) trueMinY = sy;
              if (sy > trueMaxY) trueMaxY = sy;
            }
          }
        }

        targetPixelX = Math.round((trueMinX + trueMaxX) / 2);
        targetPixelY = Math.round((trueMinY + trueMaxY) / 2);

        // ---> INSERT NEW SNAP CHECK RIGHT HERE <---
        const midIdx = (diff.width * targetPixelY + targetPixelX) << 2;
        const isMidColored = diff.data[midIdx] === 255 && diff.data[midIdx + 2] === 0;
        if (!isMidColored) {
          let hasLeft = false, hasRight = false, hasTop = false, hasBottom = false;
          for (const p of chosenFeature) {
            if (p.x < targetPixelX - 2) hasLeft = true;
            if (p.x > targetPixelX + 2) hasRight = true;
            if (p.y < targetPixelY - 2) hasTop = true;
            if (p.y > targetPixelY + 2) hasBottom = true;
          }
          const isHollowRing = hasLeft && hasRight && hasTop && hasBottom;
          if (!isHollowRing) {
            let nearest = chosenFeature[0];
            let minDist = Infinity;
            for (const p of chosenFeature) {
              const d = (p.x - targetPixelX) ** 2 + (p.y - targetPixelY) ** 2;
              if (d < minDist) {
                minDist = d;
                nearest = p;
              }
            }
            targetPixelX = nearest.x;
            targetPixelY = nearest.y;
          }
        }
      } else if (featW <= 105 && featH > 20 && featH <= 55) {
        // ... keep Case 2 as-is ...
      } else {
        // Case 3: Larger polygons or lines — pick the pixel with the highest local neighbor density
        const step = chosenFeature.length > 300 ? Math.ceil(chosenFeature.length / 300) : 1;
        let bestCorePixel = chosenFeature.at(0)!;
        let maxNeighbors = -1;

        for (let i = 0; i < chosenFeature.length; i += step) {
          const candidate = chosenFeature.at(i)!;
          let neighborCount = 0;
          for (let j = 0; j < chosenFeature.length; j += step) {
            const other = chosenFeature.at(j)!;
            // ---> CHANGE <= 10 TO <= 4 RIGHT HERE <---
            if (Math.abs(candidate.x - other.x) <= 4 && Math.abs(candidate.y - other.y) <= 4) {
              neighborCount++;
            }
          }
          if (neighborCount > maxNeighbors) {
            maxNeighbors = neighborCount;
            bestCorePixel = candidate;
          }
        }

        targetPixelX = bestCorePixel.x;
        targetPixelY = bestCorePixel.y;
      }

    } else if (featW <= 105 && featH > 20 && featH <= 55) {
      // Case 2: Point/star icon with a short sample-ID text label stacked directly above it
      // (e.g. "168988" above a yellow star): the clickable icon sits at the bottom center!
      const bottomRowPixels = chosenFeature.filter(p => p.y >= maxY - 10);
      if (bottomRowPixels.length > 0) {
        let sumX = 0;
        for (const p of bottomRowPixels) sumX += p.x;
        targetPixelX = Math.round(sumX / bottomRowPixels.length);
      } else {
        targetPixelX = Math.round((minX + maxX) / 2);
      }
      targetPixelY = Math.max(minY, maxY - 6);
    } else {
      // Case 3: Larger polygons or lines — pick the pixel with the highest local neighbor density
      const step = chosenFeature.length > 300 ? Math.ceil(chosenFeature.length / 300) : 1;
      let bestCorePixel = chosenFeature.at(0)!;
      let maxNeighbors = -1;

      for (let i = 0; i < chosenFeature.length; i += step) {
        const candidate = chosenFeature.at(i)!;
        let neighborCount = 0;
        for (let j = 0; j < chosenFeature.length; j += step) {
          const other = chosenFeature.at(j)!;
          if (Math.abs(candidate.x - other.x) <= 10 && Math.abs(candidate.y - other.y) <= 10) {
            neighborCount++;
          }
        }
        if (neighborCount > maxNeighbors) {
          maxNeighbors = neighborCount;
          bestCorePixel = candidate;
        }
      }

      targetPixelX = bestCorePixel.x;
      targetPixelY = bestCorePixel.y;
    }

  }

  // Draw blue debug crosshair on worker-scoped diff_debug_target image
  const r = 15;
  for (let o = -r; o <= r; o++) {
    const hX = targetPixelX + o;
    if (hX >= 0 && hX < diff.width) {
      const i = (diff.width * targetPixelY + hX) << 2;
      diff.data[i] = 0; diff.data[i + 1] = 0; diff.data[i + 2] = 255; diff.data[i + 3] = 255;
    }
    const vY = targetPixelY + o;
    if (vY >= 0 && vY < diff.height) {
      const i = (diff.width * vY + targetPixelX) << 2;
      diff.data[i] = 0; diff.data[i + 1] = 0; diff.data[i + 2] = 255; diff.data[i + 3] = 255;
    }
  }
  const workerId = test.info().workerIndex;
  fs.writeFileSync(`diff_debug_target-worker-${workerId}.png`, PNG.sync.write(diff));

  return {
    absoluteX: Math.round(canvasBox.x + targetPixelX / devicePixelRatio),
    absoluteY: Math.round(canvasBox.y + targetPixelY / devicePixelRatio)
  };
}



async function nvclLayer(page: Page, imgInitialBuffer0: Buffer<ArrayBufferLike>) {

  let imgBuffer0: Buffer | undefined;
  let imgBuffer1: Buffer | undefined;
  let firstBorehole = true;

  for (const borehole of NVCL_Boreholes) {
    // Extract the key (State) and value (Borehole Name)
    const { state, name, scalar } = borehole; //Object.entries(borehole)[0];

    // Skip empty records
    if (!name) continue;

    console.log("NVCL Borehole Layer: " + state + " - " + name + " - " + scalar);

    if (firstBorehole) {
      await page.locator('fieldset').filter({ hasText: 'Optional FiltersName Identifier Length (greater than) Length (less than)' }).locator('select').selectOption('0: Object');
      firstBorehole = false;
    }
    await page.locator('#card-tab-content').first().locator('input[type="text"]').click();
    await page.locator('#card-tab-content').first().locator('input[type="text"]').fill(name); //'MSDP04');
    await page.getByText('Apply Filter').first().click();
    await page.waitForTimeout(3 * 1000);

    // Hide the feature to capture clean baseline (img0)
    console.log("Hiding feature to capture baseline...");
    await page.getByRole('slider').fill('0');
    await page.waitForTimeout(2 * 1000); // Settle opacity transition frame

    let boxBaseline = await page.locator('.cesium-widget > canvas').boundingBox();
    if (boxBaseline) {
      //imgBuffer0 = await page.screenshot({ clip: boxBaseline });
      imgBuffer0 = await captureCesiumCanvas(page);
    }
    if (!imgBuffer0) {
      throw new Error('Unable to capture baseline screenshot.');
    }
    let img0 = PNG.sync.read(imgBuffer0);
    fs.writeFileSync('img0.png', PNG.sync.write(img0));

    // Reveal the feature to capture layer state (img1)
    console.log("Revealing feature to capture layer dot...");
    await page.getByRole('slider').fill('100');
    await page.waitForTimeout(2 * 1000); // Settle opacity transition frame

    let boxFeatures = await page.locator('.cesium-widget > canvas').boundingBox();
    if (boxFeatures) {
      //imgBuffer1 = await page.screenshot({ clip: boxFeatures });
      imgBuffer1 = await captureCesiumCanvas(page);
    }
    if (!imgBuffer1) {
      throw new Error('Unable to capture the map screenshot after applying the NVCL filter.');
    }

    let img1 = PNG.sync.read(imgBuffer1);

    // Safely assert that canvas dimensions match to avoid pixelmatch bounds crashes
    if (img0.width !== img1.width || img0.height !== img1.height) {
      console.warn(`[WARN] Dimension mismatch caught. img0: ${img0.width}x${img0.height}, img1: ${img1.width}x${img1.height}. Scaling coordinates layout...`);
    }
    const { width, height } = img0;
    //const diff = new PNG({ width, height });

    // Replace the single-shot screenshot & numDiffPixels === 0 check around line 858 of nvclLayer with:
    let numDiffPixels = 0;
    let diff!: PNG;

    for (let attempt = 0; attempt < 10; attempt++) {
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => { });
      await page.waitForTimeout(1000);
      if (boxFeatures) {
        //const imgBuffer1 = await page.screenshot({ clip: boxFeatures });
        const imgBuffer1 = await captureCesiumCanvas(page);
        const img1 = PNG.sync.read(imgBuffer1);
        diff = new PNG({ width: img0.width, height: img0.height });

        numDiffPixels = pixelmatch(
          img0.data,
          img1.data,
          diff.data,
          img0.width,
          img0.height,
          { threshold: 0.05 }
        );

        if (numDiffPixels > 0) {
          break;
        }
      }
    }

    console.log("numDiffPixels = ", numDiffPixels);
    if (numDiffPixels === 0) {
      console.log('No changes detected.');
      throw new Error('No map changes detected after applying the NVCL filter.');
    }

    // Save the diff and other images to disk to visually verify
    fs.writeFileSync('diff.png', PNG.sync.write(diff));
    fs.writeFileSync('img1.png', PNG.sync.write(img1));

    // Loop through diff buffer to find the bounding box of changes
    let minX = width, minY = height, maxX = 0, maxY = 0;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (width * y + x) << 2;

        //if (x < (width-50)) { // skip the rightside cesium toolbar
        // Pixelmatch colors differences in bright red: RGBA (255, 0, 0, 255)
        const isRed = diff.data[idx] === 255 && diff.data[idx + 1] === 0 && diff.data[idx + 2] === 0;

        if (isRed) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
        //}
      }
    }

    // Return the bounding box coordinates of the differences
    const changeCoordinates = {
      topLeft: { x: minX, y: minY },
      bottomRight: { x: maxX, y: maxY },
      width: maxX - minX,
      height: maxY - minY
    };
    console.log('Change Coordinates:', changeCoordinates);

    // centre coordinates of the screen
    let box = await page.locator('.cesium-widget > canvas').boundingBox();
    if (!box) {
      throw new Error('Unable to determine the map canvas position.');
    }
    const devicePixelRatio = await page.evaluate(() => window.devicePixelRatio || 1);
    console.log(`Bounding box (x,y) (${box.x}, ${box.y}) , height(w,h) (${box.width}, ${box.height})`);

    let centreX = box.width / 2;
    let centreY = box.height / 2;
    console.log(`Screen Centre : (${centreX}, ${centreY})`);

    // Compute absolute screen center (already in CSS pixels)
    let absoluteCentreX = box.x + (box.width / 2);
    let absoluteCentreY = box.y + (box.height / 2);

    // Convert physical screenshot pixels to CSS pixels by dividing by devicePixelRatio
    let cssMinX = minX / devicePixelRatio;
    let cssMaxX = maxX / devicePixelRatio;
    let cssMinY = minY / devicePixelRatio;
    let cssMaxY = maxY / devicePixelRatio;

    // Calculate feature coordinates using the scaled CSS pixels
    let featureX = cssMinX + ((cssMaxX - cssMinX) / 2);
    let featureY = cssMinY + ((cssMaxY - cssMinY) / 2);

    let absoluteFeatureX = box.x + featureX;
    let absoluteFeatureY = box.y + featureY;

    console.log(`Corrected Absolute Drag: From (${absoluteFeatureX}, ${absoluteFeatureY}) To (${absoluteCentreX}, ${absoluteCentreY})`);

    // Execute absolute mouse drag sequence
    await page.mouse.move(absoluteFeatureX, absoluteFeatureY);
    await page.waitForTimeout(150);
    await page.mouse.down();
    await page.waitForTimeout(150);

    // Use steps to pan smoothly so Cesium tracks the vector accurately
    await page.mouse.move(absoluteCentreX, absoluteCentreY, { steps: 7 });
    await page.waitForTimeout(200);
    await page.mouse.up();

    await page.waitForTimeout(2000); // Allow camera inertia to settle

    // Zoom steps
    const zoomButton = page.getByRole('button', { name: 'Zoom In' });
    for (let i = 0; i < 4; i++) {
      await zoomButton.click();
      await page.waitForTimeout(300);
    }
    await page.waitForTimeout(1500);

    // Capture layout bounds right after zooming completes
    let liveCanvasBox = await page.locator('.cesium-widget > canvas').boundingBox();
    if (!liveCanvasBox) throw new Error('Lost canvas context during zoom execution tracking.');

    // --- FETCH SHIFTED COORDINATES VIA HELPER ---
    const zoomedPoint = await locateFeatureCoordinates(page, liveCanvasBox, devicePixelRatio, name, 'zoomed');

    // --- CLICK EXECUTED LOCALLY HERE ---
    console.log(`Clicking precisely on shifted borehole at absolute coordinates: (${zoomedPoint.absoluteX}, ${zoomedPoint.absoluteY})`);
    await page.mouse.click(zoomedPoint.absoluteX, zoomedPoint.absoluteY);

    // Allow UI overlays or text boxes spawned by your click animation to draw completely
    await page.waitForTimeout(2500);

    await page.getByRole("heading", { "name": "Feature Information" }).isVisible();

    if (!(await page.getByText("It looks like there aren't any results where you have clicked.").isVisible())) {
      console.log("Dialog(Feature Information).open");
      await featureInfo(page, scalar);
    } else {
      console.log("Dialog(Feature Information).no results...");
      await page.locator('div').filter({ hasText: 'Feature InformationTip: Drag' }).nth(5).getByRole('button', { name: 'Close' }).click();
      await page.getByRole('button', { name: 'Close' }).click();
      throw new Error('Two attempts to click on feature failed.');
    }

    console.log("Reset map view...");
    await page.getByRole('button', { name: 'Reset map view' }).click();
    await page.getByRole('combobox', { name: 'Enter search term here...' }).click();
    await page.waitForTimeout(6 * 1000);

    console.log("NVCL Borehole Layer: " + state + " - " + name + " completed.");
  }

  /**
   * Universally scans the map canvas box by toggling feature opacity.
   * Returns absolute screen coordinates (CSS pixels) for clicking or dragging targets.
   */
  async function locateFeatureCoordinates(
    page: Page,
    canvasBox: { x: number; y: number; width: number; height: number },
    devicePixelRatio: number,
    boreholeName: string,
    stageLabel: 'initial' | 'zoomed'
  ): Promise<{ absoluteX: number; absoluteY: number; minX: number; minY: number; maxX: number; maxY: number }> {

    // Establish flat viewport center as baseline fallback coordinates
    const absoluteCentreX = canvasBox.x + (canvasBox.width / 2);
    const absoluteCentreY = canvasBox.y + (canvasBox.height / 2);

    console.log(`Running ${stageLabel} canvas scan for: ${boreholeName}`);

    // 1. Capture clean baseline state image frame
    await page.getByRole('slider').fill('0');
    await page.waitForTimeout(600); // Settle opacity transition

    //const imgBuffer0 = await page.screenshot({ clip: canvasBox });
    const imgBuffer0 = await captureCesiumCanvas(page);
    const img0 = PNG.sync.read(imgBuffer0);

    // 2. Capture active layer feature frame
    await page.getByRole('slider').fill('100');
    await page.waitForTimeout(600); // Settle point visibility

    //const imgBuffer1 = await page.screenshot({ clip: canvasBox });
    const imgBuffer1 = await captureCesiumCanvas(page);
    const img1 = PNG.sync.read(imgBuffer1);
    const diff = new PNG({ width: img0.width, height: img0.height });

    // 3. Process image variation differences
    pixelmatch(
      img0.data,
      img1.data,
      diff.data,
      img0.width,
      img0.height,
      { threshold: stageLabel === 'zoomed' ? 0.1 : 0.2 } // High sensitivity tuning for zoomed views
    );

    // 4. Trace bounding coordinates of changed cluster pixels
    let minX = img0.width, minY = img0.height, maxX = 0, maxY = 0;
    for (let y = 0; y < img0.height; y++) {
      for (let x = 0; x < img0.width; x++) {
        const idx = (img0.width * y + x) << 2;
        const isRed = diff.data[idx] === 255 && diff.data[idx + 1] === 0 && diff.data[idx + 2] === 0;
        if (isRed) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    // 5. Build coordinate profile
    if (minX === img0.width) {
      console.warn(`[WARN] Target features missed delta thresholds during ${stageLabel} scan.`);
      return {
        absoluteX: absoluteCentreX,
        absoluteY: absoluteCentreY,
        minX, minY, maxX, maxY
      };
    }

    // Convert raw hardware bitmap points down to Web CSS spatial targets
    const cssFeatureX = (minX + ((maxX - minX) / 2)) / devicePixelRatio;
    const cssFeatureY = (minY + ((maxY - minY) / 2)) / devicePixelRatio;

    return {
      absoluteX: canvasBox.x + cssFeatureX,
      absoluteY: canvasBox.y + cssFeatureY,
      minX, minY, maxX, maxY
    };
  }

  /**
   * Scans the zoomed-in map viewport to find the precise shifted screen coordinates of the feature.
   * Returns an object containing the absolute X and Y viewport pixels.
   */
  async function locateZoomedFeatureCoords2(
    page: Page,
    canvasBox: { x: number; y: number; width: number; height: number },
    devicePixelRatio: number,
    boreholeName: string
  ): Promise<{ absoluteX: number; absoluteY: number }> { // Wrapped securely inside Promise<{}>
    // Compute default flat center coordinates as a fallback position
    const absoluteCentreX = canvasBox.x + (canvasBox.width / 2);
    const absoluteCentreY = canvasBox.y + (canvasBox.height / 2);

    console.log(`Running post-zoom coordinate scan for: ${boreholeName}`);

    // 1. Hide features to establish a clean close-up baseline image
    await page.getByRole('slider').fill('0');
    await page.waitForTimeout(600); // Settle opacity transition

    //const closeUpImgBuffer0 = await page.screenshot({ clip: canvasBox });
    const closeUpImgBuffer0 = await captureCesiumCanvas(page);
    const closeUpImg0 = PNG.sync.read(closeUpImgBuffer0);

    // 2. Reveal features to catch the target point location
    await page.getByRole('slider').fill('100');
    await page.waitForTimeout(600); // Settle point visibility

    //const closeUpImgBuffer1 = await page.screenshot({ clip: canvasBox });
    const closeUpImgBuffer1 = await captureCesiumCanvas(page);
    const closeUpImg1 = PNG.sync.read(closeUpImgBuffer1);
    const closeUpDiff = new PNG({ width: closeUpImg0.width, height: closeUpImg0.height });

    // 3. Execute pixelmatch scan
    pixelmatch(
      closeUpImg0.data,
      closeUpImg1.data,
      closeUpDiff.data,
      closeUpImg0.width,
      closeUpImg0.height,
      { threshold: 0.1 }
    );

    // 4. Trace the red diff bounds
    let zMinX = closeUpImg0.width, zMinY = closeUpImg0.height, zMaxX = 0, zMaxY = 0;
    for (let y = 0; y < closeUpImg0.height; y++) {
      for (let x = 0; x < closeUpImg0.width; x++) {
        const idx = (closeUpImg0.width * y + x) << 2;
        const isRed = closeUpDiff.data[idx] === 255 && closeUpDiff.data[idx + 1] === 0 && closeUpDiff.data[idx + 2] === 0;
        if (isRed) {
          if (x < zMinX) zMinX = x;
          if (x > zMaxX) zMaxX = x;
          if (y < zMinY) zMinY = y;
          if (y > zMaxY) zMaxY = y;
        }
      }
    }

    // 5. Evaluate if target coordinates were successfully intercepted
    if (zMinX === closeUpImg0.width) {
      console.warn(`[WARN] Shifted targets missed scan thresholds for ${boreholeName}. Falling back to center coordinates.`);
      return { absoluteX: absoluteCentreX, absoluteY: absoluteCentreY };
    }

    const closeUpFeatureX = (zMinX + ((zMaxX - zMinX) / 2)) / devicePixelRatio;
    const closeUpFeatureY = (zMinY + ((zMaxY - zMinY) / 2)) / devicePixelRatio;

    return {
      absoluteX: canvasBox.x + closeUpFeatureX,
      absoluteY: canvasBox.y + closeUpFeatureY
    };
  }


  async function featureInfo(page: Page, scalar?: string) {
    console.log("featureInfo().Dialog(Feature Information).open(features found)");
    await page.waitForTimeout(5 * 1000);

    const imageButton = page.getByRole('button', { name: 'Image' });
    const hasImageButton = await imageButton.waitFor({ state: 'visible', timeout: 1500 })
      .then(() => true)
      .catch(() => false);

    if (hasImageButton) {
      await page.getByRole('button', { name: 'Image' }).click();
      await page.waitForTimeout(1 * 1000);
      const arrow = page.locator('.ng-arrow-wrapper');
      const hasArrow = await arrow.waitFor({ state: 'visible', timeout: 5000 })
        .then(() => true)
        .catch(() => false);
      if (hasArrow) {

        await page.locator('.ng-arrow-wrapper').click(); // seems to need this to make image display and scalars work
        await page.waitForTimeout(1 * 1000);
        // await arrowWrapper.click();
        await page.waitForTimeout(200);
        await page.getByRole('button', { name: 'Scalar' }).click();
        await page.waitForTimeout(1 * 1000);
        if (scalar && (scalar?.length > 0)) {
          //await page.getByRole('row', { name: 'Grp1 uTSAS Definition' }).getByLabel('').check();
          await page.getByRole('row', { name: scalar }).getByLabel('').check();
          await page.locator('.ti-bar-chart-alt').click();
          await page.waitForTimeout(1 * 1000);
          await page.getByText('value').click();
          await page.getByText('scatter').click();
          await page.waitForTimeout(1 * 1000);
        }
      } else {
        console.log("WARNING: Image page failed to load");
      }
    } else {
      console.log("WARNING: No Image button found");
    }
    await page.getByRole('button', { name: 'Close' }).click();
    await page.waitForTimeout(1 * 1000);
  }
}

async function captureCesiumCanvas(page: Page): Promise<Buffer> {
  if (!process.env.CI) {
    const box = await page.locator('.cesium-widget > canvas').boundingBox();
    if (!box) throw new Error('Cesium canvas bounding box not found');
    return await page.screenshot({ clip: box });
  }

  // On Linux CI (SwiftShader), read via offscreen 2D canvas to avoid compositor hangs
  const { width, height, base64 } = await page.evaluate(() => {
    const srcCanvas = document.querySelector('.cesium-widget > canvas') as HTMLCanvasElement | null;
    if (!srcCanvas) throw new Error('Cesium canvas not found');

    const w = srcCanvas.width;
    const h = srcCanvas.height;

    const offscreen = document.createElement('canvas');
    offscreen.width = w;
    offscreen.height = h;
    const ctx = offscreen.getContext('2d');
    if (!ctx) throw new Error('2D context unavailable');
    ctx.drawImage(srcCanvas, 0, 0);

    const imageData = ctx.getImageData(0, 0, w, h);
    const bytes = new Uint8Array(imageData.data.buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize) as unknown as number[]);
    }

    return { width: w, height: h, base64: btoa(binary) };
  });

  const png = new PNG({ width, height });
  Buffer.from(base64, 'base64').copy(png.data);
  return PNG.sync.write(png);
}