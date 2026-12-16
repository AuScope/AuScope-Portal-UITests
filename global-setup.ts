import { FullConfig } from '@playwright/test';
import fs from 'fs';
import path from 'path';

//const portalUrl = 'https://portal.auscope.org.au/';
const portalUrl = 'https://auportal-dev.geoanalytics.group/';

async function globalSetup(config: FullConfig) {
  console.log('globalSetup(start)');
  const dataPath = path.resolve(__dirname, './tests/dynamicData.json');
  try {
    // Check if the file exists before attempting to delete it
    if (fs.existsSync(dataPath)) {
      try {
        fs.unlinkSync(dataPath);
        console.log('globalSetup().File deleted successfully.');
      } catch (unlinkError) {
        console.warn('globalSetup().Warning clearing file:', unlinkError);
      }
    } else {
      console.log('globalSetup().No old data file present. Skipping deletion.');
    }

    // Ensure Target Directory Exists (handles clean checkouts)
    const dirPath = path.dirname(dataPath);
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }

    interface Layer {
      name: any;
      group: any;
    }
    const knownLayers: Layer[] = [];
    const fetchUrl = portalUrl + 'api/getKnownLayers.do';

    // Stagger simultaneous CI shard startups by 0–4s to prevent burst ETIMEDOUT errors
    if (process.env.CI) {
      await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 4000)));
    }

    let getResponse: Response | undefined;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        getResponse = await fetch(fetchUrl, { signal: AbortSignal.timeout(30000) });
        if (!getResponse.ok) {
          throw new Error(`HTTP error! Status: ${getResponse.status}`);
        }
        break;
      } catch (err) {
        console.warn(`globalSetup() fetch attempt ${attempt}/4 failed: ${(err as Error).message}`);
        if (attempt === 4) throw err;
        await new Promise((r) => setTimeout(r, attempt * 3000));
      }
    }

    const response = await getResponse!.json();

    response.data.forEach((layer: any) => {
      const d = { name: layer.name, group: layer.group };
      knownLayers.push(d);
    });

    console.log('globalSetup().knownLayers.length = ', knownLayers.length);
    fs.writeFileSync(dataPath, JSON.stringify(knownLayers, null, 2), 'utf-8');
    console.log('✅ globalSetup().Dynamic test data successfully downloaded.');
  } catch (error) {
    console.error('❌ globalSetup().Failed to fetch dynamic test data:', error);
    process.exit(1);
  }
}

export default globalSetup;
