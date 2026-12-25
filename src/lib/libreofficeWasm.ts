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
const INIT_LOADING_MESSAGE = 'Đang khởi tạo bộ máy xử lý tài liệu (chỉ tải lần đầu)...';

// Metric-compatible full-Vietnamese Unicode TTF fonts bundled under /public/fonts/vn/ (~5.0 MB total).
// Mounted under /usr/share/fonts/truetype/vn-metrics (NOT /instdir/share/fonts/truetype) so they
// never collide with files unpacked from soffice.data during Emscripten's preRun (which throws EEXIST).
// All 16 fonts verified 0 missing Vietnamese glyphs:
//   - Tinos   = 100% metric-identical to Times New Roman
//   - Arimo   = 100% metric-identical to Arial
//   - Cousine = 100% metric-identical to Courier New
//   - Roboto  = exact Roboto
//   - Carlito = already in soffice.data (100% metric-identical to Calibri, 0 missing VN glyphs)
const VIETNAMESE_FONT_FILES = [
  'Tinos-Regular.ttf',
  'Tinos-Bold.ttf',
  'Tinos-Italic.ttf',
  'Tinos-BoldItalic.ttf',
  'Arimo-Regular.ttf',
  'Arimo-Bold.ttf',
  'Arimo-Italic.ttf',
  'Arimo-BoldItalic.ttf',
  'Cousine-Regular.ttf',
  'Cousine-Bold.ttf',
  'Cousine-Italic.ttf',
  'Cousine-BoldItalic.ttf',
  'Roboto-Regular.ttf',
  'Roboto-Bold.ttf',
  'Roboto-Italic.ttf',
  'Roboto-BoldItalic.ttf',
] as const;

// Use <match target="pattern"> with mode="assign" binding="strong" (at 99-vietnamese-metrics.conf,
// running after 30-metric-aliases.conf and fc_local.conf) so Word fonts map directly to exact
// metric-compatible full-Vietnamese equivalents instead of Noto Serif/Sans or incomplete Caladea.
function buildFontRule(sourceFamilies: string[], targetFamily: string): string {
  return sourceFamilies
    .map(
      (family) => `  <match target="pattern">
    <test qual="any" name="family" ignore-blanks="true">
      <string>${family}</string>
    </test>
    <edit name="family" mode="assign" binding="strong">
      <string>${targetFamily}</string>
    </edit>
  </match>`
    )
    .join('\n');
}

const VIETNAMESE_FONTCONFIG_XML = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>/usr/share/fonts/truetype/vn-metrics</dir>

  <!-- Times New Roman & classic serif -> Tinos (metric-identical, full Vietnamese) -->
${buildFontRule(
  [
    'Times New Roman',
    'TimesNewRomanPSMT',
    'Times New Roman PS',
    'Times',
    'Cambria',
    'Georgia',
    'Palatino Linotype',
    'Palatino',
    'Book Antiqua',
    'Bookman Old Style',
    'Garamond',
  ],
  'Tinos'
)}

  <!-- Arial & common sans-serif -> Arimo (metric-identical, full Vietnamese) -->
${buildFontRule(
  [
    'Arial',
    'ArialMT',
    'Helvetica',
    'Tahoma',
    'Verdana',
    'Segoe UI',
    'Aptos',
    'Trebuchet MS',
  ],
  'Arimo'
)}

  <!-- Calibri -> Carlito (bundled in soffice.data, metric-identical, full Vietnamese) -->
${buildFontRule(['Calibri', 'Calibri Light'], 'Carlito')}

  <!-- Courier New & monospace -> Cousine (metric-identical, full Vietnamese) -->
${buildFontRule(['Courier New', 'CourierNewPSMT', 'Courier', 'Consolas'], 'Cousine')}

  <!-- Roboto -> exact Roboto (full Vietnamese) -->
${buildFontRule(['Roboto'], 'Roboto')}

  <!-- Generic fallbacks -->
  <alias>
    <family>serif</family>
    <prefer><family>Tinos</family></prefer>
  </alias>
  <alias>
    <family>sans-serif</family>
    <prefer><family>Arimo</family></prefer>
  </alias>
  <alias>
    <family>monospace</family>
    <prefer><family>Cousine</family></prefer>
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
      analyzePath?: (path: string) => { exists: boolean };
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

