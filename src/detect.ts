/**
 * On-device detection with MediaPipe Tasks Vision. Nothing here leaves the browser.
 * Faces: BlazeFace short-range. Objects: EfficientDet-Lite0 (COCO labels).
 */
import { FaceDetector, FilesetResolver, ObjectDetector } from "@mediapipe/tasks-vision";

const MODELS = "https://storage.googleapis.com/mediapipe-models";
/** short: selfie distance (< ~2 m). full: faces further away (~5 m), meant for a headset / back-camera view. */
export type FaceModel = "short" | "full";
const FACE_MODELS: Record<FaceModel, string> = {
  short: `${MODELS}/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite`,
  full: `${MODELS}/face_detector/blaze_face_full_range/float16/1/blaze_face_full_range.tflite`,
};
const OBJECT_MODEL = `${MODELS}/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite`;

/** COCO labels treated as "screen-like" surfaces that can show private content. */
export const SCREEN_LABELS = new Set(["tv", "laptop", "cell phone"]);

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Detection {
  box: Box;
  score: number;
  label: string; // "face" or a COCO label
}
export interface DetectResult {
  faces: Detection[];
  objects: Detection[];
  ms: number;
}

export class Detectors {
  private constructor(
    private face: FaceDetector,
    private object: ObjectDetector,
    public readonly delegate: "GPU" | "CPU",
    public readonly faceModel: FaceModel,
  ) {}

  /** wasmBase: where public/wasm is served; defaults to "wasm" next to the current page. */
  static async create(onStatus?: (s: string) => void, wasmBase = new URL("wasm", document.baseURI).href, faceModel: FaceModel = "full"): Promise<Detectors> {
    onStatus?.("Loading on-device vision runtime…");
    const fileset = await FilesetResolver.forVisionTasks(wasmBase);
    for (const delegate of ["GPU", "CPU"] as const) {
      try {
        onStatus?.(`Loading face + object models (${delegate})…`);
        const face = await FaceDetector.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: FACE_MODELS[faceModel], delegate },
          runningMode: "VIDEO",
          minDetectionConfidence: 0.5,
        });
        const object = await ObjectDetector.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: OBJECT_MODEL, delegate },
          runningMode: "VIDEO",
          scoreThreshold: 0.35,
          maxResults: 10,
        });
        return new Detectors(face, object, delegate, faceModel);
      } catch (e) {
        if (delegate === "CPU") throw e;
        console.warn("GPU delegate failed, falling back to CPU", e);
      }
    }
    throw new Error("unreachable");
  }

  private lastTs = 0;

  detect(frame: HTMLCanvasElement): DetectResult {
    // VIDEO mode needs strictly increasing timestamps.
    const ts = Math.max(performance.now(), this.lastTs + 1);
    this.lastTs = ts;
    const t0 = performance.now();
    const f = this.face.detectForVideo(frame, ts);
    const o = this.object.detectForVideo(frame, ts);
    const toBox = (b?: { originX: number; originY: number; width: number; height: number }): Box =>
      b ? { x: b.originX, y: b.originY, w: b.width, h: b.height } : { x: 0, y: 0, w: 0, h: 0 };
    return {
      faces: f.detections.map((d) => ({ box: toBox(d.boundingBox), score: d.categories[0]?.score ?? 0, label: "face" })),
      objects: o.detections.map((d) => ({ box: toBox(d.boundingBox), score: d.categories[0]?.score ?? 0, label: d.categories[0]?.categoryName ?? "?" })),
      ms: performance.now() - t0,
    };
  }
}
