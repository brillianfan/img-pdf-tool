import fs from "fs/promises";
import { existsSync } from "fs";
import path from "path";
import JSZip from "jszip";
import WordExtractor from "word-extractor";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";

type FontKind = "serif" | "sans" | "mono";

interface FontBundle {
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
  boldItalic: PDFFont;
}

interface TextRun {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  fontSize: number;
  fontKind: FontKind;
  color: RGB;
  highlight?: RGB;
  imageRelId?: string;
  imageWidthPt?: number;
  imageHeightPt?: number;
}

interface ParagraphBlock {
  type: "paragraph";
  runs: TextRun[];
  align: "left" | "center" | "right" | "justify";
  spaceBefore: number;
  spaceAfter: number;
  lineSpacingMult: number;
  indentLeft: number;
  indentRight: number;
  firstLineIndent: number;
  pageBreakBefore?: boolean;
  listPrefix?: string;
}

interface TableCellBlock {
  paragraphs: ParagraphBlock[];
  widthPt?: number;
  gridSpan: number;
  fill?: RGB;
  hasBorder: boolean;
}

interface TableBlock {
  type: "table";
  rows: TableCellBlock[][];
  colWidthsPt: number[];
}

type DocBlock = ParagraphBlock | TableBlock;

interface StyleDef {
  basedOn?: string;
  fontKind?: FontKind;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: RGB;
  align?: "left" | "center" | "right" | "justify";
  spaceBefore?: number;
  spaceAfter?: number;
  lineSpacingMult?: number;
}

interface PageSetup {
  width: number;
  height: number;
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
}

function pickExisting(...candidates: string[]): string {
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return candidates[candidates.length - 1];
}

const VN_FONT_DIR = path.join(process.cwd(), "public", "fonts", "vn");

const FONT_PATHS: Record<FontKind, { regular: string; bold: string; italic: string; boldItalic: string }> = {
  serif: {
    regular: pickExisting(
      path.join(VN_FONT_DIR, "times.ttf"),
      path.join(VN_FONT_DIR, "SVN-Times New Roman.ttf"),
      path.join(VN_FONT_DIR, "Tinos-Regular.ttf"),
      "/usr/share/fonts/truetype/noto/NotoSerif-Regular.ttf"
    ),
    bold: pickExisting(
      path.join(VN_FONT_DIR, "timesbd.ttf"),
      path.join(VN_FONT_DIR, "SVN-Times New Roman Bold.ttf"),
      path.join(VN_FONT_DIR, "Tinos-Bold.ttf"),
      "/usr/share/fonts/truetype/noto/NotoSerif-Bold.ttf"
    ),
    italic: pickExisting(
      path.join(VN_FONT_DIR, "timesi.ttf"),
      path.join(VN_FONT_DIR, "SVN-Times New Roman Italic.ttf"),
      path.join(VN_FONT_DIR, "Tinos-Italic.ttf"),
      "/usr/share/fonts/truetype/noto/NotoSerif-Italic.ttf"
    ),
    boldItalic: pickExisting(
      path.join(VN_FONT_DIR, "timesbi.ttf"),
      path.join(VN_FONT_DIR, "SVN-Times New Roman Bold Italic.ttf"),
      path.join(VN_FONT_DIR, "Tinos-BoldItalic.ttf"),
      "/usr/share/fonts/truetype/noto/NotoSerif-BoldItalic.ttf"
    ),
  },
  sans: {
    regular: pickExisting(
      path.join(VN_FONT_DIR, "arial.ttf"),
      path.join(VN_FONT_DIR, "Arimo-Regular.ttf"),
      "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf"
    ),
    bold: pickExisting(
      path.join(VN_FONT_DIR, "arialbd.ttf"),
      path.join(VN_FONT_DIR, "Arimo-Bold.ttf"),
      "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf"
    ),
    italic: pickExisting(
      path.join(VN_FONT_DIR, "ariali.ttf"),
      path.join(VN_FONT_DIR, "Arimo-Italic.ttf"),
      "/usr/share/fonts/truetype/noto/NotoSans-Italic.ttf"
    ),
    boldItalic: pickExisting(
      path.join(VN_FONT_DIR, "arialbi.ttf"),
      path.join(VN_FONT_DIR, "Arimo-BoldItalic.ttf"),
      "/usr/share/fonts/truetype/noto/NotoSans-BoldItalic.ttf"
    ),
  },
  mono: {
    regular: pickExisting(
      path.join(VN_FONT_DIR, "cour.ttf"),
      path.join(VN_FONT_DIR, "Cousine-Regular.ttf"),
      "/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Regular.ttf"
    ),
    bold: pickExisting(
      path.join(VN_FONT_DIR, "courbd.ttf"),
      path.join(VN_FONT_DIR, "Cousine-Bold.ttf"),
      "/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Bold.ttf"
    ),
    italic: pickExisting(
      path.join(VN_FONT_DIR, "couri.ttf"),
      path.join(VN_FONT_DIR, "Cousine-Italic.ttf"),
      "/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Italic.ttf"
    ),
    boldItalic: pickExisting(
      path.join(VN_FONT_DIR, "courbi.ttf"),
      path.join(VN_FONT_DIR, "Cousine-BoldItalic.ttf"),
      "/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-BoldItalic.ttf"
    ),
  },
};

