/**
 * Client-side LibreOffice WebAssembly engine (via official ZetaOffice CDN + zetajs).
 * Runs 100% inside the browser using MEMFS virtual filesystem and UNO writer_pdf_Export
 * to produce pure vector PDFs with full Vietnamese Unicode font support.
 */

export type WasmEnginePhase = 'idle' | 'loading' | 'ready' | 'error' | 'unsupported';

export interface WasmEngineState {
  phase: WasmEnginePhase;
  progress: number; // 0 - 100
  statusText: string;
  detailText: string;
  error: string | null;
  fontsLoaded: number;
  crossOriginIsolated: boolean;
  inIframe: boolean;
}

const SOFFICE_CDN_BASE = 'https://cdn.zetaoffice.net/zetaoffice_latest/';
const WASM_CACHE_NAME = 'libreoffice-wasm-cache-v1';

const INIT_LOADING_MESSAGE = 'Đang khởi tạo bộ máy xử lý tài liệu (chỉ tải lần đầu)...';

// Full Vietnamese Unicode TTF fonts bundled under /public/fonts/vn/ (0 missing diacritics)
const VIETNAMESE_FONT_FILES = [
  'NotoSans-Regular.ttf',
  'NotoSans-Bold.ttf',
  'NotoSans-Italic.ttf',
  'NotoSans-BoldItalic.ttf',
  'NotoSerif-Regular.ttf',
  'NotoSerif-Bold.ttf',
  'NotoSerif-Italic.ttf',
  'NotoSerif-BoldItalic.ttf',
] as const;

// Fontconfig substitution rules so Word fonts with missing Vietnamese glyphs in
// Liberation/DejaVu map cleanly to Noto Serif / Noto Sans inside LibreOffice WASM.
const VIETNAMESE_FONTCONFIG_XML = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>/instdir/share/fonts/truetype</dir>
  <dir>/usr/share/fonts/truetype/noto</dir>

  <alias binding="strong">
    <family>Times New Roman</family>
    <prefer><family>Noto Serif</family></prefer>
  </alias>
  <alias binding="strong">
    <family>Cambria</family>
    <prefer><family>Noto Serif</family></prefer>
  </alias>
  <alias binding="strong">
    <family>Georgia</family>
    <prefer><family>Noto Serif</family></prefer>
  </alias>
  <alias binding="strong">
    <family>Palatino Linotype</family>
    <prefer><family>Noto Serif</family></prefer>
  </alias>
  <alias binding="strong">
    <family>Book Antiqua</family>
    <prefer><family>Noto Serif</family></prefer>
  </alias>
  <alias binding="strong">
    <family>Liberation Serif</family>
    <prefer><family>Noto Serif</family></prefer>
  </alias>

  <alias binding="strong">
    <family>Arial</family>
    <prefer><family>Noto Sans</family></prefer>
  </alias>
  <alias binding="strong">
    <family>Calibri</family>
    <prefer><family>Noto Sans</family></prefer>
  </alias>
  <alias binding="strong">
    <family>Calibri Light</family>
    <prefer><family>Noto Sans</family></prefer>
  </alias>
  <alias binding="strong">
    <family>Aptos</family>
    <prefer><family>Noto Sans</family></prefer>
  </alias>
  <alias binding="strong">
    <family>Roboto</family>
    <prefer><family>Noto Sans</family></prefer>
  </alias>
  <alias binding="strong">
    <family>Tahoma</family>
    <prefer><family>Noto Sans</family></prefer>
  </alias>
  <alias binding="strong">
    <family>Verdana</family>
    <prefer><family>Noto Sans</family></prefer>
  </alias>
  <alias binding="strong">
    <family>Segoe UI</family>
    <prefer><family>Noto Sans</family></prefer>
  </alias>
  <alias binding="strong">
    <family>Helvetica</family>
    <prefer><family>Noto Sans</family></prefer>
  </alias>
  <alias binding="strong">
    <family>Liberation Sans</family>
    <prefer><family>Noto Sans</family></prefer>
  </alias>

  <alias>
    <family>serif</family>
    <prefer><family>Noto Serif</family></prefer>
  </alias>
  <alias>
    <family>sans-serif</family>
    <prefer><family>Noto Sans</family></prefer>
  </alias>
