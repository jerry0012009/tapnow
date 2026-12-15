import { MAX_SINGLE_IMAGE_BYTES } from "./limits";
import type { ReviewDraft } from "./reviewer";

type Material = NonNullable<ReviewDraft["imageMaterials"]>[number];
export type CapturedImage = Pick<Material, "dataUrl" | "compression"> & { sourceUrl?: string; error?: string };

async function dataUrl(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return `data:${blob.type.split(";")[0]};base64,${btoa(binary)}`;
}

// Measure decoded originals, never the canvas thumbnail. Preserve bytes below
// the single-image limit. Page and extension fetches must produce the same replay.
export async function prepareOriginal(blob: Blob, sourceUrl: string): Promise<CapturedImage> {
  if (!blob.size || !blob.type.startsWith("image/")) return { error: "原图响应无效。" };
  const bitmap = await createImageBitmap(blob);
  const { width, height } = bitmap;
  let output = blob;
  let scale = 1;
  try {
    if (blob.size > MAX_SINGLE_IMAGE_BYTES) {
      scale = Math.min(1, 2048 / Math.max(width, height));
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("无法压缩原图。");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.82, 0.68, 0.52]) {
        output = await canvas.convertToBlob({ type: "image/jpeg", quality });
        if (output.size <= MAX_SINGLE_IMAGE_BYTES) break;
      }
      if (output.size > MAX_SINGLE_IMAGE_BYTES) return { error: "原图压缩后仍超出发送上限。" };
    }
  } finally { bitmap.close(); }
  return { sourceUrl, dataUrl: await dataUrl(output), compression: {
    applied: output !== blob, method: output === blob ? "original" : "offscreen-canvas-jpeg-2048",
    originalBytes: blob.size, preparedBytes: output.size, originalWidth: width, originalHeight: height,
    preparedWidth: Math.max(1, Math.round(width * scale)), preparedHeight: Math.max(1, Math.round(height * scale)), scale
  } };
}
