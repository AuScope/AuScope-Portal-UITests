import { test, expect, Page } from '@playwright/test';
import { defineConfig } from '@playwright/test';
import path from 'path';
import knownLayers from "./dynamicData.json";
import pixelmatch from 'pixelmatch';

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
const fs = require('fs');
const PNG = require('pngjs').PNG;


test.describe('API-Driven Tests', () => {


  var i = 0;
  //let layers2 = [{ group: "chris", name: "test1" }, { group: "tim", name: "test2" }];
  //layers.forEach((layer) => {
  knownLayers.forEach((layer) => {
    i++;
    //for (const layer of knownLayers) {
    //for (var i = 0; i < noKnownLayers; i++) {
    //for (var i = 120; i < 126; i++) {
    //for (var i = 125; i < 126; i++) {
    //for (var i = 14; i < 17; i++) {
    //for (var i = 15; i < 17; i++) {

    let layerName = layer.name;
    let layerGroup = layer.group;
    let testName = "test " + i + ": select " + layerGroup + " - " + layerName;
    //if ((i < 14) || (i > 17)) { return; }
    test(testName, async ({ page }) => {
      const startDate: Date = new Date(); // Current Date
      test.setTimeout(120000); // Sets the limit to 60 seconds for this test only  
      await page.goto(portalUrl);
      await expect(page).toHaveTitle(/AuScope Discovery Portal/);

      //await page.getByRole('button', { name: '3D' }).click();
      //await page.getByRole('button', { name: '2D' }).click();
      await page.getByTitle('Open active layers').click();
      await page.getByRole('button', { name: 'Reset map view' }).click();
      await page.getByRole('combobox', { name: 'Enter search term here...' }).click();

      await page.waitForTimeout(6 * 1000);

      // load an initial baseline image for comparison with future screenshots
      var imgBuffer0;
      //console.log("[TEST]capture initial screenshot...");
      const boxBaseline = await page.locator('.cesium-widget > canvas').boundingBox();
      //console.log("[TEST]boxBaseline = ", boxBaseline);
      if (boxBaseline) {
        imgBuffer0 = await page.screenshot({ clip: boxBaseline });
      }
      //i = i + 1;

      //await page.getByRole('button', { name: 'Reset map view' }).click();
      //await page.getByRole('combobox', { name: 'Enter search term here...' }).click();
      //await page.waitForTimeout(3 * 1000);

      //console.log("[TEST]Browse to Group...")
      //await expect(page).toHaveTitle(/AuScope Discovery Portal/);
      //await page.waitForTimeout(3 * 1000);
      await page.getByRole('button', { name: 'Browse featured layers Browse' }).click();
      await page.getByText('Featured Layer Groups');
      //if (page.getByText('Featured Layer Groups')) {
      //  await page.getByRole('button', { name: 'Browse featured layers Browse' }).click();
      //}
      await page.locator('a').filter({ hasText: layerGroup }).first().selectText();
      //await page.waitForTimeout(1 * 1000);
      await page.locator('a').filter({ hasText: layerGroup }).first().click();
      //await page.waitForTimeout(1 * 1000);
      const layerElement = page.locator('a').filter({ has: page.getByText(layerName, { exact: true }) });
      const layerCount = await layerElement.count();
      if (layerCount > 1) {
        console.log("[TEST]found " + layerCount + " layers; will use the first!");
      }
      await page.locator('a').filter({ has: page.getByText(layerName, { exact: true }) }).first().selectText();
      //await page.waitForTimeout(1 * 1000);
      //if (!page.locator("a").filter({ hasNotText: "Add " + layerName })) {
      const isLayerOk = await page.locator("a").filter({ has: page.getByText("Add " + layerName, { exact: true }) }).getByRole('button').first().isVisible();
      //const isLayerOk = await page.locator("a").filter({ hasText: "Add " + layerName }).getByRole('button').isVisible();

      await page.waitForTimeout(5 * 1000);
      if (isLayerOk) {
        await page.locator("a").filter({ hasText: "Add " + layerName }).getByRole('button').first().click();
        //await page.getByTitle('Close active layers', { exact: true }).click();
        await page.waitForTimeout(1 * 1000);
        if ((layerGroup.startsWith("Boreholes")) && (layerName.startsWith("National Virtual Core Library V-2.0"))) {
          await nvclLayer(page, imgBuffer0);
        } else {
          await checkForFeatures(page, imgBuffer0);
        }
        await page.locator('div').filter({ hasText: layerName }).getByRole('button', { name: 'Remove layer' }).click();
      } else {
        console.log("[TEST]Layer not able to be added...");
        //await page.waitForTimeout(3 * 1000);
        await page.getByRole('button', { name: 'Browse featured layers Browse' }).click();
      }// Time Difference in Milliseconds

      const endDate: Date = new Date();
      const milliDiff: number = endDate.getTime() - startDate.getTime();    
      const totalSeconds = Math.floor(milliDiff / 1000); // Total number of seconds in the difference
      console.log("[TEST]elapsed time: "+totalSeconds+" seconds");
    });
  });



  async function checkForFeatures(page: Page, imgBuffer0: Buffer<ArrayBufferLike>) {

    const MAX_RETRIES = 30;
    var featuresFound = false;
    var retryCount = 0;

    // Parse the PNG buffers
    const img0 = PNG.sync.read(imgBuffer0);
    fs.writeFileSync('img0.png', PNG.sync.write(img0));

    while (!featuresFound && retryCount < MAX_RETRIES) {

      // reveal the feature and capture a screenshot
      //await page.getByRole('slider').fill('100');
      //console.log("[TEST]capture screenshot...")
      let imgBuffer1;
      var boxFeatures = await page.locator('.cesium-widget > canvas').boundingBox();
      //console.log("[TEST]boxFeatures = ", boxFeatures);
      if (boxFeatures) {
        imgBuffer1 = await page.screenshot({ clip: boxFeatures });
      }
      //console.log("[TEST]capture layer screenshot...")

      // Parse the PNG buffers
      const img1 = PNG.sync.read(imgBuffer1);
      const { width, height } = img0;
      const diff = new PNG({ width, height });

      // Run pixelmatch to find differences
      // numDiffPixels will count how many pixels changed
      const numDiffPixels = pixelmatch(
        img0.data,
        img1.data,
        diff.data,
        width,
        height,
        { threshold: 0.2 } // Adjust sensitivity (0 to 1)
      );

      // Save the diff and other images to disk to visually verify
      fs.writeFileSync('diff.png', PNG.sync.write(diff));
      fs.writeFileSync('img1.png', PNG.sync.write(img1));

      console.log("[TEST]numDiffPixels = ",numDiffPixels);
      if (numDiffPixels === 0) {
        if (retryCount < MAX_RETRIES) {
          await page.waitForTimeout(1 * 1000); // give layer some time to load
          retryCount++;
        } else {
          console.log('[TEST]No changes detected. ' + retryCount + ' tries.');
          throw new Error('Failed to find any features after loading the layer. ' + retryCount + ' tries.');
        }
      } else {
        featuresFound = true;
      }
    }
    if (featuresFound && retryCount > 0) {
      console.log("[TEST]features loaded after " + retryCount + " tries/seconds.")
    }
    if (!featuresFound) {
        throw new Error('Failed to find any features after loading the layer. ' + retryCount + ' tries.');
    }
    //await page.getByTitle('Open active layers').click();
  }



  async function nvclLayer(page: Page, imgBuffer0: Buffer<ArrayBufferLike>) {

    console.log("[TEST]NVCL Borehole Layer...")


    // Parse the PNG buffers
    const img0 = PNG.sync.read(imgBuffer0);
   // fs.writeFileSync('img0.png', PNG.sync.write(img0));

    //await page.getByTitle('Open active layers').click();
    //await page.getByTitle('Close active layers', { exact: true }).click();
    await page.locator('fieldset').filter({ hasText: 'Optional FiltersName Identifier Length (greater than) Length (less than)' }).locator('select').selectOption('0: Object');
    await page.locator('#card-tab-content').first().locator('input[type="text"]').click();
    await page.locator('#card-tab-content').first().locator('input[type="text"]').fill('MSDP04');
    await page.getByText('Apply Filter').first().click();
    await page.waitForTimeout(2 * 1000);

    // hide the feature, then capture a screenshot
    //await page.getByRole('slider').fill('0');
    //await page.waitForTimeout(2 * 1000);
    //console.log("[TEST]capture screenshot...")
    //let imgBuffer0;
    //var boxFeatures = await page.locator('.cesium-widget > canvas').boundingBox();
    //console.log("[TEST]boxFeatures = ", boxFeatures);
    //if (boxFeatures) {
    //  imgBuffer0 = await page.screenshot({ clip: boxFeatures });
    //}

    // reveal the feature and capture a screenshot
    //await page.getByRole('slider').fill('100');
    //await page.waitForTimeout(2 * 1000);
    //console.log("[TEST]capture screenshot...")
    let imgBuffer1;
    var boxFeatures = await page.locator('.cesium-widget > canvas').boundingBox();
    //console.log("[TEST]boxFeatures = ", boxFeatures);
    if (boxFeatures) {
      imgBuffer1 = await page.screenshot({ clip: boxFeatures });
    }
    //console.log("[TEST]capture layer screenshot...")

    // Parse the PNG buffers
    //const img0 = PNG.sync.read(imgBuffer0);
    const img1 = PNG.sync.read(imgBuffer1);
    const { width, height } = img0;
    const diff = new PNG({ width, height });

    // Run pixelmatch to find differences
    // numDiffPixels will count how many pixels changed
    const numDiffPixels = pixelmatch(
      img0.data,
      img1.data,
      diff.data,
      width,
      height,
      { threshold: 0.2 } // Adjust sensitivity (0 to 1)
    );

    console.log("[TEST]numDiffPixels = ",numDiffPixels);
    if (numDiffPixels === 0) {
      console.log('[TEST]No changes detected.');
      //return null;
    }

    // Save the diff and other images to disk to visually verify
    fs.writeFileSync('diff.png', PNG.sync.write(diff));
    fs.writeFileSync('img0.png', PNG.sync.write(img0));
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
    console.log('[TEST]Change Coordinates:', changeCoordinates);

    // centre coordinates of the screen
    const box = await page.locator('.cesium-widget > canvas').boundingBox();
    var centreX;
    var centreY;
    if (box) {
      centreX = box.width / 2;
      centreY = box.height / 2;
    }

    // coordinates of the feature
    var featureX = minX + ((maxX - minX) / 2);
    var featureY = minY + ((maxY - minY) / 2);

    // move the map so the feature is in the centre of the screen
    const target = page.locator('.cesium-widget > canvas');
    await page.locator('.cesium-widget > canvas').dragTo(target, {
      sourcePosition: { x: featureX, y: featureY },
      targetPosition: { x: centreX, y: centreY },
    });
    await page.waitForTimeout(1 * 1000); // allow time for feature to load

    // zoom in, so we have a better chance of selecting the feature when clicked on
    await page.getByRole('button', { name: 'Zoom In' }).click({ clickCount: 4 });
    /*
    await page.getByRole('button', { name: 'Zoom In' }).click();
    await page.waitForTimeout(2 * 1000); // allow time for feature to load
    await page.getByRole('button', { name: 'Zoom In' }).click();
    await page.waitForTimeout(2* 1000); // allow time for feature to load
    await page.getByRole('button', { name: 'Zoom In' }).click();
    await page.waitForTimeout(2 * 1000); // allow time for feature to load
    await page.getByRole('button', { name: 'Zoom In' }).click();
    */
    await page.waitForTimeout(5 * 1000); // allow time for feature to load

    // click on the feature which should now be at the center of the map
    await page.locator('.cesium-widget > canvas').click({
      position: {
        //x: featureX,
        //y: featureY
        x: centreX,
        y: centreY
      }
    });
    await page.waitForTimeout(2 * 1000);

    await page.getByRole("heading", { "name": "Feature Information" }).isVisible();
    var coords = { featureX: featureX, featureY: featureY, centreX: centreX, centreY: centreY };
    console.log("[TEST]coords = ", coords);
    if (!(await page.getByText("It looks like there aren't any results where you have clicked.").isVisible())) {
      console.log("[TEST]Dialog(Feature Information).open");
      await featureInfo(page);
    } else {
      console.log("[TEST]Dialog(Feature Information).no results...");
      await page.locator('div').filter({ hasText: 'Feature InformationTip: Drag' }).nth(5).getByRole('button', { name: 'Close' }).click();
      //await page.getByRole('button', { name: 'Close' }).click();
      throw new Error('Two attempts to click on feature failed.');
    }
  }


  async function featureInfo(page: Page) {
    console.log("[TEST]featureInfo().Dialog(Feature Information).open(features found)");
    await page.waitForTimeout(5 * 1000);
    await page.getByRole('button', { name: 'Image' }).click();
    await page.waitForTimeout(1 * 1000);
    await page.getByRole('button', { name: 'Scalar' }).click();
    await page.waitForTimeout(1 * 1000);
    await page.getByRole('row', { name: 'Grp1 uTSAS Definition' }).getByLabel('').check();
    await page.locator('.ti-bar-chart-alt').click();
    await page.waitForTimeout(1 * 1000);
    await page.getByText('value').click();
    await page.getByText('scatter').click();
    await page.waitForTimeout(1 * 1000);
    await page.getByRole('button', { name: 'Close' }).click();
    await page.waitForTimeout(1 * 1000);
  }
});
