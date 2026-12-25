import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  FileText,
  Upload,
  Download,
  Loader2,
  CheckCircle2,
  AlertCircle,
  X,
  Trash2,
  Plus,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  ShieldCheck,
  FileArchive,
  Eye,
  Cpu,
  RefreshCw,
  Printer,
  Info,
  ExternalLink,
} from 'lucide-react';
import { motion } from 'motion/react';
import JSZip from 'jszip';
import {
  renderDocxToPreviewPayload,
  printDocxAreaNative,
  exportPayloadAsVectorPdf,
  convertDocToPdf,
  inspectDocxFonts,
  type RenderedDocxPayload,
} from '../lib/docxToPdf';
import {
  initLibreOfficeWasm,
  convertDocxWithWasm,
  getWasmEngineState,
  subscribeWasmEngineState,
  type WasmEngineState,
} from '../lib/libreofficeWasm';
import { fetchLocalFontsManifest } from '../lib/localFonts';
import {
  listUserFonts,
  saveUserFontFiles,
  clearUserFonts,
  type StoredUserFont,
} from '../lib/userFonts';

interface WordQueueItem {
  id: string;
  file: File;
  isDocx: boolean;
}

interface WordToPdfModalProps {
  initialFiles?: File[];
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export const WordToPdfModal: React.FC<WordToPdfModalProps> = ({
  initialFiles = [],
  onClose,
}) => {
  const [items, setItems] = useState<WordQueueItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [avoidBreaks, setAvoidBreaks] = useState(true);
  const [zoom, setZoom] = useState(85);
  const [isDragOver, setIsDragOver] = useState(false);

  // LibreOffice WebAssembly engine state
  const [wasmState, setWasmState] = useState<WasmEngineState>(() => getWasmEngineState());

  // Live preview state for active .docx file
  const [previewPayload, setPreviewPayload] = useState<RenderedDocxPayload | null>(null);
  const [isRenderingPreview, setIsRenderingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [iframeLoadedKey, setIframeLoadedKey] = useState(0);

  // Conversion status / progress bar
  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [statusType, setStatusType] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');

  // Custom font management (IndexedDB — e.g. original times.ttf/timesbd.ttf/timesi.ttf/timesbi.ttf)
  const [userFonts, setUserFonts] = useState<StoredUserFont[]>([]);
  const [availableFamiliesLower, setAvailableFamiliesLower] = useState<Set<string>>(new Set());
  const [docFonts, setDocFonts] = useState<string[]>([]);
  const [hasRealTnr, setHasRealTnr] = useState<boolean>(true);
  const [tnrFallbackName, setTnrFallbackName] = useState<string>('SVN-Times New Roman');
  const [fontRevision, setFontRevision] = useState<number>(0);
  const [fontNotice, setFontNotice] = useState<string>('');
  const [wasmNeedsFontReload, setWasmNeedsFontReload] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const fontInputRef = useRef<HTMLInputElement>(null);
  const renderTokenRef = useRef(0);

  const activeItem = items.find((it) => it.id === activeId) ?? null;
  const isEngineReady = wasmState.phase === 'ready';
  const isEngineLoading = wasmState.phase === 'loading' || wasmState.phase === 'idle';
  const isEngineUnavailable = wasmState.phase === 'unsupported' || wasmState.phase === 'error';

  const refreshFontAvailability = useCallback(async () => {
    const [localManifest, stored] = await Promise.all([
      fetchLocalFontsManifest().catch(() => []),
      listUserFonts().catch(() => []),
    ]);
    setUserFonts(stored);
    const available = new Set<string>();
    for (const f of localManifest) {
      if (f.missingVnCount === 0) available.add(f.family.toLowerCase());
    }
    for (const f of stored) {
      if (f.missingVnCount === 0) available.add(f.family.toLowerCase());
    }
    setAvailableFamiliesLower(available);
    setHasRealTnr(available.has('times new roman'));
    if (available.has('svn-times new roman')) setTnrFallbackName('SVN-Times New Roman');
    else if (available.has('svn-times new roman 2')) setTnrFallbackName('SVN-Times New Roman 2');
    else setTnrFallbackName('Tinos');
  }, []);

  useEffect(() => {
    refreshFontAvailability();
  }, [refreshFontAvailability, fontRevision]);

  const handleUploadUserFonts = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    try {
      const { added, skippedIncomplete } = await saveUserFontFiles(files);
      if (added.length > 0) {
        const fams = Array.from(new Set(added.map((a) => a.family))).join(', ');
        setFontNotice(`Đã lưu ${added.length} tệp font (${fams}) vào trình duyệt.`);
        setFontRevision((r) => r + 1);
        if (isEngineReady) setWasmNeedsFontReload(true);
      } else if (skippedIncomplete.length > 0) {
        setFontNotice(`Bỏ qua do thiếu dấu tiếng Việt: ${skippedIncomplete.join(', ')}`);
      } else {
        setFontNotice('Vui lòng chọn tệp font .ttf hoặc .otf hợp lệ.');
      }
    } catch {
      setFontNotice('Không thể đọc tệp font đã chọn.');
    } finally {
      e.target.value = '';
    }
  };

  const handleClearUserFonts = async () => {
    await clearUserFonts();
    setFontNotice('Đã xóa các font nạp thêm.');
    setFontRevision((r) => r + 1);
    if (isEngineReady) setWasmNeedsFontReload(true);
  };

  // Subscribe to WASM engine state & start loading automatically on mount
  useEffect(() => {
    const unsubscribe = subscribeWasmEngineState(setWasmState);
    if (getWasmEngineState().phase === 'idle') {
      initLibreOfficeWasm().catch(() => {
        // Error/unsupported state is already emitted into wasmState
      });
    }
    return unsubscribe;
  }, []);

  const handleRetryWasm = () => {
    initLibreOfficeWasm().catch(() => {
      // Handled via wasmState
    });
  };

  const addFiles = useCallback((fileList: File[]) => {
    const valid = fileList.filter((f) => {
      const lower = f.name.toLowerCase();
      return lower.endsWith('.docx') || lower.endsWith('.doc');
    });

    if (valid.length === 0) {
      setStatusType('error');
      setStatusMsg('Vui lòng chỉ chọn tệp Word định dạng .docx hoặc .doc.');
      setProgress(0);
      return;
    }

    const mapped: WordQueueItem[] = valid.map((file, idx) => ({
      id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
      file,
      isDocx: file.name.toLowerCase().endsWith('.docx'),
    }));

    setItems((prev) => [...prev, ...mapped]);
    setActiveId((prev) => prev ?? mapped[0].id);

    if (valid.length < fileList.length) {
      setStatusType('error');
      setStatusMsg('Một số tệp không phải Word (.docx/.doc) đã được bỏ qua.');
    } else {
      setStatusType('idle');
      setStatusMsg('');
    }
  }, []);

  useEffect(() => {
    if (initialFiles.length > 0) {
      addFiles(initialFiles);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Render active .docx file with docx-preview for Live Preview + optional print fallback
  useEffect(() => {
    const token = ++renderTokenRef.current;

    if (!activeItem || !activeItem.isDocx) {
      setPreviewPayload(null);
      setPreviewError(null);
      setDocFonts([]);
      setIsRenderingPreview(false);
      return;
    }

    let cancelled = false;
    setIsRenderingPreview(true);
    setPreviewError(null);

    inspectDocxFonts(activeItem.file)
      .then((list) => {
        if (!cancelled && renderTokenRef.current === token) setDocFonts(list);
      })
      .catch(() => {});

    renderDocxToPreviewPayload(activeItem.file, { avoidBreaks })
      .then((payload) => {
        if (cancelled || renderTokenRef.current !== token) return;
        setPreviewPayload(payload);
        setIframeLoadedKey((k) => k + 1);
      })
      .catch((err: any) => {
        if (cancelled || renderTokenRef.current !== token) return;
        setPreviewPayload(null);
        setPreviewError(err?.message || 'Không thể dựng bản xem trước tệp .docx này.');
      })
      .finally(() => {
        if (!cancelled && renderTokenRef.current === token) {
          setIsRenderingPreview(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeItem, avoidBreaks, fontRevision]);

  const removeItem = (id: string) => {
    setItems((prev) => {
      const next = prev.filter((it) => it.id !== id);
      if (activeId === id) {
        setActiveId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const handleDropZone = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const files = Array.from(e.dataTransfer.files) as File[];
    if (files.length > 0) addFiles(files);
  };

  // Primary action: uses 100% client-side LibreOffice WASM when ready,
  // or falls back to direct vector PDF export when COI/SharedArrayBuffer is blocked.
  const handleConvertWithWasm = async () => {
    if (!activeItem || isExporting) return;

    if (!isEngineReady) {
      if (!isEngineUnavailable) return;
      await handleFallbackVectorPdf();
      return;
    }

    setIsExporting(true);
    setStatusType('loading');
    setProgress(12);
    setStatusMsg(`Đang nạp "${activeItem.file.name}" vào hệ thống file ảo (MEMFS)...`);

    try {
      const pdfBlob = await convertDocxWithWasm(activeItem.file, (pct, msg) => {
        setProgress(pct);
        setStatusMsg(msg);
      });

      const outName = activeItem.file.name.replace(/\.docx?$/i, '') + '.pdf';
      triggerDownload(pdfBlob, outName);

      setProgress(100);
      setStatusType('success');
      setStatusMsg(
        `Đã chuyển đổi & tải về "${outName}" (${formatBytes(pdfBlob.size)}) — chuẩn vector 100% trên trình duyệt!`
      );
    } catch (err: any) {
      setStatusType('error');
      setProgress(0);
      setStatusMsg(`Lỗi chuyển đổi bằng LibreOffice WASM: ${err?.message || err}`);
    } finally {
      setIsExporting(false);
    }
  };

  // Transparent fallback when browser frame blocks SharedArrayBuffer / LibreOffice WASM
  const handleFallbackVectorPdf = async () => {
    if (!activeItem || isExporting) return;

    setIsExporting(true);
    setStatusType('loading');
    setProgress(25);
    setStatusMsg('Đang xuất tệp PDF vector dự phòng (chữ sắc nét, bôi đen copy được)...');

    try {
      const outName = activeItem.file.name.replace(/\.docx?$/i, '') + '.pdf';
      let pdfBlob: Blob;

      if (!activeItem.isDocx) {
        pdfBlob = await convertDocToPdf(activeItem.file, (msg) => {
          setStatusMsg(msg);
          setProgress(70);
        });
      } else {
        const payload =
          previewPayload ?? (await renderDocxToPreviewPayload(activeItem.file, { avoidBreaks }));
        pdfBlob = await exportPayloadAsVectorPdf(activeItem.file, payload, (pct, msg) => {
          setProgress(pct);
          setStatusMsg(msg);
        });
      }

      triggerDownload(pdfBlob, outName);
      setProgress(100);
      setStatusType('success');
      setStatusMsg(`Đã tải "${outName}" (${formatBytes(pdfBlob.size)}) chuẩn vector qua bộ xuất dự phòng.`);
    } catch (err: any) {
      setStatusType('error');
      setProgress(0);
      setStatusMsg(`Không thể xuất PDF vector dự phòng: ${err?.message || err}`);
    } finally {
      setIsExporting(false);
    }
  };

  // Batch conversion for 2+ files (LibreOffice WASM when ready, otherwise vector fallback) → .zip
  const handleExportAllZip = async () => {
    if (items.length < 2 || isExporting || (!isEngineReady && !isEngineUnavailable)) return;

    setIsExporting(true);
    setStatusType('loading');
    setProgress(5);
    setStatusMsg(
      isEngineReady
        ? `Đang chuyển đổi ${items.length} tệp Word bằng LibreOffice WASM...`
        : `Đang chuyển đổi ${items.length} tệp Word sang PDF vector (chế độ dự phòng)...`
    );

    try {
      const zip = new JSZip();
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const basePct = Math.round((i / items.length) * 90);
        setStatusMsg(`(${i + 1}/${items.length}) Đang xử lý: ${item.file.name}...`);

        const pdfBlob = isEngineReady
          ? await convertDocxWithWasm(item.file, (pct) => {
              const overall = Math.min(92, Math.round(basePct + (pct / 100) * (90 / items.length)));
              setProgress(Math.max(5, overall));
            })
          : item.isDocx
          ? await exportPayloadAsVectorPdf(
              item.file,
              await renderDocxToPreviewPayload(item.file, { avoidBreaks })
            )
          : await convertDocToPdf(item.file);

        const pdfName = item.file.name.replace(/\.docx?$/i, '') + '.pdf';
        zip.file(pdfName, pdfBlob);
      }

      setProgress(95);
      setStatusMsg('Đang nén các tệp PDF vector thành file .zip...');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      triggerDownload(zipBlob, 'word_to_pdf_vector.zip');

      setProgress(100);
      setStatusType('success');
      setStatusMsg(`Đã xuất ${items.length} tệp PDF vector trong word_to_pdf_vector.zip!`);
    } catch (err: any) {
      setStatusType('error');
      setProgress(0);
      setStatusMsg(`Lỗi chuyển đổi hàng loạt: ${err?.message || err}`);
    } finally {
      setIsExporting(false);
    }
  };

  // Secondary browser-native print fallback (strictly client-side via #print-area)
  const handleNativePrintFallback = async () => {
    if (!activeItem || !activeItem.isDocx || !previewPayload || isExporting) return;

    setIsExporting(true);
    setStatusType('loading');
    setProgress(60);
    setStatusMsg('Đang mở hộp thoại in PDF vector của trình duyệt...');

    try {
      await printDocxAreaNative({
        filename: activeItem.file.name,
        avoidBreaks,
        orientation: previewPayload.orientation,
      });
      setProgress(100);
      setStatusType('success');
      setStatusMsg(
        'Đã mở hộp thoại in: chọn "Lưu dưới dạng PDF (Save as PDF)" và tắt Tiêu đề/Chân trang.'
      );
    } catch (err: any) {
      setStatusType('error');
      setProgress(0);
      setStatusMsg(`Không thể mở hộp thoại in: ${err?.message || err}`);
    } finally {
      setIsExporting(false);
    }
  };

  // Hidden #print-area portal for optional native browser vector print fallback
  const printAreaPortal =
    typeof document !== 'undefined' && previewPayload
      ? createPortal(
          <div id="print-area" aria-hidden="true">
            <style>{previewPayload.fallbackFontCss}</style>
            <style>{previewPayload.css}</style>
            <div dangerouslySetInnerHTML={{ __html: previewPayload.html }} />
          </div>,
          document.body
        )
      : null;

  return (
    <>
      {printAreaPortal}

      <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 md:p-6">
        {/* Backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={isExporting ? undefined : onClose}
          className="absolute inset-0 bg-slate-900/55 backdrop-blur-sm"
        />

        {/* Modal Window */}
        <motion.div
          initial={{ opacity: 0, scale: 0.96, y: 16 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.96, y: 16 }}
          className="relative z-10 w-full max-w-7xl h-[92vh] bg-white rounded-3xl shadow-2xl overflow-hidden flex flex-col border border-slate-200"
        >
          {/* Top Header */}
          <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-4 bg-white shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                <FileText className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-lg sm:text-xl font-bold text-slate-800 truncate">
                    Chuyển Word sang PDF Vector
                  </h2>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[11px] font-bold border border-emerald-200/80 shrink-0">
                    <ShieldCheck className="w-3 h-3" />
                    100% Trình duyệt
                  </span>
                </div>
                <p className="text-xs text-slate-500 truncate">
                  Nhân xử lý LibreOffice WebAssembly • Giữ nguyên định dạng, bảng biểu, căn lề & font tiếng Việt • Không gửi file lên máy chủ
                </p>
              </div>
            </div>

            <button
              onClick={onClose}
              disabled={isExporting}
              aria-label="Đóng"
              className="w-10 h-10 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-400 hover:text-slate-600 transition-colors cursor-pointer disabled:opacity-40 shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Main Split Layout */}
          <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
            {/* Left Sidebar */}
            <aside className="w-full lg:w-[360px] xl:w-[390px] border-b lg:border-b-0 lg:border-r border-slate-100 bg-slate-50/70 p-4 flex flex-col gap-3.5 overflow-y-auto shrink-0">
              {/* WASM Engine Initialization Card with Progress Bar */}
              <div
                className={`rounded-2xl p-3.5 border space-y-2.5 transition-colors ${
                  isEngineReady
                    ? 'bg-emerald-50/70 border-emerald-200'
                    : isEngineUnavailable
                    ? 'bg-amber-50 border-amber-200'
                    : 'bg-white border-blue-200 shadow-sm'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                        isEngineReady
                          ? 'bg-emerald-600 text-white'
                          : isEngineUnavailable
                          ? 'bg-amber-500 text-white'
                          : 'bg-blue-600 text-white'
                      }`}
                    >
                      {isEngineLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : isEngineReady ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <Cpu className="w-4 h-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div
                        className={`text-xs font-bold leading-snug ${
                          isEngineReady
                            ? 'text-emerald-800'
                            : isEngineUnavailable
                            ? 'text-amber-900'
                            : 'text-blue-900'
                        }`}
                      >
                        {isEngineLoading
                          ? 'Đang khởi tạo bộ máy xử lý tài liệu (chỉ tải lần đầu)...'
                          : isEngineReady
                          ? 'LibreOffice WebAssembly đã sẵn sàng'
                          : wasmState.phase === 'unsupported'
                          ? 'Cần bật Cross-Origin Isolation'
                          : 'Chưa tải được bộ máy WASM'}
                      </div>
                      {wasmState.detailText && (
                        <p
                          className={`text-[11px] mt-0.5 leading-snug ${
                            isEngineReady
                              ? 'text-emerald-700'
                              : isEngineUnavailable
                              ? 'text-amber-800'
                              : 'text-slate-500'
                          }`}
                        >
                          {wasmState.detailText}
                        </p>
                      )}
                    </div>
                  </div>

                  {isEngineLoading && (
                    <span className="text-xs font-extrabold text-blue-700 tabular-nums shrink-0">
                      {wasmState.progress}%
                    </span>
                  )}
                </div>

                {/* Progress Bar during WASM engine download/init */}
                {isEngineLoading && (
                  <div className="w-full h-2 bg-blue-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-blue-600 to-emerald-500 transition-all duration-300 rounded-full"
                      style={{ width: `${Math.max(4, wasmState.progress)}%` }}
                    />
                  </div>
                )}

                {/* First-time load notice */}
                {isEngineLoading && (
                  <div className="flex items-start gap-1.5 text-[11px] text-slate-500 leading-snug">
                    <Info className="w-3.5 h-3.5 text-blue-500 shrink-0 mt-0.5" />
                    <span>
                      Lưu ý: Lần tải đầu tiên mất khoảng <strong>10–15 giây</strong> (tự động lưu cache trình duyệt cho các lần sau).
                    </span>
                  </div>
                )}

                {/* Open in new tab when running inside an embedded preview iframe that blocks COI */}
                {wasmState.phase === 'unsupported' && typeof window !== 'undefined' && (
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full py-2 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    {wasmState.inIframe
                      ? 'Mở ở tab mới để bật LibreOffice WASM'
                      : 'Tải lại ứng dụng ở tab mới'}
                  </a>
                )}

                {/* Retry button if error */}
                {wasmState.phase === 'error' && (
                  <button
                    type="button"
                    onClick={handleRetryWasm}
                    className="w-full py-2 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Thử tải lại bộ máy LibreOffice WASM
                  </button>
                )}

                {/* Ready font verification pill */}
                {isEngineReady && wasmState.fontsLoaded > 0 && (
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="leading-snug">
                      Đã nạp {wasmState.fontsLoaded} tệp font đầy đủ tiếng Việt
                      {wasmState.fontFamiliesSummary ? ` (${wasmState.fontFamiliesSummary})` : ''}
                    </span>
                  </div>
                )}
              </div>

              {/* Original Font Status & Optional Browser Font Loader */}
              <div className="rounded-2xl p-3 border border-slate-200 bg-white space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 text-[11px] leading-snug text-slate-600">
                    {hasRealTnr ? (
                      <span className="font-semibold text-emerald-700">
                        Đã có font gốc Times New Roman
                        {userFonts.length > 0 ? ` • +${userFonts.length} font từ máy` : ''}
                      </span>
                    ) : (
                      <span>
                        Times New Roman đang dùng <strong>{tnrFallbackName}</strong> trong source.
                        {userFonts.length > 0 ? ` Đã nạp +${userFonts.length} font từ máy.` : ''}
                      </span>
                    )}
                  </div>
                  {userFonts.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearUserFonts}
                      title="Xóa font nạp thêm"
                      className="text-[11px] font-semibold text-slate-400 hover:text-red-500 shrink-0 cursor-pointer"
                    >
                      Xóa
                    </button>
                  )}
                </div>

                {docFonts.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {docFonts.map((fam) => {
                      const matched = availableFamiliesLower.has(fam.toLowerCase());
                      return (
                        <span
                          key={fam}
                          title={
                            matched
                              ? `Đã có font gốc ${fam} đầy đủ tiếng Việt`
                              : `Chưa có tệp font gốc ${fam} — đang dùng font thay thế`
                          }
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold border ${
                            matched
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {matched ? '✓' : '⚠'} {fam}
                        </span>
                      );
                    })}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => fontInputRef.current?.click()}
                  className="w-full py-1.5 px-3 rounded-xl border border-dashed border-slate-300 hover:border-emerald-400 hover:bg-emerald-50/40 text-slate-700 text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 text-emerald-600" />
                  Nạp font gốc từ máy (.ttf / .otf)
                </button>

                {fontNotice && (
                  <p className="text-[11px] text-slate-500 leading-snug">{fontNotice}</p>
                )}

                {wasmNeedsFontReload && (
                  <button
                    type="button"
                    onClick={() => window.location.reload()}
                    className="w-full py-1.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Tải lại trang để áp dụng font mới vào WASM
                  </button>
                )}
              </div>

              {/* Drag & Drop Zone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragOver(true);
                }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={handleDropZone}
                onClick={() => fileInputRef.current?.click()}
                className={`rounded-2xl border-2 border-dashed p-4 text-center cursor-pointer transition-all ${
                  isDragOver
                    ? 'border-emerald-500 bg-emerald-50/80 scale-[1.01]'
                    : 'border-slate-300 bg-white hover:border-emerald-400 hover:bg-emerald-50/30'
                }`}
              >
                <div className="w-10 h-10 mx-auto mb-2 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                  <Upload className="w-5 h-5" />
                </div>
                <p className="text-sm font-bold text-slate-700">
                  Kéo & thả file Word vào đây
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  hoặc nhấn chọn <strong>.docx</strong> (hỗ trợ cả .doc)
                </p>
              </div>

              {/* File Queue */}
              {items.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                      Danh sách tệp ({items.length})
                    </span>
                    <button
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isExporting}
                      className="inline-flex items-center gap-1 text-xs font-bold text-emerald-600 hover:text-emerald-700 cursor-pointer disabled:opacity-40"
                    >
                      <Plus className="w-3.5 h-3.5" /> Thêm tệp
                    </button>
                  </div>

                  <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                    {items.map((item) => {
                      const isSelected = item.id === activeId;
                      return (
                        <div
                          key={item.id}
                          onClick={() => setActiveId(item.id)}
                          className={`flex items-center gap-2.5 p-2 rounded-xl border transition-all cursor-pointer ${
                            isSelected
                              ? 'bg-emerald-50 border-emerald-300 shadow-sm'
                              : 'bg-white border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          <div
                            className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                              isSelected
                                ? 'bg-emerald-600 text-white'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            <FileText className="w-4 h-4" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold text-slate-800 truncate">
                              {item.file.name}
                            </div>
                            <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                              <span>{formatBytes(item.file.size)}</span>
                              <span>•</span>
                              <span className="uppercase font-semibold">
                                {item.isDocx ? 'DOCX' : 'DOC'}
                              </span>
                            </div>
                          </div>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              removeItem(item.id);
                            }}
                            disabled={isExporting}
                            aria-label="Xóa tệp"
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50 transition-colors cursor-pointer disabled:opacity-40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Processing Status Bar */}
              {(statusType !== 'idle' || statusMsg) && (
                <div
                  className={`rounded-2xl p-3 border text-xs space-y-2 ${
                    statusType === 'error'
                      ? 'bg-red-50 border-red-200 text-red-700'
                      : statusType === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : 'bg-blue-50 border-blue-200 text-blue-700'
                  }`}
                >
                  <div className="flex items-start gap-2 font-medium leading-snug">
                    {statusType === 'loading' && (
                      <Loader2 className="w-4 h-4 animate-spin shrink-0 mt-0.5" />
                    )}
                    {statusType === 'success' && (
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    )}
                    {statusType === 'error' && (
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    )}
                    <span>{statusMsg}</span>
                  </div>
                  {(statusType === 'loading' ||
                    (statusType === 'success' && progress === 100)) && (
                    <div className="w-full h-1.5 bg-white/80 rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all duration-300 ${
                          statusType === 'success' ? 'bg-emerald-500' : 'bg-blue-600'
                        }`}
                        style={{ width: `${Math.max(8, progress)}%` }}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Primary & Secondary Actions */}
              <div className="mt-auto space-y-2 pt-1">
                <button
                  onClick={handleConvertWithWasm}
                  disabled={!activeItem || isExporting || (!isEngineReady && !isEngineUnavailable)}
                  className="w-full py-3.5 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/20 disabled:shadow-none transition-all cursor-pointer"
                >
                  {isExporting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Đang chuyển đổi PDF vector...
                    </>
                  ) : isEngineLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Đang tải bộ máy WASM...
                    </>
                  ) : isEngineReady ? (
                    <>
                      <Download className="w-4 h-4" />
                      Chuyển sang PDF & Tải xuống
                    </>
                  ) : (
                    <>
                      <Download className="w-4 h-4" />
                      Tải trực tiếp PDF Vector (dự phòng)
                    </>
                  )}
                </button>

                {items.length >= 2 && (
                  <button
                    onClick={handleExportAllZip}
                    disabled={isExporting || (!isEngineReady && !isEngineUnavailable)}
                    className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 font-bold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <FileArchive className="w-4 h-4 text-emerald-600" />
                    Chuyển tất cả ({items.length} tệp .zip)
                  </button>
                )}

                {/* Fallback client-side print option if WASM unavailable or user prefers browser print */}
                {activeItem?.isDocx && previewPayload && (
                  <button
                    type="button"
                    onClick={handleNativePrintFallback}
                    disabled={isExporting}
                    className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-600 font-semibold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                  >
                    <Printer className="w-3.5 h-3.5 text-slate-500" />
                    {isEngineUnavailable
                      ? 'Xuất PDF vector qua hộp thoại in trình duyệt'
                      : 'Dự phòng: Lưu qua hộp thoại in (window.print)'}
                  </button>
                )}

                <label className="flex items-center gap-2 px-1 pt-1 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={avoidBreaks}
                    onChange={(e) => setAvoidBreaks(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                  />
                  <span className="text-[11px] text-slate-500">
                    Tránh cắt ngang bảng & ảnh khi xem trước / in dự phòng
                  </span>
                </label>
              </div>
            </aside>

            {/* Right Area: Live Preview Canvas */}
            <section className="flex-1 min-w-0 min-h-0 flex flex-col bg-slate-200/80">
              {/* Preview Toolbar */}
              <div className="px-4 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-3 shrink-0 flex-wrap">
                <div className="flex items-center gap-2 min-w-0">
                  <Eye className="w-4 h-4 text-slate-500 shrink-0" />
                  <span className="text-xs font-bold text-slate-700 truncate">
                    {activeItem
                      ? `Xem trước: ${activeItem.file.name}`
                      : 'Khung xem trước tài liệu (Live Preview)'}
                  </span>
                  {previewPayload && activeItem?.isDocx && (
                    <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[11px] font-bold shrink-0">
                      {previewPayload.orientation === 'landscape' ? 'A4 Ngang' : 'A4 Dọc'} •{' '}
                      {previewPayload.sectionCount} trang
                    </span>
                  )}
                </div>

                {/* Zoom Controls */}
                <div className="flex items-center gap-1 bg-slate-100 rounded-xl p-1 shrink-0">
                  <button
                    onClick={() => setZoom((z) => Math.max(50, z - 10))}
                    disabled={!previewPayload}
                    aria-label="Thu nhỏ"
                    className="p-1.5 rounded-lg hover:bg-white text-slate-600 disabled:opacity-40 cursor-pointer"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <span className="w-11 text-center text-xs font-bold text-slate-700 tabular-nums">
                    {zoom}%
                  </span>
                  <button
                    onClick={() => setZoom((z) => Math.min(150, z + 10))}
                    disabled={!previewPayload}
                    aria-label="Phóng to"
                    className="p-1.5 rounded-lg hover:bg-white text-slate-600 disabled:opacity-40 cursor-pointer"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => setZoom(85)}
                    disabled={!previewPayload}
                    aria-label="Đặt lại thu phóng"
                    className="p-1.5 rounded-lg hover:bg-white text-slate-600 disabled:opacity-40 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Preview Viewport */}
              <div className="flex-1 min-h-0 overflow-auto relative flex items-start justify-center">
                {!activeItem ? (
                  <div className="m-auto p-8 text-center max-w-md">
                    <div className="w-20 h-20 mx-auto mb-4 rounded-3xl bg-white shadow-sm border border-slate-200 flex items-center justify-center text-emerald-500">
                      <FileText className="w-10 h-10" />
                    </div>
                    <h3 className="text-lg font-bold text-slate-700 mb-2">
                      Chuyển Word sang PDF chuẩn vector ngay trên trình duyệt
                    </h3>
                    <p className="text-sm text-slate-500 leading-relaxed mb-5">
                      Kéo thả tệp <strong>.docx</strong> hoặc <strong>.doc</strong> vào ô bên trái. Tài liệu được xử lý bằng nhân <strong>LibreOffice WebAssembly</strong> ngay trên thiết bị, giữ nguyên font tiếng Việt, bảng biểu và căn lề gốc.
                    </p>
                    <button
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm shadow-md shadow-emerald-600/20 cursor-pointer transition-colors"
                    >
                      <Upload className="w-4 h-4" />
                      Chọn file Word (.docx)
                    </button>
                  </div>
                ) : !activeItem.isDocx ? (
                  <div className="m-auto p-8 text-center max-w-md bg-white rounded-3xl shadow-sm border border-slate-200">
                    <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                      <FileText className="w-8 h-8" />
                    </div>
                    <h3 className="text-base font-bold text-slate-800 mb-2">
                      Tệp Word định dạng .doc ({activeItem.file.name})
                    </h3>
                    <p className="text-sm text-slate-500 leading-relaxed">
                      {isEngineReady
                        ? 'Nhân LibreOffice WebAssembly hỗ trợ chuyển đổi trực tiếp tệp .doc sang PDF vector (không có khung xem trước HTML). Nhấn "Chuyển sang PDF & Tải xuống" để bắt đầu.'
                        : 'Định dạng .doc không có khung xem trước HTML. Bạn có thể mở ứng dụng ở tab mới để chạy LibreOffice WASM hoặc nhấn "Tải trực tiếp PDF Vector (dự phòng)" ngay bây giờ.'}
                    </p>
                  </div>
                ) : isRenderingPreview ? (
                  <div className="m-auto flex flex-col items-center gap-3 text-slate-600">
                    <Loader2 className="w-9 h-9 animate-spin text-emerald-600" />
                    <p className="text-sm font-bold">Đang dựng bản xem trước Word...</p>
                    <p className="text-xs text-slate-500">Đang nạp bố cục, bảng biểu, hình ảnh & font tiếng Việt</p>
                  </div>
                ) : previewError ? (
                  <div className="m-auto p-8 text-center max-w-md bg-white rounded-3xl border border-amber-200 shadow-sm">
                    <AlertCircle className="w-10 h-10 text-amber-500 mx-auto mb-3" />
                    <h3 className="text-base font-bold text-slate-800 mb-1">
                      Không thể hiển thị xem trước nhanh
                    </h3>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      {previewError}{' '}
                      {isEngineReady
                        ? 'Bạn vẫn có thể nhấn "Chuyển sang PDF & Tải xuống" để LibreOffice WebAssembly xử lý trực tiếp tệp gốc.'
                        : 'Hãy mở ứng dụng ở tab mới để bật LibreOffice WebAssembly và xử lý trực tiếp tệp gốc.'}
                    </p>
                  </div>
                ) : previewPayload ? (
                  <div className="w-full h-full overflow-hidden">
                    <div
                      style={{
                        width: `${10000 / zoom}%`,
                        height: `${10000 / zoom}%`,
                        transform: `scale(${zoom / 100})`,
                        transformOrigin: 'top left',
                      }}
                    >
                      <iframe
                        key={`${activeItem.id}-${iframeLoadedKey}`}
                        title="Khung xem trước tài liệu Word"
                        srcDoc={previewPayload.srcDoc}
                        sandbox="allow-same-origin"
                        className="w-full h-full border-0 bg-slate-200"
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            </section>
          </div>

          {/* Hidden file input */}
          <input
            ref={fileInputRef}
            type="file"
            accept=".docx,.doc"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                addFiles(Array.from(e.target.files));
              }
              e.target.value = '';
            }}
          />
          {/* Hidden custom font file input */}
          <input
            ref={fontInputRef}
            type="file"
            accept=".ttf,.otf"
            multiple
            className="hidden"
            onChange={handleUploadUserFonts}
          />
        </motion.div>
      </div>
    </>
  );
};
