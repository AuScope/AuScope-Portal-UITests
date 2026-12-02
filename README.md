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
*(Full 285+ layer runs take ~1h 55m with 2 workers.)*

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

