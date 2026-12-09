import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, PDFPage } from '@cantoo/pdf-lib';

async function toArrayBuffer(fileOrBuffer: File | ArrayBuffer): Promise<ArrayBuffer> {
  return fileOrBuffer instanceof ArrayBuffer ? fileOrBuffer : await fileOrBuffer.arrayBuffer();
}

function isPasswordError(err: unknown): boolean {
  const anyErr = err as { name?: string; message?: string };
  const msg = (anyErr?.message || '').toLowerCase();
  return (
    anyErr?.name === 'PasswordException' ||
    msg.includes('password') ||
    msg.includes('encrypted')
  );
}

function isWrongPasswordMessage(err: unknown): boolean {
  const msg = ((err as { message?: string })?.message || '').toLowerCase();
  return msg.includes('password incorrect') || msg.includes('incorrect password');
}

async function openWithPdfJs(buffer: ArrayBuffer, password?: string) {
  try {
    const data = new Uint8Array(buffer.slice(0));
    return await pdfjsLib.getDocument({
      data,
      password: password || undefined,
    }).promise;
  } catch (err) {
    if (isPasswordError(err)) {
      if (password && password.length > 0) {
        throw new Error('Mật khẩu mở tệp PDF không chính xác. Vui lòng kiểm tra lại.');
      }
      throw new Error(
        'Tệp PDF được bảo vệ bằng mật khẩu mở tệp. Vui lòng gỡ mật khẩu trước khi xử lý.'
      );
    }
    throw err;
  }
}

/**
 * Tier 1 (Client-side 100% Vector Lossless): Load & decrypt via @cantoo/pdf-lib.
 * Supports unencrypted PDFs, owner/permission-locked PDFs (empty user password),
 * and user-password-protected PDFs (RC4-40/128, AES-128/256).
 */
async function tryVectorLoadWithCantoo(
  buffer: ArrayBuffer,
  password?: string
): Promise<PDFDocument> {
  let doc: PDFDocument;
  if (password && password.length > 0) {
    doc = await PDFDocument.load(buffer, { password });
  } else {
    try {
      doc = await PDFDocument.load(buffer);
    } catch (firstErr) {
      if (isPasswordError(firstErr)) {
        // Attempt empty user password (unlocks owner-locked / permission-restricted PDFs losslessly!)
        doc = await PDFDocument.load(buffer, { password: '' });
      } else {
        throw firstErr;
      }
    }
  }

  // Force full Catalog/Pages tree validation
  const pages = doc.getPages();
  if (pages.length === 0) {
    throw new Error('Không tìm thấy trang PDF hợp lệ.');
  }
  return doc;
}

/**
 * Tier 2 (Server Vector Fallback via Ghostscript): Repairs malformed XRef / exotic encryption
 * while keeping original vector text, fonts, and paths intact.
 */
async function tryServerVectorUnlock(
  buffer: ArrayBuffer,
  password?: string
): Promise<PDFDocument | null> {
  try {
    const formData = new FormData();
    formData.append('file', new Blob([buffer], { type: 'application/pdf' }), 'document.pdf');
    if (password) {
      formData.append('password', password);
    }

    const resp = await fetch('/api/unlock-pdf', {
      method: 'POST',
      body: formData,
    });

    if (resp.status === 401) {
      const errData = await resp.json().catch(() => ({}));
      throw new Error(errData.error || 'Mật khẩu mở tệp PDF không chính xác.');
    }
    if (!resp.ok) {
      return null;
    }

    const unlockedBuf = await resp.arrayBuffer();
    const doc = await PDFDocument.load(unlockedBuf);
    if (doc.getPages().length > 0) {
      return doc;
    }
    return null;
  } catch (err: any) {
    if (err?.message?.includes('Mật khẩu')) {
      throw err;
    }
    return null;
  }
}

