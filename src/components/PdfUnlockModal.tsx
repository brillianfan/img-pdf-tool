import React, { useState, useEffect, useRef } from 'react';
import {
  Unlock,
  Lock,
  KeyRound,
  Upload,
  Plus,
  Trash2,
  FileText,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Eye,
  EyeOff,
  X,
  ShieldCheck
} from 'lucide-react';
import { motion } from 'motion/react';
import { inspectPdfLockStatus, PdfLockStatus } from '../lib/pdfResilient';

export interface UnlockPdfQueueItem {
  id: string;
  file: File;
  lockStatus: 'checking' | PdfLockStatus | 'error';
  pageCount?: number;
  password: string;
  showPassword: boolean;
  inspectError?: string;
}

export interface UnlockPdfExecuteItem {
  file: File;
  password?: string;
}

interface PdfUnlockModalProps {
  initialFiles?: File[];
  onClose: () => void;
  onExecuteUnlock: (params: {
    items: UnlockPdfExecuteItem[];
    dpi: number;
  }) => Promise<void>;
}

export const PdfUnlockModal: React.FC<PdfUnlockModalProps> = ({
  initialFiles = [],
  onClose,
  onExecuteUnlock,
}) => {
  const [items, setItems] = useState<UnlockPdfQueueItem[]>([]);
  const [dpi, setDpi] = useState<number>(200);
  const [sharedPassword, setSharedPassword] = useState('');
  const [showSharedPassword, setShowSharedPassword] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const formatBytes = (bytes: number): string => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  };

  const inspectAndUpdateItem = async (id: string, file: File) => {
    try {
      const info = await inspectPdfLockStatus(file);
      if (!isMountedRef.current) return;
      setItems((prev) =>
        prev.map((it) =>
          it.id === id
            ? {
                ...it,
                lockStatus: info.status,
                pageCount: info.pageCount,
              }
            : it
        )
      );
    } catch (err: any) {
      if (!isMountedRef.current) return;
      setItems((prev) =>
        prev.map((it) =>
          it.id === id
            ? {
                ...it,
                lockStatus: 'error',
                inspectError: err?.message || 'Không thể đọc cấu trúc tệp PDF.',
              }
            : it
        )
      );
    }
  };

  const addFiles = (newFiles: File[]) => {
    setErrorMsg(null);
    const valid = newFiles.filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (valid.length === 0) {
      setErrorMsg('Vui lòng chỉ chọn tệp định dạng .pdf.');
      return;
    }
    if (valid.length < newFiles.length) {
      setErrorMsg('Một số tệp không phải PDF đã được bỏ qua.');
    }

    const mapped: UnlockPdfQueueItem[] = valid.map((file, idx) => ({
      id: `${file.name}-${file.size}-${file.lastModified}-${Date.now()}-${idx}-${Math.random()
        .toString(36)
        .slice(2, 6)}`,
      file,
      lockStatus: 'checking',
      password: '',
      showPassword: false,
    }));

    setItems((prev) => [...prev, ...mapped]);
    mapped.forEach((m) => {
      inspectAndUpdateItem(m.id, m.file);
    });
  };

  useEffect(() => {
    if (initialFiles && initialFiles.length > 0) {
      addFiles(initialFiles);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const removeItem = (id: string) => {
    setErrorMsg(null);
    setItems((prev) => prev.filter((it) => it.id !== id));
  };

  const updateItemPassword = (id: string, password: string) => {
    setErrorMsg(null);
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, password } : it)));
  };

  const toggleItemShowPassword = (id: string) => {
    setItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, showPassword: !it.showPassword } : it))
    );
  };

  const applySharedPasswordToAll = () => {
    if (!sharedPassword) return;
    setErrorMsg(null);
    setItems((prev) =>
      prev.map((it) =>
        it.lockStatus === 'needs_password' ? { ...it, password: sharedPassword } : it
      )
    );
  };

  const needsPasswordCount = items.filter((it) => it.lockStatus === 'needs_password').length;
  const checkingCount = items.filter((it) => it.lockStatus === 'checking').length;

  const handleSubmit = async () => {
    if (items.length === 0 || isProcessing || checkingCount > 0) return;

    const missingPassword = items.find(
      (it) => it.lockStatus === 'needs_password' && !it.password.trim() && !sharedPassword.trim()
    );
    if (missingPassword) {
      setErrorMsg(
        `Vui lòng nhập mật khẩu mở tệp cho "${missingPassword.file.name}".`
      );
      return;
    }

    setErrorMsg(null);
    setIsProcessing(true);
    try {
      await onExecuteUnlock({
        items: items.map((it) => ({
          file: it.file,
          password: it.password || sharedPassword || undefined,
        })),
        dpi,
      });
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Có lỗi xảy ra khi giải mã PDF.');
    } finally {
      if (isMountedRef.current) {
        setIsProcessing(false);
      }
    }
  };

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 sm:p-6">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={() => !isProcessing && onClose()}
        className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm"
      />

      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 16 }}
        className="relative bg-white rounded-3xl shadow-2xl p-6 sm:p-7 w-full max-w-2xl max-h-[88vh] flex flex-col z-10"
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".pdf,application/pdf"
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              addFiles(Array.from(e.target.files));
              e.target.value = '';
            }
          }}
        />

        {/* Header */}
        <div className="flex items-start justify-between pb-3.5 border-b border-slate-100 flex-shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center shadow-sm">
              <Unlock className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-800">
                Giải mã & Mở khóa PDF
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Giữ nguyên 100% định dạng vector, font chữ, nội dung bôi đen & gỡ mọi giới hạn khóa
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isProcessing}
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto py-4 pr-1 space-y-4 custom-scrollbar">
          {/* Dropzone */}
          {items.length === 0 ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragOver(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragOver(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragOver(false);
                if (e.dataTransfer.files?.length) {
                  addFiles(Array.from(e.dataTransfer.files));
                }
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-2xl p-10 text-center cursor-pointer transition-all flex flex-col items-center justify-center gap-3 ${
                isDragOver
                  ? 'border-amber-500 bg-amber-50/70 scale-[1.01]'
                  : 'border-slate-200 bg-slate-50/70 hover:bg-slate-50 hover:border-amber-400'
              }`}
            >
              <div className="w-14 h-14 rounded-2xl bg-amber-100 text-amber-600 flex items-center justify-center">
                <Upload className="w-7 h-7" />
              </div>
              <div>
                <p className="text-base font-bold text-slate-800">
                  Bấm để chọn PDF hoặc kéo thả tệp vào đây
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Hỗ trợ giải mã một hoặc nhiều tệp PDF cùng lúc trực tiếp trên trình duyệt
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 px-4 py-2 bg-amber-600 text-white rounded-xl text-xs font-semibold shadow-sm hover:bg-amber-700 transition-colors">
                <Plus className="w-3.5 h-3.5" />
                <span>Chọn tệp PDF</span>
              </span>
            </div>
          ) : (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragOver(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragOver(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragOver(false);
                if (e.dataTransfer.files?.length) {
                  addFiles(Array.from(e.dataTransfer.files));
                }
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-xl p-3 bg-slate-50/80 hover:bg-amber-50/40 hover:border-amber-400 transition-all flex items-center justify-between gap-3 cursor-pointer ${
                isDragOver ? 'border-amber-500 bg-amber-50/70 scale-[1.01]' : 'border-slate-200'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-amber-100 text-amber-600 flex items-center justify-center flex-shrink-0">
                  <Upload className="w-4 h-4" />
                </div>
                <div className="truncate">
                  <p className="text-xs font-bold text-slate-800 truncate">
                    Kéo thả thêm tệp PDF vào đây hoặc bấm để chọn
                  </p>
                  <p className="text-[11px] text-slate-500 truncate">
                    Tự động kiểm tra trạng thái mã hóa của từng tệp
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="flex-shrink-0 inline-flex items-center gap-1 px-3 py-1.5 bg-amber-600 text-white rounded-lg text-xs font-semibold shadow-sm hover:bg-amber-700 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Thêm PDF</span>
              </button>
            </div>
          )}

          {/* Shared password bar if multiple password-protected files */}
          {needsPasswordCount > 1 && (
            <div className="bg-amber-50/80 border border-amber-200 rounded-2xl p-3.5 space-y-2">
              <label className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5" />
                <span>Mật khẩu chung (nếu các tệp dùng cùng một mật khẩu)</span>
              </label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <input
                    type={showSharedPassword ? 'text' : 'password'}
                    value={sharedPassword}
                    onChange={(e) => setSharedPassword(e.target.value)}
                    placeholder="Nhập mật khẩu dùng chung..."
                    className="w-full px-3 py-2 pr-9 bg-white border border-amber-200 rounded-xl text-xs focus:ring-2 focus:ring-amber-500 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSharedPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showSharedPassword ? (
                      <EyeOff className="w-3.5 h-3.5" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={applySharedPasswordToAll}
                  disabled={!sharedPassword}
                  className="px-3 py-2 bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 text-white rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
                >
                  Áp dụng cho {needsPasswordCount} tệp
                </button>
              </div>
            </div>
          )}

          {/* File list */}
          {items.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                  Danh sách tệp ({items.length} tệp)
                </span>
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => {
                    setItems([]);
                    setErrorMsg(null);
                  }}
                  className="text-xs text-rose-500 hover:text-rose-700 font-semibold hover:underline"
                >
                  Xóa tất cả
                </button>
              </div>

              <div className="space-y-2">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-2xl space-y-2.5"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-xl bg-red-50 text-red-600 flex items-center justify-center flex-shrink-0">
                        <FileText className="w-5 h-5" />
                      </div>

                      <div className="flex-1 min-w-0">
                        <p
                          className="text-xs font-bold text-slate-800 truncate"
                          title={item.file.name}
                        >
                          {item.file.name}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-slate-500">
                          <span>{formatBytes(item.file.size)}</span>
                          {item.pageCount !== undefined && (
                            <span>• {item.pageCount} trang</span>
                          )}

                          {item.lockStatus === 'checking' && (
                            <span className="inline-flex items-center gap-1 text-blue-600 font-semibold">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              Đang kiểm tra khóa...
                            </span>
                          )}
                          {item.lockStatus === 'owner_locked' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 font-bold text-[10px]">
                              <Lock className="w-3 h-3" />
                              Khóa quyền / Mã hóa (Giải mã ngay không cần MK)
                            </span>
                          )}
                          {item.lockStatus === 'needs_password' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold text-[10px]">
                              <KeyRound className="w-3 h-3" />
                              Cần mật khẩu mở tệp
                            </span>
                          )}
                          {item.lockStatus === 'unlocked' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 font-bold text-[10px]">
                              <CheckCircle2 className="w-3 h-3" />
                              Không khóa (Xuất bản sạch)
                            </span>
                          )}
                          {item.lockStatus === 'error' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-bold text-[10px]">
                              <AlertCircle className="w-3 h-3" />
                              {item.inspectError || 'Lỗi đọc tệp'}
                            </span>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={isProcessing}
                        onClick={() => removeItem(item.id)}
                        title="Xóa tệp này"
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    {item.lockStatus === 'needs_password' && (
                      <div className="relative pl-12">
                        <input
                          type={item.showPassword ? 'text' : 'password'}
                          value={item.password}
                          disabled={isProcessing}
                          onChange={(e) => updateItemPassword(item.id, e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
                          placeholder="Nhập mật khẩu để mở khóa tệp PDF này..."
                          className="w-full px-3 py-2 pr-9 bg-white border border-amber-300 rounded-xl text-xs focus:ring-2 focus:ring-amber-500 outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => toggleItemShowPassword(item.id)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        >
                          {item.showPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Vector Preservation Info + Optional Fallback DPI */}
          {items.length > 0 && (
            <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700">
                  <ShieldCheck className="w-4 h-4" />
                  Ưu tiên giải mã nguyên bản Vector (không vỡ chữ, giữ nguyên dung lượng)
                </span>
                <span className="text-[11px] text-slate-500">
                  DPI dự phòng nếu file lỗi cấu trúc
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { value: 150, label: '150 DPI (Nhẹ)' },
                  { value: 200, label: '200 DPI (Chuẩn)' },
                  { value: 300, label: '300 DPI (Nét cao)' },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={isProcessing}
                    onClick={() => setDpi(opt.value)}
                    className={`py-1.5 px-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                      dpi === opt.value
                        ? 'bg-amber-600 text-white border-amber-600 shadow-sm'
                        : 'bg-white text-slate-600 border-slate-200 hover:border-amber-300'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="flex gap-3 pt-3.5 border-t border-slate-100 flex-shrink-0 bg-white mt-1">
          <button
            type="button"
            disabled={isProcessing}
            onClick={onClose}
            className="px-6 py-3 border border-slate-200 rounded-xl font-bold text-slate-600 hover:bg-slate-50 transition-colors disabled:opacity-50"
          >
            Hủy
          </button>
          <button
            type="button"
            disabled={items.length === 0 || checkingCount > 0 || isProcessing}
            onClick={handleSubmit}
            className={`flex-1 px-6 py-3 rounded-xl font-bold transition-all flex items-center justify-center gap-2 ${
              items.length === 0 || checkingCount > 0 || isProcessing
                ? 'bg-slate-200 text-slate-400 cursor-not-allowed shadow-none'
                : 'bg-amber-600 text-white hover:bg-amber-700 shadow-lg shadow-amber-200 cursor-pointer'
            }`}
          >
            {isProcessing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Đang giải mã PDF...</span>
              </>
            ) : checkingCount > 0 ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Đang kiểm tra tệp...</span>
              </>
            ) : items.length === 0 ? (
              <span>Chưa chọn tệp PDF</span>
            ) : (
              <>
                <Unlock className="w-4 h-4" />
                <span>
                  Giải mã & Tải về ({items.length} {items.length > 1 ? 'tệp ZIP' : 'tệp PDF'})
                </span>
              </>
            )}
          </button>
        </div>
      </motion.div>
    </div>
  );
};
