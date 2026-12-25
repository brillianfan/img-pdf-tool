import { fetchLocalFontsManifest, type LocalFontEntry } from './localFonts';
import { listUserFonts } from './userFonts';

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
  fontFamiliesSummary: string;
  crossOriginIsolated: boolean;
  inIframe: boolean;
}

const SOFFICE_CDN_BASE = 'https://cdn.zetaoffice.net/zetaoffice_latest/';
const INIT_LOADING_MESSAGE = 'Đang khởi tạo bộ máy xử lý tài liệu (chỉ tải lần đầu)...';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildFontRule(sourceFamily: string, targetFamily: string): string {
  return `  <match target="pattern">
    <test qual="any" name="family" ignore-blanks="true">
      <string>${escapeXml(sourceFamily)}</string>
    </test>
    <edit name="family" mode="assign" binding="strong">
      <string>${escapeXml(targetFamily)}</string>
    </edit>
  </match>`;
}

/**
 * Generates fontconfig rules dynamically based on which complete Vietnamese font families
 * are actually loaded in /public/fonts/vn/. Never overrides a real uploaded font family!
 */
function buildDynamicFontconfigXml(completeFamiliesLower: Set<string>): string {
  const hasReal = (fam: string) => completeFamiliesLower.has(fam.toLowerCase());
  const pick = (candidates: string[], fallback: string) =>
    candidates.find((c) => hasReal(c)) ?? fallback;

  const serifTarget = pick(
    ['Times New Roman', 'SVN-Times New Roman', 'SVN-Times New Roman 2', 'Tinos'],
    'Noto Serif'
  );
  const sansTarget = pick(['Arial', 'Arimo'], 'Noto Sans');
  const monoTarget = pick(['Courier New', 'Cousine'], 'Liberation Mono');
  const calibriTarget = hasReal('Calibri') ? 'Calibri' : 'Carlito';

  const rules: string[] = [];
  const addFallbackIfMissing = (sources: string[], target: string) => {
    for (const src of sources) {
      if (hasReal(src)) continue; // Keep user's real complete Vietnamese font untouched
      if (src.toLowerCase() === target.toLowerCase()) continue;
      rules.push(buildFontRule(src, target));
    }
  };

  addFallbackIfMissing(
    [
      'Times New Roman',
      'TimesNewRomanPSMT',
      'Times New Roman PS',
      'Times',
      'Cambria',
      'Caladea',
      'Georgia',
      'Palatino Linotype',
      'Palatino',
      'Book Antiqua',
      'Bookman Old Style',
      'Garamond',
      'VNI-Times',
      '.VnTime',
      '.VnTimeH',
    ],
    serifTarget
  );

  addFallbackIfMissing(
    [
      'Arial',
      'ArialMT',
      'Helvetica',
      'Tahoma',
      'Verdana',
      'Segoe UI',
      'Aptos',
      'Trebuchet MS',
      'VNI-Helve',
      '.VnArial',
      '.VnArialH',
    ],
    sansTarget
  );

  addFallbackIfMissing(['Calibri', 'Calibri Light'], calibriTarget);
  addFallbackIfMissing(['Courier New', 'CourierNewPSMT', 'Courier', 'Consolas'], monoTarget);

  if (!hasReal('Roboto')) {
    rules.push(buildFontRule('Roboto', sansTarget));
  }

  return `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>/usr/share/fonts/truetype/vn-metrics</dir>

${rules.join('\n\n')}

  <alias>
    <family>serif</family>
    <prefer><family>${escapeXml(serifTarget)}</family></prefer>
  </alias>
  <alias>
    <family>sans-serif</family>
    <prefer><family>${escapeXml(sansTarget)}</family></prefer>
  </alias>
  <alias>
    <family>monospace</family>
    <prefer><family>${escapeXml(monoTarget)}</family></prefer>
  </alias>
</fontconfig>
`;
}

/**
 * Generates LibreOffice user registrymodifications.xcu with the high-priority Font Replacement
 * Table (org.openoffice.Office.Common/Font/Substitution, Always=true, OnScreenOnly=false).
 * This overrides both internal VCL FontSubstitutions (e.g. timesnewroman -> liberationserif,
 * cambria -> caladea) and fontconfig for exact Vietnamese rendering in PDF export.
 */
