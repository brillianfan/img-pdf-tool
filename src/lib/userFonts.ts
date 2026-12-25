/**
 * Browser-side custom font storage (IndexedDB) + lightweight TTF/OTF parser.
 * Lets users add original font files (e.g. times.ttf, timesbd.ttf, timesi.ttf, timesbi.ttf)
 * directly from their device so both LibreOffice WASM and vector PDF preview/export
 * embed the exact original font without modifying source code.
 */

export interface StoredUserFont {
  id: string; // sanitized lowercase key
  filename: string;
  family: string;
  subfamily: string;
  weight: 400 | 700;
  style: 'normal' | 'italic';
  missingVnCount: number;
  size: number;
  data: Uint8Array;
}

export interface SerializedCustomFont {
  family: string;
  weight: 400 | 700;
  style: 'normal' | 'italic';
  format: 'truetype' | 'opentype';
  mime: string;
  base64: string;
}

const DB_NAME = 'office_tool_user_fonts_v1';
const STORE_NAME = 'fonts';
const DB_VERSION = 1;

const VIETNAMESE_CHARS =
  'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđĐÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸ';

function parseTtfMetadataClient(bytes: Uint8Array): {
  family: string;
  subfamily: string;
  missingVnCount: number;
} {
  if (bytes.byteLength < 12) {
    return { family: '', subfamily: 'Regular', missingVnCount: VIETNAMESE_CHARS.length };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numTables = view.getUint16(4, false);
  let nameOff = -1;
  let cmapOff = -1;

  for (let i = 0; i < numTables; i++) {
    const recOff = 12 + i * 16;
    if (recOff + 16 > bytes.byteLength) break;
    const tag = String.fromCharCode(
      bytes[recOff],
      bytes[recOff + 1],
      bytes[recOff + 2],
      bytes[recOff + 3]
    );
    const off = view.getUint32(recOff + 8, false);
    if (tag === 'name') nameOff = off;
    if (tag === 'cmap') cmapOff = off;
  }

  let family = '';
  let familyEn = '';
  let subfamily = 'Regular';
  let subfamilyEn = '';

  if (nameOff >= 0 && nameOff + 6 <= bytes.byteLength) {
    const count = view.getUint16(nameOff + 2, false);
    const strOff = view.getUint16(nameOff + 4, false);
    for (let j = 0; j < count; j++) {
      const rec = nameOff + 6 + j * 12;
      if (rec + 12 > bytes.byteLength) break;
      const platformId = view.getUint16(rec, false);
      const langId = view.getUint16(rec + 4, false);
      const nameId = view.getUint16(rec + 6, false);
      const len = view.getUint16(rec + 8, false);
      const sOff = view.getUint16(rec + 10, false);
      if (platformId !== 3 || (nameId !== 1 && nameId !== 2)) continue;
      const start = nameOff + strOff + sOff;
      if (start + len > bytes.byteLength || len <= 0) continue;
      let text = '';
      for (let k = start; k + 1 < start + len; k += 2) {
        text += String.fromCharCode(view.getUint16(k, false));
      }
      text = text.trim();
      if (!text) continue;
      if (nameId === 1) {
        if (!family) family = text;
        if (langId === 0x0409) familyEn = text;
      } else if (nameId === 2) {
        if (!subfamily) subfamily = text;
        if (langId === 0x0409) subfamilyEn = text;
      }
    }
  }

  const chars = new Set<number>();
  if (cmapOff >= 0 && cmapOff + 4 <= bytes.byteLength) {
    const numSub = view.getUint16(cmapOff + 2, false);
    for (let i = 0; i < numSub; i++) {
      const rec = cmapOff + 4 + i * 8;
      if (rec + 8 > bytes.byteLength) break;
      const subOff = cmapOff + view.getUint32(rec + 4, false);
      if (subOff + 14 > bytes.byteLength) continue;
      const format = view.getUint16(subOff, false);
      if (format === 4) {
        const segCount = view.getUint16(subOff + 6, false) >> 1;
        const endPos = subOff + 14;
        const startPos = endPos + segCount * 2 + 2;
        const deltaPos = startPos + segCount * 2;
        const rangePos = deltaPos + segCount * 2;
        if (rangePos + segCount * 2 > bytes.byteLength) continue;
        for (let s = 0; s < segCount; s++) {
          const endCode = view.getUint16(endPos + s * 2, false);
          const startCode = view.getUint16(startPos + s * 2, false);
          if (startCode === 0xffff) continue;
          const idDelta = view.getInt16(deltaPos + s * 2, false);
          const idRangeOffset = view.getUint16(rangePos + s * 2, false);
          for (let cp = startCode; cp <= endCode; cp++) {
            let gid = 0;
            if (idRangeOffset === 0) {
              gid = (cp + idDelta) & 0xffff;
            } else {
              const gPos = rangePos + s * 2 + idRangeOffset + (cp - startCode) * 2;
              if (gPos + 2 <= bytes.byteLength) {
                gid = view.getUint16(gPos, false);
                if (gid !== 0) gid = (gid + idDelta) & 0xffff;
              }
            }
            if (gid !== 0) chars.add(cp);
          }
        }
      } else if (format === 12 && subOff + 16 <= bytes.byteLength) {
        const numGroups = view.getUint32(subOff + 12, false);
        for (let g = 0; g < numGroups; g++) {
          const gp = subOff + 16 + g * 12;
          if (gp + 12 > bytes.byteLength) break;
          const sc = view.getUint32(gp, false);
          const ec = view.getUint32(gp + 4, false);
          if (ec >= sc && ec - sc < 65536) {
            for (let cp = sc; cp <= ec; cp++) chars.add(cp);
          }
        }
      }
    }
  }

  let missingVnCount = 0;
  for (let i = 0; i < VIETNAMESE_CHARS.length; i++) {
    if (!chars.has(VIETNAMESE_CHARS.charCodeAt(i))) missingVnCount++;
  }

  return {
    family: familyEn || family,
    subfamily: subfamilyEn || subfamily,
    missingVnCount,
  };
}

function inferStyleClient(filename: string, subfamily: string): {
  weight: 400 | 700;
  style: 'normal' | 'italic';
} {
  const s = `${subfamily} ${filename}`.toLowerCase();
  const isBold =
    /\b(bold|bd|semibold|demibold)\b/.test(s) ||
    /bi\.(ttf|otf)$/i.test(filename) ||
    /bd\.(ttf|otf)$/i.test(filename) ||
    /timesbd/i.test(filename);
  const isItalic =
    /\b(italic|oblique)\b/.test(s) ||
    /bi\.(ttf|otf)$/i.test(filename) ||
    /it\.(ttf|otf)$/i.test(filename) ||
    /(arial|cour|times|tahoma|verdana|georgia|calibri|cambria)i\.(ttf|otf)$/i.test(filename) ||
    /[^a-z]i\.(ttf|otf)$/i.test(filename);
  return {
    weight: isBold ? 700 : 400,
    style: isItalic ? 'italic' : 'normal',
  };
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

let cachedUserFonts: StoredUserFont[] | null = null;

export async function listUserFonts(): Promise<StoredUserFont[]> {
  if (cachedUserFonts) return cachedUserFonts;
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : [];
        const normalized: StoredUserFont[] = rows
          .filter((r) => r && r.filename && r.family && r.data)
          .map((r) => ({
            ...r,
            data: r.data instanceof Uint8Array ? r.data : new Uint8Array(r.data),
          }));
        cachedUserFonts = normalized;
        resolve(normalized);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    } finally {
      db.close();
    }
  });
}

