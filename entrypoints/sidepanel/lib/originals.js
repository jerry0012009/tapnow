import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js/lib/zip-core-custom.js';

// Only the two known preview transformations can be mapped to original files.
function originalUrl(page, preview) {
  if (/^https:\/\/workrally\.qq\.com\/toolbox\/canvas(?:\/|$)/.test(page) &&
      /^https:\/\/zenvideo-pro\.gtimg\.com\/animation_aigc\/u\/short_series\/assets\/upload\/(?:[\w-]+\/){1,6}[\w.-]+\.(?:png|jpe?g|webp)(?:\?imageMogr2\/thumbnail\/\d+x(?:\/format\/(?:avif|webp))?(?:\/ignore-error\/1)?)?$/i.test(preview)) {
    return preview.split('?')[0];
  }
  if (/^https:\/\/app\.tapnow\.(?:media|ai)\//.test(page) &&
      /^https:\/\/files\.tapnow\.(?:media|top)\/api\/conversation\/storage\/uploads\/[\w-]+\?variant_name=small$/.test(preview)) {
    return preview.split('?')[0];
  }
  return null;
}

export function collectOriginals(page, previews, matchedNodes = new Set()) {
  const unique = new Map();
  for (const image of previews) {
    const url = originalUrl(page, image.url);
    if (!url) continue;
    matchedNodes.add(image.node);
    const prior = unique.get(url);
    if (!prior || (image.selected && !prior.selected) || (image.node === prior.node && image.width < prior.width)) {
      unique.set(url, image);
    }
  }
  return [...unique.values()].sort((a, b) => Number(b.selected) - Number(a.selected));
}

export async function fetchOriginal(page, image) {
  const url = originalUrl(page, image.url);
  if (!url) throw new Error('无法识别原图地址，请重新备份。');
  const response = await fetch(url, {
    credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(45000)
  });
  if (response.status !== 200) throw new Error(`原图访问失败（HTTP ${response.status}），请在画布中重新备份。`);
  const blob = await response.blob();
  const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[blob.type];
  if (!extension) throw new Error('平台未返回支持的图片格式。');
  const bitmap = await createImageBitmap(blob);
  const { width, height } = bitmap;
  bitmap.close();
  if (width < image.width || height < image.height || (url !== image.url && width === image.width && height === image.height)) {
    throw new Error('分辨率没有超过预览图，已停止下载。请在平台核对原图。');
  }
  return { blob, extension, width, height };
}

export async function originalArchive(backup, onProgress) {
  const writer = new ZipWriter(new BlobWriter('application/zip'), { level: 0, useWebWorkers: false });
  const failures = [];
  let completed = 0;
  const images = backup.media.originals;
  for (const [index, image] of images.entries()) {
    onProgress(index + 1, images.length);
    let original;
    try {
      original = await fetchOriginal(backup.url, image);
    } catch {
      failures.push(image.node);
      continue;
    }
    const { blob, width, height, extension } = original;
    const name = `${String(index + 1).padStart(4, '0')}-node${image.node}-${width}x${height}.${extension}`;
    await writer.add(name, new BlobReader(blob));
    completed++;
  }
  return { archive: await writer.close(), completed, failures };
}
