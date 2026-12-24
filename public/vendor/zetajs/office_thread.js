// SPDX-License-Identifier: MIT
// LibreOffice WebAssembly (ZetaOffice / zetajs) worker thread for pure vector PDF conversion.
// Runs inside the Emscripten pthread web worker spawned by soffice.js.
import { ZetaHelperThread } from './zetaHelper.js';

const zHT = new ZetaHelperThread();
const zetajs = zHT.zetajs;
const css = zHT.css;

export { zHT };

function extractErrorMessage(err) {
  try {
    const exc = zetajs.catchUnoException(err);
    if (exc && typeof exc.Message === 'string' && exc.Message.trim()) {
      return exc.Message.trim();
    }
    const anyType = exc ? zetajs.getAnyType(exc) : '';
    if (anyType) return String(anyType);
  } catch {
    // Not a UNO exception; fall through to standard error handling
  }
  if (err && typeof err.message === 'string' && err.message.trim()) {
    return err.message.trim();
  }
  return String(err || 'Lỗi không xác định khi chuyển đổi bằng LibreOffice WASM.');
}

function initConverterThread() {
  const beanHidden = new css.beans.PropertyValue({ Name: 'Hidden', Value: true });
  const beanReadOnly = new css.beans.PropertyValue({ Name: 'ReadOnly', Value: true });
  const beanOverwrite = new css.beans.PropertyValue({ Name: 'Overwrite', Value: true });
  const beanPdfExport = new css.beans.PropertyValue({
    Name: 'FilterName',
    Value: 'writer_pdf_Export',
  });

  zHT.thrPort.onmessage = (e) => {
    const msg = e.data || {};
    switch (msg.cmd) {
      case 'convert': {
        const { id, name, from, to } = msg;
        let xModel = null;
        try {
          xModel = zHT.desktop.loadComponentFromURL('file://' + from, '_blank', 0, [
            beanHidden,
            beanReadOnly,
          ]);
          if (!xModel) {
            throw new Error('Không thể mở tệp tài liệu trong LibreOffice WASM.');
          }
          xModel.storeToURL('file://' + to, [beanOverwrite, beanPdfExport]);
          zHT.thrPort.postMessage({ cmd: 'converted', id, name, from, to });
        } catch (err) {
          zHT.thrPort.postMessage({
            cmd: 'error',
            id,
            name,
            from,
            to,
            message: extractErrorMessage(err),
          });
        } finally {
          if (xModel) {
            try {
              const closeable = xModel.queryInterface(zetajs.type.interface(css.util.XCloseable));
              if (closeable) {
                closeable.close(true);
              } else if (typeof xModel.dispose === 'function') {
                xModel.dispose();
              }
            } catch {
              // Ignore cleanup errors after conversion finishes
            }
          }
        }
        break;
      }
      default:
        console.warn('[office_thread] Unknown command:', msg.cmd);
    }
  };

  zHT.thrPort.postMessage({ cmd: 'start' });
}

initConverterThread();