const HIGHLIGHT_COLORS: Record<string, RGB> = {
  yellow: rgb(1, 0.96, 0.4),
  green: rgb(0.55, 0.95, 0.55),
  cyan: rgb(0.5, 0.93, 0.96),
  magenta: rgb(0.98, 0.6, 0.92),
  blue: rgb(0.55, 0.72, 1),
  red: rgb(0.98, 0.55, 0.55),
  lightGray: rgb(0.85, 0.85, 0.85),
  darkGray: rgb(0.65, 0.65, 0.65),
};

function classifyFontFamily(name?: string): FontKind | undefined {
  if (!name) return undefined;
  const n = name.toLowerCase();
  if (/courier|consolas|mono|menlo|monaco|lucida console/.test(n)) return "mono";
  if (/arial|helvetica|calibri|segoe|tahoma|verdana|trebuchet|roboto|open sans|lato|inter|aptos|gothic|candara|corbel/.test(n)) {
    return "sans";
  }
  if (/times|cambria|georgia|palatino|garamond|book antiqua|bookman|century|minion|serif/.test(n)) {
    return "serif";
  }
  return undefined;
}

function parseHexColor(hex?: string): RGB | undefined {
  if (!hex || hex === "auto") return undefined;
  const clean = hex.replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return undefined;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return rgb(r, g, b);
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

function twipsToPt(twips: number): number {
  return twips / 20;
}

function emuToPt(emu: number): number {
  return emu / 12700;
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

function parseRunProps(rPrXml: string): Partial<TextRun> {
  const out: Partial<TextRun> = {};
  if (/<w:b\b(?:\s+w:val="(?:true|1)")?\s*\/>/.test(rPrXml)) out.bold = true;
  if (/<w:b\b\s+w:val="(?:false|0)"\s*\/>/.test(rPrXml)) out.bold = false;
  if (/<w:i\b(?:\s+w:val="(?:true|1)")?\s*\/>/.test(rPrXml)) out.italic = true;
  if (/<w:i\b\s+w:val="(?:false|0)"\s*\/>/.test(rPrXml)) out.italic = false;
  if (/<w:u\b(?![^>]*w:val="none")/.test(rPrXml)) out.underline = true;
  if (/<w:strike\b(?:\s+w:val="(?:true|1)")?\s*\/>/.test(rPrXml)) out.strike = true;

  const szMatch = rPrXml.match(/<w:sz\b[^>]*w:val="(\d+)"/);
  if (szMatch) out.fontSize = parseInt(szMatch[1], 10) / 2;

  const fontMatch = rPrXml.match(/<w:rFonts\b[^>]*w:(?:ascii|hAnsi|cs)="([^"]+)"/);
  if (fontMatch) {
    const kind = classifyFontFamily(fontMatch[1]);
    if (kind) out.fontKind = kind;
  }

  const colorMatch = rPrXml.match(/<w:color\b[^>]*w:val="([^"]+)"/);
  const color = parseHexColor(colorMatch?.[1]);
  if (color) out.color = color;

  const hlMatch = rPrXml.match(/<w:highlight\b[^>]*w:val="([^"]+)"/);
  if (hlMatch && HIGHLIGHT_COLORS[hlMatch[1]]) {
    out.highlight = HIGHLIGHT_COLORS[hlMatch[1]];
  }
  return out;
}

