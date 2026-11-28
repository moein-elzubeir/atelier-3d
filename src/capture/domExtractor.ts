export interface CandidateImageRect {
  x: number;
  y: number;
  w: number;
  h: number;
  viewportW: number;
  viewportH: number;
}

export interface CandidateImage {
  url: string;
  alt: string;
  width: number;
  height: number;
  rect?: CandidateImageRect;
}

export interface PageSnapshot {
  url: string;
  title: string;
  brand?: string;
  priceAmount?: number;
  priceCurrency?: string;
  description: string;
  candidateImages: CandidateImage[];
  sizeOptions: string[];
  tableText: string;
  visibleBodyText: string;
}

export interface ModalTableSnapshot {
  frameUrl: string;
  tableText: string;
  modalText: string;
}

/**
 * STRICTLY SELF-CONTAINED function executed inside the active shopping tab via
 * `chrome.scripting.executeScript({ func: extractPageSnapshot })`.
 * Must NEVER reference module-level variables, imports, or outer helpers.
 */
export function extractPageSnapshot(): PageSnapshot {
  const MAX_TEXT = 10000;

  const normalizeUrl = (raw: string | null | undefined): string | null => {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return null;
    try {
      const abs = new URL(trimmed, window.location.href).href;
      if (abs.startsWith('http://') || abs.startsWith('https://')) return abs;
      return null;
    } catch {
      return null;
    }
  };

  const pickLargestSrcset = (srcset: string | null | undefined): string | null => {
    if (!srcset) return null;
    let bestUrl: string | null = null;
    let bestScore = -1;
    const parts = srcset.split(',');
    for (let i = 0; i < parts.length; i++) {
      const tokens = parts[i]!.trim().split(/\s+/);
      const url = normalizeUrl(tokens[0]);
      if (!url) continue;
      const desc = tokens[1] ?? '1x';
      const num = parseFloat(desc) || 1;
      const score = desc.endsWith('w') ? num : num * 1000;
      if (score > bestScore) {
        bestScore = score;
        bestUrl = url;
      }
    }
    return bestUrl;
  };

  // Recursively flatten JSON-LD blocks (@graph, arrays, nested Product nodes)
  const flattenJsonLd = (node: unknown, out: Record<string, unknown>[]): void => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) flattenJsonLd(node[i], out);
      return;
    }
    if (typeof node === 'object') {
      const rec = node as Record<string, unknown>;
      out.push(rec);
      if (rec['@graph']) flattenJsonLd(rec['@graph'], out);
      if (rec['mainEntity']) flattenJsonLd(rec['mainEntity'], out);
    }
  };

  const hasProductType = (rec: Record<string, unknown>): boolean => {
    const t = rec['@type'];
    if (typeof t === 'string') return t.toLowerCase().includes('product');
    if (Array.isArray(t)) {
      return t.some((v) => typeof v === 'string' && v.toLowerCase().includes('product'));
    }
    return false;
  };

  const jsonLdNodes: Record<string, unknown>[] = [];
  const scripts = document.querySelectorAll('script[type="application/ld+json"]');
  for (let i = 0; i < scripts.length; i++) {
    try {
      const parsed = JSON.parse(scripts[i]?.textContent ?? '');
      flattenJsonLd(parsed, jsonLdNodes);
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  let title = '';
  let brand: string | undefined;
  let priceAmount: number | undefined;
  let priceCurrency: string | undefined;
  let description = '';
  const seenUrls = new Set<string>();
  const candidateImages: CandidateImage[] = [];

  const pushImageUrl = (
    rawUrl: string | null | undefined,
    alt = '',
    width = 0,
    height = 0,
    rect?: CandidateImageRect,
  ) => {
    const url = normalizeUrl(rawUrl);
    if (!url || seenUrls.has(url)) return;
    if (/\.svg(\?|$)/i.test(url)) return;
    seenUrls.add(url);
    candidateImages.push({ url, alt, width, height, rect });
  };

  const productNode = jsonLdNodes.find(hasProductType);
  if (productNode) {
    if (typeof productNode['name'] === 'string') title = productNode['name'].trim();
    if (typeof productNode['description'] === 'string') {
      description = productNode['description'].trim();
    }
    const rawBrand = productNode['brand'];
    if (typeof rawBrand === 'string') {
      brand = rawBrand.trim();
    } else if (rawBrand && typeof rawBrand === 'object' && typeof (rawBrand as Record<string, unknown>)['name'] === 'string') {
      brand = ((rawBrand as Record<string, unknown>)['name'] as string).trim();
    }

    const extractOfferPrice = (offer: unknown): void => {
      if (!offer || priceAmount !== undefined) return;
      if (Array.isArray(offer)) {
        for (let i = 0; i < offer.length; i++) extractOfferPrice(offer[i]);
        return;
      }
      if (typeof offer === 'object') {
        const rec = offer as Record<string, unknown>;
        const rawP = rec['price'] ?? rec['lowPrice'];
        const parsedP = typeof rawP === 'number' ? rawP : typeof rawP === 'string' ? parseFloat(rawP.replace(/[^\d.]/g, '')) : NaN;
        if (Number.isFinite(parsedP) && parsedP > 0) {
          priceAmount = parsedP;
          if (typeof rec['priceCurrency'] === 'string') {
            priceCurrency = rec['priceCurrency'].trim().toUpperCase();
          }
        }
        if (rec['offers']) extractOfferPrice(rec['offers']);
      }
    };
    extractOfferPrice(productNode['offers']);

    const extractJsonImages = (imgField: unknown): void => {
      if (!imgField) return;
      if (typeof imgField === 'string') {
        pushImageUrl(imgField, title, 800, 800);
      } else if (Array.isArray(imgField)) {
        for (let i = 0; i < imgField.length; i++) extractJsonImages(imgField[i]);
      } else if (typeof imgField === 'object') {
        const rec = imgField as Record<string, unknown>;
        if (typeof rec['url'] === 'string') pushImageUrl(rec['url'], title, 800, 800);
        else if (typeof rec['contentUrl'] === 'string') pushImageUrl(rec['contentUrl'], title, 800, 800);
      }
    };
    extractJsonImages(productNode['image']);
  }

  // OpenGraph / Meta fallbacks
  const metaContent = (selector: string): string =>
    (document.querySelector(selector)?.getAttribute('content') ?? '').trim();

  if (!title) {
    title =
      metaContent('meta[property="og:title"]') ||
      (document.querySelector('h1')?.textContent ?? '').trim() ||
      document.title.trim();
  }
  if (!brand) {
    brand =
      metaContent('meta[property="og:site_name"]') ||
      metaContent('meta[property="product:brand"]') ||
      window.location.hostname.replace(/^www\./, '').split('.')[0];
  }
  if (!description) {
    description = metaContent('meta[property="og:description"]') || metaContent('meta[name="description"]');
  }
  if (priceAmount === undefined) {
    const ogPrice = parseFloat(metaContent('meta[property="product:price:amount"]').replace(/[^\d.]/g, ''));
    if (Number.isFinite(ogPrice) && ogPrice > 0) {
      priceAmount = ogPrice;
      priceCurrency = metaContent('meta[property="product:price:currency"]').toUpperCase() || undefined;
    }
  }
  const ogImg = metaContent('meta[property="og:image"]');
  if (ogImg) pushImageUrl(ogImg, title, 800, 800);

  // Scan visible DOM product images + <picture><source srcset> + data-src
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const imgs = document.querySelectorAll('img');
  for (let i = 0; i < imgs.length && candidateImages.length < 16; i++) {
    const img = imgs[i]!;
    const rect = img.getBoundingClientRect();
    const w = Math.max(img.naturalWidth || 0, Math.round(rect.width));
    const h = Math.max(img.naturalHeight || 0, Math.round(rect.height));
    if (w > 0 && h > 0 && (w < 180 || h < 180)) continue;

    let bestSrc =
      pickLargestSrcset(img.getAttribute('srcset')) ||
      pickLargestSrcset(img.getAttribute('data-srcset')) ||
      img.currentSrc ||
      img.getAttribute('src') ||
      img.getAttribute('data-src');

    if (img.parentElement && img.parentElement.tagName === 'PICTURE') {
      const sources = img.parentElement.querySelectorAll('source');
      for (let j = 0; j < sources.length; j++) {
        const sUrl = pickLargestSrcset(sources[j]?.getAttribute('srcset'));
        if (sUrl) {
          bestSrc = sUrl;
          break;
        }
      }
    }

    const visibleRect: CandidateImageRect | undefined =
      rect.width >= 160 && rect.height >= 160 && rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw
        ? {
            x: Math.max(0, Math.round(rect.left)),
            y: Math.max(0, Math.round(rect.top)),
            w: Math.round(Math.min(rect.width, vw - Math.max(0, rect.left))),
            h: Math.round(Math.min(rect.height, vh - Math.max(0, rect.top))),
            viewportW: vw,
            viewportH: vh,
          }
        : undefined;

    pushImageUrl(bestSrc, img.alt || '', w, h, visibleRect);
  }

  // Helper to check if element is genuinely visible (strips hidden prompt-injection divs)
  const hasRealLayout = (document.body?.getBoundingClientRect().width ?? 0) > 0;
  const isNodeVisible = (el: Element): boolean => {
    let cur: Element | null = el;
    while (cur && cur !== document.documentElement) {
      if (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true') {
        return false;
      }
      const style = window.getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false;
      }
      cur = cur.parentElement;
    }
    if (hasRealLayout) {
      const style = window.getComputedStyle(el);
      const htmlEl = el as HTMLElement;
      if (htmlEl.offsetParent === null && style.position !== 'fixed' && style.position !== 'sticky') {
        if (!el.closest('[role="dialog"], [aria-modal="true"]')) {
          return false;
        }
      }
    }
    return true;
  };

  // Collect visible size selector options
  const sizeSet = new Set<string>();
  const sizePattern = /^(XXS|XS|S|M|L|XL|XXL|2XL|3XL|OS|ONE SIZE|\d{2,3}|US\s?\d{1,2}|UK\s?\d{1,2}|EU\s?\d{2}|IT\s?\d{2}|FR\s?\d{2}|W\d{2}(\/L\d{2})?)$/i;
  const optionEls = document.querySelectorAll('button, option, [role="radio"], [role="option"], label');
  for (let i = 0; i < optionEls.length && sizeSet.size < 20; i++) {
    const el = optionEls[i]!;
    if (el.tagName !== 'OPTION' && !isNodeVisible(el)) continue;
    const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ');
    if (text.length >= 1 && text.length <= 14 && sizePattern.test(text)) {
      sizeSet.add(text.toUpperCase());
    }
  }

  // Scrape visible tables (size charts / spec tables)
  const tableChunks: string[] = [];
  const tables = document.querySelectorAll('table');
  for (let i = 0; i < tables.length; i++) {
    const table = tables[i]!;
    if (!isNodeVisible(table)) continue;
    const rows = table.querySelectorAll('tr');
    const rowLines: string[] = [];
    for (let r = 0; r < rows.length; r++) {
      const cells = rows[r]!.querySelectorAll('th, td');
      const cols: string[] = [];
      for (let c = 0; c < cells.length; c++) {
        cols.push((cells[c]?.textContent ?? '').trim().replace(/\s+/g, ' '));
      }
      if (cols.some((v) => v.length > 0)) rowLines.push(cols.join(' | '));
    }
    if (rowLines.length > 0) tableChunks.push(rowLines.join('\n'));
  }

  // Collect sanitized visible body text (skipping scripts, styles, nav, footer, hidden nodes)
  const textParts: string[] = [];
  let charCount = 0;
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node && charCount < MAX_TEXT) {
    const parent = node.parentElement;
    if (
      parent &&
      !parent.closest('script, style, noscript, svg, nav, footer') &&
      isNodeVisible(parent)
    ) {
      const txt = (node.textContent ?? '').trim().replace(/\s+/g, ' ');
      if (txt.length >= 2) {
        textParts.push(txt);
        charCount += txt.length + 1;
      }
    }
    node = walker.nextNode();
  }

  return {
    url: window.location.href,
    title: title.slice(0, 240),
    brand: brand?.slice(0, 120),
    priceAmount,
    priceCurrency,
    description: description.slice(0, 1500),
    candidateImages: candidateImages.slice(0, 12),
    sizeOptions: Array.from(sizeSet),
    tableText: tableChunks.join('\n---\n').slice(0, 4500),
    visibleBodyText: textParts.join('\n').slice(0, MAX_TEXT),
  };
}