function pickRenderDpi(pageCount: number): { dpi: number; quality: number } {
  if (pageCount <= 15) return { dpi: 200, quality: 0.88 };
  if (pageCount <= 40) return { dpi: 150, quality: 0.85 };
  return { dpi: 120, quality: 0.82 };
}

async function renderPageToJpegBytes(
  pdf: any,
  oneBasedPageNum: number,
  targetDpi: number,
  quality: number
): Promise<{ jpgBytes: Uint8Array; widthPt: number; heightPt: number }> {
  const page = await pdf.getPage(oneBasedPageNum);
  const baseViewport = page.getViewport({ scale: 1 });
  const widthPt = baseViewport.width;
  const heightPt = baseViewport.height;

  let scale = targetDpi / 72;
  const maxDimPx = 3500;
  const maxBasePt = Math.max(widthPt, heightPt, 1);
  if (maxBasePt * scale > maxDimPx) {
    scale = maxDimPx / maxBasePt;
  }

  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Không thể khởi tạo Canvas để xử lý trang PDF.');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport } as any).promise;

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', quality)
  );

  canvas.width = 0;
  canvas.height = 0;

  if (!blob) {
    throw new Error(`Không thể xuất dữ liệu ảnh cho trang ${oneBasedPageNum}.`);
  }

  return {
    jpgBytes: new Uint8Array(await blob.arrayBuffer()),
    widthPt,
    heightPt,
  };
}

/**
 * Tier 3 (Emergency Client-Side Fallback): Rebuilds pages via pdfjs-dist when both vector loaders fail.
 */
async function rebuildPdfPagesIntoDoc(
  outPdf: PDFDocument,
  buffer: ArrayBuffer,
  requestedIndices: number[] | null,
  options?: {
    password?: string;
    dpi?: number;
    onStatus?: (msg: string) => void;
  }
): Promise<PDFPage[]> {
  const pdf = await openWithPdfJs(buffer, options?.password);
  const totalPages = pdf.numPages;
  if (totalPages === 0) {
    return [];
  }

  const targetIndices =
    requestedIndices === null
      ? Array.from({ length: totalPages }, (_, i) => i)
      : requestedIndices.filter((idx) => idx >= 0 && idx < totalPages);

  if (targetIndices.length === 0) {
    return [];
  }

  const uniqueIndices = Array.from(new Set(targetIndices));
  const fallbackPick = pickRenderDpi(uniqueIndices.length);
  const dpi = options?.dpi ?? fallbackPick.dpi;
  const quality = dpi >= 300 ? 0.92 : dpi >= 200 ? 0.88 : fallbackPick.quality;

  const embeddedCache = new Map<
    number,
    { image: Awaited<ReturnType<PDFDocument['embedJpg']>>; widthPt: number; heightPt: number }
  >();

  for (let i = 0; i < uniqueIndices.length; i++) {
    const idx = uniqueIndices[i];
    options?.onStatus?.(
      `Đang xử lý dự phòng (${i + 1}/${uniqueIndices.length} trang)...`
    );
    const { jpgBytes, widthPt, heightPt } = await renderPageToJpegBytes(
      pdf,
      idx + 1,
      dpi,
      quality
    );
    const image = await outPdf.embedJpg(jpgBytes);
    embeddedCache.set(idx, { image, widthPt, heightPt });
  }

  const createdPages: PDFPage[] = [];
  for (const idx of targetIndices) {
    const entry = embeddedCache.get(idx);
    if (!entry) continue;
    const page = outPdf.addPage([entry.widthPt, entry.heightPt]);
    page.drawImage(entry.image, {
      x: 0,
      y: 0,
      width: entry.widthPt,
      height: entry.heightPt,
    });
    createdPages.push(page);
  }

  return createdPages;
}

/**
 * Loads a clean, unencrypted PDFDocument (vector-first: @cantoo/pdf-lib -> Ghostscript -> pdfjs-dist).
 */
