import { spawn, type ChildProcess } from "child_process";
import fs from "fs/promises";
import { existsSync, readdirSync } from "fs";
import os from "os";
import path from "path";

let cachedSofficePromise: Promise<string | null> | null = null;
let cachedChromiumPromise: Promise<string | null> | null = null;

export function findSofficeBinary(): Promise<string | null> {
  if (!cachedSofficePromise) {
    cachedSofficePromise = (async () => {
      for (const bin of ["soffice", "libreoffice"]) {
        const available = await new Promise<boolean>((resolve) => {
          const proc = spawn(bin, ["--version"]);
          proc.on("error", () => resolve(false));
          proc.on("close", (code) => resolve(code === 0));
        });
        if (available) return bin;
      }
      return null;
    })();
  }
  return cachedSofficePromise;
}

export function findChromiumBinary(): Promise<string | null> {
  if (!cachedChromiumPromise) {
    cachedChromiumPromise = (async () => {
      const candidates: string[] = [
        "/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell",
      ];

      // Also scan /ms-playwright/chromium* dynamically for container updates
      try {
        if (existsSync("/ms-playwright")) {
          for (const entry of readdirSync("/ms-playwright")) {
            if (entry.startsWith("chromium_headless_shell-")) {
              candidates.push(
                path.join("/ms-playwright", entry, "chrome-headless-shell-linux64", "chrome-headless-shell")
              );
            } else if (entry.startsWith("chromium-")) {
              candidates.push(path.join("/ms-playwright", entry, "chrome-linux", "chrome"));
              candidates.push(path.join("/ms-playwright", entry, "chrome-linux64", "chrome"));
            }
          }
        }
      } catch {
        // Ignore scan errors
      }

      for (const filePath of candidates) {
        if (existsSync(filePath)) return filePath;
      }

      for (const bin of ["chromium", "chromium-browser", "google-chrome", "chrome-headless-shell"]) {
        const available = await new Promise<boolean>((resolve) => {
          const proc = spawn(bin, ["--version"]);
          proc.on("error", () => resolve(false));
          proc.on("close", (code) => resolve(code === 0));
        });
        if (available) return bin;
      }
      return null;
    })();
  }
  return cachedChromiumPromise;
}

interface FontVariantSet {
  regular: string;
  bold: string;
  italic: string;
  boldItalic: string;
}

const NOTO_SERIF: FontVariantSet = {
  regular: "/usr/share/fonts/truetype/noto/NotoSerif-Regular.ttf",
  bold: "/usr/share/fonts/truetype/noto/NotoSerif-Bold.ttf",
  italic: "/usr/share/fonts/truetype/noto/NotoSerif-Italic.ttf",
  boldItalic: "/usr/share/fonts/truetype/noto/NotoSerif-BoldItalic.ttf",
};

const NOTO_SANS: FontVariantSet = {
  regular: "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
  bold: "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
  italic: "/usr/share/fonts/truetype/noto/NotoSans-Italic.ttf",
  boldItalic: "/usr/share/fonts/truetype/noto/NotoSans-BoldItalic.ttf",
};

const JETBRAINS_MONO: FontVariantSet = {
  regular: "/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Regular.ttf",
  bold: "/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Bold.ttf",
  italic: "/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Italic.ttf",
  boldItalic: "/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-BoldItalic.ttf",
};

