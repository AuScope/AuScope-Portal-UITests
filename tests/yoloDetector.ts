import * as ort from 'onnxruntime-web';
import { PNG } from 'pngjs';
import * as path from 'path';
import * as fs from 'fs';

export interface YoloDetection {
  /** Absolute screen X coordinate ready for page.mouse.click() */
  absoluteX: number;
  /** Absolute screen Y coordinate ready for page.mouse.click() */
  absoluteY: number;
  /** Model confidence (0..1) */
  conf: number;
  /** Width in CSS pixels */
  w: number;
  /** Height in CSS pixels */
  h: number;
}

let cachedSession: ort.InferenceSession | null = null;

async function getYoloSession(): Promise<ort.InferenceSession | null> {
  if (cachedSession) return cachedSession;
  const modelPath = path.resolve(__dirname, '../models/auscope-yolo11n.onnx');
  if (!fs.existsSync(modelPath)) return null;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = true;
  cachedSession = await ort.InferenceSession.create(modelPath, {
    executionProviders: ['wasm']
  });
  return cachedSession;
}

function computeIoU(
  a: { x1: number; y1: number; x2: number; y2: number },
  b: { x1: number; y1: number; x2: number; y2: number }
): number {
  const interX1 = Math.max(a.x1, b.x1);
  const interY1 = Math.max(a.y1, b.y1);
  const interX2 = Math.min(a.x2, b.x2);
  const interY2 = Math.min(a.y2, b.y2);
  const interArea = Math.max(0, interX2 - interX1) * Math.max(0, interY2 - interY1);
  const areaA = (a.x2 - a.x1) * (a.y2 - a.y1);
  const areaB = (b.x2 - b.x1) * (b.y2 - b.y1);
  return interArea / (areaA + areaB - interArea + 1e-6);
}

/**
 * Runs YOLO11n ONNX detection on a Cesium canvas PNG buffer and returns
 * screen coordinates sorted highest-confidence first.
 */
export async function detectMapFeaturesWithYolo(
  pngBuffer: Buffer,
  canvasBox: { x: number; y: number; width: number; height: number },
  confThreshold: number = 0.12
): Promise<YoloDetection[]> {
  const session = await getYoloSession();
  if (!session) return [];

  const img = PNG.sync.read(pngBuffer);
  const srcW = img.width;
  const srcH = img.height;
  const modelSize = 640;

  // Letterbox resize (maintain aspect ratio with 114/255 grey padding)
  const scale = Math.min(modelSize / srcW, modelSize / srcH);
  const newW = Math.round(srcW * scale);
  const newH = Math.round(srcH * scale);
  const padX = Math.floor((modelSize - newW) / 2);
  const padY = Math.floor((modelSize - newH) / 2);

  const floatData = new Float32Array(3 * modelSize * modelSize);
  floatData.fill(114 / 255);

  const area = modelSize * modelSize;
  for (let dy = 0; dy < newH; dy++) {
    const sy = Math.min(srcH - 1, Math.floor(dy / scale));
    const outY = dy + padY;
    for (let dx = 0; dx < newW; dx++) {
      const sx = Math.min(srcW - 1, Math.floor(dx / scale));
      const outX = dx + padX;
      const srcIdx = (srcW * sy + sx) << 2;
      const dstIdx = outY * modelSize + outX;

      floatData[dstIdx] = img.data[srcIdx] / 255;
      floatData[area + dstIdx] = img.data[srcIdx + 1] / 255;
      floatData[2 * area + dstIdx] = img.data[srcIdx + 2] / 255;
    }
  }

  const tensor = new ort.Tensor('float32', floatData, [1, 3, modelSize, modelSize]);
  const results = await session.run({ [session.inputNames[0]]: tensor });
  const output = results[session.outputNames[0]];
  const data = output.data as Float32Array;
  const numAnchors = output.dims[2]; // 8400 for 640x640

  const rawBoxes: Array<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    cx: number;
    cy: number;
    conf: number;
  }> = [];

  let maxConf = 0;
  for (let i = 0; i < numAnchors; i++) {
    const conf = data[4 * numAnchors + i];
    if (conf > maxConf) maxConf = conf;
    if (conf < confThreshold) continue;

    const cx640 = data[0 * numAnchors + i];
    const cy640 = data[1 * numAnchors + i];
    const w640 = data[2 * numAnchors + i];
    const h640 = data[3 * numAnchors + i];

    // Undo letterbox padding & scale back to original PNG pixel coordinates
    const cxSrc = (cx640 - padX) / scale;
    const cySrc = (cy640 - padY) / scale;
    const wSrc = w640 / scale;
    const hSrc = h640 / scale;

    // Exclude left sidebar / top toolbar / right control strip
    const normX = cxSrc / srcW;
    const normY = cySrc / srcH;
    if (normX < 0.14 || normX > 0.90 || normY < 0.10 || normY > 0.97) continue;

    rawBoxes.push({
      x1: cxSrc - wSrc / 2,
      y1: cySrc - hSrc / 2,
      x2: cxSrc + wSrc / 2,
      y2: cySrc + hSrc / 2,
      cx: cxSrc,
      cy: cySrc,
      conf
    });
  }

  // Non-Maximum Suppression (IoU > 0.45)
  rawBoxes.sort((a, b) => b.conf - a.conf);
  const kept: typeof rawBoxes = [];
  for (const box of rawBoxes) {
    if (!kept.some((k) => computeIoU(k, box) > 0.45)) {
      kept.push(box);
    }
  }

  if (kept.length === 0) {
    console.log(`[YOLO11n] 0 boxes >= ${confThreshold} (max raw conf: ${(maxConf * 100).toFixed(1)}%)`);
  }
  
  return kept.map((box) => ({
    absoluteX: Math.round(canvasBox.x + (box.cx / srcW) * canvasBox.width),
    absoluteY: Math.round(canvasBox.y + (box.cy / srcH) * canvasBox.height),
    conf: box.conf,
    w: Math.round(((box.x2 - box.x1) / srcW) * canvasBox.width),
    h: Math.round(((box.y2 - box.y1) / srcH) * canvasBox.height)
  }));
}

