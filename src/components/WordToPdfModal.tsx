import React, { useState, useEffect, useRef, useCallback } from 'react';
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
  Sparkles,
  Camera,
  ShieldCheck,
  FileArchive,
  Eye,
} from 'lucide-react';
import { motion } from 'motion/react';
import JSZip from 'jszip';
import {
  renderDocxToPreviewPayload,
  exportIframeWithHtml2Pdf,
  exportPayloadAsVectorPdf,
  convertDocToPdf,
  type RenderedDocxPayload,
  type WordExportMode,
} from '../lib/docxToPdf';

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
  const [exportMode, setExportMode] = useState<WordExportMode>('html2pdf');
  const [avoidBreaks, setAvoidBreaks] = useState(true);
  const [zoom, setZoom] = useState(85);
  const [isDragOver, setIsDragOver] = useState(false);

  // Preview state for active .docx file
  const [previewPayload, setPreviewPayload] = useState<RenderedDocxPayload | null>(null);
  const [isRenderingPreview, setIsRenderingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [iframeLoadedKey, setIframeLoadedKey] = useState(0);

  // Export status / progress bar
  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [statusType, setStatusType] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const renderTokenRef = useRef(0);

  const activeItem = items.find((it) => it.id === activeId) ?? null;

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

  // Load initial dropped files once on mount
  useEffect(() => {
    if (initialFiles.length > 0) {
      addFiles(initialFiles);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Render active .docx file with docx-preview whenever active file or break setting changes
  useEffect(() => {
    const token = ++renderTokenRef.current;

    if (!activeItem) {
      setPreviewPayload(null);
      setPreviewError(null);
      setIsRenderingPreview(false);
      return;
    }

    if (!activeItem.isDocx) {
      setPreviewPayload(null);
      setPreviewError(null);
      setIsRenderingPreview(false);
      return;
    }

    let cancelled = false;
    setIsRenderingPreview(true);
    setPreviewError(null);
    setStatusType('loading');
    setProgress(25);
    setStatusMsg(`Đang dựng bản xem trước: ${activeItem.file.name}...`);

    renderDocxToPreviewPayload(activeItem.file, { avoidBreaks })
      .then((payload) => {
        if (cancelled || renderTokenRef.current !== token) return;
        setPreviewPayload(payload);
        setIframeLoadedKey((k) => k + 1);
        setStatusType('idle');
        setProgress(0);
        setStatusMsg('Bản xem trước đã sẵn sàng. Kiểm tra bố cục rồi nhấn "Tải file PDF".');
      })
      .catch((err: any) => {
        if (cancelled || renderTokenRef.current !== token) return;
        setPreviewPayload(null);
        const msg = err?.message || 'Không thể đọc tệp .docx này.';
        setPreviewError(msg);
        setStatusType('error');
        setProgress(0);
        setStatusMsg(msg);
      })
      .finally(() => {
        if (!cancelled && renderTokenRef.current === token) {
          setIsRenderingPreview(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeItem, avoidBreaks]);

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

  const handleExportActive = async () => {
    if (!activeItem || isExporting || isRenderingPreview) return;

    setIsExporting(true);
    setStatusType('loading');
    setProgress(10);
    setStatusMsg('Đang khởi tạo quá trình xuất PDF...');

    try {
      const outName = activeItem.file.name.replace(/\.docx?$/i, '') + '.pdf';
      let pdfBlob: Blob;

      if (!activeItem.isDocx) {
        setProgress(40);
        pdfBlob = await convertDocToPdf(activeItem.file, (msg) => {
          setStatusMsg(msg);
          setProgress(70);
        });
      } else if (exportMode === 'vector') {
        const payload = previewPayload ?? (await renderDocxToPreviewPayload(activeItem.file, { avoidBreaks }));
        pdfBlob = await exportPayloadAsVectorPdf(activeItem.file, payload, (pct, msg) => {
          setProgress(pct);
          setStatusMsg(msg);
        });
      } else {
        const iframeDoc = iframeRef.current?.contentDocument;
        if (!iframeDoc || !previewPayload) {
          throw new Error('Khung xem trước chưa sẵn sàng. Vui lòng đợi trong giây lát rồi thử lại.');
        }
        pdfBlob = await exportIframeWithHtml2Pdf({
          iframeDoc,
          filename: activeItem.file.name,
          orientation: previewPayload.orientation,
          scale: 2,
          avoidBreaks,
          onProgress: (pct, msg) => {
            setProgress(pct);
            setStatusMsg(msg);
          },
        });
      }

      triggerDownload(pdfBlob, outName);
      setProgress(100);
      setStatusType('success');
      setStatusMsg(`✅ Đã xuất và tải về "${outName}" (${formatBytes(pdfBlob.size)}) thành công!`);
    } catch (err: any) {
      setStatusType('error');
      setProgress(0);
      setStatusMsg(`❌ Lỗi xuất PDF: ${err?.message || err}`);
    } finally {
      setIsExporting(false);
    }
  };

  const renderSingleFileToPdfBlob = async (item: WordQueueItem): Promise<Blob> => {
    if (!item.isDocx) {
      return convertDocToPdf(item.file);
    }

    const payload = await renderDocxToPreviewPayload(item.file, { avoidBreaks });
    if (exportMode === 'vector') {
      return exportPayloadAsVectorPdf(item.file, payload);
    }

    // Mount a temporary isolated iframe to capture each queued .docx cleanly with html2pdf.js
    const tempIframe = document.createElement('iframe');
    tempIframe.setAttribute('aria-hidden', 'true');
    tempIframe.style.position = 'fixed';
    tempIframe.style.left = '-100000px';
    tempIframe.style.top = '0';
    tempIframe.style.width = payload.orientation === 'landscape' ? '1200px' : '900px';
    tempIframe.style.height = '1200px';
    tempIframe.style.border = '0';
    tempIframe.style.opacity = '0';
    tempIframe.style.pointerEvents = 'none';
    document.body.appendChild(tempIframe);

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Quá thời gian dựng trang xem trước.')), 15000);
        tempIframe.addEventListener(
          'load',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
        tempIframe.srcdoc = payload.srcDoc;
      });

      const doc = tempIframe.contentDocument;
      if (!doc) throw new Error('Không thể truy cập khung tài liệu để chụp PDF.');

      return await exportIframeWithHtml2Pdf({
        iframeDoc: doc,
        filename: item.file.name,
        orientation: payload.orientation,
        scale: 2,
        avoidBreaks,
      });
    } finally {
      document.body.removeChild(tempIframe);
    }
  };

  const handleExportAllZip = async () => {
    if (items.length < 2 || isExporting) return;

    setIsExporting(true);
    setStatusType('loading');
    setProgress(5);
    setStatusMsg(`Đang chuẩn bị chuyển đổi ${items.length} tệp Word...`);

    try {
      const zip = new JSZip();
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const basePct = Math.round((i / items.length) * 90);
        setProgress(Math.max(5, basePct));
        setStatusMsg(`Đang xử lý tệp ${i + 1}/${items.length}: ${item.file.name}...`);

        const pdfBlob = await renderSingleFileToPdfBlob(item);
        const pdfName = item.file.name.replace(/\.docx?$/i, '') + '.pdf';
        zip.file(pdfName, pdfBlob);
      }

      setProgress(95);
      setStatusMsg('Đang nén tất cả tệp PDF thành file .zip...');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      triggerDownload(zipBlob, 'word_to_pdf_files.zip');

      setProgress(100);
      setStatusType('success');
      setStatusMsg(`✅ Đã xuất và tải về ${items.length} tệp PDF trong file word_to_pdf_files.zip!`);
    } catch (err: any) {
      setStatusType('error');
      setProgress(0);
      setStatusMsg(`❌ Lỗi chuyển đổi hàng loạt: ${err?.message || err}`);
    } finally {
      setIsExporting(false);
    }
  };

  return (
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
              <h2 className="text-lg sm:text-xl font-bold text-slate-800 truncate">
                Chuyển Word sang PDF
              </h2>
              <p className="text-xs text-slate-500 truncate">
                Live Preview bằng docx-preview • Xuất PDF A4 sắc nét (scale: 2) • Hỗ trợ tiếng Việt & giữ bố cục bảng biểu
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
          {/* Left Sidebar: Upload, Queue, Settings, Progress & Export */}
          <aside className="w-full lg:w-80 xl:w-[340px] border-b lg:border-b-0 lg:border-r border-slate-100 bg-slate-50/60 p-4 flex flex-col gap-4 overflow-y-auto shrink-0">
            {/* Drag & Drop Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragOver(true);
              }}
              onDragLeave={() => setIsDragOver(false)}
              onDrop={handleDropZone}
              onClick={() => fileInputRef.current?.click()}
              className={`rounded-2xl border-2 border-dashed p-5 text-center cursor-pointer transition-all ${
                isDragOver
                  ? 'border-emerald-500 bg-emerald-50/80 scale-[1.01]'
                  : 'border-slate-300 bg-white hover:border-emerald-400 hover:bg-emerald-50/30'
              }`}
            >
              <div className="w-11 h-11 mx-auto mb-2.5 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                <Upload className="w-5 h-5" />
              </div>
              <p className="text-sm font-bold text-slate-700">
                Kéo & thả file Word vào đây
              </p>
              <p className="text-xs text-slate-500 mt-1">
                hoặc nhấn để chọn tệp <strong>.docx</strong> (hỗ trợ cả .doc)
              </p>
            </div>

            {/* File Queue */}
            {items.length > 0 && (
              <div className="space-y-2">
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

                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {items.map((item) => {
                    const isSelected = item.id === activeId;
                    return (
                      <div
                        key={item.id}
                        onClick={() => setActiveId(item.id)}
                        className={`flex items-center gap-2.5 p-2.5 rounded-xl border transition-all cursor-pointer ${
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

            {/* Export Mode Selector */}
            <div className="bg-white border border-slate-200 rounded-2xl p-3.5 space-y-3">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Chế độ xuất PDF (A4)
              </div>

              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={() => setExportMode('html2pdf')}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    exportMode === 'html2pdf'
                      ? 'border-emerald-500 bg-emerald-50/70 ring-1 ring-emerald-500/30'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                    <Camera className="w-4 h-4 text-emerald-600" />
                    Ảnh sắc nét (html2pdf • scale: 2)
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1 leading-snug">
                    Chụp đúng nguyên bản khung xem trước ở độ phân giải cao (scale: 2), xuất khổ A4 ngay trên trình duyệt.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setExportMode('vector')}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    exportMode === 'vector'
                      ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                    <Sparkles className="w-4 h-4 text-blue-600" />
                    PDF Vector (chọn/tìm kiếm chữ)
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1 leading-snug">
                    Kết xuất văn bản dạng vector sắc nét vô hạn, có thể bôi đen sao chép chữ.
                  </p>
                </button>
              </div>

              <label className="flex items-start gap-2.5 pt-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={avoidBreaks}
                  onChange={(e) => setAvoidBreaks(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                />
                <span className="text-xs text-slate-600 leading-snug">
                  <strong>Tránh cắt ngang bảng & ảnh</strong>
                  <span className="block text-[11px] text-slate-400">
                    Áp dụng CSS <code>page-break-inside: avoid</code> khi ngắt sang trang mới
                  </span>
                </span>
              </label>
            </div>

            {/* Vietnamese Font Status Pill */}
            <div className="flex items-start gap-2 bg-emerald-50/70 border border-emerald-100 rounded-xl px-3 py-2.5 text-[11px] text-emerald-800">
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
              <span className="leading-snug">
                Đã nạp sẵn font hỗ trợ tiếng Việt (Times New Roman / Tinos, Arial / Arimo, Roboto, Noto Serif & Noto Sans) để hạn chế lỗi dấu.
              </span>
            </div>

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
                  {statusType === 'loading' && <Loader2 className="w-4 h-4 animate-spin shrink-0 mt-0.5" />}
                  {statusType === 'success' && <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />}
                  {statusType === 'error' && <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />}
                  <span>{statusMsg}</span>
                </div>
                {(statusType === 'loading' || (statusType === 'success' && progress === 100)) && (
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

            {/* Primary Export Buttons */}
            <div className="mt-auto space-y-2 pt-1">
              <button
                onClick={handleExportActive}
                disabled={
                  !activeItem ||
                  isExporting ||
                  isRenderingPreview ||
                  (activeItem.isDocx && !previewPayload && exportMode === 'html2pdf')
                }
                className="w-full py-3.5 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/20 transition-all cursor-pointer"
              >
                {isExporting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Đang xuất PDF...
                  </>
                ) : (
                  <>
                    <Download className="w-4 h-4" />
                    Tải file PDF
                  </>
                )}
              </button>

              {items.length >= 2 && (
                <button
                  onClick={handleExportAllZip}
                  disabled={isExporting}
                  className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 font-bold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                >
                  <FileArchive className="w-4 h-4 text-emerald-600" />
                  Tải tất cả ({items.length} tệp .zip)
                </button>
              )}
            </div>
          </aside>

          {/* Right Area: Live Preview Canvas */}
          <section className="flex-1 min-w-0 min-h-0 flex flex-col bg-slate-200/80">
            {/* Preview Toolbar */}
            <div className="px-4 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-3 shrink-0 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <Eye className="w-4 h-4 text-slate-500 shrink-0" />
                <span className="text-xs font-bold text-slate-700 truncate">
                  {activeItem ? `Xem trước: ${activeItem.file.name}` : 'Khung xem trước (Live Preview)'}
                </span>
                {previewPayload && activeItem?.isDocx && (
                  <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[11px] font-bold shrink-0">
                    {previewPayload.orientation === 'landscape' ? 'A4 Ngang' : 'A4 Dọc'} • {previewPayload.sectionCount} trang
                  </span>
                )}
                {previewPayload && previewPayload.embeddedFonts.length > 0 && (
                  <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 text-[11px] font-semibold shrink-0">
                    +{previewPayload.embeddedFonts.length} font nhúng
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
                    Chưa có tệp Word nào được chọn
                  </h3>
                  <p className="text-sm text-slate-500 leading-relaxed mb-5">
                    Kéo thả tệp <strong>.docx</strong> vào ô bên trái để xem trước toàn bộ định dạng, font chữ, bảng biểu và hình ảnh trước khi xuất ra PDF khổ A4.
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
                  <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center">
                    <FileText className="w-8 h-8" />
                  </div>
                  <h3 className="text-base font-bold text-slate-800 mb-2">
                    Tệp Word định dạng cũ (.doc)
                  </h3>
                  <p className="text-sm text-slate-500 leading-relaxed">
                    Thư viện xem trước trực tiếp <code>docx-preview</code> hỗ trợ tệp <strong>.docx</strong>. Bạn vẫn có thể nhấn nút <strong>"Tải file PDF"</strong> để chuyển đổi tệp <strong>{activeItem.file.name}</strong> qua máy chủ ngay!
                  </p>
                </div>
              ) : isRenderingPreview ? (
                <div className="m-auto flex flex-col items-center gap-3 text-slate-600">
                  <Loader2 className="w-9 h-9 animate-spin text-emerald-600" />
                  <p className="text-sm font-bold">Đang dựng bản xem trước Word...</p>
                  <p className="text-xs text-slate-500">Đang nạp CSS, bảng biểu, hình ảnh & font tiếng Việt</p>
                </div>
              ) : previewError ? (
                <div className="m-auto p-8 text-center max-w-md bg-white rounded-3xl border border-red-200 shadow-sm">
                  <AlertCircle className="w-10 h-10 text-red-500 mx-auto mb-3" />
                  <h3 className="text-base font-bold text-red-700 mb-1">Không thể hiển thị xem trước</h3>
                  <p className="text-xs text-slate-600 mb-4">{previewError}</p>
                  <button
                    onClick={() => {
                      setExportMode('vector');
                      handleExportActive();
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold cursor-pointer"
                  >
                    Thử xuất bằng máy chủ dự phòng
                  </button>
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
                      ref={iframeRef}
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
      </motion.div>
    </div>
  );
};