// Map common Microsoft Word / Office font families to Vietnamese-complete system fonts
// (Liberation Serif/Sans/Mono on Linux are missing 48 Vietnamese diacritic glyphs!)
const FONT_ALIAS_GROUPS: Array<{ names: string[]; variants: FontVariantSet }> = [
  {
    names: [
      "Times New Roman",
      "Times",
      "Cambria",
      "Georgia",
      "Palatino",
      "Palatino Linotype",
      "Book Antiqua",
      "Bookman Old Style",
      "Garamond",
      "Minion Pro",
      "Century",
      "Century Schoolbook",
      "Sylfaen",
      "Liberation Serif",
    ],
    variants: NOTO_SERIF,
  },
  {
    names: [
      "Arial",
      "Arial Narrow",
      "Helvetica",
      "Calibri",
      "Calibri Light",
      "Segoe UI",
      "Tahoma",
      "Verdana",
      "Trebuchet MS",
      "Roboto",
      "Open Sans",
      "Lato",
      "Inter",
      "Aptos",
      "Aptos Display",
      "Century Gothic",
      "Gill Sans",
      "Candara",
      "Corbel",
      "Liberation Sans",
    ],
    variants: NOTO_SANS,
  },
  {
    names: [
      "Courier New",
      "Courier",
      "Consolas",
      "Lucida Console",
      "Monaco",
      "Menlo",
      "Liberation Mono",
    ],
    variants: JETBRAINS_MONO,
  },
];

function detectFontFormatFromBase64(b64: string): { mime: string; format: string } | null {
  const prefix = b64.slice(0, 12);
  if (prefix.startsWith("AAEAAA") || prefix.startsWith("AAEA")) {
    return { mime: "font/ttf", format: "truetype" };
  }
  if (prefix.startsWith("OTTO")) {
    return { mime: "font/otf", format: "opentype" };
  }
  if (prefix.startsWith("d09GMg")) {
    return { mime: "font/woff2", format: "woff2" };
  }
  if (prefix.startsWith("d09G")) {
    return { mime: "font/woff", format: "woff" };
  }
  return { mime: "font/ttf", format: "truetype" };
}