/**
 * STRICTLY SELF-CONTAINED function executed with `allFrames: true` during Step 2
 * (`SNAP_SIZE_GUIDE`) to extract size charts from modals and cross-origin iframes.
 */
export function extractModalTables(): ModalTableSnapshot {
  const hasRealLayout = (document.body?.getBoundingClientRect().width ?? 0) > 0;
  const isNodeVisible = (el: Element): boolean => {
    let cur: Element | null = el;
    while (cur && cur !== document.documentElement) {
      if (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true') {
        return false;
      }
      const style = window.getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false;
      }
      cur = cur.parentElement;
    }
    if (hasRealLayout) {
      const style = window.getComputedStyle(el);
      const htmlEl = el as HTMLElement;
      if (htmlEl.offsetParent === null && style.position !== 'fixed' && style.position !== 'sticky') {
        if (!el.closest('[role="dialog"], [aria-modal="true"], dialog[open]')) {
          return false;
        }
      }
    }
    return true;
  };

  const extractVisibleText = (root: Element, limit: number): string => {
    const parts: string[] = [];
    let count = 0;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && count < limit) {
      const parent = node.parentElement;
      if (
        parent &&
        !parent.closest('script, style, noscript, svg') &&
        isNodeVisible(parent)
      ) {
        const txt = (node.textContent ?? '').trim().replace(/\s+/g, ' ');
        if (txt.length > 0) {
          parts.push(txt);
          count += txt.length + 1;
        }
      }
      node = walker.nextNode();
    }
    return parts.join(' ');
  };

  const tableChunks: string[] = [];
  const tables = document.querySelectorAll('table');
  for (let i = 0; i < tables.length; i++) {
    const table = tables[i]!;
    if (!isNodeVisible(table)) continue;
    const rows = table.querySelectorAll('tr');
    const lines: string[] = [];
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r]!;
      if (!isNodeVisible(row)) continue;
      const cells = row.querySelectorAll('th, td');
      const cols: string[] = [];
      for (let c = 0; c < cells.length; c++) {
        const cell = cells[c]!;
        if (!isNodeVisible(cell)) continue;
        cols.push(extractVisibleText(cell, 200));
      }
      if (cols.some((v) => v.length > 0)) lines.push(cols.join(' | '));
    }
    if (lines.length > 0) tableChunks.push(lines.join('\n'));
  }

  const modalChunks: string[] = [];
  const dialogs = document.querySelectorAll(
    '[role="dialog"], [aria-modal="true"], dialog[open], [class*="size-guide" i], [class*="sizeguide" i], [class*="size-chart" i], [class*="sizechart" i], [id*="size-guide" i], [id*="sizeguide" i], [id*="size-chart" i], [id*="sizechart" i]',
  );
  for (let i = 0; i < dialogs.length; i++) {
    const el = dialogs[i]!;
    if (!isNodeVisible(el)) continue;
    const txt = extractVisibleText(el, 4000);
    if (txt.length > 15) modalChunks.push(txt);
  }

  return {
    frameUrl: window.location.href,
    tableText: tableChunks.join('\n---\n').slice(0, 5000),
    modalText: modalChunks.join('\n---\n').slice(0, 4000),
  };
}