function parseStylesXml(stylesXml: string): {
  defaultStyle: StyleDef;
  styles: Map<string, StyleDef>;
} {
  const defaultStyle: StyleDef = {
    fontKind: "serif",
    fontSize: 11,
    align: "left",
    spaceBefore: 0,
    spaceAfter: 6,
    lineSpacingMult: 1.25,
    color: rgb(0.08, 0.08, 0.1),
  };

  const docDefaultRPr = stylesXml.match(/<w:rPrDefault>[\s\S]*?<w:rPr>([\s\S]*?)<\/w:rPr>/);
  if (docDefaultRPr) {
    const rp = parseRunProps(docDefaultRPr[1]);
    if (rp.fontKind) defaultStyle.fontKind = rp.fontKind;
    if (rp.fontSize) defaultStyle.fontSize = rp.fontSize;
    if (rp.color) defaultStyle.color = rp.color;
  }

  const docDefaultPPr = stylesXml.match(/<w:pPrDefault>[\s\S]*?<w:pPr>([\s\S]*?)<\/w:pPr>/);
  if (docDefaultPPr) {
    const spAfter = docDefaultPPr[1].match(/<w:spacing\b[^>]*w:after="(\d+)"/);
    if (spAfter) defaultStyle.spaceAfter = twipsToPt(parseInt(spAfter[1], 10));
    const lineMatch = docDefaultPPr[1].match(/<w:spacing\b[^>]*w:line="(\d+)"/);
    if (lineMatch) defaultStyle.lineSpacingMult = Math.max(1.05, Math.min(2.5, parseInt(lineMatch[1], 10) / 240));
  }

  const styles = new Map<string, StyleDef>();
  const styleRegex = /<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g;
  let m: RegExpExecArray | null;
  while ((m = styleRegex.exec(stylesXml)) !== null) {
    const id = m[1];
    const body = m[2];
    const def: StyleDef = {};
    const basedMatch = body.match(/<w:basedOn\b[^>]*w:val="([^"]+)"/);
    if (basedMatch) def.basedOn = basedMatch[1];

    const rPrMatch = body.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/);
    if (rPrMatch) {
      const rp = parseRunProps(rPrMatch[1]);
      if (rp.fontKind) def.fontKind = rp.fontKind;
      if (rp.fontSize) def.fontSize = rp.fontSize;
      if (rp.bold !== undefined) def.bold = rp.bold;
      if (rp.italic !== undefined) def.italic = rp.italic;
      if (rp.underline !== undefined) def.underline = rp.underline;
      if (rp.color) def.color = rp.color;
    }

    const pPrMatch = body.match(/<w:pPr>([\s\S]*?)<\/w:pPr>/);
    if (pPrMatch) {
      const jc = pPrMatch[1].match(/<w:jc\b[^>]*w:val="([^"]+)"/);
      if (jc?.[1]) {
        def.align =
          jc[1] === "center"
            ? "center"
            : jc[1] === "right"
            ? "right"
            : jc[1] === "both" || jc[1] === "distribute"
            ? "justify"
            : "left";
      }
      const spBefore = pPrMatch[1].match(/<w:spacing\b[^>]*w:before="(\d+)"/);
      if (spBefore) def.spaceBefore = twipsToPt(parseInt(spBefore[1], 10));
      const spAfter = pPrMatch[1].match(/<w:spacing\b[^>]*w:after="(\d+)"/);
      if (spAfter) def.spaceAfter = twipsToPt(parseInt(spAfter[1], 10));
    }

    styles.set(id, def);
  }

  return { defaultStyle, styles };
}

function resolveStyle(styleId: string | undefined, defaultStyle: StyleDef, styles: Map<string, StyleDef>): StyleDef {
  const merged: StyleDef = { ...defaultStyle };
  const chain: StyleDef[] = [];
  let cur = styleId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const def = styles.get(cur);
    if (!def) break;
    chain.unshift(def);
    cur = def.basedOn;
  }
  for (const s of chain) {
    Object.assign(merged, Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)));
  }
  return merged;
}

function parsePageSetup(xml: string): PageSetup {
  const setup: PageSetup = {
    width: 595.28,
    height: 841.89,
    marginTop: 56.7,
    marginRight: 56.7,
    marginBottom: 56.7,
    marginLeft: 70.9,
  };
  const sectMatches = [...xml.matchAll(/<w:sectPr\b[^>]*>([\s\S]*?)<\/w:sectPr>/g)];
  const sect = sectMatches[sectMatches.length - 1]?.[1];
  if (!sect) return setup;

  const pgSz = sect.match(/<w:pgSz\b[^>]*\/?>/)?.[0];
  if (pgSz) {
    const w = pgSz.match(/w:w="(\d+)"/);
    const h = pgSz.match(/w:h="(\d+)"/);
    if (w) setup.width = twipsToPt(parseInt(w[1], 10));
    if (h) setup.height = twipsToPt(parseInt(h[1], 10));
  }

  const pgMar = sect.match(/<w:pgMar\b[^>]*\/?>/)?.[0];
  if (pgMar) {
    const t = pgMar.match(/w:top="(-?\d+)"/);
    const r = pgMar.match(/w:right="(-?\d+)"/);
    const b = pgMar.match(/w:bottom="(-?\d+)"/);
    const l = pgMar.match(/w:left="(-?\d+)"/);
    if (t) setup.marginTop = Math.max(18, twipsToPt(Math.abs(parseInt(t[1], 10))));
    if (r) setup.marginRight = Math.max(18, twipsToPt(Math.abs(parseInt(r[1], 10))));
    if (b) setup.marginBottom = Math.max(18, twipsToPt(Math.abs(parseInt(b[1], 10))));
    if (l) setup.marginLeft = Math.max(18, twipsToPt(Math.abs(parseInt(l[1], 10))));
  }
  return setup;
}

