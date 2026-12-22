import React, { useState, useCallback, useRef, useEffect } from 'react';
import { 
  Briefcase,
  FileImage, 
  FileText, 
  Globe, 
  Sparkles, 
  TrendingDown, 
  Package, 
  Upload, 
  CheckCircle2, 
  AlertCircle,
  Loader2,
  Download,
  Settings2,
  FileArchive,
  Plus,
  Scissors,
  Trash2,
  Pencil,
  Mic,
  RefreshCw,
  RotateCw,
  RotateCcw,
  Image as ImageIcon,
  X,
  Info,
  ArrowUp,
  ArrowDown,
  GripVertical,
  Facebook,
  Layers,
  Unlock,
  ShieldCheck
} from 'lucide-react';
import { motion, AnimatePresence, Reorder } from 'motion/react';
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, degrees } from '@cantoo/pdf-lib';
import JSZip from 'jszip';
import heic2any from 'heic2any';
import { changeDpi } from './lib/dpiUtils';
import { convertDocxToPdf, convertDocToPdf } from './lib/docxToPdf';
import { PdfSplitModal } from './components/PdfSplitModal';
import { ImageRotateModal } from './components/ImageRotateModal';
import { PdfOrganizeModal, OrganizePdfExecuteItem } from './components/PdfOrganizeModal';
import { PdfUnlockModal, UnlockPdfExecuteItem } from './components/PdfUnlockModal';
import { WordToPdfModal } from './components/WordToPdfModal';
import {
  rotateImagePreserveOriginal,
  prepareOriginalImageForPdf,
  convertImagePreserveOriginal,
  renderImageToLosslessPngBuffer,
} from './lib/imageRotate';
import { loadResilientPdfDocument, copyPagesResilient, unlockPdfFile } from './lib/pdfResilient';
// Removed AIOCRTool as per user request to use Iframe instead

// Set up PDF.js worker using unpkg for better reliability with .mjs files
pdfjsLib.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.min.mjs`;

type ToolAction = 
  | 'IMG_TO_PDF' 
  | 'PDF_TO_IMG' 
  | 'COMPRESS_PDF' 
  | 'CONVERT_IMAGE' 
  | 'MERGE_PDF' 
  | 'SPLIT_PDF' 
  | 'ORGANIZE_PDF'
  | 'UNLOCK_PDF'
  | 'ROTATE_IMAGE'
  | 'EXTRACT_TEXT_AI'
  | 'PHOTOPEA'
  | 'AUDIO_TO_TEXT'
  | 'CHANGE_DPI'
  | 'PDF_TO_WORD'
  | 'WORD_TO_PDF'
  | 'SDVN_PHOTO_EDIT';

interface Tool {
  id: ToolAction;
  title: string;
  icon: React.ReactNode;
  description: string;
  accept: string;
  multiple?: boolean;
}

const TOOLS: Tool[] = [
  { 
    id: 'IMG_TO_PDF', 
    title: 'Ảnh sang PDF', 
    icon: <FileText className="w-10 h-10 text-slate-700" />, 
    description: 'Chuyển đổi, nén ảnh hoặc giữ nguyên chất lượng ảnh gốc sang định dạng PDF',
    accept: 'image/*,.heic,.heif,.jfif',
    multiple: true
  },
  { 
    id: 'PDF_TO_IMG', 
    title: 'PDF sang Ảnh (JPG/PNG)', 
    icon: <ImageIcon className="w-10 h-10 text-slate-700" />, 
    description: 'Tách các trang PDF thành ảnh JPG hoặc PNG giữ nguyên chất lượng gốc (tải về file ZIP)',
    accept: '.pdf',
    multiple: true
  },
  { 
    id: 'COMPRESS_PDF', 
    title: 'Nén tệp PDF', 
    icon: <Package className="w-10 h-10 text-slate-700" />, 
    description: 'Giảm dung lượng tệp PDF mà vẫn giữ chất lượng',
    accept: '.pdf',
    multiple: true
  },
  { 
    id: 'CONVERT_IMAGE', 
    title: 'Đổi định dạng Ảnh (JPG/PNG)', 
    icon: <ImageIcon className="w-10 h-10 text-slate-700" />, 
    description: 'Chuyển đổi qua lại giữa JPG và PNG (hỗ trợ giữ nguyên chất lượng gốc)',
    accept: 'image/*,.heic,.heif,.jfif',
    multiple: true
  },
  { 
    id: 'MERGE_PDF', 
    title: 'Gộp nhiều PDF', 
    icon: <Plus className="w-10 h-10 text-slate-700" />, 
    description: 'Ghép nhiều tệp PDF thành một tệp duy nhất',
    accept: '.pdf',
    multiple: true
  },
  { 
    id: 'SPLIT_PDF', 
    title: 'Tách 1 PDF thành nhiều trang', 
    icon: <Scissors className="w-10 h-10 text-slate-700" />, 
    description: 'Chia nhỏ tệp PDF thành từng trang riêng lẻ',
    accept: '.pdf',
    multiple: true
  },
  { 
    id: 'ORGANIZE_PDF', 
    title: 'Sắp xếp, Xoay, Xóa, Trích xuất & Chèn PDF', 
    icon: <Layers className="w-10 h-10 text-blue-600" />, 
    description: 'Sắp xếp thứ tự, xoay, xóa, trích xuất trang và chèn trang từ PDF khác trong một công cụ',
    accept: '.pdf',
    multiple: true
  },
  { 
    id: 'UNLOCK_PDF', 
    title: 'Giải mã PDF (Mở khóa)', 
    icon: <Unlock className="w-10 h-10 text-amber-600" />, 
    description: 'Gỡ khóa chống chỉnh sửa/in ấn hoặc giải mã PDF có mật khẩu, giữ nguyên định dạng vector gốc',
    accept: '.pdf',
    multiple: true
  },
  { 
    id: 'ROTATE_IMAGE', 
    title: 'Xoay ảnh (Giữ nguyên gốc)', 
    icon: <RotateCw className="w-10 h-10 text-indigo-600" />, 
    description: 'Xoay ảnh 90°, 180°, 270° giữ nguyên kích thước pixel, DPI và chất lượng gốc',
    accept: 'image/*,.heic,.heif,.jfif,.tif,.tiff,.bmp,.webp,.avif,.gif',
    multiple: true
  },
  { 
    id: 'PDF_TO_WORD', 
    title: 'Chuyển PDF sang Word', 
    icon: <FileText className="w-10 h-10 text-blue-600" />, 
    description: 'Chuyển đổi tệp PDF của bạn thành tài liệu Word (.doc) có thể chỉnh sửa',
    accept: '.pdf',
    multiple: true
  },
  { 
    id: 'WORD_TO_PDF', 
    title: 'Chuyển Word sang PDF', 
    icon: <FileText className="w-10 h-10 text-emerald-600" />, 
    description: 'Chuyển đổi tài liệu Word (.docx, .doc) của bạn thành tệp PDF',
    accept: '.docx,.doc',
    multiple: true
  },
  { 
    id: 'EXTRACT_TEXT_AI', 
    title: 'Trích xuất văn bản AI (OCR)', 
    icon: <Sparkles className="w-10 h-10 text-slate-700" />, 
    description: 'Sử dụng ứng dụng AI để nhận diện văn bản từ hình ảnh và PDF',
    accept: '*',
    multiple: true
  },
  { 
    id: 'PHOTOPEA', 
    title: 'Photopea (Online Editor)', 
    icon: <Pencil className="w-10 h-10 text-slate-700" />, 
    description: 'Mở trình chỉnh sửa ảnh chuyên nghiệp Photopea trong tab mới',
    accept: '*',
    multiple: true
  },
  { 
    id: 'CHANGE_DPI', 
    title: 'Thay đổi DPI (PDF & Ảnh)', 
    icon: <RefreshCw className="w-10 h-10 text-slate-700" />, 
    description: 'Thay đổi mật độ điểm ảnh cho PDF hoặc Hình ảnh (72, 96, 150, 300, 600)',
    accept: '.pdf,image/*,.heic,.heif,.jfif',
    multiple: true
  },
  { 
    id: 'AUDIO_TO_TEXT', 
    title: 'Chuyển Audio thành Text', 
    icon: <Mic className="w-10 h-10 text-slate-700" />, 
    description: 'Sử dụng ứng dụng AI để chuyển đổi âm thanh thành văn bản',
    accept: 'audio/*',
    multiple: true
  },
  { 
    id: 'SDVN_PHOTO_EDIT', 
    title: 'Chỉnh sửa ảnh AI với SDVN', 
    icon: <Sparkles className="w-10 h-10 text-violet-600" />, 
    description: 'Sử dụng ứng dụng AI chuyên sâu chỉnh sửa ảnh thông minh của SDVN',
    accept: 'image/*',
    multiple: false
  }
];

const escapeHtml = (text: string) => {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
};

const mapFontFamily = (rawFont: string, fontName: string): string => {
  const combined = (rawFont + ' ' + fontName).toLowerCase();
  if (combined.includes('times') || combined.includes('serif')) {
    return 'Times New Roman';
  }
  if (combined.includes('courier') || combined.includes('mono')) {
    return 'Courier New';
  }
  if (combined.includes('calibri')) {
    return 'Calibri';
  }
  if (combined.includes('georgia')) {
    return 'Georgia';
  }
  if (combined.includes('garamond')) {
    return 'Garamond';
  }
  if (combined.includes('verdana')) {
    return 'Verdana';
  }
  if (combined.includes('arial') || combined.includes('helvetica') || combined.includes('sans')) {
    return 'Arial';
  }
  return 'Calibri';
};

const generateWordHtmlFromPdf = async (
  pdf: any,
  onPageProgress: (pageIndex: number, totalPages: number) => void
): Promise<string> => {
  let widthCm = 21.0;
  let heightCm = 29.7;
  try {
    const firstPage = await pdf.getPage(1);
    const viewport = firstPage.getViewport({ scale: 1 });
    widthCm = (viewport.width / 72) * 2.54;
    heightCm = (viewport.height / 72) * 2.54;
  } catch (e) {
    console.error('Failed to parse viewport dimensions', e);
  }

  let html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">`;
  html += `<head><meta charset="utf-8"/>`;
  html += `<!--[if gte mso 9]>`;
  html += `<xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom><w:DoNotOptimizeForBrowser/></w:WordDocument></xml>`;
  html += `<![endif]-->`;
  html += `<style>`;
  html += `@page WordSection1 { size: ${widthCm.toFixed(2)}cm ${heightCm.toFixed(2)}cm; margin: 2.0cm 2.0cm 2.0cm 2.0cm; }`;
  html += `div.WordSection1 { page: WordSection1; }`;
  html += `body { font-family: "Calibri", "Arial", sans-serif; font-size: 11pt; line-height: 1.15; }`;
  html += `p { margin: 0; padding: 0; line-height: normal; }`;
  html += `.page-break { page-break-before: always; mso-break-type: section-break; }`;
  html += `</style></head><body>`;
  html += `<div class="WordSection1">`;

  for (let i = 1; i <= pdf.numPages; i++) {
    onPageProgress(i, pdf.numPages);
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();
    const items = (textContent.items as any[]).filter(it => it.str !== undefined);

    if (items.length === 0) {
      if (i > 1) {
        html += `<div class="page-break"></div>`;
      }
      continue;
    }

    const lines: { y: number; items: any[] }[] = [];
    const threshold = 5;

    for (const item of items) {
      const str = item.str;
      const x = item.transform[4];
      const y = item.transform[5];
      const height = Math.abs(item.transform[3]);

      let line = lines.find(l => Math.abs(l.y - y) < Math.max(threshold, height * 0.4));
      if (!line) {
        line = { y, items: [] };
        lines.push(line);
      }
      line.items.push({ x, str, height, fontName: item.fontName, width: item.width });
    }

    lines.sort((a, b) => b.y - a.y);
    const pageMinX = Math.min(...items.map(it => it.transform[4]));

    if (i > 1) {
      html += `<div class="page-break"></div>`;
    }

    for (let j = 0; j < lines.length; j++) {
      const line = lines[j];
      line.items.sort((a, b) => a.x - b.x);

      let marginBottom = 6;
      if (j < lines.length - 1) {
        const verticalDistance = line.y - lines[j+1].y;
        const lineMaxHeight = Math.max(...line.items.map(it => it.height), 1);
        if (verticalDistance > 1.2 * lineMaxHeight) {
          marginBottom = Math.min(120, verticalDistance - (1.1 * lineMaxHeight));
        } else {
          marginBottom = 0;
        }
      }

      const firstItem = line.items[0];
      const indentPt = Math.max(0, firstItem.x - pageMinX);
      const pStyle = `margin: 0; margin-left: ${indentPt.toFixed(1)}pt; margin-bottom: ${marginBottom.toFixed(1)}pt; line-height: normal; text-align: left;`;

      html += `<p style="${pStyle}">`;

      let lastRightX = 0;
      for (let idx = 0; idx < line.items.length; idx++) {
        const it = line.items[idx];
        const styleParts: string[] = [];

        const fontObj = textContent.styles[it.fontName];
        const rawFamily = fontObj ? fontObj.fontFamily : 'Calibri';
        const fontFamily = mapFontFamily(rawFamily, it.fontName);
        styleParts.push(`font-family: '${fontFamily}'`);
        styleParts.push(`font-size: ${it.height.toFixed(1)}pt`);

        const combinedFont = (rawFamily + ' ' + it.fontName).toLowerCase();
        if (combinedFont.includes('bold') || combinedFont.includes('bd') || combinedFont.includes('black') || combinedFont.includes('heavy') || combinedFont.includes('semibold')) {
          styleParts.push('font-weight: bold');
        }
        if (combinedFont.includes('italic') || combinedFont.includes('oblique') || combinedFont.includes('it')) {
          styleParts.push('font-style: italic');
        }

        let marginStyle = '';
        if (idx > 0) {
          const gap = it.x - lastRightX;
          if (gap > 2) {
            marginStyle = `margin-left: ${gap.toFixed(1)}pt`;
            if (gap > 3 && !it.str.startsWith(' ')) {
              html += ' ';
            }
          }
        }

        const spanStyle = styleParts.join('; ') + (marginStyle ? `; ${marginStyle}` : '');
        html += `<span style="${spanStyle}">${escapeHtml(it.str)}</span>`;
        const widthVal = it.width || (it.str.length * it.height * 0.5);
        lastRightX = it.x + widthVal;
      }

      html += `</p>\n`;
    }
  }

  html += `</div></body></html>`;
  return html;
};