function normalizeEmbeddedFontFaces(css: string): {
  css: string;
  embeddedSlots: Set<string>;
} {
  const embeddedSlots = new Set<string>();
  const normalized = css.replace(/@font-face\s*\{([^}]*)\}/gi, (full, body: string) => {
    const familyMatch = body.match(/font-family\s*:\s*(['"]?)([^'";}]+)\1/i);
    if (familyMatch) {
      const fam = familyMatch[2].trim().toLowerCase();
      const isBold = /font-weight\s*:\s*(bold|[6-9]00)/i.test(body);
      const isItalic = /font-style\s*:\s*italic/i.test(body);
      embeddedSlots.add(`${fam}|${isBold ? "700" : "400"}|${isItalic ? "italic" : "normal"}`);
    }

    const updatedBody = body.replace(
      /src\s*:\s*url\(\s*(['"]?)(data:[^;'",)\s]*;base64,([A-Za-z0-9+/=\s]+))\1\s*\)(?!\s*format)/gi,
      (_m, _q, _dataUrl, b64: string) => {
        const cleanB64 = b64.replace(/\s+/g, "");
        const info = detectFontFormatFromBase64(cleanB64);
        if (!info) return _m;
        return `src: url("data:${info.mime};base64,${cleanB64}") format("${info.format}")`;
      }
    );
    return `@font-face {${updatedBody}}`;
  });

  return { css: normalized, embeddedSlots };
}

function buildFallbackFontFaceCss(embeddedSlots: Set<string>): string {
  const rules: string[] = [];
  for (const group of FONT_ALIAS_GROUPS) {
    const { variants } = group;
    const files: Array<{ weight: string; style: string; filePath: string }> = [
      { weight: "400", style: "normal", filePath: variants.regular },
      { weight: "700", style: "normal", filePath: variants.bold },
      { weight: "400", style: "italic", filePath: variants.italic },
      { weight: "700", style: "italic", filePath: variants.boldItalic },
    ];

    for (const file of files) {
      if (!existsSync(file.filePath)) continue;
      for (const name of group.names) {
        const key = `${name.toLowerCase()}|${file.weight}|${file.style}`;
        if (embeddedSlots.has(key)) continue;
        rules.push(
          `@font-face { font-family: "${name}"; font-weight: ${file.weight}; font-style: ${file.style}; font-display: block; src: url("file://${file.filePath}") format("truetype"); }`
        );
      }
    }
  }
  return rules.join("\n");
}

function sanitizeHtmlForPdf(rawHtml: string): string {
  let clean = rawHtml
    // Remove dangerous executable / embedding tags
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "")
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, "")
    .replace(/<iframe\b[^>]*\/?>/gi, "")
    .replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, "")
    .replace(/<embed\b[^>]*\/?>/gi, "")
    .replace(/<link\b[^>]*\/?>/gi, "")
    .replace(/<meta\b[^>]*\/?>/gi, "")
    .replace(/<base\b[^>]*\/?>/gi, "")
    // Remove inline event handlers
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    // Neutralize javascript: / vbscript: URIs
    .replace(/(href|src|action|xlink:href)\s*=\s*(["'])\s*(?:javascript|vbscript):[^"']*\2/gi, '$1=$2#$2')
    // Block external network / file URLs in src attributes (keep data: and #anchors)
    .replace(/\bsrc\s*=\s*(["'])\s*(?:https?:|file:|ftp:|\/\/)[^"']*\1/gi, 'src=""');

  // Neutralize external URLs inside CSS url(...) while keeping data: and #refs
  clean = clean.replace(/url\(\s*(['"]?)\s*(?:https?:|file:|ftp:|\/\/)[^)'"]*\1\s*\)/gi, "none");

  return clean;
}

function buildPrintableHtml(sanitizedBody: string, rawCss: string, title: string): string {
  const { css: normalizedDocCss, embeddedSlots } = normalizeEmbeddedFontFaces(rawCss);
  const safeDocCss = normalizedDocCss
    .replace(/<\/style/gi, "")
    .replace(/url\(\s*(['"]?)\s*(?:https?:|file:|ftp:|\/\/)[^)'"]*\1\s*\)/gi, "none");
  const fallbackFontCss = buildFallbackFontFaceCss(embeddedSlots);
  const safeTitle = title.replace(/[<>&"']/g, "");

  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<title>${safeTitle}</title>
<style>
${fallbackFontCss}
</style>
<style>
${safeDocCss}
</style>
<style>
  *, *::before, *::after {
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  html, body {
    margin: 0 !important;
    padding: 0 !important;
    background: #ffffff !important;
    color: #000000;
  }
  section.docx {
    box-shadow: none !important;
    margin: 0 !important;
    background: #ffffff !important;
    box-sizing: border-box !important;
    display: flex !important;
    flex-flow: column nowrap !important;
    position: relative !important;
    break-after: page;
    page-break-after: always;
  }
  section.docx:last-of-type {
    break-after: auto;
    page-break-after: auto;
  }
  section.docx.pdf-single-page {
    overflow: hidden !important;
  }
  section.docx.pdf-flow-page {
    overflow: visible !important;
    height: auto !important;
    min-height: 0 !important;
    width: 100% !important;
    padding: 0 !important;
  }
  .docx table {
    border-collapse: collapse;
  }
  .docx tr, .docx img, .docx figure {
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .docx thead {
    display: table-header-group;
  }
  .docx h1, .docx h2, .docx h3, .docx h4, .docx h5, .docx h6 {
    break-after: avoid;
    page-break-after: avoid;
  }
  .docx img {
    max-width: 100%;
  }
</style>
</head>
<body>
${sanitizedBody}
</body>
</html>`;
}

// Script evaluated inside Chrome right before printToPDF to measure each section
// with exact rendered fonts and assign named @page sizes & margins.
const PAGE_LAYOUT_SCRIPT = `(async () => {
  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }
  const imgs = Array.from(document.images || []);
  await Promise.all(imgs.map((img) => {
    if (img.complete) return Promise.resolve();
    return new Promise((resolve) => {
      img.addEventListener('load', resolve, { once: true });
      img.addEventListener('error', resolve, { once: true });
      setTimeout(resolve, 4000);
    });
  }));

  const sections = Array.from(document.querySelectorAll('section.docx'));
  const pageRules = [];

  sections.forEach((sec, idx) => {
    const style = window.getComputedStyle(sec);
    const widthVal = sec.style.width || style.width || '595.28pt';
    const heightVal = sec.style.minHeight || style.minHeight || '841.89pt';
    const pTop = sec.style.paddingTop || style.paddingTop || '0pt';
    const pRight = sec.style.paddingRight || style.paddingRight || '0pt';
    const pBottom = sec.style.paddingBottom || style.paddingBottom || '0pt';
    const pLeft = sec.style.paddingLeft || style.paddingLeft || '0pt';

    // Temporarily measure exact content height without overflow clipping
    const prevOverflow = sec.style.overflow;
    const prevHeight = sec.style.height;
    sec.style.overflow = 'visible';
    sec.style.height = 'auto';

    // Target height in CSS pixels
    const probe = document.createElement('div');
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    probe.style.width = widthVal;
    probe.style.height = heightVal;
    document.body.appendChild(probe);
    const targetH = probe.getBoundingClientRect().height || 1122.5;
    document.body.removeChild(probe);

    const actualH = sec.scrollHeight;
    sec.style.overflow = prevOverflow;
    sec.style.height = prevHeight;

    const pageName = 'docx_s_' + idx;
    sec.style.page = pageName;

    // Allow a small tolerance (8px) for sub-pixel/line-height rounding vs Word
    if (actualH <= targetH + 8) {
      pageRules.push('@page ' + pageName + ' { size: ' + widthVal + ' ' + heightVal + '; margin: 0; }');
      sec.classList.add('pdf-single-page');
      sec.style.width = widthVal;
      sec.style.height = 'calc(' + heightVal + ' - 0.5px)';
      sec.style.minHeight = '0';
    } else {
      // Multi-page flowing section: move margins into @page so EVERY page gets proper margins
      pageRules.push('@page ' + pageName + ' { size: ' + widthVal + ' ' + heightVal + '; margin: ' + pTop + ' ' + pRight + ' ' + pBottom + ' ' + pLeft + '; }');
      sec.classList.add('pdf-flow-page');
    }
  });

  if (pageRules.length === 0) {
    pageRules.push('@page { size: A4; margin: 15mm; }');
  }

  const pageStyle = document.createElement('style');
  pageStyle.textContent = pageRules.join('\\n');
  document.head.appendChild(pageStyle);

  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { sectionCount: sections.length };
})()`;

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

class SimpleCdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();
  private eventWaiters = new Map<string, Array<() => void>>();

  constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as CdpMessage;
        if (typeof msg.id === "number") {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.error) {
              entry.reject(new Error(msg.error.message || "CDP error"));
            } else {
              entry.resolve(msg.result ?? {});
            }
          }
        } else if (msg.method) {
          const waiters = this.eventWaiters.get(msg.method);
          if (waiters) {
            this.eventWaiters.delete(msg.method);
            waiters.forEach((fn) => fn());
          }
        }
      } catch {
        // Ignore malformed messages
      }
    });
  }

  static connect(wsUrl: string, timeoutMs = 10000): Promise<SimpleCdpClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error("Quá thời gian kết nối Chromium DevTools."));
      }, timeoutMs);

      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve(new SimpleCdpClient(ws));
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("Không thể kết nối Chromium DevTools."));
      });
    });
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 30000): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Quá thời gian lệnh Chromium (${method}).`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  waitForEvent(eventName: string, timeoutMs = 20000): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Quá thời gian chờ sự kiện Chromium (${eventName}).`));
      }, timeoutMs);

      const list = this.eventWaiters.get(eventName) ?? [];
      list.push(() => {
        clearTimeout(timer);
        resolve();
      });
      this.eventWaiters.set(eventName, list);
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // Ignore close errors
    }
  }
}

async function waitForDebuggerEndpoint(proc: ChildProcess, timeoutMs = 10000): Promise<string> {
  return new Promise((resolve, reject) => {
    let stderrBuf = "";
    const timer = setTimeout(() => {
      reject(new Error(`Chromium không phản hồi cổng DevTools: ${stderrBuf.slice(0, 200)}`));
    }, timeoutMs);

    const onData = (chunk: Buffer) => {
      stderrBuf += chunk.toString();
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };

    proc.stderr?.on("data", onData);
    proc.stdout?.on("data", onData);
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chromium thoát sớm (code ${code}): ${stderrBuf.slice(0, 200)}`));
    });
  });
}

export async function renderHtmlToPdf(options: {
  html: string;
  css?: string;
  title?: string;
}): Promise<Buffer> {
  const chromiumBin = await findChromiumBinary();
  if (!chromiumBin) {
    throw Object.assign(new Error("Trình kết xuất Chromium không khả dụng trên máy chủ."), {
      code: "CHROMIUM_UNAVAILABLE",
    });
  }

  const sanitizedBody = sanitizeHtmlForPdf(options.html);
  const fullHtml = buildPrintableHtml(sanitizedBody, options.css ?? "", options.title ?? "document");

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "docx-html-pdf-"));
  const htmlPath = path.join(tempDir, "document.html");
  const profileDir = path.join(tempDir, "chrome-profile");
  await fs.mkdir(profileDir, { recursive: true });
  await fs.writeFile(htmlPath, fullHtml, "utf8");

  let proc: ChildProcess | null = null;
  let browserCdp: SimpleCdpClient | null = null;
  let pageCdp: SimpleCdpClient | null = null;

  try {
    proc = spawn(
      chromiumBin,
      [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-sync",
        "--disable-translate",
        "--no-first-run",
        "--block-new-web-contents",
        "--remote-debugging-port=0",
        `--user-data-dir=${profileDir}`,
        "about:blank",
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );

    const browserWsUrl = await waitForDebuggerEndpoint(proc);
    const portMatch = browserWsUrl.match(/:(\d+)\//);
    if (!portMatch) {
      throw new Error("Không xác định được cổng kết nối Chromium.");
    }
    const debugPort = portMatch[1];

    // Connect to the first page target
    const targetsResp = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
    const targets = (await targetsResp.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
    const pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);

    if (!pageTarget?.webSocketDebuggerUrl) {
      browserCdp = await SimpleCdpClient.connect(browserWsUrl);
      const created = await browserCdp.send("Target.createTarget", { url: "about:blank" });
      const targetId = created.targetId as string;
      const retryResp = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      const retryTargets = (await retryResp.json()) as Array<{ id?: string; webSocketDebuggerUrl?: string }>;
      const newPage = retryTargets.find((t) => t.id === targetId && t.webSocketDebuggerUrl);
      if (!newPage?.webSocketDebuggerUrl) {
        throw new Error("Không thể khởi tạo trang kết xuất PDF.");
      }
      pageCdp = await SimpleCdpClient.connect(newPage.webSocketDebuggerUrl);
    } else {
      pageCdp = await SimpleCdpClient.connect(pageTarget.webSocketDebuggerUrl);
    }

    await pageCdp.send("Page.enable");
    await pageCdp.send("Emulation.setEmulatedMedia", { media: "print" });

    const loadDone = pageCdp.waitForEvent("Page.loadEventFired", 25000);
    await pageCdp.send("Page.navigate", { url: `file://${htmlPath}` });
    await loadDone;

    await pageCdp.send(
      "Runtime.evaluate",
      {
        expression: PAGE_LAYOUT_SCRIPT,
        awaitPromise: true,
        returnByValue: true,
      },
      25000
    );

    const pdfResult = await pageCdp.send(
      "Page.printToPDF",
      {
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: false,
        marginTop: 0,
        marginBottom: 0,
        marginLeft: 0,
        marginRight: 0,
        scale: 1,
        transferMode: "ReturnAsBase64",
      },
      45000
    );

    const base64Data = pdfResult.data;
    if (typeof base64Data !== "string" || base64Data.length === 0) {
      throw new Error("Chromium không trả về dữ liệu PDF hợp lệ.");
    }

    return Buffer.from(base64Data, "base64");
  } finally {
    pageCdp?.close();
    browserCdp?.close();
    if (proc && !proc.killed) {
      proc.kill("SIGKILL");
      await new Promise((r) => setTimeout(r, 150));
    }
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