function parseParagraphXml(
  pXml: string,
  defaultStyle: StyleDef,
  styles: Map<string, StyleDef>
): ParagraphBlock {
  const pPrXml = pXml.match(/<w:pPr>([\s\S]*?)<\/w:pPr>/)?.[1] ?? "";
  const styleId = pPrXml.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/)?.[1];
  const resolved = resolveStyle(styleId, defaultStyle, styles);

  const jc = pPrXml.match(/<w:jc\b[^>]*w:val="([^"]+)"/)?.[1];
  const align: ParagraphBlock["align"] =
    jc === "center"
      ? "center"
      : jc === "right"
      ? "right"
      : jc === "both" || jc === "distribute"
      ? "justify"
      : resolved.align ?? "left";

  const spBefore = pPrXml.match(/<w:spacing\b[^>]*w:before="(\d+)"/);
  const spAfter = pPrXml.match(/<w:spacing\b[^>]*w:after="(\d+)"/);
  const lineMatch = pPrXml.match(/<w:spacing\b[^>]*w:line="(\d+)"/);

  const indLeft = pPrXml.match(/<w:ind\b[^>]*w:left="(\d+)"/);
  const indRight = pPrXml.match(/<w:ind\b[^>]*w:right="(\d+)"/);
  const indFirst = pPrXml.match(/<w:ind\b[^>]*w:firstLine="(\d+)"/);
  const indHanging = pPrXml.match(/<w:ind\b[^>]*w:hanging="(\d+)"/);

  const pageBreakBefore = /<w:pageBreakBefore\b(?:\s+w:val="(?:true|1)")?\s*\/>/.test(pPrXml);
  const isListItem = /<w:numPr>/.test(pPrXml);

  const runs: TextRun[] = [];
  const rRegex = /<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rRegex.exec(pXml)) !== null) {
    const rBody = rm[1];
    const rPrXml = rBody.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/)?.[1] ?? "";
    const rp = parseRunProps(rPrXml);

    // Check embedded image drawing
    const blipMatch = rBody.match(/<a:blip\b[^>]*r:embed="([^"]+)"/);
    if (blipMatch) {
      const extMatch = rBody.match(/<wp:extent\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
      runs.push({
        text: "",
        bold: false,
        italic: false,
        underline: false,
        strike: false,
        fontSize: rp.fontSize ?? resolved.fontSize ?? 11,
        fontKind: rp.fontKind ?? resolved.fontKind ?? "serif",
        color: rp.color ?? resolved.color ?? rgb(0.08, 0.08, 0.1),
        imageRelId: blipMatch[1],
        imageWidthPt: extMatch ? emuToPt(parseInt(extMatch[1], 10)) : 240,
        imageHeightPt: extMatch ? emuToPt(parseInt(extMatch[2], 10)) : 160,
      });
    }

    if (/<w:br\b[^>]*w:type="page"/.test(rBody)) {
      runs.push({
        text: "\f",
        bold: false,
        italic: false,
        underline: false,
        strike: false,
        fontSize: rp.fontSize ?? resolved.fontSize ?? 11,
        fontKind: rp.fontKind ?? resolved.fontKind ?? "serif",
        color: rgb(0, 0, 0),
      });
    }

    const withControls = rBody
      .replace(/<w:tab\b[^>]*\/>/g, "<w:t>    </w:t>")
      .replace(/<w:br\b(?![^>]*w:type="page")[^>]*\/>/g, "<w:t>\n</w:t>");

    const tRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
    let tm: RegExpExecArray | null;
    while ((tm = tRegex.exec(withControls)) !== null) {
      runs.push({
        text: decodeXmlEntities(tm[1]),
        bold: rp.bold ?? resolved.bold ?? false,
        italic: rp.italic ?? resolved.italic ?? false,
        underline: rp.underline ?? resolved.underline ?? false,
        strike: rp.strike ?? false,
        fontSize: rp.fontSize ?? resolved.fontSize ?? 11,
        fontKind: rp.fontKind ?? resolved.fontKind ?? "serif",
        color: rp.color ?? resolved.color ?? rgb(0.08, 0.08, 0.1),
        highlight: rp.highlight,
      });
    }
  }

  return {
    type: "paragraph",
    runs,
    align,
    spaceBefore: spBefore ? twipsToPt(parseInt(spBefore[1], 10)) : resolved.spaceBefore ?? 0,
    spaceAfter: spAfter ? twipsToPt(parseInt(spAfter[1], 10)) : resolved.spaceAfter ?? 5,
    lineSpacingMult: lineMatch
      ? Math.max(1.05, Math.min(2.5, parseInt(lineMatch[1], 10) / 240))
      : resolved.lineSpacingMult ?? 1.25,
    indentLeft: indLeft ? twipsToPt(parseInt(indLeft[1], 10)) : 0,
    indentRight: indRight ? twipsToPt(parseInt(indRight[1], 10)) : 0,
    firstLineIndent: indFirst
      ? twipsToPt(parseInt(indFirst[1], 10))
      : indHanging
      ? -twipsToPt(parseInt(indHanging[1], 10))
      : 0,
    pageBreakBefore,
    listPrefix: isListItem ? "•  " : undefined,
  };
}