export default function App() {
  const [status, setStatus] = useState<{ message: string; type: 'success' | 'error' | 'info' | 'loading' } | null>(null);
  const [isDragging, setIsDragging] = useState<ToolAction | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [activeTool, setActiveTool] = useState<ToolAction | null>(null);
  const [showSupport, setShowSupport] = useState(false);
  const [toolInput, setToolInput] = useState<{
    action: ToolAction;
    files: FileList | File[];
    value?: string;
    rotateAngle?: number;
    rotateScope?: 'all' | 'odd' | 'even' | 'custom';
    customPages?: string;
    quality: number;
    dpi: number;
    preserveOriginal?: boolean;
    type: 'text' | 'select' | 'reorder' | 'settings' | 'rotate';
    options?: { label: string; value: string }[];
  } | null>(null);

  const [globalQuality, setGlobalQuality] = useState(85);
  const [globalDpi, setGlobalDpi] = useState(300);
  const mergeFileInputRef = useRef<HTMLInputElement>(null);
  const [isDragOverMergeModal, setIsDragOverMergeModal] = useState(false);
  const [showSplitModal, setShowSplitModal] = useState(false);
  const [splitModalFile, setSplitModalFile] = useState<File | null>(null);
  const [showRotateImageModal, setShowRotateImageModal] = useState(false);
  const [rotateImageModalFiles, setRotateImageModalFiles] = useState<File[]>([]);
  const [showOrganizePdfModal, setShowOrganizePdfModal] = useState(false);
  const [organizePdfFile, setOrganizePdfFile] = useState<File | null>(null);
  const [organizePdfExtraFiles, setOrganizePdfExtraFiles] = useState<File[]>([]);
  const [showUnlockPdfModal, setShowUnlockPdfModal] = useState(false);
  const [unlockPdfModalFiles, setUnlockPdfModalFiles] = useState<File[]>([]);
  const [showWordToPdfModal, setShowWordToPdfModal] = useState(false);
  const [wordToPdfModalFiles, setWordToPdfModalFiles] = useState<File[]>([]);

  const formatBytes = (bytes: number): string => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  };

  const moveFile = (fromIndex: number, toIndex: number) => {
    if (!toolInput) return;
    const current = [...(Array.from(toolInput.files) as File[])];
    if (toIndex < 0 || toIndex >= current.length) return;
    const item = current.splice(fromIndex, 1)[0];
    current.splice(toIndex, 0, item);
    setToolInput({ ...toolInput, files: current });
  };

  const convertHeicToJpg = async (file: File, preserveOriginal: boolean = false): Promise<File> => {
    if (file.name.toLowerCase().endsWith('.heic') || file.name.toLowerCase().endsWith('.heif')) {
      setStatus({ message: `Đang chuyển đổi HEIC: ${file.name}...`, type: 'loading' });
      const blob = await heic2any({ blob: file, toType: 'image/jpeg', quality: preserveOriginal ? 0.96 : 0.8 });
      const resultBlob = Array.isArray(blob) ? blob[0] : blob;
      return new File([resultBlob], file.name.replace(/\.(heic|heif)$/i, '.jpg'), { type: 'image/jpeg' });
    }
    return file;
  };

  const checkResponse = async (response: Response, defaultError: string) => {
    if (!response.ok) {
      let errorMessage = defaultError;
      try {
        const errorData = await response.json();
        errorMessage = errorData.error || defaultError;
      } catch (e) {
        // Not JSON, might be a server error or proxy error (like Vercel payload limit)
        if (response.status === 413) {
          errorMessage = "Tệp quá lớn. Vui lòng giảm số lượng ảnh hoặc chất lượng.";
        } else {
          errorMessage = `${defaultError} (Mã lỗi: ${response.status} ${response.statusText})`;
        }
      }
      throw new Error(errorMessage);
    }
    return response;
  };

  const resetSettings = () => {
    setGlobalQuality(85);
    setGlobalDpi(300);
    setStatus({ message: 'Đã khôi phục cài đặt gốc!', type: 'success' });
    setTimeout(() => setStatus(null), 2000);
  };

  const compressImage = async (file: File, quality: number, dpi: number, format: string = 'image/jpeg'): Promise<Blob> => {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.src = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(img.src);
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Could not get canvas context'));
          return;
        }

        canvas.width = img.width;
        canvas.height = img.height;
        if (format === 'image/jpeg') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        ctx.drawImage(img, 0, 0);
        
        canvas.toBlob(
          async (blob) => {
            if (blob) {
              const dpiBlob = await changeDpi(blob, dpi);
              resolve(dpiBlob);
            } else {
              reject(new Error('Canvas toBlob failed'));
            }
          },
          format,
          quality / 100
        );
      };
      img.onerror = () => {
        URL.revokeObjectURL(img.src);
        reject(new Error('Could not load image'));
      };
    });
  };

  const handleProcess = async (
    files: FileList | File[], 
    action: ToolAction, 
    overrideValues?: { 
      value?: string; 
      quality?: number; 
      dpi?: number; 
      preserveOriginal?: boolean;
      rotateAngle?: number; 
      rotateScope?: 'all' | 'odd' | 'even' | 'custom'; 
      customPages?: string; 
    }
  ) => {
    const filesArray = Array.from(files);
    if (filesArray.length === 0) return;

    // Determine if we need to show a settings modal before processing
    const needsSettings = ['IMG_TO_PDF', 'PDF_TO_IMG', 'COMPRESS_PDF', 'CONVERT_IMAGE', 'CHANGE_DPI'].includes(action);
    const multiStepTools = ['MERGE_PDF'];
    
    if (!toolInput && !overrideValues) {
      if (action === 'SPLIT_PDF') {
        const pdfFiles = filesArray.filter(f => f.name.toLowerCase().endsWith('.pdf'));
        if (pdfFiles.length === 0) {
          setStatus({ message: `❌ Vui lòng chỉ chọn tệp định dạng .pdf.`, type: 'error' });
          return;
        }
        setSplitModalFile(pdfFiles[0]);
        setShowSplitModal(true);
        return;
      } else if (action === 'ORGANIZE_PDF') {
        const pdfFiles = filesArray.filter(f => f.name.toLowerCase().endsWith('.pdf'));
        if (pdfFiles.length === 0) {
          setStatus({ message: `❌ Vui lòng chỉ chọn tệp định dạng .pdf.`, type: 'error' });
          return;
        }
        setOrganizePdfFile(pdfFiles[0]);
        setOrganizePdfExtraFiles(pdfFiles.slice(1));
        setShowOrganizePdfModal(true);
        return;
      } else if (action === 'UNLOCK_PDF') {
        const pdfFiles = filesArray.filter(f => f.name.toLowerCase().endsWith('.pdf'));
        if (pdfFiles.length === 0) {
          setStatus({ message: `❌ Vui lòng chỉ chọn tệp định dạng .pdf.`, type: 'error' });
          return;
        }
        setUnlockPdfModalFiles(pdfFiles);
        setShowUnlockPdfModal(true);
        return;
      } else if (needsSettings) {
        setToolInput({
          action,
          files: filesArray,
          quality: globalQuality,
          dpi: globalDpi,
          preserveOriginal: false,
          value: action === 'CONVERT_IMAGE' ? 'jpg' : (action === 'CHANGE_DPI' ? '300' : ''),
          type: 'settings',
          options: action === 'CONVERT_IMAGE' ? [
            { label: 'Sang JPG', value: 'jpg' },
            { label: 'Sang PNG', value: 'png' }
          ] : (action === 'CHANGE_DPI' ? [
            { label: '72 DPI', value: '72' },
            { label: '96 DPI', value: '96' },
            { label: '150 DPI', value: '150' },
            { label: '300 DPI', value: '300' },
            { label: '600 DPI', value: '600' }
          ] : undefined)
        });
        return;
      } else if (multiStepTools.includes(action)) {
        setToolInput({
          action,
          files: filesArray,
          quality: globalQuality,
          dpi: globalDpi,
          value: '',
          type: action === 'MERGE_PDF' ? 'reorder' : 'text'
        });
        return;
      }
    }

    // Capture settings from toolInput or override or global defaults
    const currentQuality = overrideValues?.quality ?? toolInput?.quality ?? globalQuality;
    const currentDpi = overrideValues?.dpi ?? toolInput?.dpi ?? globalDpi;
    const currentValue = overrideValues?.value ?? toolInput?.value ?? '';
    const currentPreserveOriginal = overrideValues?.preserveOriginal ?? toolInput?.preserveOriginal ?? false;

    // If coming from modal, close it now so status is visible and process starts
    setToolInput(null);

    // Validate file types for PDF tools
    const pdfTools: ToolAction[] = ['PDF_TO_IMG', 'COMPRESS_PDF', 'MERGE_PDF', 'SPLIT_PDF', 'PDF_TO_WORD', 'ORGANIZE_PDF'];
    if (pdfTools.includes(action)) {
      const nonPdfFiles = filesArray.filter(f => !f.name.toLowerCase().endsWith('.pdf'));
      if (nonPdfFiles.length > 0) {
        setStatus({ message: `❌ Vui lòng chỉ chọn tệp PDF cho chức năng này.`, type: 'error' });
        return;
      }
    }

    if (action === 'WORD_TO_PDF') {
      const nonWordFiles = filesArray.filter(f => {
        const ext = f.name.toLowerCase();
        return !ext.endsWith('.docx') && !ext.endsWith('.doc');
      });
      if (nonWordFiles.length > 0) {
        setStatus({ message: `❌ Vui lòng chỉ chọn tệp Word (.docx, .doc) cho chức năng này.`, type: 'error' });
        return;
      }
    }

    setStatus({ message: 'Đang chuẩn bị...', type: 'loading' });

    try {
      const processedFiles = await Promise.all(filesArray.map(f => convertHeicToJpg(f, currentPreserveOriginal)));
      
      setStatus({ message: 'Đang khởi tạo trình xử lý...', type: 'loading' });

      switch (action) {
        case 'PDF_TO_IMG': {
          const zip = new JSZip();
          const outExt = currentPreserveOriginal ? 'png' : 'jpg';
          for (let f = 0; f < processedFiles.length; f++) {
            const file = processedFiles[f];
            const arrayBuffer = await file.arrayBuffer();
            const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
            const pdf = await loadingTask.promise;
            const numPages = pdf.numPages;
            const padding = numPages.toString().length;
            const fileFolder = processedFiles.length > 1 ? zip.folder(file.name.replace(/\.pdf$/i, '')) : zip;
            
            for (let i = 1; i <= numPages; i++) {
              const page = await pdf.getPage(i);
              const baseVp = page.getViewport({ scale: 1 });
              let scale = currentDpi / 72;
              const maxPixels = 64_000_000;
              if (baseVp.width * scale * baseVp.height * scale > maxPixels) {
                scale = Math.sqrt(maxPixels / Math.max(1, baseVp.width * baseVp.height));
              }
              const viewport = page.getViewport({ scale });
              const canvas = document.createElement('canvas');
              const context = canvas.getContext('2d');
              if (!context) continue;
              canvas.height = Math.max(1, Math.round(viewport.height));
              canvas.width = Math.max(1, Math.round(viewport.width));
              context.fillStyle = '#ffffff';
              context.fillRect(0, 0, canvas.width, canvas.height);
              await page.render({ canvasContext: context, viewport: viewport } as any).promise;
              
              const blob = await new Promise<Blob | null>(resolve =>
                currentPreserveOriginal
                  ? canvas.toBlob(resolve, 'image/png')
                  : canvas.toBlob(resolve, 'image/jpeg', currentQuality / 100)
              );
              canvas.width = 0;
              canvas.height = 0;
              if (blob) {
                const dpiBlob = await changeDpi(blob, currentDpi);
                const pageNum = i.toString().padStart(padding, '0');
                fileFolder?.file(`page_${pageNum}.${outExt}`, await dpiBlob.arrayBuffer());
              }
              setStatus({ message: `Đang xử lý PDF ${f + 1}/${processedFiles.length}: ${i}/${numPages} trang...`, type: 'loading' });
            }
          }
          const content = await zip.generateAsync({ type: 'blob' });
          downloadBlob(content, processedFiles.length > 1 ? 'converted_pdfs_images.zip' : `${processedFiles[0].name.replace(/\.pdf$/i, '')}_images.zip`);
          setStatus({
            message: currentPreserveOriginal
              ? '✅ Đã tách trang PDF sang ảnh PNG giữ nguyên chất lượng gốc!'
              : '✅ Đã tách trang thành công!',
            type: 'success',
          });
          break;
        }

        case 'IMG_TO_PDF': {
          const pdfDoc = await PDFDocument.create();
          for (let i = 0; i < processedFiles.length; i++) {
            const file = processedFiles[i];
            setStatus({
              message: currentPreserveOriginal
                ? `Đang nhúng ảnh gốc vào PDF: ${i + 1}/${processedFiles.length}...`
                : `Đang nén và gộp ảnh: ${i + 1}/${processedFiles.length}...`,
              type: 'loading',
            });
            if (currentPreserveOriginal) {
              const payload = await prepareOriginalImageForPdf(file);
              let image;
              try {
                image = payload.format === 'png'
                  ? await pdfDoc.embedPng(payload.bytes)
                  : await pdfDoc.embedJpg(payload.bytes);
              } catch {
                // Fallback to lossless PNG if exotic JPEG/PNG encoding is unsupported directly
                const fallbackPng = await renderImageToLosslessPngBuffer(file);
                image = await pdfDoc.embedPng(fallbackPng);
              }
              const scale = 72 / payload.dpi;
              const width = image.width * scale;
              const height = image.height * scale;
              const page = pdfDoc.addPage([width, height]);
              page.drawImage(image, { x: 0, y: 0, width, height });
              if (payload.rotationDegrees !== 0) {
                page.setRotation(degrees(payload.rotationDegrees));
              }
            } else {
              try {
                const compressedBlob = await compressImage(file, currentQuality, currentDpi);
                const arrayBuffer = await compressedBlob.arrayBuffer();
                const image = await pdfDoc.embedJpg(arrayBuffer);
                const scale = 72 / currentDpi;
                const width = image.width * scale;
                const height = image.height * scale;
                const page = pdfDoc.addPage([width, height]);
                page.drawImage(image, { x: 0, y: 0, width, height });
              } catch (err) {
                const arrayBuffer = await file.arrayBuffer();
                let image = file.type === 'image/png' ? await pdfDoc.embedPng(arrayBuffer) : await pdfDoc.embedJpg(arrayBuffer);
                const scale = 72 / currentDpi;
                const width = image.width * scale;
                const height = image.height * scale;
                const page = pdfDoc.addPage([width, height]);
                page.drawImage(image, { x: 0, y: 0, width, height });
              }
            }
          }
          const pdfBytes = await pdfDoc.save();
          downloadBlob(new Blob([pdfBytes], { type: 'application/pdf' }), 'converted.pdf');
          setStatus({
            message: currentPreserveOriginal
              ? '✅ Đã tạo PDF thành công (giữ nguyên chất lượng ảnh gốc)!'
              : '✅ Đã tạo PDF thành công!',
            type: 'success',
          });
          break;
        }

        case 'COMPRESS_PDF': {
          const zip = new JSZip();
          for (let f = 0; f < processedFiles.length; f++) {
            const file = processedFiles[f];
            const arrayBuffer = await file.arrayBuffer();
            const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
            const pdf = await loadingTask.promise;
            const pdfDoc = await PDFDocument.create();
            for (let i = 1; i <= pdf.numPages; i++) {
              const page = await pdf.getPage(i);
              const viewport = page.getViewport({ scale: currentDpi / 72 }); 
              const canvas = document.createElement('canvas');
              const context = canvas.getContext('2d');
              if (!context) continue;
              canvas.height = viewport.height;
              canvas.width = viewport.width;
              await page.render({ canvasContext: context, viewport: viewport } as any).promise;
              const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', currentQuality / 100));
              if (blob) {
                const dpiBlob = await changeDpi(blob, currentDpi);
                const imgBuffer = await dpiBlob.arrayBuffer();
                const image = await pdfDoc.embedJpg(imgBuffer);
                const scale = 72 / currentDpi;
                const width = image.width * scale;
                const height = image.height * scale;
                const newPage = pdfDoc.addPage([width, height]);
                newPage.drawImage(image, { x: 0, y: 0, width, height });
              }
              setStatus({ message: `Đang nén ${f + 1}: ${i}/${pdf.numPages} trang...`, type: 'loading' });
            }
            const pdfBytes = await pdfDoc.save();
            zip.file(`${file.name.replace(/\.pdf$/i, '')}_compressed.pdf`, pdfBytes);
          }
          if (processedFiles.length > 1) {
            downloadBlob(await zip.generateAsync({ type: 'blob' }), 'compressed_pdfs.zip');
          } else {
            const key = Object.keys(zip.files)[0];
            downloadBlob(await zip.file(key)!.async('blob'), key);
          }
          setStatus({ message: '✅ Đã nén PDF thành công!', type: 'success' });
          break;
        }

        case 'CONVERT_IMAGE': {
          const format = (currentValue || 'jpg').toLowerCase() === 'png' ? 'png' : 'jpg';
          const targetFormat = format === 'jpg' ? 'jpeg' : 'png';
          if (processedFiles.length > 1) {
            const zip = new JSZip();
            for (let i = 0; i < processedFiles.length; i++) {
              const file = processedFiles[i];
              setStatus({ message: `Đang chuyển đổi ảnh ${i + 1}/${processedFiles.length}: ${file.name}...`, type: 'loading' });
              try {
                const convertedBlob = currentPreserveOriginal
                  ? await convertImagePreserveOriginal(file, format)
                  : await compressImage(file, currentQuality, currentDpi, `image/${targetFormat}`);
                zip.file(file.name.replace(/\.[^/.]+$/, "") + (format === 'jpg' ? '.jpg' : '.png'), await convertedBlob.arrayBuffer());
              } catch (err) { zip.file(file.name, await file.arrayBuffer()); }
            }
            downloadBlob(await zip.generateAsync({ type: 'blob' }), 'converted_images.zip');
          } else {
            const singleFile = processedFiles[0];
            const convertedBlob = currentPreserveOriginal
              ? await convertImagePreserveOriginal(singleFile, format)
              : await compressImage(singleFile, currentQuality, currentDpi, `image/${targetFormat}`);
            const outName = `${singleFile.name.replace(/\.[^/.]+$/, '')}.${format}`;
            downloadBlob(convertedBlob, outName);
          }
          setStatus({
            message: currentPreserveOriginal
              ? '✅ Đã chuyển đổi ảnh thành công (giữ nguyên chất lượng gốc)!'
              : '✅ Đã chuyển đổi ảnh thành công!',
            type: 'success',
          });
          break;
        }

        case 'CHANGE_DPI': {
          const targetDpi = parseInt(currentValue || '300');
          const zip = new JSZip();
          for (let f = 0; f < processedFiles.length; f++) {
            const file = processedFiles[f];
            if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
              const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
              const pdfDoc = await PDFDocument.create();
              for (let i = 1; i <= pdf.numPages; i++) {
                setStatus({ message: `Đang cập nhật DPI PDF ${f + 1}/${processedFiles.length}: trang ${i}/${pdf.numPages}...`, type: 'loading' });
                const page = await pdf.getPage(i);
                const viewport = page.getViewport({ scale: targetDpi / 72 }); 
                const canvas = document.createElement('canvas');
                const context = canvas.getContext('2d');
                if (!context) continue;
                canvas.height = Math.max(1, Math.round(viewport.height));
                canvas.width = Math.max(1, Math.round(viewport.width));
                context.fillStyle = '#ffffff';
                context.fillRect(0, 0, canvas.width, canvas.height);
                await page.render({ canvasContext: context, viewport: viewport } as any).promise;
                const orig = page.getViewport({ scale: 1 });
                if (currentPreserveOriginal) {
                  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
                  if (blob) {
                    const image = await pdfDoc.embedPng(await (await changeDpi(blob, targetDpi)).arrayBuffer());
                    const newPage = pdfDoc.addPage([orig.width, orig.height]);
                    newPage.drawImage(image, { x: 0, y: 0, width: orig.width, height: orig.height });
                  }
                } else {
                  const quality = targetDpi >= 300 ? 0.76 : 0.86;
                  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
                  if (blob) {
                    const image = await pdfDoc.embedJpg(await (await changeDpi(blob, targetDpi)).arrayBuffer());
                    const newPage = pdfDoc.addPage([orig.width, orig.height]);
                    newPage.drawImage(image, { x: 0, y: 0, width: orig.width, height: orig.height });
                  }
                }
                canvas.width = 0;
                canvas.height = 0;
              }
              zip.file(`${file.name.replace(/\.pdf$/i, '')}_${targetDpi}dpi.pdf`, await pdfDoc.save());
            } else {
              // Direct image handling: Injection only, to preserve original quality/pixels
              const dpiBlob = await changeDpi(file, targetDpi);
              const isPngFile = file.type === 'image/png' || file.name.toLowerCase().endsWith('.png');
              const ext = isPngFile ? 'png' : 'jpg';
              zip.file(`${file.name.replace(/\.[^/.]+$/, "")}_${targetDpi}dpi.${ext}`, await dpiBlob.arrayBuffer());
            }
          }
          if (processedFiles.length > 1) {
            downloadBlob(await zip.generateAsync({ type: 'blob' }), `dpi_${targetDpi}.zip`);
          } else {
            const key = Object.keys(zip.files)[0];
            downloadBlob(await zip.file(key)!.async('blob'), key);
          }
          setStatus({
            message: currentPreserveOriginal
              ? `✅ Cập nhật DPI ${targetDpi} thành công (giữ nguyên chất lượng gốc)!`
              : `✅ Cập nhật DPI ${targetDpi} thành công!`,
            type: 'success',
          });
          break;
        }

        case 'MERGE_PDF': {
          const mergedPdf = await PDFDocument.create();
          const targetFiles = filesArray.length > 0 ? filesArray : processedFiles;
          for (let i = 0; i < targetFiles.length; i++) {
            const file = targetFiles[i];
            setStatus({ message: `Đang gộp PDF: ${i + 1}/${targetFiles.length}...`, type: 'loading' });
            const copiedPages = await copyPagesResilient(mergedPdf, file, null, (msg) =>
              setStatus({ message: `${file.name}: ${msg}`, type: 'loading' })
            );
            copiedPages.forEach((page) => mergedPdf.addPage(page));
          }
          downloadBlob(new Blob([await mergedPdf.save()], { type: 'application/pdf' }), 'merged.pdf');
          setStatus({ message: '✅ Đã gộp PDF thành công!', type: 'success' });
          break;
        }

        case 'SPLIT_PDF': {
          const zip = new JSZip();
          for (const file of processedFiles) {
            const pdf = await loadResilientPdfDocument(file, (msg) =>
              setStatus({ message: `${file.name}: ${msg}`, type: 'loading' })
            );
            for (let i = 0; i < pdf.getPageCount(); i++) {
              const newPdf = await PDFDocument.create();
              let page;
              try {
                [page] = await newPdf.copyPages(pdf, [i]);
              } catch {
                [page] = await copyPagesResilient(newPdf, file, [i]);
              }
              newPdf.addPage(page);
              zip.file(`${file.name.replace(/\.pdf$/i, '')}_page_${i+1}.pdf`, await newPdf.save());
            }
          }
          downloadBlob(await zip.generateAsync({ type: 'blob' }), 'split.zip');
          setStatus({ message: '✅ Đã tách PDF thành công!', type: 'success' });
          break;
        }

        case 'PDF_TO_WORD': {
          if (processedFiles.length > 1) {
            const zip = new JSZip();
            for (let f = 0; f < processedFiles.length; f++) {
              const file = processedFiles[f];
              setStatus({ message: `Đang chuyển đổi tệp ${f + 1}/${processedFiles.length}: ${file.name}...`, type: 'loading' });
              const arrayBuffer = await file.arrayBuffer();
              const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
              const pdf = await loadingTask.promise;
              
              const fileWordHtml = await generateWordHtmlFromPdf(pdf, (pageIdx, totalPages) => {
                setStatus({ message: `Đang trích xuất văn bản tệp ${f + 1}: Trang ${pageIdx}/${totalPages}...`, type: 'loading' });
              });
              
              const docBlob = new Blob([fileWordHtml], { type: 'application/msword;charset=utf-8' });
              const docName = file.name.replace(/\.pdf$/i, '') + '.doc';
              zip.file(docName, docBlob);
            }
            downloadBlob(await zip.generateAsync({ type: 'blob' }), 'converted_word_files.zip');
          } else {
            const file = processedFiles[0];
            setStatus({ message: `Đang chuyển đổi tệp: ${file.name}...`, type: 'loading' });
            const arrayBuffer = await file.arrayBuffer();
            const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
            const pdf = await loadingTask.promise;
            
            const fileWordHtml = await generateWordHtmlFromPdf(pdf, (pageIdx, totalPages) => {
              setStatus({ message: `Đang trích xuất văn bản: Trang ${pageIdx}/${totalPages}...`, type: 'loading' });
            });
            
            const docBlob = new Blob([fileWordHtml], { type: 'application/msword;charset=utf-8' });
            const docName = file.name.replace(/\.pdf$/i, '') + '.doc';
            downloadBlob(docBlob, docName);
          }
          setStatus({ message: '✅ Đã chuyển đổi PDF sang Word thành công!', type: 'success' });
          break;
        }

        case 'WORD_TO_PDF': {
          if (processedFiles.length > 1) {
            const zip = new JSZip();
            for (let f = 0; f < processedFiles.length; f++) {
              const file = processedFiles[f];
              setStatus({ message: `Đang chuyển đổi tệp ${f + 1}/${processedFiles.length}: ${file.name}...`, type: 'loading' });
              
              const isDoc = file.name.toLowerCase().endsWith('.doc');
              const pdfBlob = isDoc 
                ? await convertDocToPdf(file, (msg) => {
                    setStatus({ message: `Tệp ${f + 1}: ${msg}`, type: 'loading' });
                  })
                : await convertDocxToPdf(file, (msg) => {
                    setStatus({ message: `Tệp ${f + 1}: ${msg}`, type: 'loading' });
                  });

              const pdfName = file.name.replace(/\.docx$/i, '').replace(/\.doc$/i, '') + '.pdf';
              zip.file(pdfName, pdfBlob);
            }
            downloadBlob(await zip.generateAsync({ type: 'blob' }), 'converted_pdf_files.zip');
          } else {
            const file = processedFiles[0];
            setStatus({ message: `Đang chuyển đổi tệp: ${file.name}...`, type: 'loading' });
            
            const isDoc = file.name.toLowerCase().endsWith('.doc');
            const pdfBlob = isDoc
              ? await convertDocToPdf(file, (msg) => {
                  setStatus({ message: msg, type: 'loading' });
                })
              : await convertDocxToPdf(file, (msg) => {
                  setStatus({ message: msg, type: 'loading' });
                });

            const pdfName = file.name.replace(/\.docx$/i, '').replace(/\.doc$/i, '') + '.pdf';
            downloadBlob(pdfBlob, pdfName);
          }
          setStatus({ message: '✅ Đã chuyển đổi Word sang PDF thành công!', type: 'success' });
          break;
        }

        default:
          setStatus({ message: 'Tính năng đang được phát triển', type: 'info' });
      }
      // Success - toolInput already nullified at start of processing
    } catch (error: any) {
      console.error(error);
      setStatus({ message: `❌ ${error.message || 'Có lỗi xảy ra.'}`, type: 'error' });
      setToolInput(null); // Ensure modal closes even on error if it was open
    }
  };

  const downloadBlob = (blob: Blob, filename: string) => {
    if (!blob || blob.size === 0) {
      console.error('Download failed: Blob is empty or null');
      return;
    }
    console.log(`Triggering download for ${filename} (${blob.size} bytes)`);
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.style.display = 'none';
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    
    // Trigger click
    a.click();
    
    // Cleanup with delay to ensure browser handles the download request
    setTimeout(() => {
      window.URL.revokeObjectURL(url);
      if (document.body.contains(a)) {
        document.body.removeChild(a);
      }
    }, 1000);
  };

  const handleExecuteSplit = async (
    file: File, 
    mode: 'all_pages' | 'custom_cuts', 
    cutPoints: number[]
  ) => {
    setStatus({ message: `Đang chuẩn bị tách tệp: ${file.name}...`, type: 'loading' });
    try {
      const pdfDoc = await loadResilientPdfDocument(file, (msg) =>
        setStatus({ message: msg, type: 'loading' })
      );
      const totalPages = pdfDoc.getPageCount();
      const baseName = file.name.replace(/\.pdf$/i, '');

      if (mode === 'all_pages') {
        const zip = new JSZip();
        const padding = totalPages.toString().length;
        for (let i = 0; i < totalPages; i++) {
          setStatus({ message: `Đang trích xuất trang ${i + 1}/${totalPages}...`, type: 'loading' });
          const newPdf = await PDFDocument.create();
          let page;
          try {
            [page] = await newPdf.copyPages(pdfDoc, [i]);
          } catch {
            [page] = await copyPagesResilient(newPdf, file, [i]);
          }
          newPdf.addPage(page);
          const pdfBytes = await newPdf.save();
          const pageStr = (i + 1).toString().padStart(padding, '0');
          zip.file(`${baseName}_page_${pageStr}.pdf`, pdfBytes);
        }
        setStatus({ message: 'Đang tạo tệp nén ZIP...', type: 'loading' });
        const zipBlob = await zip.generateAsync({ type: 'blob' });
        downloadBlob(zipBlob, `${baseName}_split_all_pages.zip`);
        setStatus({ message: `✅ Đã tách toàn bộ ${totalPages} trang thành công!`, type: 'success' });
      } else {
        // Custom cuts
        const sortedCuts = [...cutPoints].sort((a, b) => a - b);
        const parts: { partIndex: number; startPage: number; endPage: number }[] = [];
        let currentStart = 1;

        sortedCuts.forEach((cut, idx) => {
          if (cut >= currentStart && cut <= totalPages) {
            parts.push({
              partIndex: idx + 1,
              startPage: currentStart,
              endPage: cut,
            });
            currentStart = cut + 1;
          }
        });

        if (currentStart <= totalPages) {
          parts.push({
            partIndex: parts.length + 1,
            startPage: currentStart,
            endPage: totalPages,
          });
        }

        if (parts.length === 1) {
          const subDoc = await PDFDocument.create();
          let copiedPages;
          try {
            copiedPages = await subDoc.copyPages(pdfDoc, pdfDoc.getPageIndices());
          } catch {
            copiedPages = await copyPagesResilient(subDoc, file, null);
          }
          copiedPages.forEach(p => subDoc.addPage(p));
          const pdfBytes = await subDoc.save();
          downloadBlob(new Blob([pdfBytes], { type: 'application/pdf' }), `${baseName}_part1.pdf`);
          setStatus({ message: '✅ Đã lưu tệp PDF thành công!', type: 'success' });
        } else {
          const zip = new JSZip();
          for (let pIdx = 0; pIdx < parts.length; pIdx++) {
            const part = parts[pIdx];
            setStatus({ message: `Đang trích xuất Phần ${part.partIndex}/${parts.length} (Trang ${part.startPage}-${part.endPage})...`, type: 'loading' });
            const subDoc = await PDFDocument.create();
            const pageIndices: number[] = [];
            for (let p = part.startPage - 1; p <= part.endPage - 1; p++) {
              pageIndices.push(p);
            }
            let copiedPages;
            try {
              copiedPages = await subDoc.copyPages(pdfDoc, pageIndices);
            } catch {
              copiedPages = await copyPagesResilient(subDoc, file, pageIndices);
            }
            copiedPages.forEach(p => subDoc.addPage(p));
            const pdfBytes = await subDoc.save();
            const partFileName = `${baseName}_part_${part.partIndex}_pages_${part.startPage}-${part.endPage}.pdf`;
            zip.file(partFileName, pdfBytes);
          }
          setStatus({ message: 'Đang tạo tệp nén ZIP...', type: 'loading' });
          const zipBlob = await zip.generateAsync({ type: 'blob' });
          downloadBlob(zipBlob, `${baseName}_split_${parts.length}_parts.zip`);
          setStatus({ message: `✅ Đã tách thành ${parts.length} tệp PDF thành công!`, type: 'success' });
        }
      }
    } catch (err: any) {
      console.error(err);
      setStatus({ message: `❌ Lỗi khi tách PDF: ${err.message || 'Không xác định'}`, type: 'error' });
    }
  };

  const handleExecuteRotateImages = async (items: { file: File; angle: number }[]) => {
    if (items.length === 0) return;
    setStatus({ message: 'Đang chuẩn bị xoay ảnh giữ nguyên chất lượng gốc...', type: 'loading' });

    try {
      const results: { blob: Blob; filename: string }[] = [];
      const usedNames = new Set<string>();

      const getUniqueFilename = (desired: string) => {
        if (!usedNames.has(desired)) {
          usedNames.add(desired);
          return desired;
        }
        const dotIdx = desired.lastIndexOf('.');
        const stem = dotIdx > 0 ? desired.slice(0, dotIdx) : desired;
        const ext = dotIdx > 0 ? desired.slice(dotIdx) : '';
        let counter = 2;
        while (usedNames.has(`${stem}_${counter}${ext}`)) {
          counter++;
        }
        const unique = `${stem}_${counter}${ext}`;
        usedNames.add(unique);
        return unique;
      };

      for (let i = 0; i < items.length; i++) {
        const { file, angle } = items[i];
        const normAngle = ((angle % 360) + 360) % 360;
        setStatus({
          message: `Đang xoay ảnh ${i + 1}/${items.length}: ${file.name}...`,
          type: 'loading',
        });

        if (normAngle === 0) {
          results.push({
            blob: file,
            filename: getUniqueFilename(file.name),
          });
          continue;
        }

        const rotated = await rotateImagePreserveOriginal(file, normAngle);
        if (!rotated.blob || rotated.blob.size === 0 || !rotated.blob.type.startsWith('image/')) {
          throw new Error(`Tệp ảnh đầu ra không hợp lệ cho: ${file.name}`);
        }

        const baseName = file.name.replace(/\.[^/.]+$/, '');
        const outFilename = getUniqueFilename(`${baseName}_rotated.${rotated.extension}`);

        results.push({
          blob: rotated.blob,
          filename: outFilename,
        });
      }

      if (results.length === 1) {
        downloadBlob(results[0].blob, results[0].filename);
      } else {
        setStatus({ message: 'Đang đóng gói tệp ZIP...', type: 'loading' });
        const zip = new JSZip();
        for (const res of results) {
          zip.file(res.filename, await res.blob.arrayBuffer());
        }
        const zipBlob = await zip.generateAsync({ type: 'blob' });
        downloadBlob(zipBlob, 'rotated_images.zip');
      }

      setStatus({
        message: `✅ Đã xoay ${results.length} ảnh thành công (giữ nguyên kích thước & chất lượng gốc)!`,
        type: 'success',
      });
    } catch (err: any) {
      console.error(err);
      setStatus({ message: `❌ ${err.message || 'Có lỗi xảy ra khi xoay ảnh.'}`, type: 'error' });
      throw err;
    }
  };

  const handleExecuteOrganizePdf = async ({
    sourceFiles,
    primaryFileName,
    pages,
    mode,
  }: {
    sourceFiles: Record<string, File>;
    primaryFileName: string;
    pages: OrganizePdfExecuteItem[];
    mode: 'save' | 'extract';
  }) => {
    if (pages.length === 0) {
      throw new Error(
        mode === 'extract'
          ? 'Vui lòng chọn ít nhất 1 trang để trích xuất.'
          : 'Cần giữ lại ít nhất 1 trang để lưu tệp PDF.'
      );
    }
    setStatus({
      message:
        mode === 'extract'
          ? `Đang trích xuất ${pages.length} trang PDF...`
          : `Đang xử lý và lưu tệp PDF (${pages.length} trang)...`,
      type: 'loading',
    });
    try {
      const outPdf = await PDFDocument.create();
      const indicesBySource = new Map<string, number[]>();
      for (const page of pages) {
        const list = indicesBySource.get(page.sourceFileId) || [];
        list.push(page.originalIndex);
        indicesBySource.set(page.sourceFileId, list);
      }

      const copiedBySource = new Map<string, any[]>();
      for (const [sourceFileId, indices] of indicesBySource.entries()) {
        const srcFile = sourceFiles[sourceFileId];
        if (!srcFile) {
          throw new Error('Không tìm thấy tệp PDF nguồn để xuất.');
        }
        const copied = await copyPagesResilient(outPdf, srcFile, indices, (msg) =>
          setStatus({ message: msg, type: 'loading' })
        );
        copiedBySource.set(sourceFileId, copied);
      }

      const cursorBySource = new Map<string, number>();
      for (const page of pages) {
        const cursor = cursorBySource.get(page.sourceFileId) || 0;
        const copiedList = copiedBySource.get(page.sourceFileId)!;
        const copiedPage = copiedList[cursor];
        cursorBySource.set(page.sourceFileId, cursor + 1);

        if (page.rotation !== 0) {
          const existingAngle = copiedPage.getRotation().angle || 0;
          copiedPage.setRotation(degrees((existingAngle + page.rotation) % 360));
        }
        outPdf.addPage(copiedPage);
      }

      const outBytes = await outPdf.save();
      const baseName = primaryFileName.replace(/\.pdf$/i, '');
      const suffix = mode === 'extract' ? 'extracted' : 'edited';
      downloadBlob(new Blob([outBytes], { type: 'application/pdf' }), `${baseName}_${suffix}.pdf`);
      setStatus({
        message:
          mode === 'extract'
            ? `✅ Đã trích xuất ${pages.length} trang PDF thành công!`
            : `✅ Đã xử lý tệp PDF thành công (${pages.length} trang)!`,
        type: 'success',
      });
    } catch (err: any) {
      console.error(err);
      setStatus({ message: `❌ ${err.message || 'Có lỗi xảy ra khi xử lý PDF.'}`, type: 'error' });
      throw err;
    }
  };

  const handleExecuteUnlockPdfs = async ({
    items,
    dpi,
  }: {
    items: UnlockPdfExecuteItem[];
    dpi: number;
  }) => {
    if (items.length === 0) return;
    setStatus({ message: 'Đang chuẩn bị giải mã PDF...', type: 'loading' });

    try {
      const results: { bytes: Uint8Array; filename: string; method: 'vector' | 'raster' }[] = [];
      const usedNames = new Set<string>();

      const getUniquePdfName = (desired: string) => {
        if (!usedNames.has(desired)) {
          usedNames.add(desired);
          return desired;
        }
        const stem = desired.replace(/\.pdf$/i, '');
        let counter = 2;
        while (usedNames.has(`${stem}_${counter}.pdf`)) {
          counter++;
        }
        const unique = `${stem}_${counter}.pdf`;
        usedNames.add(unique);
        return unique;
      };

      for (let i = 0; i < items.length; i++) {
        const { file, password } = items[i];
        setStatus({
          message: `Đang giải mã (${i + 1}/${items.length}): ${file.name}...`,
          type: 'loading',
        });

        const res = await unlockPdfFile(file, {
          password,
          dpi,
          onStatus: (msg) => setStatus({ message: msg, type: 'loading' }),
        });

        const baseName = file.name.replace(/\.pdf$/i, '');
        results.push({
          bytes: res.bytes,
          filename: getUniquePdfName(`${baseName}_unlocked.pdf`),
          method: res.method,
        });
      }

      if (results.length === 1) {
        downloadBlob(
          new Blob([results[0].bytes], { type: 'application/pdf' }),
          results[0].filename
        );
      } else {
        setStatus({ message: 'Đang nén các tệp PDF đã giải mã...', type: 'loading' });
        const zip = new JSZip();
        for (const r of results) {
          zip.file(r.filename, r.bytes);
        }
        const zipBlob = await zip.generateAsync({ type: 'blob' });
        downloadBlob(zipBlob, 'unlocked_pdfs.zip');
      }

      const allVector = results.every((r) => r.method === 'vector');
      setStatus({
        message: allVector
          ? `✅ Đã giải mã ${results.length} tệp PDF thành công (giữ nguyên định dạng vector gốc)!`
          : `✅ Đã giải mã ${results.length} tệp PDF thành công!`,
        type: 'success',
      });
    } catch (err: any) {
      console.error(err);
      setStatus({ message: `❌ ${err.message || 'Có lỗi xảy ra khi giải mã PDF.'}`, type: 'error' });
      throw err;
    }
  };

  const onDrop = (e: React.DragEvent, action: ToolAction) => {
    e.preventDefault();
    setIsDragging(null);
    if (action === 'MERGE_PDF') {
      const droppedPdfs = (Array.from(e.dataTransfer.files) as File[]).filter(f => f.name.toLowerCase().endsWith('.pdf'));
      if (droppedPdfs.length === 0 && e.dataTransfer.files.length > 0) {
        setStatus({ message: '❌ Vui lòng chỉ kéo thả tệp định dạng .pdf.', type: 'error' });
        return;
      }
      setToolInput({
        action: 'MERGE_PDF',
        files: droppedPdfs,
        quality: globalQuality,
        dpi: globalDpi,
        type: 'reorder',
      });
      return;
    }
    if (action === 'ORGANIZE_PDF') {
      const droppedPdfs = (Array.from(e.dataTransfer.files) as File[]).filter(f => f.name.toLowerCase().endsWith('.pdf'));
      if (droppedPdfs.length === 0 && e.dataTransfer.files.length > 0) {
        setStatus({ message: '❌ Vui lòng chỉ kéo thả tệp định dạng .pdf.', type: 'error' });
        return;
      }
      if (droppedPdfs.length > 0) {
        setOrganizePdfFile(droppedPdfs[0]);
        setOrganizePdfExtraFiles(droppedPdfs.slice(1));
        setShowOrganizePdfModal(true);
      }
      return;
    }
    if (action === 'UNLOCK_PDF') {
      const droppedPdfs = (Array.from(e.dataTransfer.files) as File[]).filter(f => f.name.toLowerCase().endsWith('.pdf'));
      if (droppedPdfs.length === 0 && e.dataTransfer.files.length > 0) {
        setStatus({ message: '❌ Vui lòng chỉ kéo thả tệp định dạng .pdf.', type: 'error' });
        return;
      }
      setUnlockPdfModalFiles(droppedPdfs);
      setShowUnlockPdfModal(true);
      return;
    }
    if (action === 'WORD_TO_PDF') {
      const droppedWords = (Array.from(e.dataTransfer.files) as File[]).filter(f => {
        const lower = f.name.toLowerCase();
        return lower.endsWith('.docx') || lower.endsWith('.doc');
      });
      if (droppedWords.length === 0 && e.dataTransfer.files.length > 0) {
        setStatus({ message: '❌ Vui lòng chỉ kéo thả tệp Word (.docx, .doc).', type: 'error' });
        return;
      }
      setWordToPdfModalFiles(droppedWords);
      setShowWordToPdfModal(true);
      return;
    }
    if (action === 'SPLIT_PDF') {
      const droppedPdfs = (Array.from(e.dataTransfer.files) as File[]).filter(f => f.name.toLowerCase().endsWith('.pdf'));
      if (droppedPdfs.length === 0 && e.dataTransfer.files.length > 0) {
        setStatus({ message: '❌ Vui lòng chỉ kéo thả tệp định dạng .pdf.', type: 'error' });
        return;
      }
      if (droppedPdfs.length > 0) {
        setSplitModalFile(droppedPdfs[0]);
        setShowSplitModal(true);
      }
      return;
    }
    if (action === 'ROTATE_IMAGE') {
      const droppedImages = (Array.from(e.dataTransfer.files) as File[]).filter(f =>
        f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|tiff?|jfif|heic|heif|avif)$/i.test(f.name)
      );
      if (droppedImages.length === 0 && e.dataTransfer.files.length > 0) {
        setStatus({ message: '❌ Vui lòng chỉ kéo thả tệp hình ảnh.', type: 'error' });
        return;
      }
      setRotateImageModalFiles(droppedImages);
      setShowRotateImageModal(true);
      return;
    }
    handleProcess(e.dataTransfer.files, action);
  };

  const onFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && activeTool) {
      handleProcess(e.target.files, activeTool);
      e.target.value = ''; // Reset to allow selecting the same file again
    }
  };

  return (
    <div className="min-h-screen bg-white text-slate-900 font-sans selection:bg-blue-100">
      {/* Menu Bar */}
      <div className="border-b border-slate-100 px-4 py-2 flex gap-6 text-sm text-slate-600 relative">
        <div 
          className="cursor-pointer hover:text-blue-600 transition-colors"
          onClick={() => setShowSupport(true)}
        >
          Thông tin
        </div>
      </div>

      {/* Header */}
      <header className="max-w-6xl mx-auto pt-12 pb-8 px-6 text-center">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6 }}
        >
          <div className="flex items-center justify-center gap-3 mb-4">
            <div className="w-12 h-12 bg-blue-600 rounded-2xl flex items-center justify-center shadow-lg shadow-blue-200">
              <Briefcase className="w-7 h-7 text-white" />
            </div>
            <h1 className="text-5xl font-extrabold tracking-tight text-slate-800">
              Brilliant<span className="text-blue-600 italic">Office</span> Tool
            </h1>
          </div>
          <p className="text-lg text-slate-500 max-w-2xl mx-auto">
            Bộ công cụ thông minh cho văn phòng
          </p>
          <p className="text-sm text-slate-400 mt-2 font-medium tracking-widest uppercase">V.2.0.6 • Cập nhật 16/12/2026 • Bản cây nhà lá vườn</p>
        </motion.div>
      </header>

      {/* Grid UI */}
      <main className="max-w-6xl mx-auto px-6 pb-24">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {TOOLS.map((tool, index) => (
            <motion.div
              key={tool.id}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: index * 0.05 }}
              onDragOver={(e) => { e.preventDefault(); setIsDragging(tool.id); }}
              onDragLeave={() => setIsDragging(null)}
              onDrop={(e) => onDrop(e, tool.id)}
              onClick={() => {
                if (tool.id === 'EXTRACT_TEXT_AI') {
                  window.open('https://ai.studio/apps/e8acfb7a-f587-425d-a822-0bbecfb2be30?fullscreenApplet=true', '_blank');
                } else if (tool.id === 'PHOTOPEA') {
                  window.open('https://www.photopea.com/', '_blank');
                } else if (tool.id === 'AUDIO_TO_TEXT') {
                  window.open('https://ai.studio/apps/d046bb29-3951-4c90-8ef4-df4d51fbb84f?fullscreenApplet=true', '_blank');
                } else if (tool.id === 'SDVN_PHOTO_EDIT') {
                  window.open('https://aistudio.google.com/app/apps/d798af97-ec18-4946-bce4-3b5b0e7d403e?showPreview=true&showAssistant=true&fullscreenApplet=true', '_blank');
                } else if (tool.id === 'MERGE_PDF') {
                  setToolInput({
                    action: 'MERGE_PDF',
                    files: [],
                    quality: globalQuality,
                    dpi: globalDpi,
                    type: 'reorder',
                  });
                } else if (tool.id === 'SPLIT_PDF') {
                  setSplitModalFile(null);
                  setShowSplitModal(true);
                } else if (tool.id === 'ORGANIZE_PDF') {
                  setOrganizePdfFile(null);
                  setOrganizePdfExtraFiles([]);
                  setShowOrganizePdfModal(true);
                } else if (tool.id === 'UNLOCK_PDF') {
                  setUnlockPdfModalFiles([]);
                  setShowUnlockPdfModal(true);
                } else if (tool.id === 'WORD_TO_PDF') {
                  setWordToPdfModalFiles([]);
                  setShowWordToPdfModal(true);
                } else if (tool.id === 'ROTATE_IMAGE') {
                  setRotateImageModalFiles([]);
                  setShowRotateImageModal(true);
                } else {
                  setActiveTool(tool.id);
                  fileInputRef.current?.click();
                }
              }}
              className={`group relative bg-[#F9F9F9] border border-slate-100 rounded-lg p-10 transition-all duration-300 cursor-pointer flex flex-col items-center text-center gap-6 hover:bg-white hover:shadow-lg hover:shadow-slate-200/50 ${
                isDragging === tool.id 
                  ? 'border-blue-500 bg-blue-50/50 scale-[1.02]' 
                  : ''
              }`}
            >
              <div className="transition-transform duration-300 group-hover:scale-110">
                {tool.icon}
              </div>
              
              <div>
                <h3 className="text-base font-bold text-slate-800 leading-tight">{tool.title}</h3>
              </div>

              {/* Hover Effect Ring */}
              <div className="absolute inset-0 rounded-lg ring-1 ring-inset ring-slate-900/5 group-hover:ring-slate-900/10 transition-all" />
            </motion.div>
          ))}
        </div>

        <div className="mt-12 text-center">
          <AnimatePresence mode="wait">
            {status && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                className={`inline-flex items-center gap-2 px-6 py-3 rounded-full text-sm font-bold ${
                  status.type === 'success' ? 'text-emerald-600' :
                  status.type === 'error' ? 'text-rose-600' :
                  status.type === 'loading' ? 'text-blue-600' :
                  'text-slate-600'
                }`}
              >
                {status.type === 'loading' && <Loader2 className="w-4 h-4 animate-spin" />}
                {status.message}
              </motion.div>
            )}
            {!status && (
              <div className="text-emerald-500 font-bold">Sẵn sàng!</div>
            )}
          </AnimatePresence>
        </div>
      </main>

      {/* Tool Input Modal */}
      <AnimatePresence>
        {toolInput && (
          <div className="fixed inset-0 z-[110] flex items-center justify-center p-6">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setToolInput(null)}
              className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className={`relative bg-white rounded-3xl shadow-2xl p-6 sm:p-7 w-full max-h-[85vh] flex flex-col ${toolInput.type === 'reorder' ? 'max-w-2xl' : 'max-w-md'}`}
            >
              <div className="flex items-start justify-between pb-3 border-b border-slate-100 flex-shrink-0">
                <div>
                  <h2 className="text-xl font-bold text-slate-800">
                    {toolInput.action === 'MERGE_PDF' ? 'Gộp nhiều tệp PDF (Merge PDF)' : TOOLS.find(t => t.id === toolInput.action)?.title}
                  </h2>
                  {toolInput.action === 'MERGE_PDF' && (
                    <p className="text-xs text-slate-500 mt-0.5">
                      Tải lên các tệp từ máy tính, sắp xếp thứ tự và gộp thành một file PDF duy nhất.
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setToolInput(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              
              <div className="flex-1 min-h-0 overflow-y-auto py-3.5 pr-1 space-y-4 custom-scrollbar">
                {(toolInput.type === 'settings' || ['IMG_TO_PDF', 'PDF_TO_IMG', 'COMPRESS_PDF', 'CONVERT_IMAGE', 'CHANGE_DPI'].includes(toolInput.action)) && (
                   <div className="space-y-5 bg-slate-50 p-5 sm:p-6 rounded-2xl border border-slate-100">
                      {['IMG_TO_PDF', 'PDF_TO_IMG', 'CONVERT_IMAGE', 'CHANGE_DPI'].includes(toolInput.action) && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={!!toolInput.preserveOriginal}
                          onClick={() =>
                            setToolInput({
                              ...toolInput,
                              preserveOriginal: !toolInput.preserveOriginal,
                            })
                          }
                          className={`w-full flex items-start justify-between gap-3 p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                            toolInput.preserveOriginal
                              ? 'bg-emerald-50 border-emerald-400 shadow-xs'
                              : 'bg-white border-slate-200 hover:border-blue-300'
                          }`}
                        >
                          <div className="flex items-start gap-2.5 min-w-0">
                            <div
                              className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5 ${
                                toolInput.preserveOriginal
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-slate-100 text-slate-500'
                              }`}
                            >
                              <ShieldCheck className="w-4 h-4" />
                            </div>
                            <div className="min-w-0">
                              <div
                                className={`text-xs font-bold ${
                                  toolInput.preserveOriginal ? 'text-emerald-900' : 'text-slate-800'
                                }`}
                              >
                                Giữ nguyên chất lượng gốc
                              </div>
                              <p
                                className={`text-[11px] leading-snug mt-0.5 ${
                                  toolInput.preserveOriginal ? 'text-emerald-700' : 'text-slate-500'
                                }`}
                              >
                                {toolInput.action === 'IMG_TO_PDF'
                                  ? 'Nhúng trực tiếp dữ liệu ảnh gốc (JPG/PNG) vào PDF, không nén lại và giữ nguyên pixel & DPI gốc.'
                                  : toolInput.action === 'PDF_TO_IMG'
                                    ? 'Xuất ảnh định dạng PNG không nén mất dữ liệu (lossless), giữ trọn độ sắc nét chữ và hình.'
                                    : toolInput.action === 'CONVERT_IMAGE'
                                      ? 'Giữ nguyên kích thước pixel, DPI gốc và chất lượng tối đa (PNG không nén mất dữ liệu).'
                                      : 'Giữ nguyên điểm ảnh gốc cho hình ảnh và xuất không nén mất dữ liệu cho PDF.'}
                              </p>
                            </div>
                          </div>
                          <div
                            className={`w-10 h-6 rounded-full p-0.5 transition-colors flex-shrink-0 mt-1 ${
                              toolInput.preserveOriginal ? 'bg-emerald-600' : 'bg-slate-300'
                            }`}
                          >
                            <div
                              className={`w-5 h-5 rounded-full bg-white shadow-xs transition-transform ${
                                toolInput.preserveOriginal ? 'translate-x-4' : 'translate-x-0'
                              }`}
                            />
                          </div>
                        </button>
                      )}

                      {['IMG_TO_PDF', 'PDF_TO_IMG', 'COMPRESS_PDF', 'CONVERT_IMAGE'].includes(toolInput.action) && !toolInput.preserveOriginal && (
                        <div className="space-y-3">
                          <label className="text-xs font-bold text-slate-500 uppercase tracking-wider flex justify-between">
                            Chất lượng nén: <span className="text-blue-600">{toolInput.quality}%</span>
                          </label>
                          <input 
                            type="range" 
                            min="10" 
                            max="100" 
                            value={toolInput.quality} 
                            onChange={(e) => setToolInput({ ...toolInput, quality: parseInt(e.target.value) })}
                            className="w-full h-2 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-blue-600"
                          />
                        </div>
                      )}

                      {['IMG_TO_PDF', 'PDF_TO_IMG', 'COMPRESS_PDF', 'CONVERT_IMAGE', 'CHANGE_DPI'].includes(toolInput.action) &&
                        (!toolInput.preserveOriginal || toolInput.action === 'PDF_TO_IMG' || toolInput.action === 'CHANGE_DPI') && (
                        <div className="space-y-3">
                          <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                            Độ phân giải (DPI)
                          </label>
                          <div className="grid grid-cols-5 gap-2">
                            {[72, 96, 150, 300, 600].map(d => (
                              <button
                                key={d}
                                onClick={() => setToolInput({ ...toolInput, dpi: d, value: toolInput.action === 'CHANGE_DPI' ? d.toString() : toolInput.value })}
                                className={`py-2 rounded-lg text-[10px] font-bold transition-all border ${
                                  toolInput.dpi === d 
                                    ? 'bg-blue-600 text-white border-blue-600 shadow-md' 
                                    : 'bg-white text-slate-600 border-slate-100 hover:border-blue-200'
                                }`}
                              >
                                {d}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      
                      {toolInput.action === 'CONVERT_IMAGE' && toolInput.options && (
                        <div className="space-y-3">
                           <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Định dạng đầu ra</label>
                           <div className="grid grid-cols-2 gap-2">
                             {toolInput.options.map(opt => (
                               <button
                                 key={opt.value}
                                 onClick={() => setToolInput({...toolInput, value: opt.value})}
                                 className={`py-2 rounded-lg text-xs font-bold transition-all border ${
                                   toolInput.value === opt.value
                                     ? 'bg-blue-600 text-white border-blue-600'
                                     : 'bg-white text-slate-600 border-slate-100'
                                 }`}
                               >
                                 {opt.label}
                               </button>
                             ))}
                           </div>
                        </div>
                      )}
                   </div>
                )}

                {toolInput.type === 'text' ? (
                  <div>
                    <label className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 block">
                      Nhập số trang (ví dụ: 1, 2-4, 6)
                    </label>
                    <input
                      type="text"
                      autoFocus
                      value={toolInput.value}
                      onChange={(e) => setToolInput({ ...toolInput, value: e.target.value })}
                      onKeyDown={(e) => e.key === 'Enter' && handleProcess(toolInput.files, toolInput.action)}
                      className="w-full px-4 py-3 bg-slate-50 border border-slate-100 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                      placeholder="1, 2, 3..."
                    />
                  </div>
                ) : toolInput.type === 'reorder' ? (
                  <div className="space-y-4">
                    {/* Hidden input to pick more files from any folder on PC */}
                    <input
                      ref={mergeFileInputRef}
                      type="file"
                      multiple
                      accept=".pdf"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                          const added = (Array.from(e.target.files) as File[]).filter(f => f.name.toLowerCase().endsWith('.pdf'));
                          if (added.length === 0) {
                            setStatus({ message: '❌ Chỉ hỗ trợ tệp định dạng .pdf', type: 'error' });
                            return;
                          }
                          const current = (Array.from(toolInput.files) as File[]);
                          setToolInput({
                            ...toolInput,
                            files: [...current, ...added]
                          });
                          e.target.value = '';
                        }
                      }}
                    />

                    {/* Upload / Drag & Drop Zone */}
                    {(Array.from(toolInput.files) as File[]).length === 0 ? (
                      <div
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsDragOverMergeModal(true);
                        }}
                        onDragLeave={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsDragOverMergeModal(false);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsDragOverMergeModal(false);
                          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                            const added = (Array.from(e.dataTransfer.files) as File[]).filter(f => f.name.toLowerCase().endsWith('.pdf'));
                            if (added.length === 0) {
                              setStatus({ message: '❌ Vui lòng chỉ kéo thả tệp định dạng .pdf', type: 'error' });
                              return;
                            }
                            const current = (Array.from(toolInput.files) as File[]);
                            setToolInput({
                              ...toolInput,
                              files: [...current, ...added]
                            });
                          }
                        }}
                        onClick={() => mergeFileInputRef.current?.click()}
                        className={`border-2 border-dashed rounded-2xl p-6 text-center cursor-pointer transition-all flex flex-col items-center justify-center gap-2 ${
                          isDragOverMergeModal
                            ? 'border-blue-500 bg-blue-50/70 scale-[1.01]'
                            : 'border-slate-200 bg-slate-50/70 hover:bg-slate-50 hover:border-blue-400'
                        }`}
                      >
                        <div className="w-10 h-10 rounded-xl bg-blue-100 text-blue-600 flex items-center justify-center">
                          <Upload className="w-5 h-5" />
                        </div>
                        <div>
                          <p className="text-sm font-bold text-slate-800">
                            Bấm để tải lên PDF từ máy tính hoặc kéo thả tệp vào đây
                          </p>
                          <p className="text-xs text-slate-500 mt-0.5">
                            Có thể chọn nhiều lần từ nhiều thư mục khác nhau (Desktop, Downloads,...)
                          </p>
                        </div>
                        <div className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 text-white rounded-lg text-xs font-semibold shadow-sm hover:bg-blue-700 transition-colors mt-1">
                          <Plus className="w-3.5 h-3.5" />
                          <span>Chọn tệp PDF</span>
                        </div>
                      </div>
                    ) : (
                      <div
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsDragOverMergeModal(true);
                        }}
                        onDragLeave={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsDragOverMergeModal(false);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsDragOverMergeModal(false);
                          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                            const added = (Array.from(e.dataTransfer.files) as File[]).filter(f => f.name.toLowerCase().endsWith('.pdf'));
                            if (added.length === 0) {
                              setStatus({ message: '❌ Vui lòng chỉ kéo thả tệp định dạng .pdf', type: 'error' });
                              return;
                            }
                            const current = (Array.from(toolInput.files) as File[]);
                            setToolInput({
                              ...toolInput,
                              files: [...current, ...added]
                            });
                          }
                        }}
                        onClick={() => mergeFileInputRef.current?.click()}
                        className={`border-2 border-dashed rounded-xl p-3 bg-slate-50/80 hover:bg-blue-50/50 hover:border-blue-400 transition-all flex items-center justify-between gap-3 cursor-pointer ${
                          isDragOverMergeModal ? 'border-blue-500 bg-blue-50/70 scale-[1.01]' : 'border-slate-200'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-blue-100 text-blue-600 flex items-center justify-center flex-shrink-0">
                            <Upload className="w-4 h-4" />
                          </div>
                          <div className="truncate">
                            <p className="text-xs font-bold text-slate-800 truncate">
                              Kéo thả thêm tệp PDF vào đây hoặc bấm để chọn
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">
                              Có thể tải thêm từ các thư mục khác nhau trên máy tính
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="flex-shrink-0 inline-flex items-center gap-1 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-semibold shadow-sm hover:bg-blue-700 transition-colors"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Thêm tệp</span>
                        </button>
                      </div>
                    )}

                    {/* File list header */}
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                        Danh sách tệp ({(Array.from(toolInput.files) as File[]).length} tệp)
                        {(Array.from(toolInput.files) as File[]).length > 0 && (
                          <span className="text-slate-400 font-normal ml-2">
                            • Tổng: {formatBytes((Array.from(toolInput.files) as File[]).reduce((acc, f) => acc + f.size, 0))}
                          </span>
                        )}
                      </span>
                      {(Array.from(toolInput.files) as File[]).length > 0 && (
                        <button
                          type="button"
                          onClick={() => setToolInput({ ...toolInput, files: [] })}
                          className="text-xs text-rose-500 hover:text-rose-700 font-semibold hover:underline"
                        >
                          Xóa tất cả
                        </button>
                      )}
                    </div>

                    {/* File list items */}
                    {(Array.from(toolInput.files) as File[]).length === 0 ? (
                      <div className="py-8 text-center text-slate-400 text-xs bg-slate-50 rounded-xl border border-slate-100">
                        Chưa có tệp nào được chọn. Hãy bấm vào khung trên hoặc kéo thả tệp PDF vào để bắt đầu.
                      </div>
                    ) : (
                      <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                        <Reorder.Group
                          axis="y"
                          values={Array.from(toolInput.files) as File[]}
                          onReorder={(newFiles) => setToolInput({ ...toolInput, files: newFiles })}
                          className="space-y-2 p-0.5"
                        >
                          {(Array.from(toolInput.files) as File[]).map((file, idx) => (
                            <Reorder.Item
                              key={`${file.name}-${file.size}-${file.lastModified}-${idx}`}
                              value={file}
                              className="flex items-center gap-2.5 p-2.5 bg-white border border-slate-200 rounded-xl group cursor-grab active:cursor-grabbing hover:border-blue-400 hover:shadow-sm transition-all select-none"
                            >
                              <div className="flex items-center gap-1.5 flex-shrink-0">
                                <GripVertical className="w-4 h-4 text-slate-300 group-hover:text-blue-500" />
                                <span className="w-6 h-6 rounded-lg bg-blue-50 text-blue-700 font-bold text-xs flex items-center justify-center">
                                  {idx + 1}
                                </span>
                              </div>

                              <div className="w-7 h-7 rounded-lg bg-red-50 text-red-600 flex items-center justify-center flex-shrink-0">
                                <FileText className="w-4 h-4" />
                              </div>

                              <div className="flex-1 min-w-0">
                                <p className="text-xs font-semibold text-slate-800 truncate" title={file.name}>
                                  {file.name}
                                </p>
                                <p className="text-[10px] text-slate-400">
                                  {formatBytes(file.size)}
                                </p>
                              </div>

                              <div className="flex items-center gap-1 flex-shrink-0">
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    moveFile(idx, idx - 1);
                                  }}
                                  title="Di chuyển lên trên"
                                  className="p-1 hover:bg-slate-100 rounded-lg text-slate-400 hover:text-slate-700 disabled:opacity-20 disabled:hover:bg-transparent transition-all"
                                >
                                  <ArrowUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === (Array.from(toolInput.files) as File[]).length - 1}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    moveFile(idx, idx + 1);
                                  }}
                                  title="Di chuyển xuống dưới"
                                  className="p-1 hover:bg-slate-100 rounded-lg text-slate-400 hover:text-slate-700 disabled:opacity-20 disabled:hover:bg-transparent transition-all"
                                >
                                  <ArrowDown className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const current = Array.from(toolInput.files) as File[];
                                    const newFiles = current.filter((_, i) => i !== idx);
                                    setToolInput({ ...toolInput, files: newFiles });
                                  }}
                                  title="Xóa tệp này"
                                  className="p-1 hover:bg-rose-50 rounded-lg text-slate-400 hover:text-rose-600 transition-all ml-0.5"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </Reorder.Item>
                          ))}
                        </Reorder.Group>
                      </div>
                    )}

                    <p className="text-[11px] text-slate-400 italic">
                      * Thứ tự các tệp từ trên xuống dưới chính là thứ tự ghép trang trong file hoàn chỉnh.
                    </p>
                  </div>
                ) : toolInput.type === 'select' ? (
                  <div className="grid grid-cols-2 gap-3">
                    {toolInput.options?.map(opt => (
                      <button
                        key={opt.value}
                        onClick={() => {
                          setToolInput({ ...toolInput, value: opt.value });
                          handleProcess(toolInput.files, toolInput.action, { value: opt.value });
                        }}
                        className={`py-4 rounded-xl font-bold transition-all border ${
                          toolInput.value === opt.value 
                            ? 'bg-blue-600 text-white border-blue-600 shadow-lg shadow-blue-200' 
                            : 'bg-slate-50 text-slate-600 border-slate-100 hover:bg-slate-100'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                ) : toolInput.type === 'rotate' ? (
                  <div className="space-y-5">
                    <div className="bg-slate-50 p-3 rounded-xl border border-slate-100 flex items-center justify-between text-xs text-slate-600">
                      <span className="font-semibold truncate max-w-[260px]">
                        {(Array.from(toolInput.files) as File[]).length === 1 
                          ? (Array.from(toolInput.files) as File[])[0]?.name 
                          : `${(Array.from(toolInput.files) as File[]).length} tệp PDF đã chọn`}
                      </span>
                      <span className="bg-blue-100 text-blue-700 px-2 py-0.5 rounded font-bold">PDF</span>
                    </div>

                    <div className="space-y-2">
                      <label className="text-xs font-bold text-slate-500 uppercase tracking-wider block">
                        Góc xoay
                      </label>
                      <div className="grid grid-cols-3 gap-2">
                        {[
                          { angle: 90, label: '90° Phải (CW)', icon: <RotateCw className="w-5 h-5" /> },
                          { angle: 180, label: '180° Đảo ngược', icon: <RotateCw className="w-5 h-5 rotate-180" /> },
                          { angle: 270, label: '90° Trái (CCW)', icon: <RotateCcw className="w-5 h-5" /> },
                        ].map((item) => (
                          <button
                            key={item.angle}
                            type="button"
                            onClick={() => setToolInput({ ...toolInput, rotateAngle: item.angle })}
                            className={`p-3 rounded-xl flex flex-col items-center justify-center gap-1.5 border transition-all ${
                              (toolInput.rotateAngle ?? 90) === item.angle
                                ? 'bg-blue-600 text-white border-blue-600 shadow-md shadow-blue-200'
                                : 'bg-white text-slate-700 border-slate-200 hover:border-blue-300'
                            }`}
                          >
                            {item.icon}
                            <span className="text-[11px] font-bold text-center leading-tight">{item.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label className="text-xs font-bold text-slate-500 uppercase tracking-wider block">
                        Phạm vi trang áp dụng
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        {[
                          { id: 'all', label: 'Tất cả các trang' },
                          { id: 'odd', label: 'Chỉ trang lẻ (1, 3, 5...)' },
                          { id: 'even', label: 'Chỉ trang chẵn (2, 4, 6...)' },
                          { id: 'custom', label: 'Tùy chọn số trang' },
                        ].map((scopeItem) => (
                          <button
                            key={scopeItem.id}
                            type="button"
                            onClick={() => setToolInput({ ...toolInput, rotateScope: scopeItem.id as any })}
                            className={`py-2 px-3 rounded-xl text-xs font-bold border transition-all text-center ${
                              (toolInput.rotateScope ?? 'all') === scopeItem.id
                                ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                                : 'bg-white text-slate-600 border-slate-200 hover:border-blue-200'
                            }`}
                          >
                            {scopeItem.label}
                          </button>
                        ))}
                      </div>

                      {toolInput.rotateScope === 'custom' && (
                        <div className="pt-2">
                          <label className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1.5 block">
                            Nhập số trang (ví dụ: 1, 3, 5-8)
                          </label>
                          <input
                            type="text"
                            autoFocus
                            value={toolInput.customPages ?? ''}
                            onChange={(e) => setToolInput({ ...toolInput, customPages: e.target.value })}
                            onKeyDown={(e) => e.key === 'Enter' && handleProcess(toolInput.files, toolInput.action)}
                            className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all text-sm"
                            placeholder="1, 3, 5-8..."
                          />
                        </div>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Pinned Sticky Footer */}
              <div className="flex gap-3 pt-3.5 border-t border-slate-100 flex-shrink-0 bg-white mt-1">
                <button
                  type="button"
                  onClick={() => setToolInput(null)}
                  className="flex-1 px-6 py-3 border border-slate-200 rounded-xl font-bold text-slate-600 hover:bg-slate-50 transition-colors"
                >
                  Hủy
                </button>
                {(toolInput.type === 'text' || toolInput.type === 'reorder' || toolInput.type === 'select' || toolInput.type === 'settings' || toolInput.type === 'rotate') && (
                  <button
                    type="button"
                    disabled={toolInput.type === 'reorder' && (Array.from(toolInput.files) as File[]).length < 2}
                    onClick={() => {
                      if (toolInput.type === 'reorder') {
                        const filesArr = Array.from(toolInput.files) as File[];
                        if (filesArr.length < 2) {
                          setStatus({ message: '❌ Cần ít nhất 2 tệp PDF để gộp.', type: 'error' });
                          return;
                        }
                        handleProcess(filesArr, toolInput.action, { value: 'confirmed' });
                      } else {
                        handleProcess(toolInput.files, toolInput.action);
                      }
                    }}
                    className={`flex-1 px-6 py-3 rounded-xl font-bold transition-all ${
                      toolInput.type === 'reorder' && (Array.from(toolInput.files) as File[]).length < 2
                        ? 'bg-slate-200 text-slate-400 cursor-not-allowed shadow-none'
                        : 'bg-blue-600 text-white hover:bg-blue-700 shadow-lg shadow-blue-200'
                    }`}
                  >
                    {toolInput.type === 'reorder' 
                      ? ((Array.from(toolInput.files) as File[]).length >= 2 
                          ? `Tiến hành Gộp (${(Array.from(toolInput.files) as File[]).length} tệp)` 
                          : ((Array.from(toolInput.files) as File[]).length === 0 ? 'Chưa chọn tệp PDF' : 'Cần ít nhất 2 tệp để gộp'))
                      : toolInput.type === 'rotate' 
                      ? 'Tiến hành Xoay' 
                      : 'Xác nhận'}
                  </button>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Support Modal */}
      <AnimatePresence>
        {showSupport && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-6">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowSupport(false)}
              className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative bg-white rounded-3xl shadow-2xl p-8 max-w-md w-full overflow-hidden"
            >
              <button 
                onClick={() => setShowSupport(false)}
                className="absolute top-6 right-6 text-slate-400 hover:text-slate-600 transition-colors"
              >
                <X className="w-6 h-6" />
              </button>

              <div className="flex flex-col items-center text-center gap-6">
                <div className="w-16 h-16 bg-blue-50 rounded-2xl flex items-center justify-center">
                  <Info className="w-8 h-8 text-blue-600" />
                </div>
                
                <div>
                  <h2 className="text-2xl font-bold text-slate-800 mb-2">Góc thông tin nho nhỏ</h2>
                  <p className="text-slate-500 leading-relaxed text-sm">
                    Chào bạn đã ghé chơi với <strong>Brilliant Office Tool</strong>!
                    Bộ đồ nghề nho nhỏ này ra đời chỉ để giúp anh em văn phòng đỡ phải mở 7749 trang web cắt ghép PDF, xoay ảnh — xài vừa đủ dùng, giản dị và chạy thẳng trên trình duyệt cho nhẹ máy.
                  </p>
                </div>

                <div className="w-full space-y-3">
                  <div className="bg-slate-50 p-4 rounded-xl text-left">
                    <div className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">Người gõ phím</div>
                    <div className="text-slate-700 font-bold">Brillian Pham <span className="font-normal text-slate-500 text-sm">• Dân văn phòng thích vọc</span></div>
                  </div>
                  <div className="bg-slate-50 p-4 rounded-xl text-left">
                    <div className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">Phiên bản</div>
                    <div className="text-slate-700 font-bold">V.2.0.6 - Bản cây nhà lá vườn</div>
                    <div className="text-xs text-slate-500 mt-1">Ngày phát hành: 16/12/2026</div>
                  </div>
                  <a 
                    href="https://fb.com/minhtri.pham.1997" 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="flex items-center gap-3 bg-blue-50 p-4 rounded-xl text-left hover:bg-blue-100 transition-colors group"
                  >
                    <div className="w-10 h-10 bg-blue-600 rounded-lg flex items-center justify-center text-white group-hover:scale-110 transition-transform">
                      <Facebook className="w-6 h-6" />
                    </div>
                    <div>
                      <div className="text-xs font-bold text-blue-400 uppercase tracking-wider mb-0.5">Facebook (Báo lỗi / Tám chuyện)</div>
                      <div className="text-blue-700 font-bold">minhtri.pham.1997</div>
                    </div>
                  </a>
                </div>

                <button 
                  onClick={() => setShowSupport(false)}
                  className="w-full bg-slate-900 text-white py-4 rounded-xl font-bold hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  Okila, làm việc tiếp thôi!
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Interactive Split PDF Modal */}
      <AnimatePresence>
        {showSplitModal && (
          <PdfSplitModal
            initialFile={splitModalFile}
            onClose={() => {
              setShowSplitModal(false);
              setSplitModalFile(null);
            }}
            onExecuteSplit={handleExecuteSplit}
          />
        )}
      </AnimatePresence>

      {/* Interactive Rotate Image Modal (Preserve original size & quality) */}
      <AnimatePresence>
        {showRotateImageModal && (
          <ImageRotateModal
            initialFiles={rotateImageModalFiles}
            onClose={() => {
              setShowRotateImageModal(false);
              setRotateImageModalFiles([]);
            }}
            onExecuteRotate={handleExecuteRotateImages}
          />
        )}
      </AnimatePresence>

      {/* Interactive Organize PDF Modal (Reorder, Rotate, Delete, Extract, Insert) */}
      <AnimatePresence>
        {showOrganizePdfModal && (
          <PdfOrganizeModal
            initialFile={organizePdfFile}
            initialExtraFiles={organizePdfExtraFiles}
            onClose={() => {
              setShowOrganizePdfModal(false);
              setOrganizePdfFile(null);
              setOrganizePdfExtraFiles([]);
            }}
            onExecuteOrganize={handleExecuteOrganizePdf}
          />
        )}
      </AnimatePresence>

      {/* Interactive Unlock / Decrypt PDF Modal */}
      <AnimatePresence>
        {showUnlockPdfModal && (
          <PdfUnlockModal
            initialFiles={unlockPdfModalFiles}
            onClose={() => {
              setShowUnlockPdfModal(false);
              setUnlockPdfModalFiles([]);
            }}
            onExecuteUnlock={handleExecuteUnlockPdfs}
          />
        )}
      </AnimatePresence>

      {/* Interactive Word to PDF Modal (docx-preview Live Preview + html2pdf.js scale:2 A4) */}
      <AnimatePresence>
        {showWordToPdfModal && (
          <WordToPdfModal
            initialFiles={wordToPdfModalFiles}
            onClose={() => {
              setShowWordToPdfModal(false);
              setWordToPdfModalFiles([]);
            }}
          />
        )}
      </AnimatePresence>

      {/* Hidden File Input */}
      <input 
        type="file" 
        ref={fileInputRef}
        className="hidden"
        multiple={activeTool ? TOOLS.find(t => t.id === activeTool)?.multiple : false}
        accept={activeTool ? TOOLS.find(t => t.id === activeTool)?.accept : '*'}
        onChange={onFileSelect}
      />
    </div>
  );
}
