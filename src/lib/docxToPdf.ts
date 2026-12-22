import { renderAsync } from "docx-preview";
import html2pdf from "html2pdf.js";

export type WordExportMode = "html2pdf" | "vector";

export interface RenderedDocxPayload {
  html: string;
  css: string;
  srcDoc: string;
  sectionCount: number;
  orientation: "portrait" | "landscape";
  embeddedFonts: string[];
}

interface BackendCapabilities {
  libreoffice: boolean;
  chromium: boolean;
  checkedAt: number;
}

let cachedCaps: BackendCapabilities | null = null;
const CAPS_TTL_MS = 60_000;

const GOOGLE_FONTS_HREF =
  "https://fonts.googleapis.com/css2?family=Arimo:ital,wght@0,400;0,700;1,400;1,700&family=Noto+Sans:ital,wght@0,400;0,700;1,400;1,700&family=Noto+Serif:ital,wght@0,400;0,700;1,400;1,700&family=Roboto:ital,wght@0,400;0,700;1,400;1,700&family=Tinos:ital,wght@0,400;0,700;1,400;1,700&display=swap";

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
        checkedAt: Date.now(),
      };
      return cachedCaps;
    }
  } catch {
    // Ignore health probe failures and fall back gracefully
  }
  return { libreoffice: false, chromium: false, checkedAt: Date.now() };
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

function buildVietnameseFontFallbackCss(embeddedSlots: Set<string>): string {
  const aliasGroups: Array<{ names: string[]; locals: string[] }> = [
    {
      names: ["Times New Roman", "Times", "Cambria", "Georgia", "Palatino", "Book Antiqua", "Garamond"],
      locals: ['local("Times New Roman")', 'local("Tinos")', 'local("Noto Serif")'],
    },
    {
      names: ["Arial", "Helvetica", "Calibri", "Calibri Light", "Tahoma", "Verdana", "Segoe UI", "Aptos"],
      locals: ['local("Arial")', 'local("Arimo")', 'local("Noto Sans")'],
    },
    {
      names: ["Roboto"],
      locals: ['local("Roboto")', 'local("Noto Sans")'],
    },
  ];

  const rules: string[] = [];
  for (const group of aliasGroups) {
    for (const name of group.names) {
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
      .docx svg,
      .docx-avoid-break {
        page-break-inside: avoid !important;
        break-inside: avoid !important;
      }
    `
    : `
      .docx tr,
      .docx img,
      .docx figure {
        page-break-inside: avoid !important;
        break-inside: avoid !important;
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
  #docx-export-root {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 24px;
    padding: 24px 16px;
  }
  #docx-export-root > section.docx {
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

  /* Clean flat layout toggled automatically when exporting via html2pdf.js */
  body.pdf-exporting {
    background: #ffffff !important;
  }
  body.pdf-exporting #docx-export-root {
    display: block !important;
    padding: 0 !important;
    gap: 0 !important;
    background: #ffffff !important;
  }
  body.pdf-exporting #docx-export-root > section.docx {
    box-shadow: none !important;
    margin: 0 !important;
    background: #ffffff !important;
    overflow: visible !important;
  }
  body.pdf-exporting #docx-export-root > section.docx:not(:last-child) {
    page-break-after: always !important;
    break-after: page !important;
  }
</style>
</head>
<body>
  <div id="docx-export-root">${html}</div>
