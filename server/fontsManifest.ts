import fs from "fs/promises";
import path from "path";

export interface LocalFontEntry {
  filename: string;
  url: string;
  family: string;
  subfamily: string;
  weight: 400 | 700;
  style: "normal" | "italic";
  missingVnCount: number;
  size: number;
}

const VIETNAMESE_CHARS =
  "àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđĐÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸ";

function parseTtfMetadata(buf: Buffer): {
  family: string;
  subfamily: string;
  missingVnCount: number;
} {
  if (buf.length < 12) {
    return { family: "", subfamily: "Regular", missingVnCount: VIETNAMESE_CHARS.length };
  }

  const numTables = buf.readUInt16BE(4);
  let nameOff = -1;
  let cmapOff = -1;

  for (let i = 0; i < numTables; i++) {
    const recOff = 12 + i * 16;
    if (recOff + 16 > buf.length) break;
    const tag = buf.toString("latin1", recOff, recOff + 4);
    const off = buf.readUInt32BE(recOff + 8);
    if (tag === "name") nameOff = off;
    if (tag === "cmap") cmapOff = off;
  }

  let family = "";
  let familyEn = "";
  let subfamily = "Regular";
  let subfamilyEn = "";

  if (nameOff >= 0 && nameOff + 6 <= buf.length) {
    const count = buf.readUInt16BE(nameOff + 2);
    const strOff = buf.readUInt16BE(nameOff + 4);
    for (let j = 0; j < count; j++) {
      const rec = nameOff + 6 + j * 12;
      if (rec + 12 > buf.length) break;
      const platformId = buf.readUInt16BE(rec);
      const langId = buf.readUInt16BE(rec + 4);
      const nameId = buf.readUInt16BE(rec + 6);
      const len = buf.readUInt16BE(rec + 8);
      const sOff = buf.readUInt16BE(rec + 10);
      if (platformId !== 3 || (nameId !== 1 && nameId !== 2)) continue;
      const start = nameOff + strOff + sOff;
      if (start + len > buf.length || len <= 0) continue;
      // Decode UTF-16BE
      let text = "";
      for (let k = start; k + 1 < start + len; k += 2) {
        text += String.fromCharCode(buf.readUInt16BE(k));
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
  if (cmapOff >= 0 && cmapOff + 4 <= buf.length) {
    const numSub = buf.readUInt16BE(cmapOff + 2);
    for (let i = 0; i < numSub; i++) {
      const rec = cmapOff + 4 + i * 8;
      if (rec + 8 > buf.length) break;
      const subOff = cmapOff + buf.readUInt32BE(rec + 4);
      if (subOff + 14 > buf.length) continue;
      const format = buf.readUInt16BE(subOff);
      if (format === 4) {
        const segCount = buf.readUInt16BE(subOff + 6) >> 1;
        const endPos = subOff + 14;
        const startPos = endPos + segCount * 2 + 2;
        const deltaPos = startPos + segCount * 2;
        const rangePos = deltaPos + segCount * 2;
        if (rangePos + segCount * 2 > buf.length) continue;
        for (let s = 0; s < segCount; s++) {
          const endCode = buf.readUInt16BE(endPos + s * 2);
          const startCode = buf.readUInt16BE(startPos + s * 2);
          if (startCode === 0xffff) continue;
          const idDelta = buf.readInt16BE(deltaPos + s * 2);
          const idRangeOffset = buf.readUInt16BE(rangePos + s * 2);
          for (let cp = startCode; cp <= endCode; cp++) {
            let gid = 0;
            if (idRangeOffset === 0) {
              gid = (cp + idDelta) & 0xffff;
            } else {
              const gPos = rangePos + s * 2 + idRangeOffset + (cp - startCode) * 2;
              if (gPos + 2 <= buf.length) {
                gid = buf.readUInt16BE(gPos);
                if (gid !== 0) gid = (gid + idDelta) & 0xffff;
              }
            }
            if (gid !== 0) chars.add(cp);
          }
        }
      } else if (format === 12 && subOff + 16 <= buf.length) {
        const numGroups = buf.readUInt32BE(subOff + 12);
        for (let g = 0; g < numGroups; g++) {
          const gp = subOff + 16 + g * 12;
          if (gp + 12 > buf.length) break;
          const sc = buf.readUInt32BE(gp);
          const ec = buf.readUInt32BE(gp + 4);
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

function inferStyle(filename: string, subfamily: string): {
  weight: 400 | 700;
  style: "normal" | "italic";
} {
  const s = `${subfamily} ${filename}`.toLowerCase();
  const isBold =
    /\b(bold|bd|semibold|demibold)\b/.test(s) ||
    /bi\.ttf$/i.test(filename) ||
    /bd\.ttf$/i.test(filename);
  const isItalic =
    /\b(italic|oblique)\b/.test(s) ||
    /bi\.ttf$/i.test(filename) ||
    /it\.ttf$/i.test(filename) ||
    /[^a-z]i\.ttf$/i.test(filename) ||
    /(arial|cour)i\.ttf$/i.test(filename);
  return {
    weight: isBold ? 700 : 400,
    style: isItalic ? "italic" : "normal",
  };
}

export async function scanLocalFontsManifest(
  fontsDir = path.join(process.cwd(), "public", "fonts", "vn")
): Promise<LocalFontEntry[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(fontsDir);
  } catch {
    return [];
  }

  const fontFiles = entries
    .filter((f) => /\.(ttf|otf)$/i.test(f))
    .sort((a, b) => a.localeCompare(b));

  const results: LocalFontEntry[] = [];
  for (const filename of fontFiles) {
    try {
      const fullPath = path.join(fontsDir, filename);
      const [buf, stat] = await Promise.all([fs.readFile(fullPath), fs.stat(fullPath)]);
      const meta = parseTtfMetadata(buf);
      const fallbackFam = filename.replace(/\.(ttf|otf)$/i, "");
      const { weight, style } = inferStyle(filename, meta.subfamily);
      results.push({
        filename,
        url: `/fonts/vn/${encodeURIComponent(filename)}`,
        family: meta.family || fallbackFam,
        subfamily: meta.subfamily || "Regular",
        weight,
        style,
        missingVnCount: meta.missingVnCount,
        size: stat.size,
      });
    } catch {
      // Skip unreadable font file
    }
  }
  return results;
}