</fontconfig>
`;

interface LoadedFont {
  filename: string;
  data: Uint8Array;
}

interface PendingJob {
  resolve: (result: { from: string; to: string }) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

declare global {
  interface Window {
    FS?: {
      mkdirTree?: (path: string) => void;
      mkdir?: (path: string) => void;
      writeFile: (path: string, data: Uint8Array) => void;
      readFile: (path: string, opts?: { encoding?: string }) => Uint8Array;
      unlink: (path: string) => void;
    };
  }
}

type StateListener = (state: WasmEngineState) => void;

const listeners = new Set<StateListener>();
function detectInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

let currentState: WasmEngineState = {
  phase: 'idle',
  progress: 0,
  statusText: 'Chưa khởi tạo bộ máy LibreOffice WebAssembly.',
  detailText: '',
  error: null,
  fontsLoaded: 0,
  crossOriginIsolated: typeof window !== 'undefined' ? Boolean(window.crossOriginIsolated) : false,
  inIframe: detectInIframe(),
};

let initPromise: Promise<void> | null = null;
let thrPort: MessagePort | null = null;
let jobCounter = 0;
let conversionQueue: Promise<unknown> = Promise.resolve();
const pendingJobs = new Map<number, PendingJob>();

function emitState(patch: Partial<WasmEngineState>) {
  currentState = {
    ...currentState,
    ...patch,
    crossOriginIsolated: typeof window !== 'undefined' ? Boolean(window.crossOriginIsolated) : false,
    inIframe: detectInIframe(),
  };
  listeners.forEach((listener) => listener(currentState));
}

export function getWasmEngineState(): WasmEngineState {
  return currentState;
}

export function subscribeWasmEngineState(listener: StateListener): () => void {
  listeners.add(listener);
  listener(currentState);
  return () => {
    listeners.delete(listener);
  };
}

export function isWasmEnvironmentSupported(): {
  supported: boolean;
  reason?: string;
} {
  if (typeof window === 'undefined') {
    return { supported: false, reason: 'Môi trường không phải trình duyệt.' };
  }
  if (typeof WebAssembly === 'undefined') {
    return {
      supported: false,
      reason: 'Trình duyệt của bạn không hỗ trợ WebAssembly.',
    };
  }
  if (!window.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
    const inIframe = detectInIframe();
    return {
      supported: false,
      reason: inIframe
        ? 'Bạn đang xem ứng dụng trong khung xem trước nhúng (iframe), nơi trình duyệt chặn SharedArrayBuffer của LibreOffice WASM dù máy chủ đã gửi header COOP/COEP. Hãy mở ứng dụng ở tab trình duyệt mới để chạy LibreOffice WASM 100% trên máy, hoặc dùng chế độ xuất PDF vector bên dưới.'
        : 'Trình duyệt hoặc proxy hiện chưa chuyển tiếp header COOP/COEP (Cross-Origin-Opener-Policy: same-origin & Cross-Origin-Embedder-Policy: credentialless) cần cho SharedArrayBuffer của LibreOffice WASM. Bạn vẫn có thể xuất PDF vector chuẩn nét ngay bên dưới.',
    };
  }
  return { supported: true };
}

function formatMB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function fetchWithProgressAndCache(
  url: string,
  fallbackTotalBytes: number,
  onProgress: (loadedBytes: number, totalBytes: number) => void
): Promise<ArrayBuffer> {
  // Try browser Cache API first for instant repeat visits
  let cache: Cache | null = null;
  if (typeof caches !== 'undefined') {
    try {
      cache = await caches.open(WASM_CACHE_NAME);
      const cached = await cache.match(url);
      if (cached && cached.ok) {
        const buf = await cached.arrayBuffer();
        onProgress(buf.byteLength, buf.byteLength);
        return buf;
      }
    } catch {
      cache = null;
    }
  }

  const response = await fetch(url, { mode: 'cors' });
  if (!response.ok) {
    throw new Error(`Không thể tải tài nguyên (${response.status}) từ ${url}`);
  }

  const contentLengthHeader = Number(response.headers.get('content-length') || 0);
  const contentEncoding = (response.headers.get('content-encoding') || '').toLowerCase();
  // When Brotli/gzip is applied, content-length reflects compressed size while
  // reader chunks yield decompressed bytes; use uncompressed estimate when encoded.
  const totalBytes =
    contentEncoding && contentEncoding !== 'identity'
      ? Math.max(fallbackTotalBytes, contentLengthHeader)
      : contentLengthHeader || fallbackTotalBytes;

  if (!response.body) {
    const buf = await response.arrayBuffer();
    onProgress(buf.byteLength, buf.byteLength);
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onProgress(loaded, Math.max(totalBytes, loaded));
    }
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  // Store uncompressed binary in Cache API (with explicit MIME type) if supported
  if (cache) {
    try {
      const mime = url.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream';
      await cache.put(
        url,
        new Response(merged.slice().buffer, {
          headers: { 'Content-Type': mime },
        })
      );
    } catch {
      // Quota exceeded or restricted storage — safe to ignore
    }
  }

  return merged.buffer;
}

async function loadVietnameseFonts(): Promise<LoadedFont[]> {
  const results = await Promise.allSettled(
    VIETNAMESE_FONT_FILES.map(async (filename) => {
      const res = await fetch(`/fonts/vn/${filename}`);
      if (!res.ok) throw new Error(`Font ${filename} HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      return { filename, data: new Uint8Array(buf) };
    })
  );

  const loaded: LoadedFont[] = [];
  for (const r of results) {
    if (r.status === 'fulfilled') {
      loaded.push(r.value);
    }
  }
  return loaded;
}

