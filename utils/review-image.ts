import { dataUrlByteLength, MAX_SINGLE_IMAGE_BYTES } from "./limits";
import type { ReviewDraft } from "./reviewer";

type Material = NonNullable<ReviewDraft["imageMaterials"]>[number];
export type CapturedImage = Pick<Material, "dataUrl" | "compression"> & { sourceUrl?: string; error?: string };

function dataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob.slice(0, blob.size, blob.type.split(";")[0]));
  });
}

// Keep dimensions, alpha and the original version for stale-draft checks.
// Review and feedback must use the exact same copy, or both keep the original.
export async function fitFeedbackImages(images: Material[]): Promise<Material[] | undefined> {
  if (!images.length || images.length > 8 || images.some(image => !image.dataUrl)) return;
  const sizes = images.map(image => dataUrlByteLength(image.dataUrl!));
  if (images.every(image => image.dataUrl!.length <= 4_000_000) && sizes.reduce((n, size) => n + size, 0) <= 6_000_000) return;
  const budget = Math.min(2_999_970, Math.floor(6_000_000 / images.length));
  const prepared = [...images];
  try {
    for (const [index, image] of images.entries()) {
      if (sizes[index] <= budget) continue;
      const bitmap = await createImageBitmap(await (await fetch(image.dataUrl!)).blob());
      try {
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext("2d");
        if (!context) return;
        context.drawImage(bitmap, 0, 0);
        for (const quality of [0.96, 0.9]) {
          const blob = await canvas.convertToBlob({ type: "image/webp", quality });
          if (blob.size > budget) continue;
          prepared[index] = { ...image, dataUrl: await dataUrl(blob), compression: {
            ...image.compression, applied: true, method: `full-resolution-webp-${quality}`, preparedBytes: blob.size
          } };
          break;
        }
        if (prepared[index] === image) return;
      } finally { bitmap.close(); }
    }
    return prepared;
  } catch { return; } // A failed optional copy must never block review.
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