export async function saveUserFontFiles(
  files: FileList | File[]
): Promise<{ added: StoredUserFont[]; skippedIncomplete: string[] }> {
  const arr = Array.from(files).filter((f) => /\.(ttf|otf)$/i.test(f.name));
  const added: StoredUserFont[] = [];
  const skippedIncomplete: string[] = [];

  for (const file of arr) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const meta = parseTtfMetadataClient(buf);
    const family = meta.family || file.name.replace(/\.(ttf|otf)$/i, '');
    const { weight, style } = inferStyleClient(file.name, meta.subfamily);
    const entry: StoredUserFont = {
      id: `${family.toLowerCase()}|${weight}|${style}|${file.name.toLowerCase()}`,
      filename: file.name,
      family,
      subfamily: meta.subfamily || 'Regular',
      weight,
      style,
      missingVnCount: meta.missingVnCount,
      size: file.size,
      data: buf,
    };
    if (entry.missingVnCount > 0) {
      skippedIncomplete.push(`${file.name} (thiếu ${entry.missingVnCount} ký tự tiếng Việt)`);
      continue;
    }
    added.push(entry);
  }

  if (added.length > 0) {
    const db = await openDb();
    if (db) {
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          const store = tx.objectStore(STORE_NAME);
          for (const item of added) {
            store.put(item);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        } finally {
          db.close();
        }
      });
    }
    cachedUserFonts = null;
  }

  return { added, skippedIncomplete };
}

export async function clearUserFonts(): Promise<void> {
  const db = await openDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      } finally {
        db.close();
      }
    });
  }
  cachedUserFonts = null;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function serializeUserFonts(fonts: StoredUserFont[]): SerializedCustomFont[] {
  return fonts
    .filter((f) => f.missingVnCount === 0)
    .map((f) => {
      const isOtf = f.filename.toLowerCase().endsWith('.otf');
      return {
        family: f.family,
        weight: f.weight,
        style: f.style,
        format: isOtf ? 'opentype' : 'truetype',
        mime: isOtf ? 'font/otf' : 'font/ttf',
        base64: uint8ArrayToBase64(f.data),
      };
    });
}

export function buildUserFontsCss(
  fonts: StoredUserFont[],
  embeddedSlots: Set<string> = new Set()
): { css: string; coveredFamilies: Set<string>; coveredSlots: Set<string> } {
  const coveredFamilies = new Set<string>();
  const coveredSlots = new Set<string>();
  const rules: string[] = [];

  for (const entry of fonts) {
    if (entry.missingVnCount > 0) continue;
    const lowerFam = entry.family.toLowerCase();
    coveredFamilies.add(lowerFam);
    const slotKey = `${lowerFam}|${entry.weight}|${entry.style}`;
    if (embeddedSlots.has(slotKey)) continue;
    coveredSlots.add(slotKey);

    const isOtf = entry.filename.toLowerCase().endsWith('.otf');
    const mime = isOtf ? 'font/otf' : 'font/ttf';
    const format = isOtf ? 'opentype' : 'truetype';
    const safeFamily = entry.family.replace(/"/g, '\\"');
    const b64 = uint8ArrayToBase64(entry.data);
    rules.push(
      `@font-face { font-family: "${safeFamily}"; font-weight: ${entry.weight}; font-style: ${entry.style}; font-display: block; src: url("data:${mime};base64,${b64}") format("${format}"); }`
    );
  }

  return { css: rules.join('\n'), coveredFamilies, coveredSlots };
}