export async function loadResilientPdfDocument(
  fileOrBuffer: File | ArrayBuffer,
  onStatus?: (msg: string) => void
): Promise<PDFDocument> {
  const buffer = await toArrayBuffer(fileOrBuffer);

  // Tier 1: @cantoo/pdf-lib (vector lossless, auto-decrypts owner-locked PDFs)
  try {
    return await tryVectorLoadWithCantoo(buffer);
  } catch (err) {
    console.warn('@cantoo/pdf-lib load failed, trying vector server recovery:', err);
  }

  // Tier 2: Ghostscript vector recovery (if backend available)
  onStatus?.('Đang khôi phục cấu trúc vector PDF...');
  const gsDoc = await tryServerVectorUnlock(buffer);
  if (gsDoc) {
    return gsDoc;
  }

  // Tier 3: Client-side pdfjs-dist fallback
  const rebuilt = await PDFDocument.create();
  await rebuildPdfPagesIntoDoc(rebuilt, buffer, null, { onStatus });
  return rebuilt;
}

/**
 * Copies 0-based page indices (or null for all pages) into `outPdf` with 100% vector preservation first.
 */
export async function copyPagesResilient(
  outPdf: PDFDocument,
  fileOrBuffer: File | ArrayBuffer,
  requestedIndices: number[] | null,
  onStatus?: (msg: string) => void
): Promise<PDFPage[]> {
  if (requestedIndices !== null && requestedIndices.length === 0) {
    return [];
  }

  const buffer = await toArrayBuffer(fileOrBuffer);

  const copyFromValidDoc = async (srcDoc: PDFDocument): Promise<PDFPage[]> => {
    const count = srcDoc.getPages().length;
    if (count === 0) throw new Error('Empty document');
    const validIndices =
      requestedIndices === null
        ? Array.from({ length: count }, (_, i) => i)
        : requestedIndices.filter((i) => i >= 0 && i < count);
    if (validIndices.length === 0) return [];
    return await outPdf.copyPages(srcDoc, validIndices);
  };

  // Tier 1: @cantoo/pdf-lib (vector lossless)
  try {
    const srcDoc = await tryVectorLoadWithCantoo(buffer);
    return await copyFromValidDoc(srcDoc);
  } catch (err) {
    console.warn('@cantoo/pdf-lib copyPages failed, trying vector server recovery:', err);
  }

  // Tier 2: Ghostscript vector recovery
  onStatus?.('Đang giải mã / khôi phục vector PDF...');
  const gsDoc = await tryServerVectorUnlock(buffer);
  if (gsDoc) {
    try {
      return await copyFromValidDoc(gsDoc);
    } catch (err) {
      console.warn('Ghostscript copyPages failed, falling back to pdfjs-dist:', err);
    }
  }

  // Tier 3: Client-side pdfjs-dist fallback
  const tempDoc = await PDFDocument.create();
  await rebuildPdfPagesIntoDoc(tempDoc, buffer, requestedIndices, { onStatus });
  const count = tempDoc.getPageCount();
  if (count === 0) return [];
  return await outPdf.copyPages(tempDoc, tempDoc.getPageIndices());
}

export type PdfLockStatus = 'unlocked' | 'owner_locked' | 'needs_password';

export interface PdfLockInfo {
  status: PdfLockStatus;
  pageCount?: number;
}

export async function inspectPdfLockStatus(file: File): Promise<PdfLockInfo> {
  const buffer = await file.arrayBuffer();

  // Check if unencrypted via @cantoo/pdf-lib
  try {
    const doc = await PDFDocument.load(buffer);
    const pages = doc.getPages();
    if (pages.length > 0 && !doc.isEncrypted) {
      return { status: 'unlocked', pageCount: pages.length };
    }
  } catch (err) {
    // Check if owner-locked (empty user password works)
    if (isPasswordError(err)) {
      try {
        const ownerDoc = await PDFDocument.load(buffer, { password: '' });
        const pages = ownerDoc.getPages();
        if (pages.length > 0) {
          return { status: 'owner_locked', pageCount: pages.length };
        }
      } catch {
        // Needs user password or unsupported crypt filter; confirm with pdfjs-dist
      }
    }
  }

  try {
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buffer.slice(0)) }).promise;
    return { status: 'owner_locked', pageCount: pdf.numPages };
  } catch (err) {
    if (isPasswordError(err)) {
      return { status: 'needs_password' };
    }
    throw err;
  }
}

