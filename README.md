# AuScope Discovery Portal UI Test Suite

Automated end-to-end Playwright test suite for verifying layer rendering, feature selection (`Feature Information` dialogs), and CSV downloads across all ~285+ layers in the **AuScope Discovery Portal**.

## Features

- **API-Driven Layer Discovery:** Automatically fetches the live layer catalog during `globalSetup` and dynamically generates tests for every available layer.
- **Per-State NVCL Borehole Isolation:** Splits `National Virtual Core Library V-2.0` into independent state-by-state tests (`NSW`, `SA`, `WA`, `VIC`, `QLD`, `NT`, `TAS`) with filter application, panning, zooming, and scalar graph checks.
- **Computer-Vision Feature Targeting (`pixelmatch`):**
  - **Pass 1 (`getDensestFeatureCluster`):** Compares baseline and active map states, filters out UI overlays and horizontal text banners, and locks onto the densest solid feature cluster.
  - **Adaptive Zooming & Self-Healing Fallbacks:** Progressively zooms into label-only scale-dependent layers, resets camera view and scans local marker colors for Cesium billboard/entity layers that ignore opacity sliders, and snaps compact/hollow point markers to their 1px geometric centers.
  - **Pass 2 (`getRandomZoomedFeatureCoordinates`):** Clusters individual features and retries up to 3 distinct targets if a click misses.
- **Automatic Unavailable Layer Skipping:** Detects disabled/unavailable (`🚫`) layers in the portal UI and marks them as `skipped` with clear annotations.
- **Failure Diagnostics & Summary Reporting:**
  - Saves full-page failure screenshots (`*_FAILED.png`) and visual crosshair diff targets (`*_DIFF_TARGET.png`) into `./test-failures/` on failure, while automatically cleaning up temporary worker PNGs.
  - Generates a console summary and `layer-test-summary.md` with pass/fail/skip counts, total elapsed time, and failure/skip tables via `LayerSummaryReporter`.

---

## Prerequisites

- **Node.js** (v18+ recommended)
- **Playwright** and Chromium browser binaries

```bash
npm install
npx playwright install chromium
```

---

## Running Tests

### Run the Full Suite (Headless with Hardware WebGL)
```bash
npx playwright test tests/layers.spec.ts --project=chromium --workers=2
```
*(Full 289-test runs take ~1h 55m with 2 workers.)*

### Run in Headed Mode (Visible Browser)
```bash
npx playwright test tests/layers.spec.ts --project=chromium --workers=2 --headed
```

### Run Specific Tests or Ranges (`-g`)
Use Playwright's regex grep flag (`-g`) with a trailing colon `:` to target specific test numbers or groups:

```bash
# Run a single test (e.g. test 20)
npx playwright test tests/layers.spec.ts --project=chromium -g "test 20:"

# Run a list of specific tests (e.g. tests 21, 22, 23, 41)
npx playwright test tests/layers.spec.ts --project=chromium --workers=2 -g "test (21|22|23|41):"

# Run a range of tests (e.g. tests 121 to 128)
npx playwright test tests/layers.spec.ts --project=chromium --workers=2 -g "test 12[1-8]:"

# Run all NVCL Borehole state tests
npx playwright test tests/layers.spec.ts --project=chromium --workers=2 -g "National Virtual Core Library V-2.0"

# Run a specific NVCL Borehole state test (e.g. NT - escape parentheses with \\)
npx playwright test tests/layers.spec.ts --project=chromium -g "test 16 NT:"
```

---

## Sample Run Output

Running the full suite via `npx playwright test tests/layers.spec.ts --project=chromium --workers=2` produces a console summary and `layer-test-summary.md`:

