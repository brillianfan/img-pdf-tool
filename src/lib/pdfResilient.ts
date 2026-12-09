import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, PDFPage } from 'pdf-lib';

async function toArrayBuffer(fileOrBuffer: File | ArrayBuffer): Promise<ArrayBuffer> {
  return fileOrBuffer instanceof ArrayBuffer ? fileOrBuffer : await fileOrBuffer.arrayBuffer();
}

function isPasswordError(err: unknown): boolean {
  const anyErr = err as { name?: string; message?: string };
  return (
    anyErr?.name === 'PasswordException' ||
    (typeof anyErr?.message === 'string' && anyErr.message.toLowerCase().includes('password'))
  );
}

async function openWithPdfJs(buffer: ArrayBuffer) {
  try {
    const data = new Uint8Array(buffer.slice(0));
    return await pdfjsLib.getDocument({ data }).promise;
  } catch (err) {
    if (isPasswordError(err)) {
      throw new Error(
        'Tệp PDF được bảo vệ bằng mật khẩu mở tệp. Vui lòng gỡ mật khẩu trước khi xử lý.'
      );
    }
    throw err;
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
 * Rebuilds the requested 0-based page indices (or all pages if null) into `outPdf` using pdfjs-dist.
 * Used transparently when pdf-lib cannot parse encrypted/non-standard Catalog or Page dictionaries.
 */
async function rebuildPdfPagesIntoDoc(
  outPdf: PDFDocument,
  buffer: ArrayBuffer,
  requestedIndices: number[] | null,
  onStatus?: (msg: string) => void
): Promise<PDFPage[]> {
  const pdf = await openWithPdfJs(buffer);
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
  const { dpi, quality } = pickRenderDpi(uniqueIndices.length);

  const embeddedCache = new Map<
    number,
    { image: Awaited<ReturnType<PDFDocument['embedJpg']>>; widthPt: number; heightPt: number }
  >();

  for (let i = 0; i < uniqueIndices.length; i++) {
    const idx = uniqueIndices[i];
    onStatus?.(
      `Đang giải mã / khôi phục cấu trúc PDF (${i + 1}/${uniqueIndices.length} trang)...`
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
 * Loads a PDFDocument cleanly, validating that its Catalog & Page tree are readable by pdf-lib.
 * If the PDF is encrypted (e.g. owner-locked) or malformed (causing `Expected instance of PDFDict, got undefined`),
 * it automatically decrypts/repairs it via pdfjs-dist into a fresh unencrypted PDFDocument.
 */
export async function loadResilientPdfDocument(
  fileOrBuffer: File | ArrayBuffer,
  onStatus?: (msg: string) => void
): Promise<PDFDocument> {
  const buffer = await toArrayBuffer(fileOrBuffer);

  try {
    const doc = await PDFDocument.load(buffer, { ignoreEncryption: true });
    if (!doc.isEncrypted) {
      // Force PDFCatalog.Pages() and page tree validation immediately
      const pages = doc.getPages();
      if (pages.length > 0) {
        return doc;
      }
    }
  } catch (err) {
    console.warn('pdf-lib direct load failed, falling back to pdfjs-dist recovery:', err);
  }

  const rebuilt = await PDFDocument.create();
  await rebuildPdfPagesIntoDoc(rebuilt, buffer, null, onStatus);
  return rebuilt;
}

/**
 * Copies pages (0-based indices, or null for all pages) from `fileOrBuffer` into `outPdf`.
 * Note: for pdf-lib fast path, returned pages are NOT yet added to `outPdf`; for fallback path,
 * `rebuildPdfPagesIntoDoc` already adds them to `outPdf`? Wait — caller needs consistent behavior!
 * Therefore, this helper ALWAYS returns pages ready to add (for fallback, we build into a tiny temp
 * doc and copy from that clean temp doc into `outPdf`, OR have a helper that appends directly!).
 *
 * Returning pages NOT yet added to `outPdf` keeps 100% parity with `outPdf.copyPages(srcDoc, indices)`.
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

  try {
    const srcDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
    if (!srcDoc.isEncrypted) {
      const count = srcDoc.getPages().length;
      if (count > 0) {
        const validIndices =
          requestedIndices === null
            ? Array.from({ length: count }, (_, i) => i)
            : requestedIndices.filter((i) => i >= 0 && i < count);

        if (validIndices.length === 0) return [];
        return await outPdf.copyPages(srcDoc, validIndices);
      }
    }
  } catch (err) {
    console.warn('pdf-lib copyPages failed, falling back to pdfjs-dist recovery:', err);
  }

  // Fallback: rebuild only the needed pages into a clean temporary PDFDocument, then copy cleanly into outPdf
  const tempDoc = await PDFDocument.create();
  await rebuildPdfPagesIntoDoc(tempDoc, buffer, requestedIndices, onStatus);
  const count = tempDoc.getPageCount();
  if (count === 0) return [];
  return await outPdf.copyPages(tempDoc, tempDoc.getPageIndices());
}