/**
 * Unlocks / decrypts a PDF while preserving original vector text, fonts, paths & metadata.
 * Tier 1: @cantoo/pdf-lib (100% client-side vector lossless)
 * Tier 2: Ghostscript /api/unlock-pdf (server vector fallback)
 * Tier 3: pdfjs-dist raster rebuild (only if both vector engines cannot process the file)
 */
export async function unlockPdfFile(
  file: File,
  options?: {
    password?: string;
    dpi?: number;
    onStatus?: (msg: string) => void;
  }
): Promise<{ bytes: Uint8Array; method: 'vector' | 'raster'; pageCount: number }> {
  const buffer = await file.arrayBuffer();
  const password = options?.password;

  // Tier 1: Client-side 100% vector unlock via @cantoo/pdf-lib
  try {
    options?.onStatus?.(`Đang giải mã vector: ${file.name}...`);
    const srcDoc = await tryVectorLoadWithCantoo(buffer, password);
    const pageIndices = srcDoc.getPageIndices();
    const pageCount = pageIndices.length;

    // Copy pages into a brand-new PDFDocument so /Encrypt trailer & restrictions are completely removed
    // while keeping 100% vector text, fonts, paths, and links intact.
    const outPdf = await PDFDocument.create();
    const copied = await outPdf.copyPages(srcDoc, pageIndices);
    copied.forEach((p) => outPdf.addPage(p));

    // Preserve document metadata cleanly
    try {
      const title = srcDoc.getTitle();
      const author = srcDoc.getAuthor();
      const subject = srcDoc.getSubject();
      if (title) outPdf.setTitle(title);
      if (author) outPdf.setAuthor(author);
      if (subject) outPdf.setSubject(subject);
    } catch {
      // Ignore optional metadata errors
    }

    const bytes = await outPdf.save();
    return { bytes, method: 'vector', pageCount };
  } catch (err: any) {
    if (isWrongPasswordMessage(err)) {
      throw new Error(`Mật khẩu mở tệp "${file.name}" không chính xác.`);
    }
    if (!password && isPasswordError(err)) {
      // Could genuinely require a user password; verify before falling back
      try {
        await openWithPdfJs(buffer);
      } catch (pwErr) {
        throw pwErr;
      }
    }
    console.warn(`Tier 1 vector unlock failed for ${file.name}, trying Ghostscript vector:`, err);
  }

  // Tier 2: Ghostscript vector unlock on server
  try {
    options?.onStatus?.(`Đang giải mã vector (chế độ nâng cao): ${file.name}...`);
    const gsDoc = await tryServerVectorUnlock(buffer, password);
    if (gsDoc) {
      const bytes = await gsDoc.save();
      return { bytes, method: 'vector', pageCount: gsDoc.getPageCount() };
    }
  } catch (err: any) {
    if (err?.message?.includes('Mật khẩu')) {
      throw err;
    }
    console.warn(`Tier 2 Ghostscript unlock failed for ${file.name}, trying raster fallback:`, err);
  }

  // Tier 3: Emergency client-side raster fallback via pdfjs-dist
  options?.onStatus?.(`Đang giải mã dự phòng: ${file.name}...`);
  const outPdf = await PDFDocument.create();
  const pages = await rebuildPdfPagesIntoDoc(outPdf, buffer, null, {
    password,
    dpi: options?.dpi ?? 200,
    onStatus: options?.onStatus,
  });

  if (pages.length === 0) {
    throw new Error(`Tệp "${file.name}" không có trang nào.`);
  }

  const bytes = await outPdf.save();
  return { bytes, method: 'raster', pageCount: pages.length };
}