```text
====================================================================
  AUSCOPE LAYER SUITE SUMMARY (FAILED)
  Passed: 261 | Failed: 28 | Skipped: 0 | Total: 289
  Total Elapsed Time: 1h 54m 37s
====================================================================

FAILED LAYERS:
  ❌ test 1: select Earth Resources v1 - Earth Resource Mine (53s)
     -> Error: FAIL: Could not hit a valid feature on "test 1: select Earth Resources v1 - Earth Resource Mine" after 3 attempts.
  ❌ test 2: select Earth Resources v1 - Earth Resource Mineral Occurrence (55s)
     -> Error: FAIL: Could not hit a valid feature on "test 2: select Earth Resources v1 - Earth Resource Mineral Occurrence" after 3 attempts.
  ❌ test 3: select Earth Resources v1 - Earth Resource Mining Activity (53s)
     -> Error: FAIL: Could not hit a valid feature on "test 3: select Earth Resources v1 - Earth Resource Mining Activity" after 3 attempts.
  ❌ test 16 (NT): select Boreholes - National Virtual Core Library V-2.0 - Jamison 1 (53s)
     -> Error: No feature results found after clicking NVCL borehole NT - Jamison 1.
  ❌ test 126: select Geochemistry - NSW Drillhole Geochemistry - Whole Rock (49s)
     -> Error: FAIL: Could not hit a valid feature on "test 126: select Geochemistry - NSW Drillhole Geochemistry - Whole Rock" after 3 attempts.
  ❌ test 174: select Modelling - Loop3D - 2.5m Interpgeop 15 4326 (70s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 175: select Modelling - Loop3D - 2m Linear Structures (71s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 176: select Modelling - Loop3D - 500k Faults 4326 (75s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 177: select Modelling - Loop3D - 500k Geol 28350 (73s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 178: select Modelling - Loop3D - 500k Geol 4326 (74s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 179: select Modelling - Loop3D - Bulk Density Point 4326 (74s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 180: select Modelling - Loop3D - Waroxi WA 4326 Bed (75s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 221: select Indigenous Data - Native Title Determinations - National Native Title Register (101s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 250: select Geological Maps - SA Surface Geology 7M (91s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 251: select Field Observations - SA Field Observation Sites (96s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 252: select Geochemistry - SA Max Downhole Geochem Zinc (106s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 253: select Geochemistry - SA Max Downhole Geochem Uranium (105s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 254: select Geochemistry - SA Max Downhole Geochem Copper (105s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 255: select Geochemistry - SA Max Downhole Geochem Lithium (103s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 256: select Geochemistry - SA Max Downhole Geochem Gold (105s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 257: select Geochemistry - SA Max Downhole Geochem Silver (114s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 258: select Geochemistry - SA Max Downhole Geochem Cobalt (106s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 259: select Geochemistry - SA Max Downhole Geochem Lead (107s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 260: select Geochemistry - SA Max Downhole Geochem Iron (112s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 261: select Geochemistry - SA Max Downhole Geochem Nickel (106s)
     -> Error: Failed to find any features after loading the layer. 30 tries.
  ❌ test 265: select Magnetics - SA Total Magnetic Intensity (91s)
     -> Error: FAIL: Could not hit a valid feature on "test 265: select Magnetics - SA Total Magnetic Intensity" after 3 attempts.
  ❌ test 270: select Geophysics - SA Radiometry K (82s)
     -> Error: FAIL: Could not hit a valid feature on "test 270: select Geophysics - SA Radiometry K" after 3 attempts.
  ❌ test 273: select Geophysics - SA Radiometry U2Th (89s)
     -> Error: FAIL: Could not hit a valid feature on "test 273: select Geophysics - SA Radiometry U2Th" after 3 attempts.

Check ./test-failures/ for full-page and crosshair diff screenshots.
====================================================================
```

---

## Configuration Notes (`playwright.config.ts`)

Because the AuScope Discovery Portal renders a 3D Cesium WebGL globe, headless Chromium requires hardware-accelerated ANGLE flags to prevent CPU software-rendering timeouts:

```ts
projects: [
  {
    name: 'chromium',
    use: {
      ...devices['Desktop Chrome'],
      headless: true,
      launchOptions: {
        args: [
          '--use-gl=angle',
          '--use-angle=metal', // Use '--use-angle=gl-egl' or '--use-angle=swiftshader' on Linux CI
          '--enable-webgl',
          '--ignore-gpu-blocklist'
        ],
      },
    },
  },
],
```

- **Recommended Workers:** `--workers=2` balances speed and WebGL GPU stability.
- **VS Code Extension:** If you modify `layer-summary-reporter.ts` or `playwright.config.ts`, run **Developer: Reload Window** in VS Code to restart the cached Playwright test server.

---

## Reports & Troubleshooting Artifacts

| Output | Description |
| :--- | :--- |
| `layer-test-summary.md` | Markdown summary generated after every run showing total elapsed time, pass/fail/skip totals, and detailed failure/skip reasons. |
| `./test-failures/*_FAILED.png` | Full-page screenshot captured at the exact moment a test fails. |
| `./test-failures/*_DIFF_TARGET.png` | Pixelmatch diff overlay with a crosshair marking the exact coordinates clicked on the map canvas. |
