import express from "express";
import http from "http";
import { createServer as createViteServer } from "vite";
import path from "path";
import cors from "cors";
import multer from "multer";
import WordExtractor from "word-extractor";
import JSZip from "jszip";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import dotenv from "dotenv";
import { spawn } from "child_process";
import fs from "fs/promises";
import os from "os";
import sharp from "sharp";

dotenv.config();

interface DocParagraph {
  text: string;
  bold?: boolean;
  fontSize?: number;
  align?: "left" | "center" | "right";
  spaceBefore?: number;
  spaceAfter?: number;
}

let cachedSofficePromise: Promise<string | null> | null = null;

function findSofficeBinary(): Promise<string | null> {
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

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function extractParagraphsFromDocxXml(xml: string): DocParagraph[] {
  const paragraphs: DocParagraph[] = [];

  const extractParaText = (pXml: string): string => {
    const withBreaks = pXml
      .replace(/<w:tab\b[^>]*\/>/g, "    ")
      .replace(/<w:br\b[^>]*\/>/g, "\n");
    const texts: string[] = [];
    const tRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
    let m: RegExpExecArray | null;
    while ((m = tRegex.exec(withBreaks)) !== null) {
      texts.push(decodeXmlEntities(m[1]));
    }
    return texts.join("");
  };

  // Walk top-level body children (<w:p> and <w:tbl>) in document order
  const bodyMatch = xml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/);
  const bodyXml = bodyMatch ? bodyMatch[1] : xml;

  const blockRegex = /<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = blockRegex.exec(bodyXml)) !== null) {
    const block = blockMatch[0];
    if (block.startsWith("<w:tbl")) {
      const rowRegex = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
      let rowMatch: RegExpExecArray | null;
      while ((rowMatch = rowRegex.exec(block)) !== null) {
        const cells: string[] = [];
        const cellRegex = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
        let cellMatch: RegExpExecArray | null;
        while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
          const cellText = extractParaText(cellMatch[1]).replace(/\s+/g, " ").trim();
          cells.push(cellText);
        }
        const rowLine = cells.filter(Boolean).join("  |  ");
        if (rowLine) {
          paragraphs.push({ text: rowLine, fontSize: 10.5, spaceAfter: 5 });
        }
      }
      paragraphs.push({ text: "", spaceAfter: 4 });
    } else {
      const styleMatch = block.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/);
      const styleVal = (styleMatch?.[1] || "").toLowerCase();
      const alignMatch = block.match(/<w:jc\b[^>]*w:val="([^"]+)"/);
      const rawAlign = alignMatch?.[1];
      const align: "left" | "center" | "right" =
        rawAlign === "center" ? "center" : rawAlign === "right" ? "right" : "left";

      const isTitle = styleVal.includes("title");
      const isH1 = styleVal === "heading1" || styleVal === "heading 1";
      const isH2 = styleVal === "heading2" || styleVal === "heading 2";
      const isH3 = styleVal.startsWith("heading");
      const hasBoldRun = /<w:b(?:\s+w:val="(?:true|1)")?\s*\/>/.test(block);

      const text = extractParaText(block);
      const lines = text.split("\n");
      for (const line of lines) {
        paragraphs.push({
          text: line,
          bold: isTitle || isH1 || isH2 || isH3 || (hasBoldRun && line.trim().length > 0 && line.trim().length < 120),
          fontSize: isTitle ? 18 : isH1 ? 15 : isH2 ? 13 : isH3 ? 12 : 11,
          align,
          spaceBefore: isTitle || isH1 ? 8 : isH2 || isH3 ? 6 : 0,
          spaceAfter: isTitle || isH1 ? 8 : 6,
        });
      }
    }
  }

  return paragraphs;
}