function ensureHiddenCanvas(): HTMLCanvasElement {
  let canvas = document.getElementById('qtcanvas') as HTMLCanvasElement | null;
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.id = 'qtcanvas';
    canvas.style.display = 'none';
    canvas.style.position = 'fixed';
    canvas.style.left = '-9999px';
    canvas.style.top = '-9999px';
    canvas.style.width = '1px';
    canvas.style.height = '1px';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
  }
  return canvas;
}

function ensureDir(
  FS: Window['FS'] | undefined,
  dirPath: string,
  createPath?: (parent: string, name: string, canRead: boolean, canWrite: boolean) => void
) {
  if (FS && typeof FS.mkdirTree === 'function') {
    try {
      FS.mkdirTree(dirPath);
      return;
    } catch {
      // Fall through
    }
  }
  const parts = dirPath.split('/').filter(Boolean);
  let current = '';
  for (const part of parts) {
    const parent = current || '/';
    current = `${current}/${part}`;
    try {
      if (createPath) {
        createPath(parent, part, true, true);
      } else if (FS && typeof FS.mkdir === 'function') {
        FS.mkdir(current);
      }
    } catch {
      // Already exists
    }
  }
}

function writeMemfsFile(
  FS: Window['FS'] | undefined,
  createDataFile:
    | ((
        parent: string,
        name: string,
        data: Uint8Array,
        canRead: boolean,
        canWrite: boolean,
        canOwn?: boolean
      ) => void)
    | undefined,
  dir: string,
  filename: string,
  data: Uint8Array
) {
  try {
    if (FS && typeof FS.writeFile === 'function') {
      FS.writeFile(`${dir}/${filename}`, data);
      return;
    }
  } catch {
    // Fall through to FS_createDataFile
  }
  try {
    if (createDataFile) {
      createDataFile(dir, filename, data, true, true, false);
    }
  } catch {
    // Already exists or readonly path
  }
}