</body>
</html>`;
}

/**
 * Parses a .docx File using docx-preview and returns an isolated HTML srcDoc
 * suitable for both Live Preview (inside an iframe) and clean html2pdf.js capture.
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

    // Wait for base64 images inside the offscreen render to finish decoding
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
    const fallbackFontCss = buildVietnameseFontFallbackCss(embeddedSlots);
    const html = bodyContainer.innerHTML;

    if (!html.trim()) {
      throw new Error("Không trích xuất được nội dung từ tệp .docx.");
    }

    const srcDoc = buildPreviewSrcDoc(html, normalizedCss, fallbackFontCss, avoidBreaks, file.name);
    return {
      html,
      css: normalizedCss,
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
 * Captures the rendered docx-preview DOM inside an isolated iframe using
 * html2pdf.js (html2canvas scale: 2 + jsPDF A4) and returns the PDF Blob.
 */
export async function exportIframeWithHtml2Pdf(params: {
  iframeDoc: Document;
  filename: string;
  orientation?: "portrait" | "landscape";
  scale?: number;
  avoidBreaks?: boolean;
  onProgress?: (percent: number, message: string) => void;
}): Promise<Blob> {
  const {
    iframeDoc,
    filename,
    orientation = "portrait",
    scale = 2,
    avoidBreaks = true,
    onProgress,
  } = params;

  const exportRoot = iframeDoc.getElementById("docx-export-root");
  if (!exportRoot) {
    throw new Error("Không tìm thấy vùng xem trước nội dung Word để xuất PDF.");
  }

  onProgress?.(20, "Đang nạp font chữ tiếng Việt & hình ảnh độ phân giải cao...");
  if (iframeDoc.fonts?.ready) {
    await iframeDoc.fonts.ready;
  }

  const imgs = Array.from(exportRoot.querySelectorAll("img"));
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

  // Mark only tables that fit comfortably on one A4 page to avoid splitting mid-table
  // while letting giant multi-page tables break cleanly between rows.
  const pageHeightPx = orientation === "landscape" ? 794 : 1122;
  const markedTables: HTMLElement[] = [];
  if (avoidBreaks) {
    exportRoot.querySelectorAll("table").forEach((tbl) => {
      const h = (tbl as HTMLElement).getBoundingClientRect().height;
      if (h > 0 && h < pageHeightPx * 0.88) {
        tbl.classList.add("docx-avoid-break");
        markedTables.push(tbl as HTMLElement);
      }
    });
  }

  const body = iframeDoc.body;
  const prevClassName = body.className;
  const sections = Array.from(exportRoot.querySelectorAll("section.docx")) as HTMLElement[];
  const savedSectionStyles = sections.map((sec) => ({
    el: sec,
    minHeight: sec.style.minHeight,
    height: sec.style.height,
  }));

  try {
    body.classList.add("pdf-exporting");
    // Slightly reduce exact page min-height by 2px so sub-pixel rounding never creates blank pages
    for (const sec of sections) {
      const rawH = sec.style.minHeight;
      if (rawH && !rawH.includes("calc")) {
        sec.style.minHeight = `calc(${rawH} - 2px)`;
      }
    }

    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    onProgress?.(45, `Đang chụp bố cục độ phân giải cao (scale: ${scale})...`);

    const pdfName = filename.replace(/\.docx?$/i, "") + ".pdf";
    const avoidSelectors = avoidBreaks
      ? ["tr", "img", "figure", "svg", ".docx-avoid-break"]
      : ["tr", "img", "figure"];

    const pdfOptions = {
      filename: pdfName,
      margin: 0,
      image: { type: "jpeg" as const, quality: 0.96 },
      enableLinks: true,
      html2canvas: {
        scale,
        useCORS: true,
        allowTaint: false,
        backgroundColor: "#ffffff",
        logging: false,
        letterRendering: true,
        scrollX: 0,
        scrollY: 0,
      },
      jsPDF: {
        unit: "mm",
        format: "a4",
        orientation,
        compress: true,
      },
      pagebreak: {
        mode: ["css", "legacy"],
        avoid: avoidSelectors,
      },
    };

    const worker = html2pdf()
      .set(pdfOptions as unknown as Record<string, never>)
      .from(exportRoot);

    onProgress?.(75, "Đang đóng gói các trang PDF khổ A4...");
    const pdfBlob: Blob = await worker.outputPdf("blob");
    onProgress?.(100, "Hoàn tất! Tệp PDF đã sẵn sàng tải về.");
    return pdfBlob;
  } finally {
    body.className = prevClassName;
    for (const saved of savedSectionStyles) {
      saved.el.style.minHeight = saved.minHeight;
      saved.el.style.height = saved.height;
    }
    markedTables.forEach((tbl) => tbl.classList.remove("docx-avoid-break"));
  }
}

/**
 * Exports a rendered docx payload as a crisp selectable-text vector PDF via the
 * server's headless Chromium endpoint (falling back to /api/convert-doc).
 */
export async function exportPayloadAsVectorPdf(
  file: File,
  payload: RenderedDocxPayload,
  onProgress?: (percent: number, message: string) => void
): Promise<Blob> {
  onProgress?.(35, "Đang gửi bố cục Word sang trình kết xuất PDF vector...");
  const response = await fetch("/api/render-html-pdf", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      html: payload.html,
      css: payload.css,
      title: file.name,
    }),
  });

  if (!response.ok) {
    if (response.status === 503) {
      onProgress?.(60, "Đang chuyển sang bộ xuất PDF dự phòng trên máy chủ...");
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

  if (caps.libreoffice) {
    return sendFileToBackendConverter(file, onProgress);
  }

  if (caps.chromium) {
    try {
      const payload = await renderDocxToPreviewPayload(file, { avoidBreaks: true });
      return await exportPayloadAsVectorPdf(file, payload, (_pct, msg) => onProgress?.(msg));
    } catch (err) {
      console.warn("[docxToPdf] Vector PDF render failed, falling back to /api/convert-doc:", err);
      if (onProgress) onProgress("Đang chuyển sang bộ xuất PDF dự phòng...");
    }
  }

  return sendFileToBackendConverter(file, onProgress);
}

export async function convertDocToPdf(
  file: File,
  onProgress?: (msg: string) => void
): Promise<Blob> {
  if (onProgress) onProgress("Đang kết nối với máy chủ chuyển đổi...");
  return sendFileToBackendConverter(file, onProgress);
}

async function sendFileToBackendConverter(
  file: File,
  onProgress?: (msg: string) => void
): Promise<Blob> {
  const formData = new FormData();
  formData.append("file", file);

  if (onProgress) onProgress("Đang tải tệp lên và chuyển đổi sang PDF...");

  const response = await fetch("/api/convert-doc", {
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