function parseTableXml(
  tblXml: string,
  defaultStyle: StyleDef,
  styles: Map<string, StyleDef>
): TableBlock {
  const colWidthsPt: number[] = [];
  const gridMatch = tblXml.match(/<w:tblGrid>([\s\S]*?)<\/w:tblGrid>/);
  if (gridMatch) {
    for (const gm of gridMatch[1].matchAll(/<w:gridCol\b[^>]*w:w="(\d+)"/g)) {
      colWidthsPt.push(twipsToPt(parseInt(gm[1], 10)));
    }
  }

  const hasTblBorders = !/<w:tblBorders>[\s\S]*?<w:top\b[^>]*w:val="none"[\s\S]*?<w:left\b[^>]*w:val="none"/.test(tblXml);
  const rows: TableCellBlock[][] = [];
  const rowRegex = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRegex.exec(tblXml)) !== null) {
    const cells: TableCellBlock[] = [];
    const cellRegex = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRegex.exec(rm[1])) !== null) {
      const tcBody = cm[1];
      const tcPr = tcBody.match(/<w:tcPr>([\s\S]*?)<\/w:tcPr>/)?.[1] ?? "";
      const spanMatch = tcPr.match(/<w:gridSpan\b[^>]*w:val="(\d+)"/);
      const gridSpan = spanMatch ? Math.max(1, parseInt(spanMatch[1], 10)) : 1;
      const wMatch = tcPr.match(/<w:tcW\b[^>]*w:w="(\d+)"[^>]*w:type="dxa"/);
      const fillMatch = tcPr.match(/<w:shd\b[^>]*w:fill="([^"]+)"/);
      const fill = fillMatch && fillMatch[1] !== "auto" && fillMatch[1].toLowerCase() !== "ffffff"
        ? parseHexColor(fillMatch[1])
        : undefined;

      const paragraphs: ParagraphBlock[] = [];
      for (const pm of tcBody.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)) {
        const para = parseParagraphXml(pm[0], defaultStyle, styles);
        para.spaceAfter = Math.min(para.spaceAfter, 3);
        paragraphs.push(para);
      }
      if (paragraphs.length === 0) {
        paragraphs.push({
          type: "paragraph",
          runs: [],
          align: "left",
          spaceBefore: 0,
          spaceAfter: 0,
          lineSpacingMult: 1.15,
          indentLeft: 0,
          indentRight: 0,
          firstLineIndent: 0,
        });
      }

      cells.push({
        paragraphs,
        widthPt: wMatch ? twipsToPt(parseInt(wMatch[1], 10)) : undefined,
        gridSpan,
        fill,
        hasBorder: hasTblBorders,
      });
    }
    if (cells.length > 0) rows.push(cells);
  }

  return { type: "table", rows, colWidthsPt };
}

function getFont(bundles: Record<FontKind, FontBundle>, kind: FontKind, bold: boolean, italic: boolean): PDFFont {
  const b = bundles[kind] ?? bundles.serif;
  if (bold && italic) return b.boldItalic;
  if (bold) return b.bold;
  if (italic) return b.italic;
  return b.regular;
}