function injectFontsIntoMemfs(
  mod: Record<string, unknown>,
  fonts: LoadedFont[]
) {
  const FS = window.FS || (mod.FS as Window['FS'] | undefined);
  const createPath =
    typeof mod.FS_createPath === 'function'
      ? (mod.FS_createPath as (p: string, n: string, r: boolean, w: boolean) => void)
      : undefined;
  const createDataFile =
    typeof mod.FS_createDataFile === 'function'
      ? (mod.FS_createDataFile as (
          parent: string,
          name: string,
          data: Uint8Array,
          canRead: boolean,
          canWrite: boolean,
          canOwn?: boolean
        ) => void)
      : undefined;

  if (!FS && !createDataFile) return;

  const targetDirs = ['/instdir/share/fonts/truetype', '/usr/share/fonts/truetype/noto'];
  const confDir = '/instdir/share/fontconfig/conf.d';

  for (const dir of targetDirs) {
    ensureDir(FS, dir, createPath);
  }
  ensureDir(FS, confDir, createPath);

  for (const font of fonts) {
    for (const dir of targetDirs) {
      writeMemfsFile(FS, createDataFile, dir, font.filename, font.data);
    }
  }

  const encoder = new TextEncoder();
  writeMemfsFile(
    FS,
    createDataFile,
    confDir,
    '99-vietnamese.conf',
    encoder.encode(VIETNAMESE_FONTCONFIG_XML)
  );
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-libreoffice-wasm="true"]`);
    if (existing) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.setAttribute('data-libreoffice-wasm', 'true');
    script.onload = () => resolve();
    script.onerror = () =>
      reject(new Error('Không thể tải soffice.js từ CDN chính thức của ZetaOffice.'));
    document.body.appendChild(script);
  });
}

/**
 * Initializes the LibreOffice WebAssembly runtime once (singleton).
 * Downloads soffice.wasm, soffice.data, and Vietnamese fonts into MEMFS with live progress.
 */
export function initLibreOfficeWasm(): Promise<void> {
  if (currentState.phase === 'ready' && thrPort) {
    return Promise.resolve();
  }
  if (initPromise) {
    return initPromise;
  }

  const support = isWasmEnvironmentSupported();
  if (!support.supported) {
    emitState({
      phase: 'unsupported',
      progress: 0,
      statusText: 'Không thể khởi chạy LibreOffice WASM trong môi trường hiện tại.',
      detailText: support.reason || '',
      error: support.reason || 'Thiếu hỗ trợ SharedArrayBuffer / Cross-Origin Isolation.',
    });
    return Promise.reject(new Error(support.reason));
  }

  initPromise = (async () => {
    emitState({
      phase: 'loading',
      progress: 3,
      statusText: INIT_LOADING_MESSAGE,
      detailText: 'Đang nạp bộ font tiếng Việt Unicode & kết nối CDN ZetaOffice...',
      error: null,
    });

    try {
      // Track parallel byte downloads across soffice.wasm + soffice.data + fonts
      const ESTIMATED_WASM_BYTES = 140 * 1024 * 1024;
      const ESTIMATED_DATA_BYTES = 16 * 1024 * 1024;

      let wasmLoaded = 0;
      let wasmTotal = ESTIMATED_WASM_BYTES;
      let dataLoaded = 0;
      let dataTotal = ESTIMATED_DATA_BYTES;
      let fontsDone = false;

      const updateDownloadProgress = () => {
        const wasmRatio = Math.min(1, wasmLoaded / Math.max(1, wasmTotal));
        const dataRatio = Math.min(1, dataLoaded / Math.max(1, dataTotal));
        // Weight: WASM 55%, data 22%, fonts 8% => up to 85% before runtime boot
        const pct = Math.round(5 + wasmRatio * 52 + dataRatio * 20 + (fontsDone ? 8 : 0));
        emitState({
          phase: 'loading',
          progress: Math.min(84, Math.max(5, pct)),
          statusText: INIT_LOADING_MESSAGE,
          detailText: `Đã tải ${formatMB(wasmLoaded + dataLoaded)} dữ liệu engine • ${
            fontsDone ? 'Đã nạp font tiếng Việt' : 'Đang nạp font tiếng Việt...'
          }`,
        });
      };

      const fontsPromise = loadVietnameseFonts().then((fonts) => {
        fontsDone = true;
        updateDownloadProgress();
        return fonts;
      });

      const [wasmBuffer, dataBuffer, loadedFonts] = await Promise.all([
        fetchWithProgressAndCache(
          `${SOFFICE_CDN_BASE}soffice.wasm`,
          ESTIMATED_WASM_BYTES,
          (loaded, total) => {
            wasmLoaded = loaded;
            wasmTotal = total;
            updateDownloadProgress();
          }
        ),
        fetchWithProgressAndCache(
          `${SOFFICE_CDN_BASE}soffice.data`,
          ESTIMATED_DATA_BYTES,
          (loaded, total) => {
            dataLoaded = loaded;
            dataTotal = total;
            updateDownloadProgress();
          }
        ),
        fontsPromise,
      ]);

      emitState({
        phase: 'loading',
        progress: 86,
        statusText: INIT_LOADING_MESSAGE,
        detailText: `Đang biên dịch WebAssembly & nạp ${loadedFonts.length} font tiếng Việt vào MEMFS...`,
        fontsLoaded: loadedFonts.length,
      });

      const canvas = ensureHiddenCanvas();
      const vendorBase = new URL('/vendor/zetajs/', location.href).toString();
      const zetajsUrl = `${vendorBase}zeta.js`;
      const zetaHelperUrl = `${vendorBase}zetaHelper.js`;
      const officeThreadUrl = `${vendorBase}office_thread.js`;

      // Exact wrapper required by zetaHelper.js inside Emscripten pthread worker
      const threadWrapScript =
        'data:text/javascript;charset=UTF-8,' +
        `import("${zetaHelperUrl}").then(m => { m.zetaHelperWrapThread(); });`;

      const preRunHooks: Array<() => void> = [
        () => {
          injectFontsIntoMemfs(mod, loadedFonts);
        },
      ];

      const mod: Record<string, unknown> = {
        canvas,
        uno_scripts: [zetajsUrl, threadWrapScript],
        locateFile: (filePath: string, prefix: string) =>
          (prefix || SOFFICE_CDN_BASE) + filePath,
        modUrlDir: vendorBase,
        mainScriptUrlOrBlob: new Blob(
          [`importScripts('${SOFFICE_CDN_BASE}soffice.js');`],
          { type: 'text/javascript' }
        ),
        wasmBinary: wasmBuffer,
        getPreloadedPackage: (pkgName: string) => {
          if (pkgName.includes('soffice.data')) {
            return dataBuffer;
          }
          return null;
        },
        preRun: preRunHooks,
        setStatus: (text: string) => {
          if (!text) return;
          const lower = text.toLowerCase();
          if (lower.includes('running')) {
            emitState({
              phase: 'loading',
              progress: 94,
              statusText: INIT_LOADING_MESSAGE,
              detailText: 'Đang khởi động nhân xử lý văn bản LibreOffice...',
            });
          } else if (lower.includes('prepar')) {
            emitState({
              phase: 'loading',
              progress: 90,
              statusText: INIT_LOADING_MESSAGE,
              detailText: 'Đang chuẩn bị hệ thống tệp ảo MEMFS...',
            });
          }
        },
      };

      (window as unknown as { Module?: Record<string, unknown> }).Module = mod;

      await loadScript(`${SOFFICE_CDN_BASE}soffice.js`);

      emitState({
        phase: 'loading',
        progress: 92,
        statusText: INIT_LOADING_MESSAGE,
        detailText: 'Đang kết nối luồng xử lý tài liệu (UNO Thread)...',
      });

      const unoMainPromise = mod.uno_main as Promise<MessagePort> | undefined;
      if (!unoMainPromise) {
        throw new Error('Không khởi tạo được kênh giao tiếp UNO (Module.uno_main).');
      }

      const port = await unoMainPromise;
      thrPort = port;

      // Ensure fonts exist in MEMFS even if preRun timing differed
      injectFontsIntoMemfs(mod, loadedFonts);

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error('Quá thời gian khởi tạo nhân LibreOffice WASM (120 giây).'));
        }, 120_000);

        port.onmessage = (e: MessageEvent) => {
          const msg = e.data || {};
          switch (msg.cmd) {
            case 'ZetaHelper::thr_started': {
              window.dispatchEvent(new Event('resize'));
              emitState({
                phase: 'loading',
                progress: 97,
                statusText: INIT_LOADING_MESSAGE,
                detailText: 'Đang hoàn tất cấu hình bộ chuyển đổi vector PDF...',
              });
              port.postMessage({
                cmd: 'ZetaHelper::run_thr_script',
                threadJs: officeThreadUrl,
                threadJsType: 'module',
              });
              break;
            }
            case 'start': {
              clearTimeout(timeout);
              resolve();
              break;
            }
            case 'converted': {
              const job = pendingJobs.get(msg.id);
              if (job) {
                clearTimeout(job.timer);
                pendingJobs.delete(msg.id);
                job.resolve({ from: msg.from, to: msg.to });
              }
              break;
            }
            case 'error': {
              const job = pendingJobs.get(msg.id);
              if (job) {
                clearTimeout(job.timer);
                pendingJobs.delete(msg.id);
                job.reject(new Error(msg.message || 'Lỗi chuyển đổi tài liệu trong LibreOffice WASM.'));
              }
              break;
            }
            default:
              break;
          }
        };
      });

      emitState({
        phase: 'ready',
        progress: 100,
        statusText: 'Bộ máy LibreOffice WebAssembly đã sẵn sàng (100% trên trình duyệt).',
        detailText: `Đã nạp ${loadedFonts.length} font tiếng Việt Unicode (Noto Sans & Noto Serif).`,
        error: null,
        fontsLoaded: loadedFonts.length,
      });
    } catch (err: any) {
      initPromise = null;
      const msg =
        err?.message || 'Không thể khởi tạo LibreOffice WebAssembly từ CDN chính thức.';
      emitState({
        phase: 'error',
        progress: 0,
        statusText: 'Khởi tạo bộ máy xử lý thất bại.',
        detailText: msg,
        error: msg,
      });
      throw err;
    }
  })();

  return initPromise;
}

/**
 * Converts a .docx or .doc File to a pure vector PDF Blob 100% client-side
 * via LibreOffice WebAssembly MEMFS + UNO writer_pdf_Export.
 */
export async function convertDocxWithWasm(
  file: File,
  onProgress?: (percent: number, message: string) => void
): Promise<Blob> {
  if (currentState.phase !== 'ready' || !thrPort) {
    onProgress?.(10, INIT_LOADING_MESSAGE);
    await initLibreOfficeWasm();
  }

  const runJob = async (): Promise<Blob> => {
    const FS = window.FS;
    const port = thrPort;
    if (!FS || !port) {
      throw new Error('Hệ thống file ảo MEMFS của LibreOffice WASM chưa sẵn sàng.');
    }

    const id = ++jobCounter;
    const extMatch = file.name.match(/\.(docx|doc)$/i);
    const ext = extMatch ? extMatch[0].toLowerCase() : '.docx';
    const from = `/tmp/input_${id}${ext}`;
    const to = `/tmp/output_${id}.pdf`;
    const baseName = file.name.replace(/\.docx?$/i, '') || 'document';

    try {
      onProgress?.(20, `Đang nạp "${file.name}" vào hệ thống file ảo (MEMFS)...`);
      const buffer = await file.arrayBuffer();
      try {
        if (typeof FS.mkdirTree === 'function') FS.mkdirTree('/tmp');
      } catch {
        // /tmp already exists
      }
      FS.writeFile(from, new Uint8Array(buffer));

      onProgress?.(48, 'Đang chuyển đổi sang PDF vector bằng nhân LibreOffice WASM...');

      await new Promise<{ from: string; to: string }>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingJobs.delete(id);
          reject(new Error('Quá thời gian chuyển đổi tài liệu (120 giây).'));
        }, 120_000);

        pendingJobs.set(id, { resolve, reject, timer });
        port.postMessage({
          cmd: 'convert',
          id,
          name: baseName,
          from,
          to,
        });
      });

      onProgress?.(88, 'Đang xuất dữ liệu nhị phân PDF vector từ MEMFS...');
      const rawPdfBytes = FS.readFile(to);
      // Copy out of Emscripten heap before unlinking so Blob stays completely safe
      const pdfCopy = new Uint8Array(rawPdfBytes.byteLength);
      pdfCopy.set(rawPdfBytes);

      const blob = new Blob([pdfCopy], { type: 'application/pdf' });
      onProgress?.(100, `Hoàn tất xuất "${baseName}.pdf" chuẩn vector!`);
      return blob;
    } finally {
      try {
        FS.unlink(from);
      } catch {
        // Ignore cleanup failure
      }
      try {
        FS.unlink(to);
      } catch {
        // Ignore cleanup failure
      }
    }
  };

  const next = conversionQueue.then(runJob, runJob);
  conversionQueue = next.catch(() => {});
  return next;
}
