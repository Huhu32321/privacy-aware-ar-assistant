// Copies MediaPipe's WASM runtime into public/ so it is served from this site, not a CDN.
import { cpSync, mkdirSync } from "node:fs";
mkdirSync("public/wasm", { recursive: true });
cpSync("node_modules/@mediapipe/tasks-vision/wasm", "public/wasm", { recursive: true });
console.log("copied MediaPipe wasm -> public/wasm");