async function loadFontBundles(pdfDoc: PDFDocument): Promise<Record<FontKind, FontBundle>> {
  pdfDoc.registerFontkit(fontkit);
  const loadOne = async (kind: FontKind): Promise<FontBundle> => {
    try {
      const p = FONT_PATHS[kind];
      const [regB, boldB, italB, biB] = await Promise.all([
        fs.readFile(p.regular),
        fs.readFile(p.bold),
        fs.readFile(p.italic),
        fs.readFile(p.boldItalic),
      ]);
      const [regular, bold, italic, boldItalic] = await Promise.all([
        pdfDoc.embedFont(regB, { subset: true }),
        pdfDoc.embedFont(boldB, { subset: true }),
        pdfDoc.embedFont(italB, { subset: true }),
        pdfDoc.embedFont(biB, { subset: true }),
      ]);
      return { regular, bold, italic, boldItalic };
    } catch {
      const [regular, bold, italic, boldItalic] = await Promise.all([
        pdfDoc.embedFont(kind === "mono" ? StandardFonts.Courier : kind === "sans" ? StandardFonts.Helvetica : StandardFonts.TimesRoman),
        pdfDoc.embedFont(kind === "mono" ? StandardFonts.CourierBold : kind === "sans" ? StandardFonts.HelveticaBold : StandardFonts.TimesRomanBold),
        pdfDoc.embedFont(kind === "mono" ? StandardFonts.CourierOblique : kind === "sans" ? StandardFonts.HelveticaOblique : StandardFonts.TimesRomanItalic),
        pdfDoc.embedFont(kind === "mono" ? StandardFonts.CourierBoldOblique : kind === "sans" ? StandardFonts.HelveticaBoldOblique : StandardFonts.TimesRomanBoldItalic),
      ]);
      return { regular, bold, italic, boldItalic };
    }
  };

  const [serif, sans, mono] = await Promise.all([loadOne("serif"), loadOne("sans"), loadOne("mono")]);
  return { serif, sans, mono };
}

interface LayoutPiece {
  text: string;
  font: PDFFont;
  fontSize: number;
  width: number;
  color: RGB;
  underline: boolean;
  strike: boolean;
  highlight?: RGB;
}

function wrapRunsToLines(
  runs: TextRun[],
  bundles: Record<FontKind, FontBundle>,
  maxWidth: number
): Array<{ pieces: LayoutPiece[]; maxSize: number; width: number }> {
  const tokens: LayoutPiece[] = [];
  for (const run of runs) {
    if (run.imageRelId || run.text === "\f") continue;
    const font = getFont(bundles, run.fontKind, run.bold, run.italic);
    const safe = sanitizeTextForFont(run.text, font);
    const parts = safe.split(/(\n|\s+)/);
    for (const part of parts) {
      if (!part) continue;
      if (part === "\n") {
        tokens.push({
          text: "\n",
          font,
          fontSize: run.fontSize,
          width: 0,
          color: run.color,
          underline: run.underline,
          strike: run.strike,
          highlight: run.highlight,
        });
      } else {
        tokens.push({
          text: part,
          font,
          fontSize: run.fontSize,
          width: font.widthOfTextAtSize(part, run.fontSize),
          color: run.color,
          underline: run.underline,
          strike: run.strike,
          highlight: run.highlight,
        });
      }
    }
  }

  const lines: Array<{ pieces: LayoutPiece[]; maxSize: number; width: number }> = [];
  let cur: LayoutPiece[] = [];
  let curW = 0;
  let curMax = 11;

  const flush = () => {
    while (cur.length > 0 && /^\s+$/.test(cur[cur.length - 1].text)) {
      curW -= cur.pop()!.width;
    }
    lines.push({ pieces: cur, maxSize: curMax, width: Math.max(0, curW) });
    cur = [];
    curW = 0;
    curMax = 11;
  };

  for (const tok of tokens) {
    if (tok.text === "\n") {
      flush();
      continue;
    }
    if (cur.length === 0 && /^\s+$/.test(tok.text)) continue;

    if (curW + tok.width <= maxWidth || cur.length === 0) {
      cur.push(tok);
      curW += tok.width;
      curMax = Math.max(curMax, tok.fontSize);
    } else {
      flush();
      if (!/^\s+$/.test(tok.text)) {
        cur.push(tok);
        curW += tok.width;
        curMax = Math.max(curMax, tok.fontSize);
      }
    }
  }
  if (cur.length > 0 || lines.length === 0) flush();
  return lines;
}

