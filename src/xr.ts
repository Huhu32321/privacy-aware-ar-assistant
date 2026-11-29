/**
 * WebXR immersive-ar session for phones (Android Chrome) and headsets (Quest Browser).
 *
 * The privacy filter needs camera pixels. Two ways to get them, tried in this order:
 *  1. "raw":  WebXR Raw Camera Access (optional feature "camera-access", Android Chrome with ARCore).
 *             Each XR frame exposes the camera image as a WebGL texture; we read it back into the
 *             same `work` canvas the rest of the pipeline uses.
 *  2. "media": getUserMedia while the session runs (some headset browsers expose the passthrough
 *             cameras this way). main.ts handles it like the normal camera source.
 * If neither works the session still runs (answers stay visible over the real world), and the
 * overlay says that no frames can be filtered or sent.
 *
 * Not every browser has camera-access in its WebXR types, so those calls are typed loosely.
 */

export type CameraPath = "raw" | "media" | "none";

export async function arSupported(): Promise<boolean> {
  try {
    return !!navigator.xr && (await navigator.xr.isSessionSupported("immersive-ar"));
  } catch {
    return false;
  }
}

export interface ArOptions {
  overlay: HTMLElement; // DOM overlay root: the only page content visible during the session
  work: HTMLCanvasElement; // receives the camera frame at processing resolution
  maxSide: number;
  readEvery: number; // read camera pixels every N XR frames (readPixels is not free)
  onFrame(newPixels: boolean): void; // called once per XR frame
  onEnd(): void;
}

export interface ArSession {
  path: CameraPath;
  end(): Promise<void>;
  setPath(p: CameraPath): void;
}

export async function startAR(o: ArOptions): Promise<ArSession> {
  const xr = navigator.xr!;
  const session = await xr.requestSession("immersive-ar", {
    optionalFeatures: ["camera-access", "dom-overlay", "local"],
    domOverlay: { root: o.overlay },
  } as XRSessionInit);

  const glCanvas = document.createElement("canvas");
  const gl = glCanvas.getContext("webgl2", { xrCompatible: true, alpha: true }) as WebGL2RenderingContext;
  await gl.makeXRCompatible();
  const layer = new XRWebGLLayer(session, gl);
  await session.updateRenderState({ baseLayer: layer });
  let space: XRReferenceSpace;
  try {
    space = await session.requestReferenceSpace("local");
  } catch {
    space = await session.requestReferenceSpace("viewer");
  }

  const enabled: readonly string[] = (session as any).enabledFeatures ?? [];
  const binding: any = enabled.includes("camera-access") && "XRWebGLBinding" in window ? new XRWebGLBinding(session, gl) : null;
  let path: CameraPath = binding ? "raw" : "none";

  const fb = gl.createFramebuffer();
  const full = document.createElement("canvas"); // camera image at native size, flipped upright
  let buf = new Uint8ClampedArray(0);
  let frameNo = 0;
  let sawCamera = false;

  function readCamera(frame: XRFrame): boolean {
    const pose = frame.getViewerPose(space);
    const view: any = pose?.views[0];
    const cam = view?.camera;
    if (!cam) return false;
    sawCamera = true;
    const tex = binding.getCameraImage(cam) as WebGLTexture | null;
    if (!tex) return false;
    const w = cam.width as number, h = cam.height as number;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false;
    if (buf.length !== w * h * 4) buf = new Uint8ClampedArray(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    // GL rows run bottom-up: flip while copying into the 2D canvas.
    if (full.width !== w || full.height !== h) (full.width = w), (full.height = h);
    const img = new ImageData(w, h);
    const row = w * 4;
    for (let y = 0; y < h; y++) img.data.set(buf.subarray((h - 1 - y) * row, (h - y) * row), y * row);
    full.getContext("2d")!.putImageData(img, 0, 0);
    const s = Math.min(1, o.maxSide / Math.max(w, h));
    const W = Math.round(w * s), H = Math.round(h * s);
    if (o.work.width !== W || o.work.height !== H) (o.work.width = W), (o.work.height = H);
    o.work.getContext("2d")!.drawImage(full, 0, 0, W, H);
    return true;
  }

  const onXRFrame = (_t: number, frame: XRFrame) => {
    session.requestAnimationFrame(onXRFrame);
    let fresh = false;
    if (path === "raw" && frameNo++ % o.readEvery === 0) {
      try {
        fresh = readCamera(frame);
      } catch {
        fresh = false;
      }
      // camera-access was granted but no camera image arrives after a while: give up on this path
      if (!sawCamera && frameNo > 90) path = "none";
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    o.onFrame(fresh);
  };
  session.requestAnimationFrame(onXRFrame);
  session.addEventListener("end", () => o.onEnd());

  return {
    get path() {
      return path;
    },
    setPath(p: CameraPath) {
      path = p;
    },
    end: () => session.end().catch(() => undefined),
  };
}