function writeMemfsFileSafe(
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
  const fullPath = `${dir}/${filename}`;
  try {
    if (FS && typeof FS.writeFile === 'function') {
      FS.writeFile(fullPath, data);
      return;
    }
  } catch {
    // Fall through to FS_createDataFile
  }
  try {
    if (FS?.analyzePath?.(fullPath)?.exists) {
      return;
    }
  } catch {
    // Ignore analyzePath failure
  }
  try {
    if (createDataFile) {
      createDataFile(dir, filename, data, true, true, false);
    }
  } catch {
    // File already exists or readonly path — never crash Emscripten preRun
  }
}

function injectVietnameseFontConfig(mod: Record<string, unknown>, fonts: LoadedFont[]) {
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

  // IMPORTANT: Write ONLY to /usr/share/fonts/truetype/vn-metrics and 99-vietnamese-metrics.conf.
  // Neither exists in soffice.data, preventing EEXIST crashes in Emscripten's DataRequest.finish().
  const fontDir = '/usr/share/fonts/truetype/vn-metrics';
  const confDir = '/instdir/share/fontconfig/conf.d';

  ensureDir(FS, fontDir, createPath);
  ensureDir(FS, confDir, createPath);

  for (const font of fonts) {
    writeMemfsFileSafe(FS, createDataFile, fontDir, font.filename, font.data);
  }

  const encoder = new TextEncoder();
  writeMemfsFileSafe(
    FS,
    createDataFile,
    confDir,
    '99-vietnamese-metrics.conf',
    encoder.encode(VIETNAMESE_FONTCONFIG_XML)
  );
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const prev = document.querySelector('script[data-libreoffice-wasm="true"]');
    if (prev && prev.parentNode) {
      prev.parentNode.removeChild(prev);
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

function setProgressMonotonic(nextProgress: number, detailText: string) {
  const clamped = Math.max(currentState.progress, Math.min(99, Math.round(nextProgress)));
  emitState({
    phase: 'loading',
    progress: clamped,
    statusText: INIT_LOADING_MESSAGE,
    detailText,
  });
}

/**
 * Initializes the LibreOffice WebAssembly runtime once (singleton).
 * Lets Emscripten stream-compile soffice.wasm (WebAssembly.instantiateStreaming) and
 * stream-load soffice.data directly to avoid 600MB+ double-buffering & EEXIST crashes.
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
    let abortReject: ((err: Error) => void) | null = null;
    let lastErrorLine = '';
    let maxDepsSeen = 0;

    emitState({
      phase: 'loading',
      progress: 4,
      statusText: INIT_LOADING_MESSAGE,
      detailText: 'Đang nạp bộ font tiếng Việt Unicode...',
      error: null,
    });

    try {
      // 1. Load Vietnamese Unicode fonts (~4.4 MB from same-origin /fonts/vn/)
      const loadedFonts = await loadVietnameseFonts();
      emitState({
        phase: 'loading',
        progress: 12,
        statusText: INIT_LOADING_MESSAGE,
        detailText: `Đã nạp ${loadedFonts.length} font tiếng Việt • Đang kết nối CDN ZetaOffice...`,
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
          injectVietnameseFontConfig(mod, loadedFonts);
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
        preRun: preRunHooks,
        print: (text: string) => {
          if (text) console.log('[LibreOffice WASM]', text);
        },
        printErr: (text: string) => {
          if (!text) return;
          console.warn('[LibreOffice WASM]', text);
          lastErrorLine = String(text);
        },
        onAbort: (reason: unknown) => {
          const msg = `LibreOffice WASM dừng đột ngột: ${String(reason || lastErrorLine || 'Abort')}`;
          console.error('[LibreOffice WASM Abort]', msg);
          abortReject?.(new Error(msg));
        },
        monitorRunDependencies: (left: number) => {
          if (left > maxDepsSeen) maxDepsSeen = left;
          if (maxDepsSeen > 0 && left > 0) {
            const doneRatio = Math.max(0, Math.min(1, (maxDepsSeen - left) / maxDepsSeen));
            const pct = 72 + doneRatio * 16;
            setProgressMonotonic(
              pct,
              `Đang giải nén hệ thống tệp ảo MEMFS (còn ${left} mục)...`
            );
          }
        },
        setStatus: (text: string) => {
          if (!text) return;
          // Parse real byte progress from Emscripten: "Downloading data... (12345/99520604)"
          const match = text.match(/\((\d+)\/(\d+)\)/);
          if (match) {
            const loaded = Number(match[1]);
            const total = Math.max(1, Number(match[2]));
            const ratio = Math.min(1, loaded / total);
            const pct = 15 + ratio * 57; // 15% -> 72%
            setProgressMonotonic(
              pct,
              `Đang tải dữ liệu LibreOffice (${formatMB(loaded)} / ${formatMB(total)})...`
            );
            return;
          }
          const lower = text.toLowerCase();
          if (lower.includes('downloading')) {
            setProgressMonotonic(20, 'Đang tải bộ máy LibreOffice WebAssembly từ CDN...');
          } else if (lower.includes('prepar')) {
            setProgressMonotonic(82, 'Đang chuẩn bị hệ thống tệp ảo MEMFS...');
          } else if (lower.includes('running')) {
            setProgressMonotonic(90, 'Đang khởi động nhân xử lý văn bản LibreOffice...');
          }
        },
      };

      (window as unknown as { Module?: Record<string, unknown> }).Module = mod;

      // 2. Load soffice.js — Emscripten handles streaming WASM compile & data package unpack natively
      setProgressMonotonic(15, 'Đang tải nhân xử lý LibreOffice WebAssembly (soffice.js)...');
      await loadScript(`${SOFFICE_CDN_BASE}soffice.js`);

      const unoMainPromise = mod.uno_main as Promise<MessagePort> | undefined;
      if (!unoMainPromise) {
        throw new Error('Không khởi tạo được kênh giao tiếp UNO (Module.uno_main).');
      }

      // Race uno_main against explicit abort errors and a generous timeout
      const port = await new Promise<MessagePort>((resolve, reject) => {
        abortReject = reject;
        const timer = setTimeout(() => {
          const hint = lastErrorLine ? ` (${lastErrorLine.slice(0, 140)})` : '';
          reject(new Error(`Quá thời gian khởi tạo kênh UNO của LibreOffice WASM${hint}.`));
        }, 120_000);

        // Give gentle visual feedback during streaming WASM compile before setStatus fires
        let pulse = currentState.progress;
        const pulseTimer = setInterval(() => {
          if (currentState.phase !== 'loading') {
            clearInterval(pulseTimer);
            return;
          }
          if (currentState.progress < 70 && pulse < 70) {
            pulse = Math.max(pulse + 2, currentState.progress);
            setProgressMonotonic(
              pulse,
              currentState.detailText || 'Đang tải & biên dịch WebAssembly...'
            );
          } else if (currentState.progress >= 88 && currentState.progress < 93) {
            pulse = Math.min(93, currentState.progress + 1);
            setProgressMonotonic(pulse, 'Đang kết nối luồng xử lý tài liệu (UNO Thread)...');
          }
        }, 1200);

        unoMainPromise.then(
          (p) => {
            clearTimeout(timer);
            clearInterval(pulseTimer);
            resolve(p);
          },
          (err) => {
            clearTimeout(timer);
            clearInterval(pulseTimer);
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        );
      });

      thrPort = port;
      setProgressMonotonic(95, 'Đã kết nối luồng UNO, đang nạp trình chuyển đổi PDF vector...');

      // 3. Handshake with ZetaHelper wrapper & office_thread.js
      await new Promise<void>((resolve, reject) => {
        abortReject = reject;
        const timeout = setTimeout(() => {
          const hint = lastErrorLine ? ` (${lastErrorLine.slice(0, 140)})` : '';
          reject(new Error(`Quá thời gian khởi động luồng office_thread${hint}.`));
        }, 90_000);

        port.onmessage = (e: MessageEvent) => {
          const msg = e.data || {};
          switch (msg.cmd) {
            case 'ZetaHelper::thr_started': {
              window.dispatchEvent(new Event('resize'));
              setProgressMonotonic(97, 'Đang hoàn tất cấu hình bộ chuyển đổi vector PDF...');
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
                job.reject(
                  new Error(msg.message || 'Lỗi chuyển đổi tài liệu trong LibreOffice WASM.')
                );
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
        detailText: `Đã nạp ${loadedFonts.length} font tiếng Việt khớp kích thước gốc (Tinos/Times New Roman, Arimo/Arial, Cousine/Courier New, Roboto + Carlito/Calibri).`,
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
