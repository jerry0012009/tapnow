// Adapted from WorkRally Copilot (MIT, see WorkRally-LICENSE.txt).
// Chrome serializes this function for execution in the active tab's isolated world.
export async function capturePage(expectedUrl, canvasId, archive) {
  if (location.href !== expectedUrl) return { error: "页面已切换，请重新读取。" };
  const clean = value => String(value || "").trim()
    .replace(/https?:\/\/[^\s<>]+/gi, url => {
      try { return new URL(url).origin + new URL(url).pathname; } catch { return "[链接]"; }
    })
    .replace(/(?:bearer\s+|sk-)[\w.-]+/gi, "[已隐藏]")
    .replace(/(?:password|token|api[_-]?key|secret|cookie|密码)\s*[=:：]\s*[^\n]+/gi, "[已隐藏]")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi, "[邮箱]")
    .replace(/\b1[3-9]\d{9}\b/g, "[手机号]");
  const visible = el => el && !el.closest('[hidden],[inert],[aria-hidden="true"],[data-canvas-active="false"]') &&
    el.getClientRects().length && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const valueOf = el => clean(el?.matches('input,textarea')
    ? el.value : el?.innerText ?? el?.textContent);
  const firstVisible = (root, selector) => [...root.querySelectorAll(selector)].find(visible);
  const workrally = location.origin === "https://workrally.qq.com" && /^\/toolbox\/canvas(?:\/|$)/.test(location.pathname);
  const tapnow = location.origin === "https://app.tapnow.ai" || location.origin === "https://app.tapnow.media";
  if (tapnow && !canvasId && !archive) return { error: "请先从 TapNow 工作空间进入具体画布，再读取画布标题、节点和连线。" };
  const source = location.origin + clean(location.pathname);
  const capturedAt = new Date().toISOString();
  let title = clean(document.title) || location.hostname;
  let canvas = null;
  let root = document.body;
  const previews = [];
  let scan = null;
  if (workrally || canvasId) {
    const instances = [...document.querySelectorAll("[data-canvas-instance]")];
    if (instances.length) {
      root = instances.find(el => visible(el) && (workrally || el.dataset.canvasInstance === canvasId));
    }
    const nodeSelector = ".react-flow__node";
    if (!root || !firstVisible(root, `.react-flow, ${nodeSelector}`)) {
      return { error: "当前画布尚未显示。请确认已登录、拥有权限并等待画布载入。" };
    }
    const titleSelector = '[aria-label="画布名称"],input[placeholder="画布名称"],[data-testid="canvas-name"],[data-testid="canvas-title"]';
    const titleField = (!workrally && firstVisible(document, '.ia-tree-row.is-active .ia-tree-title')) ||
      firstVisible(root, titleSelector) || firstVisible(document, titleSelector);
    title = valueOf(titleField) || title;
    // React Flow unmounts offscreen elements. Keep values, never DOM references,
    // from each viewport visited by the original-image scan.
    const summaries = new Map();
    const connections = new Map();
    const isSelected = el => el.matches('.selected,[aria-selected="true"]');
    function collectSummary(scope) {
      const elements = [...scope.querySelectorAll(nodeSelector)].filter(visible);
      const selected = elements.filter(isSelected);
      const editors = 'textarea,[contenteditable="true"],[contenteditable="plaintext-only"],input[placeholder*="提示词"],[role="textbox"]:not(input)';
      const external = [...document.querySelectorAll(editors)].filter(el => visible(el) && !el.closest(nodeSelector) &&
        !el.matches(titleSelector) && !el.closest('[role="search"],[role="dialog"],form[role="search"]') &&
        (!el.closest("[data-canvas-instance]") || root.contains(el)) &&
        !/搜索|search|评论|comment/i.test(`${el.getAttribute("placeholder")} ${el.getAttribute("aria-label")}`));
      const promptEditor = external.find(el => el.matches('[aria-label="提示词"],[aria-label="Prompt" i]')) ||
        external.find(el => !el.closest('.ak-prompt-editor--editor-input') &&
          (el.closest('[data-generation-input-shell],[data-node-generation-workbench],[data-testid*="prompt"]') ||
          /提示词|prompt/i.test(el.getAttribute("placeholder"))));
      for (const el of elements) {
        const key = el.dataset.id || el.dataset.nodeId || el.style.transform || el;
        const previous = summaries.get(key);
        const id = previous?.id || clean(el.dataset.id || el.dataset.nodeId) || `node-${summaries.size + 1}`;
        const type = clean(el.dataset.nodeType || el.dataset.type || [...el.classList].find(name => name.startsWith("react-flow__node-"))?.slice(17)
          || el.querySelector("video,audio,img")?.localName || id.match(/^([a-z]+)-/i)?.[1] || "未知");
        const editor = (selected.length === 1 && selected[0] === el && promptEditor) || firstVisible(el, editors);
        const prompt = valueOf(editor || firstVisible(el, '.cv2-node-running__prompt,[data-testid="canvas-node-prompt-textarea"],[data-photo-editor-prompt]')).slice(0, 4000);
        const text = valueOf(firstVisible(el, '[data-testid="canvas-node-text-content"]') || el).slice(0, 2000);
        summaries.set(key, { id, type, selected: previous?.selected || isSelected(el),
          prompt: previous?.prompt || prompt, text: previous?.text || text });
      }
      for (const el of scope.querySelectorAll('.react-flow__edge,[aria-label^="Edge from "]')) {
        if (!visible(el)) continue;
        const match = /^Edge from (.+) to (.+)$/i.exec(el.getAttribute("aria-label") || "");
        const source = clean(el.dataset.source || match?.[1]);
        const target = clean(el.dataset.target || match?.[2]);
        const key = el.dataset.id || el.id || JSON.stringify([source, target, el.dataset.sourceHandle, el.dataset.targetHandle]);
        if (!connections.has(key) || (source && target)) connections.set(key, { source, target });
      }
    }
    if (archive && workrally) {
      // React Flow virtualizes nodes. Fit the board first, then visit gaps via the minimap.
      const flow = firstVisible(root, '.react-flow');
      if (!flow) return { error: '请等待画布载入后重新备份。' };
      const toolbar = label => firstVisible(document, `[role="button"][aria-label="${label}"]:not([aria-disabled="true"])`);
      const toggle = toolbar('缩略图');
      const openMap = toggle?.getAttribute('aria-pressed') === 'false';
      const markers = () => [...flow.querySelectorAll('.react-flow__minimap-node')];
      const position = (x, y) => `${Math.round(x)},${Math.round(y)}`;
      const visited = new Set();
      const nodes = new Map();
      const captured = new Set();
      const viewport = flow.querySelector('.react-flow__viewport');
      const current = () => location.href === expectedUrl && flow.isConnected;
      async function settle() {
        let stable = 0;
        let previous = '';
        for (let tick = 0; tick < 60; tick++) {
          await new Promise(resolve => setTimeout(resolve, 150));
          if (!current()) throw new Error('画布已切换，请重新备份。');
          const images = [...flow.querySelectorAll('.react-flow__node-image img')];
          const signature = [viewport?.style.transform, markers().length, ...images.map(i => i.currentSrc)].join('|');
          stable = signature === previous && images.every(i => i.complete) ? stable + 1 : 0;
          if (tick >= 10 && stable >= 5) break;
          previous = signature;
        }
      }
      function collect() {
        collectSummary(flow);
        for (const node of flow.querySelectorAll(nodeSelector)) {
          const matrix = new DOMMatrixReadOnly(getComputedStyle(node).transform);
          const key = position(matrix.e, matrix.f);
          const id = node.dataset.id || key;
          const record = nodes.get(id) || { index: nodes.size + 1, image: node.matches('.react-flow__node-image'), found: false };
          nodes.set(id, record);
          if (!record.image) {
            visited.add(key);
            continue;
          }
          for (const image of node.querySelectorAll('[class*="_content_"] > img')) {
            if (!visible(image) || image.closest('button,[role="button"],[class*="_overlay_"]')) continue;
            const url = image.currentSrc || image.src;
            if (!image.naturalWidth || !image.naturalHeight || !url.startsWith('https://zenvideo-pro.gtimg.com/') || url.length > 512) continue;
            if (captured.has(`${id}:${url}`)) continue;
            captured.add(`${id}:${url}`);
            previews.push({ url, node: record.index, selected: node.matches('.selected,[aria-selected="true"]'), width: image.naturalWidth, height: image.naturalHeight });
            record.found = true;
          }
          if (record.found || node.querySelector('[class*="_overlay_"]')) visited.add(key);
        }
      }
      if (openMap) toggle.click();
      try {
        collect();
        toolbar('适配视口')?.click();
        await settle();
        collect();
        const map = markers();
        const markerKey = el => position(el.getAttribute('x'), el.getAttribute('y'));
        const missing = map.map(markerKey).filter(key => !visited.has(key));
        let moved = false;
        for (const key of missing) {
          if (visited.has(key)) continue;
          const marker = markers().find(el => markerKey(el) === key);
          const rect = marker?.getBoundingClientRect();
          if (!rect?.width || !rect.height || !current()) continue;
          marker.dispatchEvent(new MouseEvent('click', { bubbles: true, view: window,
            clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 }));
          moved = true;
          await settle();
          collect();
        }
        if (moved) {
          toolbar('适配视口')?.click();
          await settle();
          collect();
        }
        scan = { total: Math.max(map.length, markers().length), seen: nodes.size, imageNodes: [...nodes.values()].filter(n => n.image).length };
      } finally {
        if (openMap && current() && toggle.getAttribute('aria-pressed') === 'true') toggle.click();
      }
    } else {
      collectSummary(root);
    }
    if (archive && !workrally) {
      const elements = [...root.querySelectorAll(nodeSelector)].filter(visible);
      for (const [index, node] of elements.entries()) {
        if (!node.matches('.react-flow__node-image')) continue;
        const images = [...node.querySelectorAll('img')].filter(image => visible(image) &&
          image.naturalWidth && image.naturalHeight && !image.closest('button,[role="button"],.cv2-reference-face,[class*="_overlay_"]'));
        if (images.length !== 1) continue;
        const image = images[0];
        const url = image.currentSrc || image.src;
        if (!url.startsWith('https://') || url.length > 512) continue;
        previews.push({ url, node: index + 1, selected: isSelected(node), width: image.naturalWidth, height: image.naturalHeight });
      }
    }
    const nodes = [...summaries.values()].sort((a, b) => Number(b.selected) - Number(a.selected)).slice(0, 200);
    const edges = [...connections.values()].slice(0, 500);
    const site = workrally ? "workrally" : "tapnow";
    const prompts = nodes.filter(node => node.prompt).length;
    const coverage = `已渲染节点 ${summaries.size}，连线 ${connections.size}，可读提示词 ${prompts}。仅收录前 200 个节点和 500 条连线，每节点提示词最多 4000 字，正文最多 2000 字。选中节点后可重新读取外部编辑区。`;
    const lines = nodes.map(node => {
      const content = [node.prompt && `提示词：${node.prompt}`, node.text !== node.prompt && node.text].filter(Boolean);
      return `${node.selected ? '★ ' : ''}${node.type} · ${node.id} ${content.join(' · ') || '（未显示文字）'}`;
    });
    const summary = [`${workrally ? 'WorkRally' : 'TapNow'} · ${title}`, coverage, ...lines,
      ...edges.map(edge => `${edge.source || '?'} → ${edge.target || '?'}`)].join("\n");
    canvas = { site, canvasId, title, nodeCount: nodes.length, edgeCount: edges.length, nodes, edges, coverage, summary };
  }

  const excluded = 'form,button,input,textarea,select,script,style,noscript,template,iframe,object,embed,[contenteditable],[role="textbox"],#tapnow-companion-host,#tapnow-dual-companion-host';
  const selectionRange = window.getSelection();
  const selectedText = !archive && !canvas && selectionRange?.rangeCount && !selectionRange.isCollapsed &&
    !selectionRange.anchorNode?.parentElement?.closest(excluded) && !selectionRange.getRangeAt(0).cloneContents().querySelector(excluded)
    ? clean(selectionRange.toString()) : "";
  const headings = canvas ? [title] : [...root.querySelectorAll("h1,h2,h3")].filter(visible).map(valueOf).slice(0, 30);
  const media = { images: 0, videos: 0, audios: 0, canvases: 0, embedded: 0 };
  const output = document.createElement("article");
  let imageBudget = 5_000_000;
  let size = 0;
  // Rebuild inert markup from visible text and readable raster pixels only.
  function visit(node, parent) {
    if (size >= 500_000) return;
    if (node.nodeType === Node.TEXT_NODE) {
      if (canvas) return;
      const text = node.textContent.slice(0, 500_000 - size);
      size += text.length;
      parent.append(text);
      return;
    }
    if (!(node instanceof HTMLElement) || node.matches(excluded) ||
        (!visible(node) && getComputedStyle(node).display !== "contents")) return;
    const tag = node.localName;
    if (["video", "audio", "img", "canvas"].includes(tag)) {
      media[({ video: "videos", audio: "audios", img: "images", canvas: "canvases" })[tag]]++;
      if (!archive || imageBudget <= 0 || !["img", "canvas"].includes(tag)) return;
      try {
        const bitmap = document.createElement("canvas");
        const width = node.naturalWidth || node.width;
        const height = node.naturalHeight || node.height;
        const scale = Math.min(1, 1200 / Math.max(width, height));
        bitmap.width = width * scale;
        bitmap.height = height * scale;
        if (!bitmap.width || !bitmap.height) return;
        bitmap.getContext("2d").drawImage(node, 0, 0, bitmap.width, bitmap.height);
        const src = bitmap.toDataURL("image/webp", 0.82);
        if (src.length > imageBudget) return;
        imageBudget -= src.length;
        const image = document.createElement("img");
        image.src = src;
        parent.append(image);
        media.embedded++;
      } catch { /* Cross-origin pixels are excluded and reflected in coverage. */ }
      return;
    }
    const block = /^(h[1-6]|p|div|li|blockquote|br|pre|section|article|tr)$/.test(tag);
    const target = block && !canvas ? document.createElement(tag) : parent;
    for (const child of node.childNodes) visit(child, target);
    if (target !== parent && (target.hasChildNodes() || tag === "br")) {
      target.append("\n");
      parent.append(target);
    }
  }
  visit(root, output);
  output.normalize();
  for (const el of [output, ...output.querySelectorAll("*")]) {
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) node.textContent = clean(node.textContent) + (node.textContent.endsWith("\n") ? "\n" : " ");
    }
  }
  const fullText = canvas?.summary || selectedText || output.textContent.trim();
  if (!fullText && !media.embedded) return { error: "未读取到可见内容，请等待加载完成后重试。" };
  const text = fullText.slice(0, 14000);
  const result = { title, source, capturedAt, selection: selectedText.slice(0, 14000), headings, media, canvas, text, truncated: text.length < fullText.length };
  if (!archive) return result;
  const banner = document.createElement("header");
  banner.textContent = `${title}\n${source} · ${capturedAt}\n${media.embedded ? '含静态图片' : '仅文字'} · 内嵌 ${media.embedded}/${media.images + media.canvases} 张图片或画布，未嵌入 ${media.videos} 视频、${media.audios} 音频。${size >= 500_000 ? '正文已截断。' : ''}`;
  if (canvas) {
    const summary = document.createElement("pre");
    summary.textContent = fullText;
    output.prepend(summary);
  }
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>TapNow Companion 网页快照</title><style>body{max-width:880px;margin:auto;padding:20px;font:16px/1.6 system-ui;overflow-wrap:anywhere}header,pre{white-space:pre-wrap}header{background:#edf6f5;padding:12px}img{max-width:100%}</style>${banner.outerHTML}${output.outerHTML}</html>`;
  return { title, url: source, capturedAt, searchText: fullText, html, media, previews, scan, canvas };
}