export async function convertWordBufferToPdfFallback(buffer: Buffer, filename: string): Promise<Buffer> {
  const lower = filename.toLowerCase();
  const pdfDoc = await PDFDocument.create();
  const bundles = await loadFontBundles(pdfDoc);

  let blocks: DocBlock[] = [];
  let setup: PageSetup = {
    width: 595.28,
    height: 841.89,
    marginTop: 56.7,
    marginRight: 56.7,
    marginBottom: 56.7,
    marginLeft: 70.9,
  };
  const images = new Map<string, PDFImage>();

  if (lower.endsWith(".docx")) {
    try {
      const zip = await JSZip.loadAsync(buffer);
      const docXml = await zip.file("word/document.xml")?.async("string");
      const stylesXml = (await zip.file("word/styles.xml")?.async("string")) ?? "";
      const relsXml = (await zip.file("word/_rels/document.xml.rels")?.async("string")) ?? "";

      if (docXml) {
        setup = parsePageSetup(docXml);
        const { defaultStyle, styles } = parseStylesXml(stylesXml);

        // Load embedded images
        for (const rm of relsXml.matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"[^>]*>/g)) {
          const relId = rm[1];
          const target = rm[2].replace(/^\/+/, "");
          const zipPath = target.startsWith("word/") ? target : `word/${target}`;
          if (!/\.(png|jpe?g)$/i.test(zipPath)) continue;
          const imgFile = zip.file(zipPath);
          if (!imgFile) continue;
          try {
            const bytes = await imgFile.async("uint8array");
            const img = zipPath.toLowerCase().endsWith(".png")
              ? await pdfDoc.embedPng(bytes)
              : await pdfDoc.embedJpg(bytes);
            images.set(relId, img);
          } catch {
            // Skip unreadable images
          }
        }

        const bodyXml = docXml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/)?.[1] ?? docXml;
        const blockRegex = /<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
        let bm: RegExpExecArray | null;
        while ((bm = blockRegex.exec(bodyXml)) !== null) {
          if (bm[0].startsWith("<w:tbl")) {
            blocks.push(parseTableXml(bm[0], defaultStyle, styles));
          } else {
            blocks.push(parseParagraphXml(bm[0], defaultStyle, styles));
          }
        }
      }
    } catch (err) {
      console.warn("[docxFallbackPdf] DOCX parse fallback to WordExtractor:", err);
    }
  }

  if (blocks.length === 0) {
    const extractor = new WordExtractor();
    const extracted = await extractor.extract(buffer);
    const body = extracted.getBody() || "";
    blocks = body.split(/\r?\n/).map((line) => ({
      type: "paragraph",
      runs: [
        {
          text: line,
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          fontSize: 12,
          fontKind: "serif",
          color: rgb(0.08, 0.08, 0.1),
        },
      ],
      align: "left",
      spaceBefore: 0,
      spaceAfter: 5,
      lineSpacingMult: 1.3,
      indentLeft: 0,
      indentRight: 0,
      firstLineIndent: 0,
    }));
  }

  const contentW = setup.width - setup.marginLeft - setup.marginRight;
  let page: PDFPage = pdfDoc.addPage([setup.width, setup.height]);
  let cursorY = setup.height - setup.marginTop;

  const newPage = () => {
    page = pdfDoc.addPage([setup.width, setup.height]);
    cursorY = setup.height - setup.marginTop;
  };

  const drawParagraphBlock = (para: ParagraphBlock, areaLeft: number, areaWidth: number) => {
    if (para.pageBreakBefore && cursorY < setup.height - setup.marginTop - 5) {
      newPage();
    }
    cursorY -= para.spaceBefore;

    const runs = para.listPrefix
      ? [
          {
            text: para.listPrefix,
            bold: true,
            italic: false,
            underline: false,
            strike: false,
            fontSize: para.runs[0]?.fontSize ?? 11,
            fontKind: para.runs[0]?.fontKind ?? "serif",
            color: para.runs[0]?.color ?? rgb(0.08, 0.08, 0.1),
          },
          ...para.runs,
        ]
      : para.runs;

    if (runs.some((r) => r.text === "\f")) {
      newPage();
    }

    // Draw embedded images in this paragraph
    for (const r of runs) {
      if (r.imageRelId && images.has(r.imageRelId)) {
        const img = images.get(r.imageRelId)!;
        const rawW = r.imageWidthPt ?? img.width;
        const rawH = r.imageHeightPt ?? img.height;
        const scale = Math.min(1, areaWidth / Math.max(1, rawW));
        const drawW = rawW * scale;
        const drawH = rawH * scale;
        if (cursorY - drawH < setup.marginBottom) newPage();
        const x =
          para.align === "center"
            ? areaLeft + (areaWidth - drawW) / 2
            : para.align === "right"
            ? areaLeft + areaWidth - drawW
            : areaLeft;
        page.drawImage(img, { x, y: cursorY - drawH, width: drawW, height: drawH });
        cursorY -= drawH + 4;
      }
    }

    const effLeft = areaLeft + para.indentLeft;
    const effWidth = Math.max(40, areaWidth - para.indentLeft - para.indentRight);
    const lines = wrapRunsToLines(runs, bundles, effWidth);

    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const lineH = Math.max(12, line.maxSize * para.lineSpacingMult);
      if (cursorY - lineH < setup.marginBottom) newPage();

      const firstOffset = li === 0 ? para.firstLineIndent : 0;
      let x = effLeft + firstOffset;
      if (para.align === "center") {
        x = effLeft + Math.max(0, (effWidth - line.width) / 2);
      } else if (para.align === "right") {
        x = effLeft + Math.max(0, effWidth - line.width);
      }

      const baselineY = cursorY - line.maxSize;
      for (const piece of line.pieces) {
        if (piece.highlight) {
          page.drawRectangle({
            x,
            y: baselineY - 2,
            width: piece.width,
            height: piece.fontSize + 3,
            color: piece.highlight,
          });
        }
        page.drawText(piece.text, {
          x,
          y: baselineY,
          size: piece.fontSize,
          font: piece.font,
          color: piece.color,
        });
        if (piece.underline) {
          page.drawLine({
            start: { x, y: baselineY - 1.5 },
            end: { x: x + piece.width, y: baselineY - 1.5 },
            thickness: 0.6,
            color: piece.color,
          });
        }
        if (piece.strike) {
          page.drawLine({
            start: { x, y: baselineY + piece.fontSize * 0.3 },
            end: { x: x + piece.width, y: baselineY + piece.fontSize * 0.3 },
            thickness: 0.6,
            color: piece.color,
          });
        }
        x += piece.width;
      }
      cursorY -= lineH;
    }

    cursorY -= para.spaceAfter;
  };

  for (const block of blocks) {
    if (block.type === "paragraph") {
      drawParagraphBlock(block, setup.marginLeft, contentW);
    } else {
      const colCount = Math.max(
        block.colWidthsPt.length,
        ...block.rows.map((r) => r.reduce((s, c) => s + c.gridSpan, 0))
      );
      const totalDeclared = block.colWidthsPt.reduce((a, b) => a + b, 0);
      const colWidths =
        block.colWidthsPt.length > 0 && totalDeclared > 0
          ? block.colWidthsPt.map((w) => (w / totalDeclared) * contentW)
          : Array.from({ length: Math.max(1, colCount) }, () => contentW / Math.max(1, colCount));

      for (const row of block.rows) {
        const padX = 5;
        const padY = 4;
        // Estimate row height
        let rowHeight = 18;
        let colIdx = 0;
        const cellMeta = row.map((cell) => {
          const spanCols = colWidths.slice(colIdx, colIdx + cell.gridSpan);
          const cellW = spanCols.reduce((a, b) => a + b, 0) || contentW / Math.max(1, row.length);
          const innerW = Math.max(20, cellW - padX * 2);
          let estH = padY * 2;
          const wrappedParas = cell.paragraphs.map((p) => {
            const lines = wrapRunsToLines(p.runs, bundles, innerW);
            const h = lines.reduce((sum, l) => sum + Math.max(12, l.maxSize * 1.2), 0) + p.spaceAfter;
            estH += h;
            return lines;
          });
          rowHeight = Math.max(rowHeight, estH);
          const startCol = colIdx;
          colIdx += cell.gridSpan;
          return { cell, startCol, cellW, innerW, wrappedParas };
        });

        if (cursorY - rowHeight < setup.marginBottom) newPage();
        const rowTop = cursorY;
        let xCursor = setup.marginLeft;

        for (const meta of cellMeta) {
          if (meta.cell.fill) {
            page.drawRectangle({
              x: xCursor,
              y: rowTop - rowHeight,
              width: meta.cellW,
              height: rowHeight,
              color: meta.cell.fill,
            });
          }
          if (meta.cell.hasBorder) {
            page.drawRectangle({
              x: xCursor,
              y: rowTop - rowHeight,
              width: meta.cellW,
              height: rowHeight,
              borderColor: rgb(0.45, 0.48, 0.52),
              borderWidth: 0.5,
            });
          }

          let cy = rowTop - padY;
          for (let pi = 0; pi < meta.cell.paragraphs.length; pi++) {
            const p = meta.cell.paragraphs[pi];
            const lines = meta.wrappedParas[pi];
            for (const line of lines) {
              const lh = Math.max(12, line.maxSize * 1.2);
              let tx = xCursor + padX;
              if (p.align === "center") tx = xCursor + (meta.cellW - line.width) / 2;
              else if (p.align === "right") tx = xCursor + meta.cellW - padX - line.width;
              const by = cy - line.maxSize;
              for (const piece of line.pieces) {
                page.drawText(piece.text, { x: tx, y: by, size: piece.fontSize, font: piece.font, color: piece.color });
                tx += piece.width;
              }
              cy -= lh;
            }
            cy -= p.spaceAfter;
          }
          xCursor += meta.cellW;
        }
        cursorY -= rowHeight;
      }
      cursorY -= 6;
    }
  }

  return Buffer.from(await pdfDoc.save());
}
