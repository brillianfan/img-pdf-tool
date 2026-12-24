import os
import shutil
import subprocess
import tempfile
import logging
from typing import Optional
from urllib.parse import quote

from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

try:
    from docx2pdf import convert as docx2pdf_convert  # type: ignore
except ImportError:
    docx2pdf_convert = None

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
)
logger = logging.getLogger("pdf_service")

app = FastAPI(
    title="High-Fidelity Word-to-PDF Conversion Service",
    description="FastAPI service using LibreOffice Headless (or docx2pdf fallback) to convert .docx/.doc to pure vector PDF.",
    version="2.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def find_soffice_binary() -> Optional[str]:
    return shutil.which("soffice") or shutil.which("libreoffice")


def cleanup_temp_dir(path: str) -> None:
    shutil.rmtree(path, ignore_errors=True)


def convert_with_libreoffice(soffice_bin: str, input_path: str, out_dir: str) -> str:
    cmd = [
        soffice_bin,
        "--headless",
        "--convert-to",
        "pdf",
        "--outdir",
        out_dir,
        input_path,
    ]
    result = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=90,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(f"LibreOffice lỗi: {(result.stderr or result.stdout).strip()[:300]}")

    pdf_path = os.path.join(out_dir, "document.pdf")
    if os.path.exists(pdf_path):
        return pdf_path

    candidates = [f for f in os.listdir(out_dir) if f.lower().endswith(".pdf")]
    if candidates:
        return os.path.join(out_dir, candidates[0])

    raise RuntimeError("Không tìm thấy tệp PDF đầu ra sau khi chạy LibreOffice.")


@app.get("/health")
def health_check():
    return {
        "status": "ok",
        "libreoffice": find_soffice_binary() is not None,
        "docx2pdf": docx2pdf_convert is not None,
    }


@app.post("/convert")
async def convert_word_to_pdf(file: UploadFile = File(...)):
    original_name = os.path.basename(file.filename or "document.docx")
    lower_name = original_name.lower()
    if not (lower_name.endswith(".docx") or lower_name.endswith(".doc")):
        raise HTTPException(
            status_code=400,
            detail="Chỉ hỗ trợ tệp tin định dạng .docx hoặc .doc.",
        )

    temp_dir = tempfile.mkdtemp(prefix="docx2pdf_")
    ext = ".docx" if lower_name.endswith(".docx") else ".doc"
    input_path = os.path.join(temp_dir, f"document{ext}")

    try:
        with open(input_path, "wb") as out_f:
            shutil.copyfileobj(file.file, out_f)

        soffice_bin = find_soffice_binary()
        engine = ""

        if soffice_bin:
            logger.info("Converting %s using LibreOffice (%s)...", original_name, soffice_bin)
            pdf_path = convert_with_libreoffice(soffice_bin, input_path, temp_dir)
            engine = "libreoffice"
        elif docx2pdf_convert is not None and ext == ".docx":
            logger.info("Converting %s using docx2pdf...", original_name)
            pdf_path = os.path.join(temp_dir, "document.pdf")
            docx2pdf_convert(input_path, pdf_path)
            if not os.path.exists(pdf_path):
                raise RuntimeError("docx2pdf không tạo được tệp PDF đầu ra.")
            engine = "docx2pdf"
        else:
            raise HTTPException(
                status_code=503,
                detail="Máy chủ Python chưa cài LibreOffice (soffice) hoặc docx2pdf.",
            )

        base_name = os.path.splitext(original_name)[0] or "document"
        download_name = f"{base_name}.pdf"
        encoded_name = quote(download_name)

        return FileResponse(
            path=pdf_path,
            media_type="application/pdf",
            filename=download_name,
            headers={
                "Content-Disposition": f"attachment; filename=\"document.pdf\"; filename*=UTF-8''{encoded_name}",
                "X-PDF-Engine": engine,
            },
            # Always delete the temp directory right after streaming finishes
            background=BackgroundTask(cleanup_temp_dir, temp_dir),
        )
    except HTTPException:
        cleanup_temp_dir(temp_dir)
        raise
    except subprocess.TimeoutExpired:
        cleanup_temp_dir(temp_dir)
        raise HTTPException(status_code=504, detail="Quá thời gian chuyển đổi tài liệu (90 giây).")
    except Exception as exc:
        cleanup_temp_dir(temp_dir)
        logger.exception("Conversion failed: %s", exc)
        raise HTTPException(status_code=500, detail=f"Lỗi chuyển đổi Word sang PDF: {exc}")


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8000"))
    uvicorn.run("pdf_service:app", host="0.0.0.0", port=port, reload=False)