function buildRegistryModificationsXcu(completeFamiliesLower: Set<string>): string {
  const hasReal = (fam: string) => completeFamiliesLower.has(fam.toLowerCase());
  const pick = (candidates: string[], fallback: string) =>
    candidates.find((c) => hasReal(c)) ?? fallback;

  const serifTarget = pick(
    ['Times New Roman', 'SVN-Times New Roman', 'SVN-Times New Roman 2', 'Tinos'],
    'Noto Serif'
  );
  const sansTarget = pick(['Arial', 'Arimo'], 'Noto Sans');
  const monoTarget = pick(['Courier New', 'Cousine'], 'Liberation Mono');
  const calibriTarget = hasReal('Calibri') ? 'Calibri' : 'Carlito';

  const pairs: Array<{ from: string; to: string }> = [];
  const addPair = (from: string, to: string) => {
    if (hasReal(from)) return;
    if (from.toLowerCase() === to.toLowerCase()) return;
    pairs.push({ from, to });
  };

  for (const fam of [
    'Times New Roman',
    'TimesNewRomanPSMT',
    'Times New Roman PS',
    'Times Roman',
    'Times',
    'Cambria',
    'Caladea',
    'Georgia',
    'Palatino Linotype',
    'Palatino',
    'Book Antiqua',
    'Bookman Old Style',
    'Garamond',
    'VNI-Times',
    '.VnTime',
    '.VnTimeH',
  ]) {
    addPair(fam, serifTarget);
  }

  for (const fam of [
    'Arial',
    'ArialMT',
    'Helvetica',
    'Tahoma',
    'Verdana',
    'Segoe UI',
    'Aptos',
    'Trebuchet MS',
    'Trebuchet',
    'VNI-Helve',
    '.VnArial',
    '.VnArialH',
  ]) {
    addPair(fam, sansTarget);
  }

  for (const fam of ['Calibri', 'Calibri Light']) {
    addPair(fam, calibriTarget);
  }

  for (const fam of ['Courier New', 'CourierNewPSMT', 'Courier', 'Consolas']) {
    addPair(fam, monoTarget);
  }

  if (!hasReal('Roboto')) {
    addPair('Roboto', sansTarget);
  }

  const pairItems = pairs
    .map(
      (p, idx) => `  <item oor:path="/org.openoffice.Office.Common/Font/Substitution/FontPairs">
    <node oor:name="_${idx}" oor:op="replace">
      <prop oor:name="ReplaceFont" oor:op="fuse"><value>${escapeXml(p.from)}</value></prop>
      <prop oor:name="SubstituteFont" oor:op="fuse"><value>${escapeXml(p.to)}</value></prop>
      <prop oor:name="OnScreenOnly" oor:op="fuse"><value>false</value></prop>
      <prop oor:name="Always" oor:op="fuse"><value>true</value></prop>
    </node>
  </item>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <item oor:path="/org.openoffice.Setup/L10N"><prop oor:name="ooLocale" oor:op="fuse"><value>en-US</value></prop></item>
  <item oor:path="/org.openoffice.Setup/Office"><prop oor:name="ooSetupInstCompleted" oor:op="fuse"><value>true</value></prop></item>
  <item oor:path="/org.openoffice.Office.Common/Font/Substitution"><prop oor:name="Replacement" oor:op="fuse"><value>true</value></prop></item>
${pairItems}
</oor:items>
`;
}

interface LoadedFont {
  filename: string;
  memfsName: string;
  family: string;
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
  fontFamiliesSummary: '',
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

function sanitizeMemfsFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_');
}

async function loadVietnameseFonts(): Promise<{
  fonts: LoadedFont[];
  completeFamiliesLower: Set<string>;
  familyDisplayNames: string[];
}> {
  const [manifest, userFonts] = await Promise.all([
    fetchLocalFontsManifest(),
    listUserFonts().catch(() => []),
  ]);
  const eligible: LocalFontEntry[] = manifest.filter((entry) => entry.missingVnCount === 0);

  const results = await Promise.allSettled(
    eligible.map(async (entry) => {
      const res = await fetch(entry.url);
      if (!res.ok) throw new Error(`Font ${entry.filename} HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      return {
        filename: entry.filename,
        memfsName: sanitizeMemfsFilename(entry.filename),
        family: entry.family,
        data: new Uint8Array(buf),
      };
    })
  );

  const fontsByKey = new Map<string, LoadedFont>();
  const completeFamiliesLower = new Set<string>();
  const familyMap = new Map<string, string>();
  for (const r of results) {
    if (r.status === 'fulfilled') {
      fontsByKey.set(r.value.memfsName.toLowerCase(), r.value);
      const key = r.value.family.toLowerCase();
      completeFamiliesLower.add(key);
      if (!familyMap.has(key)) familyMap.set(key, r.value.family);
    }
  }

  // Merge user-uploaded fonts from IndexedDB (highest priority — e.g. original times.ttf)
  for (const uf of userFonts) {
    if (uf.missingVnCount > 0) continue;
    const memfsName = `user_${sanitizeMemfsFilename(uf.filename)}`;
    fontsByKey.set(memfsName.toLowerCase(), {
      filename: uf.filename,
      memfsName,
      family: uf.family,
      data: uf.data,
    });
    const key = uf.family.toLowerCase();
    completeFamiliesLower.add(key);
    if (!familyMap.has(key)) familyMap.set(key, uf.family);
  }

  return {
    fonts: Array.from(fontsByKey.values()),
    completeFamiliesLower,
    familyDisplayNames: Array.from(familyMap.values()),
  };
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

function injectVietnameseFontConfig(
  mod: Record<string, unknown>,
  fonts: LoadedFont[],
  completeFamiliesLower: Set<string>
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

  // Write ONLY to non-existent paths in soffice.data (/usr/share/fonts/truetype/vn-metrics,
  // 99-vietnamese-metrics.conf, user/registrymodifications.xcu) to prevent EEXIST crashes.
  const fontDir = '/usr/share/fonts/truetype/vn-metrics';
  const confDir = '/instdir/share/fontconfig/conf.d';
  const userProfileDir = '/home/web_user/.config/zetaoffice/4/user';

  ensureDir(FS, fontDir, createPath);
  ensureDir(FS, confDir, createPath);
  ensureDir(FS, userProfileDir, createPath);

  for (const font of fonts) {
    writeMemfsFileSafe(FS, createDataFile, fontDir, font.memfsName, font.data);
  }

  const encoder = new TextEncoder();
  const dynamicXml = buildDynamicFontconfigXml(completeFamiliesLower);
  writeMemfsFileSafe(
    FS,
    createDataFile,
    confDir,
    '99-vietnamese-metrics.conf',
    encoder.encode(dynamicXml)
  );

  // High-priority LibreOffice Font Replacement Table (Always=true, OnScreenOnly=false)
  const regModXml = buildRegistryModificationsXcu(completeFamiliesLower);
  writeMemfsFileSafe(
    FS,
    createDataFile,
    userProfileDir,
    'registrymodifications.xcu',
    encoder.encode(regModXml)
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
      // 1. Dynamically discover & load all complete Vietnamese fonts from /public/fonts/vn/
      const { fonts: loadedFonts, completeFamiliesLower, familyDisplayNames } =
        await loadVietnameseFonts();
      const summary = familyDisplayNames.join(', ');
      emitState({
        phase: 'loading',
        progress: 12,
        statusText: INIT_LOADING_MESSAGE,
        detailText: `Đã nạp ${loadedFonts.length} font (${familyDisplayNames.length} họ) • Đang kết nối CDN ZetaOffice...`,
        fontsLoaded: loadedFonts.length,
        fontFamiliesSummary: summary,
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
          injectVietnameseFontConfig(mod, loadedFonts, completeFamiliesLower);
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
        detailText: `Đã nạp ${loadedFonts.length} tệp font tiếng Việt (${summary}).`,
        error: null,
        fontsLoaded: loadedFonts.length,
        fontFamiliesSummary: summary,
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