function sanitizeTextForFont(text: string, font: PDFFont): string {
  const cleaned = text.replace(/[\r\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  let result = "";
  for (const ch of cleaned) {
    try {
      font.encodeText(ch);
      result += ch;
    } catch {
      result += " ";
    }
  }
  return result;
}

function wrapLine(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  if (!text.trim()) return [""];
  const words = text.split(/(\s+)/);
  const lines: string[] = [];
  let current = "";

  for (const token of words) {
    const candidate = current + token;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else if (!current.trim()) {
      // Single long word exceeds line width: break by character
      let chunk = "";
      for (const ch of token) {
        if (font.widthOfTextAtSize(chunk + ch, fontSize) > maxWidth && chunk) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      current = chunk;
    } else {
      lines.push(current.trimEnd());
      current = token.trimStart();
    }
  }
  if (current) lines.push(current.trimEnd());
  return lines;
}

async function convertWordBufferToPdfFallback(buffer: Buffer, filename: string): Promise<Buffer> {
  let paragraphs: DocParagraph[] = [];
  const lower = filename.toLowerCase();

  if (lower.endsWith(".docx")) {
    try {
      const zip = await JSZip.loadAsync(buffer);
      const docXmlFile = zip.file("word/document.xml");
      if (docXmlFile) {
        const xml = await docXmlFile.async("string");
        paragraphs = extractParagraphsFromDocxXml(xml);
      }
    } catch (err) {
      console.warn("[API convert-doc] DOCX XML parse fallback to WordExtractor:", err);
    }
  }

  if (paragraphs.length === 0) {
    const extractor = new WordExtractor();
    const extracted = await extractor.extract(buffer);
    const body = extracted.getBody() || "";
    paragraphs = body.split(/\r?\n/).map((line) => ({
      text: line,
      fontSize: 11,
      spaceAfter: 5,
    }));
  }

  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  let regularFont: PDFFont;
  let boldFont: PDFFont;
  try {
    const [regBytes, boldBytes] = await Promise.all([
      fs.readFile("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
      fs.readFile("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
    ]);
    regularFont = await pdfDoc.embedFont(regBytes, { subset: true });
    boldFont = await pdfDoc.embedFont(boldBytes, { subset: true });
  } catch {
    regularFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
    boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  }

  const pageWidth = 595.28; // A4 pt
  const pageHeight = 841.89;
  const marginX = 56;
  const marginTop = 56;
  const marginBottom = 56;
  const maxWidth = pageWidth - marginX * 2;

  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let cursorY = pageHeight - marginTop;

  const ensureSpace = (needed: number) => {
    if (cursorY - needed < marginBottom) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      cursorY = pageHeight - marginTop;
    }
  };

  for (const para of paragraphs) {
    const fontSize = para.fontSize ?? 11;
    const lineHeight = fontSize * 1.45;
    const font = para.bold ? boldFont : regularFont;
    const safeText = sanitizeTextForFont(para.text, font);

    if (para.spaceBefore) {
      cursorY -= para.spaceBefore;
    }

    if (!safeText.trim()) {
      cursorY -= lineHeight * 0.65;
      if (cursorY < marginBottom) {
        page = pdfDoc.addPage([pageWidth, pageHeight]);
        cursorY = pageHeight - marginTop;
      }
      continue;
    }

    const wrapped = wrapLine(safeText, font, fontSize, maxWidth);
    for (const line of wrapped) {
      ensureSpace(lineHeight);
      const lineWidth = font.widthOfTextAtSize(line, fontSize);
      let x = marginX;
      if (para.align === "center") {
        x = Math.max(marginX, (pageWidth - lineWidth) / 2);
      } else if (para.align === "right") {
        x = Math.max(marginX, pageWidth - marginX - lineWidth);
      }
      page.drawText(line, {
        x,
        y: cursorY - fontSize,
        size: fontSize,
        font,
        color: rgb(0.1, 0.12, 0.16),
      });
      cursorY -= lineHeight;
    }

    cursorY -= para.spaceAfter ?? 5;
  }

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  const PORT = 3000;

  app.use(cors());
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // Logging middleware
  app.use((req, res, next) => {
    console.log(`${new Date().toISOString()} - ${req.method} ${req.url}`);
    next();
  });

  // Health check
  app.get("/api/health", async (req, res) => {
    const soffice = await findSofficeBinary();
    res.json({ status: "ok", libreoffice: Boolean(soffice), time: new Date().toISOString() });
  });

  const upload = multer({ storage: multer.memoryStorage() });

  // Unified Word (.doc and .docx) to PDF conversion endpoint
  app.post("/api/convert-doc", upload.single("file"), async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: "Vui lòng chọn tệp tin để chuyển đổi." });
    }

    const filename = req.file.originalname.toLowerCase();
    if (!filename.endsWith(".docx") && !filename.endsWith(".doc")) {
      return res.status(400).json({ error: "Chỉ hỗ trợ tệp tin định dạng .doc hoặc .docx." });
    }

    let tempDir: string | null = null;
    try {
      const sofficeBin = await findSofficeBinary();
      let pdfBuffer: Buffer;

      if (sofficeBin) {
        console.log(`[API convert-doc] Converting ${filename} (${req.file.size} bytes) using ${sofficeBin}...`);
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "word-to-pdf-"));
        const ext = filename.endsWith(".docx") ? ".docx" : ".doc";
        const inputPath = path.join(tempDir, `document${ext}`);
        await fs.writeFile(inputPath, req.file.buffer);

        const convertResult = await new Promise<{ code: number; stderr: string }>((resolve, reject) => {
          const proc = spawn(sofficeBin, [
            "--headless",
            "--convert-to",
            "pdf",
            "--outdir",
            tempDir!,
            inputPath,
          ]);
          let stderr = "";
          const timer = setTimeout(() => {
            proc.kill("SIGKILL");
            reject(new Error("Quá thời gian chuyển đổi tài liệu (60 giây)."));
          }, 60000);

          proc.stderr.on("data", (chunk) => {
            stderr += chunk.toString();
          });
          proc.on("error", (err) => {
            clearTimeout(timer);
            reject(err);
          });
          proc.on("close", (code) => {
            clearTimeout(timer);
            resolve({ code: code ?? 1, stderr });
          });
        });

        if (convertResult.code !== 0) {
          throw new Error(`LibreOffice báo lỗi: ${convertResult.stderr.slice(0, 200)}`);
        }

        const files = await fs.readdir(tempDir);
        const pdfFile = files.find((f) => f.toLowerCase().endsWith(".pdf"));
        if (!pdfFile) {
          throw new Error("Không tìm thấy tệp PDF được tạo ra.");
        }
        pdfBuffer = await fs.readFile(path.join(tempDir, pdfFile));
      } else {
        console.log(`[API convert-doc] Converting ${filename} (${req.file.size} bytes) using built-in Node PDF engine...`);
        pdfBuffer = await convertWordBufferToPdfFallback(req.file.buffer, req.file.originalname);
      }

      console.log(`[API convert-doc] Conversion successful, returning PDF (${pdfBuffer.byteLength} bytes).`);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${encodeURIComponent(req.file.originalname.replace(/\.docx?$/i, ""))}.pdf"`
      );
      res.send(pdfBuffer);
    } catch (error: any) {
      console.error("[API convert-doc] Error converting document:", error);
      res.status(500).json({ error: `Lỗi chuyển đổi tài liệu: ${error.message || error}` });
    } finally {
      if (tempDir) {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  });

  // High-fidelity image rotation preserving original dimensions, DPI & quality
  app.post("/api/rotate-image", upload.single("file"), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "Vui lòng chọn tệp ảnh để xoay." });
      }

      const rawAngle = parseInt(req.body?.angle ?? "90", 10);
      const userAngle = (((isNaN(rawAngle) ? 0 : rawAngle) % 360) + 360) % 360;

      const inputBuffer = req.file.buffer;
      const meta = await sharp(inputBuffer, { limitInputPixels: false }).metadata();
      const format = (meta.format || "").toLowerCase();
      const isAnimated = format === "gif" || (format === "webp" && (meta.pages ?? 1) > 1);
      const orientation = meta.orientation || 1;

      if (userAngle === 0 && orientation === 1) {
        res.setHeader("Content-Type", req.file.mimetype || "application/octet-stream");
        if (meta.width) res.setHeader("X-Output-Width", String(meta.width));
        if (meta.height) res.setHeader("X-Output-Height", String(meta.height));
        if (format) res.setHeader("X-Output-Format", format);
        return res.send(inputBuffer);
      }

      const standardOrientAngle: Record<number, number> = {
        1: 0,
        3: 180,
        6: 90,
        8: 270,
      };

      let pipeline: sharp.Sharp;

      if (!isAnimated && orientation in standardOrientAngle) {
        const totalAngle = (standardOrientAngle[orientation] + userAngle) % 360;
        pipeline = sharp(inputBuffer, { limitInputPixels: false }).rotate(totalAngle);
      } else if (!isAnimated && [2, 4, 5, 7].includes(orientation)) {
        // Mirrored EXIF orientation: auto-orient cleanly to raw pixels first, then apply user rotation
        const { data, info } = await sharp(inputBuffer, { limitInputPixels: false })
          .rotate()
          .raw()
          .toBuffer({ resolveWithObject: true });
        pipeline = sharp(data, {
          raw: {
            width: info.width,
            height: info.height,
            channels: info.channels,
          },
          limitInputPixels: false,
        }).rotate(userAngle);
        if (meta.icc) {
          pipeline = pipeline.withIccProfile(meta.icc as unknown as string);
        }
      } else {
        pipeline = sharp(inputBuffer, { animated: isAnimated, limitInputPixels: false }).rotate(userAngle);
      }

      // Preserve original metadata (DPI, EXIF, ICC, XMP) and normalize Orientation to 1
      const metadataOptions: sharp.WriteableMetadata = { orientation: 1 };
      if (meta.density) {
        metadataOptions.density = meta.density;
      }
      pipeline = pipeline.withMetadata(metadataOptions);

      let mimeType = req.file.mimetype || "image/png";
      let outFormat = format;

      if (format === "jpeg" || format === "jpg") {
        pipeline = pipeline.jpeg({
          quality: 100,
          chromaSubsampling: "4:4:4",
          mozjpeg: false,
        });
        mimeType = "image/jpeg";
        outFormat = "jpg";
      } else if (format === "png") {
        pipeline = pipeline.png({ compressionLevel: 6 });
        mimeType = "image/png";
        outFormat = "png";
      } else if (format === "webp") {
        pipeline = pipeline.webp({ lossless: true, quality: 100 });
        mimeType = "image/webp";
        outFormat = "webp";
      } else if (format === "tiff" || format === "tif") {
        pipeline = pipeline.tiff({ quality: 100 });
        mimeType = "image/tiff";
        outFormat = "tiff";
      } else if (format === "gif") {
        pipeline = pipeline.gif();
        mimeType = "image/gif";
        outFormat = "gif";
      } else if (format === "avif") {
        pipeline = pipeline.avif({ lossless: true, quality: 100 });
        mimeType = "image/avif";
        outFormat = "avif";
      } else {
        pipeline = pipeline.png({ compressionLevel: 6 });
        mimeType = "image/png";
        outFormat = "png";
      }

      const { data: outputBuffer, info: outInfo } = await pipeline.toBuffer({ resolveWithObject: true });

      res.setHeader("Content-Type", mimeType);
      res.setHeader("X-Output-Width", String(outInfo.width));
      res.setHeader("X-Output-Height", String(outInfo.height));
      res.setHeader("X-Output-Format", outFormat);
      res.send(outputBuffer);
    } catch (error: any) {
      console.error("[API rotate-image] Error rotating image:", error);
      res.status(500).json({ error: `Lỗi khi xoay ảnh: ${error.message || error}` });
    }
  });

  // Vector-preserving PDF decryption / repair via Ghostscript
  app.post("/api/unlock-pdf", upload.single("file"), async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: "Vui lòng chọn tệp PDF để giải mã." });
    }

    let tempDir: string | null = null;
    try {
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "pdf-unlock-"));
      const inputPath = path.join(tempDir, "input.pdf");
      const outputPath = path.join(tempDir, "output.pdf");
      await fs.writeFile(inputPath, req.file.buffer);

      const password = typeof req.body?.password === "string" ? req.body.password : "";
      const gsArgs = [
        "-q",
        "-dNOPAUSE",
        "-dBATCH",
        "-dSAFER",
        "-sDEVICE=pdfwrite",
        "-dPDFSETTINGS=/prepress",
        ...(password ? [`-sPDFPassword=${password}`] : []),
        `-sOutputFile=${outputPath}`,
        inputPath,
      ];

      const gsResult = await new Promise<{ code: number; stderr: string }>((resolve, reject) => {
        const proc = spawn("gs", gsArgs);
        let stderr = "";
        const timer = setTimeout(() => {
          proc.kill("SIGKILL");
          reject(new Error("Quá thời gian xử lý giải mã PDF."));
        }, 60000);

        proc.stderr.on("data", (chunk) => {
          stderr += chunk.toString();
        });
        proc.on("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
        proc.on("close", (code) => {
          clearTimeout(timer);
          resolve({ code: code ?? 1, stderr });
        });
      });

      if (gsResult.code !== 0) {
        const lowerErr = gsResult.stderr.toLowerCase();
        if (lowerErr.includes("password") || lowerErr.includes("encrypted")) {
          return res.status(401).json({
            error: password
              ? "Mật khẩu mở tệp PDF không chính xác."
              : "Tệp PDF yêu cầu mật khẩu mở tệp.",
          });
        }
        return res.status(500).json({
          error: `Không thể giải mã PDF bằng trình xử lý vector: ${gsResult.stderr.slice(0, 200)}`,
        });
      }

      const outBuffer = await fs.readFile(outputPath);
      res.setHeader("Content-Type", "application/pdf");
      res.send(outBuffer);
    } catch (error: any) {
      console.error("[API unlock-pdf] Error unlocking PDF:", error);
      res.status(500).json({ error: `Lỗi khi giải mã PDF: ${error.message || error}` });
    } finally {
      if (tempDir) {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const hmrDisabled = process.env.DISABLE_HMR === "true";
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: {
          server: httpServer,
        },
        ...(hmrDisabled ? { watch: null } : {}),
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });

  return app;
}

const appPromise = startServer();
export default appPromise;
