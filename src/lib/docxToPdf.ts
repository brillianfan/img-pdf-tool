import { renderAsync } from "docx-preview";
import JSZip from "jszip";
import { fetchLocalFontsManifest, buildLocalFontsCss, type LocalFontEntry } from "./localFonts";
import { listUserFonts, buildUserFontsCss, serializeUserFonts } from "./userFonts";

/**
 * Inspects a .docx archive and returns the unique font family names declared in
 * document.xml, styles.xml, headers/footers, and theme1.xml (resolving theme refs).
 */
export async function inspectDocxFonts(file: File): Promise<string[]> {
  try {
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    const found = new Map<string, string>(); // lower -> display

    const addFont = (raw?: string | null) => {
      if (!raw) return;
      const clean = raw.replace(/&amp;/g, "&").replace(/&quot;/g, '"').trim();
      if (!clean || clean.length > 64) return;
      const lower = clean.toLowerCase();
      if (lower.startsWith("+") || lower === "none" || lower === "symbol" || lower === "wingdings") {
        return;
      }
      if (!found.has(lower)) found.set(lower, clean);
    };

    const xmlNames = Object.keys(zip.files).filter((name) =>
      /^word\/(document|styles|numbering|footnotes|endnotes|header\d*|footer\d*|theme\/theme\d*)\.xml$/i.test(
        name
      )
    );

    const texts = await Promise.all(
      xmlNames.map(async (name) => ({
        name,
        xml: await zip.files[name].async("string"),
      }))
    );

    // Check if theme fonts are actually referenced
    const usesMajorTheme = texts.some((t) => /Theme=["']major/i.test(t.xml));
    const usesMinorTheme = texts.some((t) => /Theme=["']minor/i.test(t.xml));

    for (const { name, xml } of texts) {
      if (/theme\/theme\d*\.xml$/i.test(name)) {
        if (usesMajorTheme) {
          const m = xml.match(/<a:majorFont[\s\S]*?<a:latin[^>]*typeface="([^"]+)"/i);
          if (m) addFont(m[1]);
        }
        if (usesMinorTheme) {
          const m = xml.match(/<a:minorFont[\s\S]*?<a:latin[^>]*typeface="([^"]+)"/i);
          if (m) addFont(m[1]);
        }
        continue;
      }

      for (const m of xml.matchAll(/<w:rFonts\b[^>]*>/gi)) {
        const tag = m[0];
        for (const attr of tag.matchAll(/\bw:(ascii|hAnsi|cs)="([^"]+)"/gi)) {
          addFont(attr[2]);
        }
      }
    }

    return Array.from(found.values()).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

export interface RenderedDocxPayload {
  html: string;
  css: string;
  fallbackFontCss: string;
  srcDoc: string;
  sectionCount: number;
  orientation: "portrait" | "landscape";
  embeddedFonts: string[];
}

interface BackendCapabilities {
  libreoffice: boolean;
  chromium: boolean;
  pythonService: boolean;
  checkedAt: number;
}

let cachedCaps: BackendCapabilities | null = null;
const CAPS_TTL_MS = 60_000;

const GOOGLE_FONTS_HREF =
  "https://fonts.googleapis.com/css2?family=Arimo:ital,wght@0,400;0,700;1,400;1,700&family=Cousine:ital,wght@0,400;0,700;1,400;1,700&family=Noto+Sans:ital,wght@0,400;0,700;1,400;1,700&family=Noto+Serif:ital,wght@0,400;0,700;1,400;1,700&family=Roboto:ital,wght@0,400;0,700;1,400;1,700&family=Tinos:ital,wght@0,400;0,700;1,400;1,700&display=swap";

async function getBackendCapabilities(): Promise<BackendCapabilities> {
  if (cachedCaps && Date.now() - cachedCaps.checkedAt < CAPS_TTL_MS) {
    return cachedCaps;
  }
  try {
    const resp = await fetch("/api/health");
    if (resp.ok) {
      const data = await resp.json();
      cachedCaps = {
        libreoffice: Boolean(data?.libreoffice),
        chromium: Boolean(data?.chromium),
        pythonService: Boolean(data?.pythonService),
        checkedAt: Date.now(),
      };
      return cachedCaps;
    }
  } catch {
    // Ignore health probe failures and fall back gracefully
  }
  return { libreoffice: false, chromium: false, pythonService: false, checkedAt: Date.now() };
}

function detectFontFormatFromBase64(b64: string): { mime: string; format: string } {
  const prefix = b64.slice(0, 12);
  if (prefix.startsWith("OTTO")) return { mime: "font/otf", format: "opentype" };
  if (prefix.startsWith("d09GMg")) return { mime: "font/woff2", format: "woff2" };
  if (prefix.startsWith("d09G")) return { mime: "font/woff", format: "woff" };
  return { mime: "font/ttf", format: "truetype" };
}

function normalizeEmbeddedFonts(css: string): {
  css: string;
  embeddedFonts: string[];
  embeddedSlots: Set<string>;
} {
  const embeddedSlots = new Set<string>();
  const fontSet = new Set<string>();

  const normalized = css.replace(/@font-face\s*\{([^}]*)\}/gi, (_full, body: string) => {
    const familyMatch = body.match(/font-family\s*:\s*(['"]?)([^'";}]+)\1/i);
    if (familyMatch) {
      const fam = familyMatch[2].trim();
      fontSet.add(fam);
      const isBold = /font-weight\s*:\s*(bold|[6-9]00)/i.test(body);
      const isItalic = /font-style\s*:\s*italic/i.test(body);
      embeddedSlots.add(`${fam.toLowerCase()}|${isBold ? "700" : "400"}|${isItalic ? "italic" : "normal"}`);
    }

    const updatedBody = body.replace(
      /src\s*:\s*url\(\s*(['"]?)(data:[^;'",)\s]*;base64,([A-Za-z0-9+/=\s]+))\1\s*\)(?!\s*format)/gi,
      (m, _q, _dataUrl, b64: string) => {
        const cleanB64 = b64.replace(/\s+/g, "");
        const info = detectFontFormatFromBase64(cleanB64);
        if (!cleanB64) return m;
        return `src: url("data:${info.mime};base64,${cleanB64}") format("${info.format}")`;
      }
    );

    return `@font-face {${updatedBody}}`;
  });

  return { css: normalized, embeddedFonts: Array.from(fontSet), embeddedSlots };
}

function buildVietnameseFontFallbackCss(
  embeddedSlots: Set<string>,
  coveredLocalFamilies: Set<string> = new Set(),
  localManifest: LocalFontEntry[] = []
): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const completeEntries = localManifest.filter((e) => e.missingVnCount === 0);

  const findFamilyUrls = (candidates: string[]) => {
    for (const fam of candidates) {
      const matches = completeEntries.filter((e) => e.family.toLowerCase() === fam.toLowerCase());
      if (matches.length > 0) return matches;
    }
    return [];
  };

  const aliasGroups: Array<{ names: string[]; preferredLocalFamilies: string[]; locals: string[] }> = [
    {
      names: [
        "Times New Roman",
        "Times",
        "Cambria",
        "Georgia",
        "Palatino Linotype",
        "Palatino",
        "Book Antiqua",
        "Bookman Old Style",
        "Garamond",
        "VNI-Times",
        ".VnTime",
        ".VnTimeH",
      ],
      preferredLocalFamilies: ["Times New Roman", "SVN-Times New Roman", "SVN-Times New Roman 2", "Tinos"],
      locals: ['local("Times New Roman")', 'local("SVN-Times New Roman")', 'local("Tinos")', 'local("Noto Serif")'],
    },
    {
      names: [
        "Arial",
        "Helvetica",
        "Tahoma",
        "Verdana",
        "Segoe UI",
        "Aptos",
        "Trebuchet MS",
        "VNI-Helve",
        ".VnArial",
        ".VnArialH",
      ],
      preferredLocalFamilies: ["Arial", "Arimo"],
      locals: ['local("Arial")', 'local("Arimo")', 'local("Noto Sans")'],
    },
    {
      names: ["Calibri", "Calibri Light"],
      preferredLocalFamilies: ["Calibri", "Arial", "Arimo"],
      locals: ['local("Calibri")', 'local("Carlito")', 'local("Arimo")', 'local("Noto Sans")'],
    },
    {
      names: ["Courier New", "Courier", "Consolas"],
      preferredLocalFamilies: ["Courier New", "Cousine"],
      locals: ['local("Courier New")', 'local("Cousine")'],
    },
    {
      names: ["Roboto"],
      preferredLocalFamilies: ["Roboto", "Arial", "Arimo"],
      locals: ['local("Roboto")', 'local("Arimo")', 'local("Noto Sans")'],
    },
  ];

  const rules: string[] = [];
  for (const group of aliasGroups) {
    const matchedFiles = findFamilyUrls(group.preferredLocalFamilies);
    for (const name of group.names) {
      if (coveredLocalFamilies.has(name.toLowerCase())) continue;
      if (matchedFiles.length > 0) {
        for (const f of matchedFiles) {
          const key = `${name.toLowerCase()}|${f.weight}|${f.style}`;
          if (embeddedSlots.has(key)) continue;
          const fmt = f.filename.toLowerCase().endsWith(".otf") ? "opentype" : "truetype";
          rules.push(
            `@font-face { font-family: "${name}"; font-weight: ${f.weight}; font-style: ${f.style}; src: url("${origin}${f.url}") format("${fmt}"); }`
          );
        }
      } else {
        for (const weight of ["400", "700"]) {
          for (const style of ["normal", "italic"]) {
            const key = `${name.toLowerCase()}|${weight}|${style}`;
            if (embeddedSlots.has(key)) continue;
            rules.push(
              `@font-face { font-family: "${name}"; font-weight: ${weight}; font-style: ${style}; src: ${group.locals.join(", ")}; }`
            );
          }
        }
      }
    }
  }
  return rules.join("\n");
}

function buildPreviewSrcDoc(
  html: string,
  normalizedCss: string,
  fallbackFontCss: string,
  avoidBreaks: boolean,
  title: string
): string {
  const safeTitle = title.replace(/[<>&"']/g, "");
  const avoidBreakCss = avoidBreaks
    ? `
      .docx table,
      .docx tr,
      .docx td,
      .docx th,
      .docx img,
      .docx figure,
      .docx svg {
        page-break-inside: avoid;
        break-inside: avoid;
      }
    `
    : `
      .docx tr,
      .docx img,
      .docx figure {
        page-break-inside: avoid;
        break-inside: avoid;
      }
    `;

  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<title>${safeTitle}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="anonymous" />
<link rel="stylesheet" crossorigin="anonymous" href="${GOOGLE_FONTS_HREF}" />
<style>
${fallbackFontCss}
</style>
<style>
${normalizedCss}
</style>
<style>
  *, *::before, *::after {
    box-sizing: border-box;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: #e2e8f0;
    color: #000000;
    font-family: "Times New Roman", "Tinos", "Noto Serif", "Arial", "Arimo", "Roboto", serif;
  }
  .docx-preview-root {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 24px;
    padding: 24px 16px;
  }
  .docx-preview-root > section.docx {
    background: #ffffff;
    box-shadow: 0 10px 28px rgba(15, 23, 42, 0.16), 0 1px 3px rgba(15, 23, 42, 0.08);
    position: relative;
    overflow: hidden;
    flex-shrink: 0;
    margin: 0 auto;
    font-family: "Times New Roman", "Tinos", "Noto Serif", "Roboto", serif;
  }
  .docx table {
    border-collapse: collapse;
    max-width: 100%;
  }
  .docx thead {
    display: table-header-group;
  }
  .docx img {
    max-width: 100%;
    height: auto;
  }
  .docx h1, .docx h2, .docx h3, .docx h4, .docx h5, .docx h6 {
    page-break-after: avoid;
    break-after: avoid;
  }
  ${avoidBreakCss}
</style>
</head>
<body>
  <div class="docx-preview-root">${html}</div>
</body>
</html>`;
}

/**
 * Parses a .docx File using docx-preview and returns the rendered HTML, CSS,
 * Vietnamese font fallbacks, and an isolated srcDoc for Live Preview.
 */
export async function renderDocxToPreviewPayload(
  file: File,
  options?: { avoidBreaks?: boolean }
): Promise<RenderedDocxPayload> {
  const avoidBreaks = options?.avoidBreaks ?? true;
  const arrayBuffer = await file.arrayBuffer();

  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.position = "fixed";
  host.style.left = "-100000px";
  host.style.top = "0";
  host.style.width = "1000px";
  host.style.opacity = "0";
  host.style.pointerEvents = "none";
  host.style.overflow = "hidden";

  const styleContainer = document.createElement("div");
  const bodyContainer = document.createElement("div");
  host.appendChild(styleContainer);
  host.appendChild(bodyContainer);
  document.body.appendChild(host);

  try {
    await renderAsync(arrayBuffer, bodyContainer, styleContainer, {
      className: "docx",
      inWrapper: false,
      hideWrapperOnPrint: true,
      ignoreWidth: false,
      ignoreHeight: false,
      ignoreFonts: false,
      breakPages: true,
      ignoreLastRenderedPageBreak: false,
      experimental: true,
      useBase64URL: true,
      renderHeaders: true,
      renderFooters: true,
      renderFootnotes: true,
      renderEndnotes: true,
      renderComments: false,
      renderChanges: false,
      renderAltChunks: false,
      trimXmlDeclaration: true,
    });

    // Wait for embedded base64 images to finish decoding
    const imgs = Array.from(bodyContainer.querySelectorAll("img"));
    await Promise.all(
      imgs.map((img) => {
        if (img.complete) return Promise.resolve();
        return new Promise<void>((resolve) => {
          img.addEventListener("load", () => resolve(), { once: true });
          img.addEventListener("error", () => resolve(), { once: true });
          setTimeout(resolve, 4000);
        });
      })
    );

    const sections = Array.from(bodyContainer.querySelectorAll("section.docx")) as HTMLElement[];
    let orientation: "portrait" | "landscape" = "portrait";
    if (sections.length > 0) {
      const rect = sections[0].getBoundingClientRect();
      if (rect.width > rect.height && rect.height > 0) {
        orientation = "landscape";
      }
    }

    const rawCss = Array.from(styleContainer.querySelectorAll("style"))
      .map((s) => s.textContent ?? "")
      .join("\n");
    const { css: normalizedCss, embeddedFonts, embeddedSlots } = normalizeEmbeddedFonts(rawCss);
    const [localManifest, userFonts] = await Promise.all([
      fetchLocalFontsManifest().catch(() => []),
      listUserFonts().catch(() => []),
    ]);
    const { css: userFontCss, coveredFamilies: userCoveredFamilies, coveredSlots: userCoveredSlots } =
      buildUserFontsCss(userFonts, embeddedSlots);
    const mergedSlots = new Set<string>([...embeddedSlots, ...userCoveredSlots]);
    const { css: localFontCss, coveredFamilies: localCoveredFamilies } = buildLocalFontsCss(
      localManifest,
      mergedSlots
    );
    const allCoveredFamilies = new Set<string>([...localCoveredFamilies, ...userCoveredFamilies]);
    const aliasFallbackCss = buildVietnameseFontFallbackCss(
      mergedSlots,
      allCoveredFamilies,
      localManifest
    );
    const fallbackFontCss = [localFontCss, userFontCss, aliasFallbackCss].filter(Boolean).join("\n");
    const html = bodyContainer.innerHTML;

    if (!html.trim()) {
      throw new Error("Không trích xuất được nội dung từ tệp .docx.");
    }

    const srcDoc = buildPreviewSrcDoc(html, normalizedCss, fallbackFontCss, avoidBreaks, file.name);
    return {
      html,
      css: normalizedCss,
      fallbackFontCss,
      srcDoc,
      sectionCount: Math.max(1, sections.length),
      orientation,
      embeddedFonts,
    };
  } finally {
    document.body.removeChild(host);
  }
}

/**
 * Triggers native browser printing (window.print()) strictly on #print-area
 * with @media print and @page { size: A4; margin: 0; } to generate a 100% pure
 * vector PDF with razor-sharp selectable text and tables.
 */
export async function printDocxAreaNative(params: {
  filename: string;
  avoidBreaks?: boolean;
  orientation?: "portrait" | "landscape";
}): Promise<void> {
  const { filename, avoidBreaks = true, orientation = "portrait" } = params;
  const printArea = document.getElementById("print-area");
  if (!printArea) {
    throw new Error("Không tìm thấy vùng in (#print-area).");
  }

  if (document.fonts?.ready) {
    await document.fonts.ready;
  }

  const imgs = Array.from(printArea.querySelectorAll("img"));
  await Promise.all(
    imgs.map((img) => {
      if (img.complete) return Promise.resolve();
      return new Promise<void>((resolve) => {
        img.addEventListener("load", () => resolve(), { once: true });
        img.addEventListener("error", () => resolve(), { once: true });
        setTimeout(resolve, 4000);
      });
    })
  );

  // Measure each section momentarily so single-page sections avoid extra blank pages
  // and overflowing sections preserve Word margins on every continuation page.
  const prevDisplay = printArea.style.display;
  const prevPos = printArea.style.position;
  const prevLeft = printArea.style.left;
  const prevTop = printArea.style.top;
  const prevVisibility = printArea.style.visibility;

  printArea.style.display = "block";
  printArea.style.position = "fixed";
  printArea.style.left = "-100000px";
  printArea.style.top = "0";
  printArea.style.visibility = "hidden";

  const sections = Array.from(printArea.querySelectorAll("section.docx")) as HTMLElement[];
  const savedSectionDims = sections.map((sec) => ({
    el: sec,
    height: sec.style.height,
    minHeight: sec.style.minHeight,
  }));
  const pageRules: string[] = [];
  const markedTables: HTMLElement[] = [];

  sections.forEach((sec, idx) => {
    sec.classList.remove("print-single-page", "print-flow-page");
    sec.classList.toggle("print-avoid-breaks", avoidBreaks);

    const comp = window.getComputedStyle(sec);
    const widthVal = sec.style.width || comp.width || (orientation === "landscape" ? "297mm" : "210mm");
    const heightVal = sec.style.minHeight || comp.minHeight || (orientation === "landscape" ? "210mm" : "297mm");
    const pTop = sec.style.paddingTop || comp.paddingTop || "0pt";
    const pRight = sec.style.paddingRight || comp.paddingRight || "0pt";
    const pBottom = sec.style.paddingBottom || comp.paddingBottom || "0pt";
    const pLeft = sec.style.paddingLeft || comp.paddingLeft || "0pt";

    const probe = document.createElement("div");
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    probe.style.width = widthVal;
    probe.style.height = heightVal;
    document.body.appendChild(probe);
    const targetH = probe.getBoundingClientRect().height || (orientation === "landscape" ? 794 : 1122.5);
    const targetW = probe.getBoundingClientRect().width || (orientation === "landscape" ? 1122.5 : 794);
    document.body.removeChild(probe);

    const prevOverflow = sec.style.overflow;
    const prevHeight = sec.style.height;
    sec.style.overflow = "visible";
    sec.style.height = "auto";
    const actualH = sec.scrollHeight;
    sec.style.overflow = prevOverflow;
    sec.style.height = prevHeight;

    // Mark tables shorter than a single page so they never split mid-table when printing
    if (avoidBreaks) {
      sec.querySelectorAll("table").forEach((tbl) => {
        const th = (tbl as HTMLElement).getBoundingClientRect().height;
        if (th > 0 && th < targetH * 0.88) {
          tbl.classList.add("docx-short-table");
          markedTables.push(tbl as HTMLElement);
        }
      });
    }

    const secOrientation = targetW > targetH ? "landscape" : "portrait";
    const pageName = `docx_native_p_${idx}`;
    sec.style.page = pageName;

    if (actualH <= targetH + 8) {
      pageRules.push(`@page ${pageName} { size: A4 ${secOrientation}; margin: 0; }`);
      sec.classList.add("print-single-page");
      sec.style.height = `calc(${heightVal} - 0.5px)`;
      sec.style.minHeight = "0";
    } else {
      pageRules.push(
        `@page ${pageName} { size: A4 ${secOrientation}; margin: ${pTop} ${pRight} ${pBottom} ${pLeft}; }`
      );
      sec.classList.add("print-flow-page");
    }
  });

  // Restore #print-area inline styles back to CSS control (hidden on screen, block in @media print)
  printArea.style.display = prevDisplay;
  printArea.style.position = prevPos;
  printArea.style.left = prevLeft;
  printArea.style.top = prevTop;
  printArea.style.visibility = prevVisibility;

  const dynamicStyle = document.createElement("style");
  dynamicStyle.setAttribute("data-docx-print-pages", "true");
  dynamicStyle.textContent = [
    `@media print {`,
    `  @page { size: A4 ${orientation}; margin: 0; }`,
    ...pageRules,
    `}`,
  ].join("\n");
  document.head.appendChild(dynamicStyle);

  const originalTitle = document.title;
  document.title = filename.replace(/\.docx?$/i, "") || originalTitle;

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    document.title = originalTitle;
    if (dynamicStyle.parentNode) {
      dynamicStyle.parentNode.removeChild(dynamicStyle);
    }
    savedSectionDims.forEach(({ el, height, minHeight }) => {
      el.style.page = "";
      el.style.height = height;
      el.style.minHeight = minHeight;
      el.classList.remove("print-single-page", "print-flow-page");
    });
    markedTables.forEach((tbl) => tbl.classList.remove("docx-short-table"));
    window.removeEventListener("afterprint", cleanup);
  };

  window.addEventListener("afterprint", cleanup);

  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  window.print();
}

/**
 * Exports a .docx file to a crisp selectable-text vector PDF.
 * Prefers POST /convert (Python FastAPI + LibreOffice Headless / local soffice)
 * when available, otherwise uses the headless Chromium vector renderer.
 */
export async function exportPayloadAsVectorPdf(
  file: File,
  payload: RenderedDocxPayload,
  onProgress?: (percent: number, message: string) => void
): Promise<Blob> {
  const caps = await getBackendCapabilities();
  if (caps.pythonService || caps.libreoffice) {
    onProgress?.(40, "Đang gửi tệp Word tới API /convert (LibreOffice Headless)...");
    const blob = await sendFileToBackendConverter(file, (msg) => onProgress?.(75, msg));
    onProgress?.(100, "Hoàn tất xuất PDF vector qua LibreOffice!");
    return blob;
  }

  onProgress?.(35, "Đang gửi bố cục Word sang trình kết xuất PDF vector...");
  const userFonts = await listUserFonts().catch(() => []);
  const customFonts = userFonts.length > 0 ? serializeUserFonts(userFonts) : undefined;
  const response = await fetch("/api/render-html-pdf", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      html: payload.html,
      css: payload.css,
      title: file.name,
      ...(customFonts && customFonts.length > 0 ? { customFonts } : {}),
    }),
  });

  if (!response.ok) {
    if (response.status === 503) {
      onProgress?.(60, "Đang chuyển sang bộ xuất PDF dự phòng trên máy chủ (/convert)...");
      return sendFileToBackendConverter(file, (msg) => onProgress?.(75, msg));
    }
    const errData = await response.json().catch(() => ({}));
    throw new Error(errData.error || `Lỗi kết xuất PDF vector (${response.status})`);
  }

  onProgress?.(95, "Đang hoàn tất tệp PDF vector...");
  const blob = await response.blob();
  onProgress?.(100, "Hoàn tất xuất PDF vector!");
  return blob;
}

export async function convertDocxToPdf(
  file: File,
  onProgress?: (msg: string) => void
): Promise<Blob> {
  if (onProgress) onProgress("Đang kiểm tra trình chuyển đổi chất lượng cao...");
  const caps = await getBackendCapabilities();

  if (caps.pythonService || caps.libreoffice) {
    return sendFileToBackendConverter(file, onProgress);
  }

  if (caps.chromium) {
    try {
      const payload = await renderDocxToPreviewPayload(file, { avoidBreaks: true });
      return await exportPayloadAsVectorPdf(file, payload, (_pct, msg) => onProgress?.(msg));
    } catch (err) {
      console.warn("[docxToPdf] Vector PDF render failed, falling back to /convert:", err);
      if (onProgress) onProgress("Đang chuyển sang bộ xuất PDF dự phòng...");
    }
  }

  return sendFileToBackendConverter(file, onProgress);
}

export async function convertDocToPdf(
  file: File,
  onProgress?: (msg: string) => void
): Promise<Blob> {
  if (onProgress) onProgress("Đang kết nối với API /convert...");
  return sendFileToBackendConverter(file, onProgress);
}

async function sendFileToBackendConverter(
  file: File,
  onProgress?: (msg: string) => void
): Promise<Blob> {
  const formData = new FormData();
  formData.append("file", file);

  if (onProgress) onProgress("Đang tải tệp lên API /convert và chuyển đổi sang PDF vector...");

  const response = await fetch("/convert", {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || `Máy chủ báo lỗi chuyển đổi (${response.status})`);
  }

  if (onProgress) onProgress("Đang chuẩn bị tải tệp PDF đã hoàn thành...");
  return await response.blob();
}
