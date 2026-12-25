import express from "express";
import http from "http";
import { createServer as createViteServer } from "vite";
import path from "path";
import cors from "cors";
import multer from "multer";
import dotenv from "dotenv";
import { spawn } from "child_process";
import fs from "fs/promises";
import os from "os";
import sharp from "sharp";
import { findChromiumBinary, findSofficeBinary, renderHtmlToPdf } from "./server/htmlToPdf.ts";
import { convertWordBufferToPdfFallback } from "./server/docxFallbackPdf.ts";
import { scanLocalFontsManifest } from "./server/fontsManifest.ts";

dotenv.config();

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  const PORT = 3000;

  // Enable cross-origin isolation (SharedArrayBuffer) for LibreOffice WebAssembly
  // Using 'credentialless' preserves compatibility with Google Fonts and CDN assets.
  app.use((req, res, next) => {
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Embedder-Policy", "credentialless");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    next();
  });

  app.use(cors());
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // Logging middleware
  app.use((req, res, next) => {
    console.log(`${new Date().toISOString()} - ${req.method} ${req.url}`);
    next();
  });

  // Optional external/local Python FastAPI service URL (e.g. http://127.0.0.1:8000)
  const PYTHON_PDF_SERVICE_URL = (process.env.PYTHON_PDF_SERVICE_URL || "").replace(/\/+$/, "");

  async function probePythonPdfService(): Promise<boolean> {
    if (!PYTHON_PDF_SERVICE_URL) return false;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1500);
      const resp = await fetch(`${PYTHON_PDF_SERVICE_URL}/health`, { signal: controller.signal });
      clearTimeout(timer);
      return resp.ok;
    } catch {
      return false;
    }
  }

  // Dynamic local fonts manifest for LibreOffice WASM & Live Preview
  app.get("/api/fonts-manifest", async (_req, res) => {
    try {
      const fonts = await scanLocalFontsManifest();
      res.setHeader("Cache-Control", "no-store");
      res.json(fonts);
    } catch (err: any) {
      console.error("[API fonts-manifest] Error scanning fonts:", err);
      res.status(500).json({ error: "Không thể quét danh sách font chữ nội bộ." });
    }
  });

  // Health check
  app.get("/api/health", async (req, res) => {
    const [soffice, chromium, pythonService] = await Promise.all([
      findSofficeBinary(),
      findChromiumBinary(),
      probePythonPdfService(),
    ]);
    res.json({
      status: "ok",
      libreoffice: Boolean(soffice),
      chromium: Boolean(chromium),
      pythonService,
      time: new Date().toISOString(),
    });
  });

  const upload = multer({ storage: multer.memoryStorage() });

  // High-fidelity HTML (rendered from .docx via docx-preview) to vector PDF via headless Chromium
  app.post(
    "/api/render-html-pdf",
    express.json({ limit: "50mb" }),
    async (req, res) => {
      try {
        const html = typeof req.body?.html === "string" ? req.body.html : "";
        const css = typeof req.body?.css === "string" ? req.body.css : "";
        const title = typeof req.body?.title === "string" ? req.body.title : "document";

        if (!html.trim()) {
          return res.status(400).json({ error: "Không có nội dung HTML để kết xuất PDF." });
        }

        const pdfBuffer = await renderHtmlToPdf({
          html,
          css,
          title,
          customFonts: req.body?.customFonts,
        });
        const encoded = encodeURIComponent(title.replace(/\.docx?$/i, "") + ".pdf");
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("X-PDF-Engine", "chromium-vector");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="document.pdf"; filename*=UTF-8''${encoded}`
        );
        res.send(pdfBuffer);
      } catch (error: any) {
        if (error?.code === "CHROMIUM_UNAVAILABLE") {
          return res.status(503).json({
            error: "Chromium không khả dụng trên máy chủ.",
            code: "CHROMIUM_UNAVAILABLE",
          });
        }
        console.error("[API render-html-pdf] Error rendering PDF:", error);
        res.status(500).json({ error: `Lỗi kết xuất PDF: ${error.message || error}` });
      }
    }
  );

  // Shared handler for POST /convert and POST /api/convert-doc
  const handleConvertWordToPdf = async (req: express.Request, res: express.Response) => {
    if (!req.file) {
      return res.status(400).json({ error: "Vui lòng chọn tệp tin để chuyển đổi." });
    }

    const filename = req.file.originalname.toLowerCase();
    if (!filename.endsWith(".docx") && !filename.endsWith(".doc")) {
      return res.status(400).json({ error: "Chỉ hỗ trợ tệp tin định dạng .doc hoặc .docx." });
    }

    let tempDir: string | null = null;
    try {
      let pdfBuffer: Buffer;
      let engine = "node-fallback";

      // 1. Proxy to Python FastAPI (/convert) if configured and healthy
      if (PYTHON_PDF_SERVICE_URL && (await probePythonPdfService())) {
        console.log(`[API /convert] Forwarding ${filename} (${req.file.size} bytes) to Python FastAPI...`);
        const formData = new FormData();
        const fileBlob = new Blob([req.file.buffer], { type: req.file.mimetype });
        formData.append("file", fileBlob, req.file.originalname);

        const pyResp = await fetch(`${PYTHON_PDF_SERVICE_URL}/convert`, {
          method: "POST",
          body: formData,
        });
        if (!pyResp.ok) {
          const errText = await pyResp.text();
          throw new Error(`Dịch vụ Python /convert báo lỗi: ${errText.slice(0, 240)}`);
        }
        pdfBuffer = Buffer.from(await pyResp.arrayBuffer());
        engine = pyResp.headers.get("x-pdf-engine") || "python-fastapi";
      } else {
        // 2. Direct local LibreOffice Headless subprocess if installed
        const sofficeBin = await findSofficeBinary();
        if (sofficeBin) {
          console.log(`[API /convert] Converting ${filename} (${req.file.size} bytes) using ${sofficeBin}...`);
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
              reject(new Error("Quá thời gian chuyển đổi tài liệu (90 giây)."));
            }, 90000);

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
          engine = "libreoffice";
        } else {
          // 3. Built-in Node.js vector PDF engine fallback
          console.log(`[API /convert] Converting ${filename} (${req.file.size} bytes) using built-in Node PDF engine...`);
          pdfBuffer = await convertWordBufferToPdfFallback(req.file.buffer, req.file.originalname);
        }
      }

      const encoded = encodeURIComponent(req.file.originalname.replace(/\.docx?$/i, "") + ".pdf");
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("X-PDF-Engine", engine);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="document.pdf"; filename*=UTF-8''${encoded}`
      );
      res.send(pdfBuffer);
    } catch (error: any) {
      console.error("[API /convert] Error converting document:", error);
      res.status(500).json({ error: `Lỗi chuyển đổi tài liệu: ${error.message || error}` });
    } finally {
      if (tempDir) {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  };

  // Expose both /convert and /api/convert-doc
  app.post("/convert", upload.single("file"), handleConvertWordToPdf);
  app.post("/api/convert-doc", upload.single("file"), handleConvertWordToPdf);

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
