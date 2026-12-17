/**
 * Client-side export, replacing backend/app/generator/exporter.py.
 *
 * applyAcceptedChanges is a direct port. The document generators differ in
 * one respect: the backend rebuilt the resume from parsed sections/bullets
 * (dropping non-bullet lines); these generators preserve the full updated
 * text line-for-line, which is safer for a resume the user is about to send.
 * PDF is a minimal hand-built PDF (Helvetica, wrapped, paginated); DOCX is a
 * minimal Office Open XML package (stored-zip). No dependencies.
 */
import { matchSectionHeader } from './sectionParser';
import { pySplitLines, pySplitWords } from './pyCompat';

export interface AcceptedChange {
  original_text: string;
  suggested_text: string;
}

export function applyAcceptedChanges(originalText: string, acceptedChanges: AcceptedChange[]): string {
  /** Substitutes accepted suggestions into the original resume text. */
  let updated = originalText;
  for (const change of acceptedChanges) {
    const orig = (change.original_text ?? '').trim();
    const sugg = (change.suggested_text ?? '').trim();
    if (orig && sugg) {
      if (updated.includes(orig)) {
        updated = updated.split(orig).join(sugg);
      } else {
        // Fallback fuzzy match (normalized whitespace)
        const origNorm = pySplitWords(orig).join(' ');
        const lines = pySplitLines(updated);
        const replacedLines = lines.map((line) => {
          const lineNorm = pySplitWords(line).join(' ');
          return lineNorm.includes(origNorm) ? lineNorm.split(origNorm).join(sugg) : line;
        });
        updated = replacedLines.join('\n');
      }
    }
  }
  return updated;
}

export function exportResume(
  originalText: string,
  fileType: string,
  acceptedChanges: AcceptedChange[],
  filename?: string,
  targetFormat?: string,
): { blob: Blob; downloadName: string } {
  const updatedText = applyAcceptedChanges(originalText, acceptedChanges);

  // Clean base name
  const cleanBase = (filename || 'resume').replace(/\.(pdf|docx)$/i, '');

  // Determine format: requested format or original file_type
  let fmt = (targetFormat || fileType || 'pdf').toLowerCase().replace(/^\.+|\.+$/g, '');
  if (fmt !== 'pdf' && fmt !== 'docx') {
    fmt = (filename || '').toLowerCase().includes('docx') ? 'docx' : 'pdf';
  }

  if (fmt === 'docx') {
    return {
      blob: new Blob([generateDocx(updatedText) as BlobPart], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
      downloadName: `${cleanBase}_ATS_Optimized.docx`,
    };
  }
  return {
    blob: new Blob([generatePdf(updatedText) as BlobPart], { type: 'application/pdf' }),
    downloadName: `${cleanBase}_ATS_Optimized.pdf`,
  };
}

// ------------------------------- PDF -------------------------------

/** Map text to WinAnsi-safe ASCII for the base-14 Helvetica font. */
function toPdfSafeText(text: string): string {
  return text
    .replace(/[•●▪▸]/g, '-')
    .replace(/[–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/g, '');
}

function wrapLine(line: string, maxChars: number): string[] {
  if (line.length <= maxChars) return [line];
  const indent = /^\s*[-*]\s/.test(line) ? '  ' : '';
  const words = line.split(/\s+/).filter(Boolean);
  const wrapped: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length > maxChars && current) {
      wrapped.push(current);
      current = indent + word;
    } else {
      current = candidate;
    }
  }
  if (current) wrapped.push(current);
  return wrapped.length > 0 ? wrapped : [''];
}

interface PdfLine {
  text: string;
  bold: boolean;
  size: number;
  spaceBefore: number;
}

function layoutLines(updatedText: string): PdfLine[] {
  const rawLines = pySplitLines(updatedText);
  const firstContentIdx = rawLines.findIndex((l) => l.trim().length > 0);
  const lines: PdfLine[] = [];
  rawLines.forEach((raw, idx) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (idx === firstContentIdx) {
      lines.push({ text: trimmed, bold: true, size: 18, spaceBefore: 0 });
    } else if (matchSectionHeader(trimmed)) {
      lines.push({ text: trimmed.toUpperCase(), bold: true, size: 11, spaceBefore: 10 });
    } else {
      for (const part of wrapLine(trimmed, 98)) {
        lines.push({ text: part, bold: false, size: 9.5, spaceBefore: 0 });
      }
    }
  });
  return lines;
}

export function generatePdf(updatedText: string): Uint8Array {
  const lines = layoutLines(updatedText);
  const pageWidth = 612; // US Letter
  const pageHeight = 792;
  const margin = 40;
  const usableHeight = pageHeight - margin * 2;

  // Paginate
  const pages: PdfLine[][] = [];
  let page: PdfLine[] = [];
  let used = 0;
  for (const line of lines) {
    const height = line.size * 1.45 + line.spaceBefore;
    if (used + height > usableHeight && page.length > 0) {
      pages.push(page);
      page = [];
      used = 0;
    }
    page.push(line);
    used += height;
  }
  if (page.length > 0 || pages.length === 0) pages.push(page);

  const escapePdf = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Helvetica, 4: Helvetica-Bold, then page/content pairs
  const pageObjNums = pages.map((_, i) => 5 + i * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';

  pages.forEach((pageLines, i) => {
    const pageNum = 5 + i * 2;
    const contentNum = pageNum + 1;
    objects[pageNum] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentNum} 0 R >>`;

    let y = pageHeight - margin;
    const stream: string[] = [];
    for (const line of pageLines) {
      y -= line.spaceBefore + line.size;
      const font = line.bold ? 'F2' : 'F1';
      stream.push(
        `BT /${font} ${line.size} Tf ${margin} ${y.toFixed(1)} Td (${escapePdf(toPdfSafeText(line.text))}) Tj ET`,
      );
      y -= line.size * 0.45;
    }
    const content = stream.join('\n');
    objects[contentNum] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });

  // Assemble with byte-accurate xref (content is ASCII-only after sanitising)
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  const maxObj = objects.length - 1;
  for (let n = 1; n <= maxObj; n += 1) {
    offsets[n] = pdf.length;
    pdf += `${n} 0 obj\n${objects[n]}\nendobj\n`;
  }
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${maxObj + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= maxObj; n += 1) {
    pdf += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${maxObj + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  return new TextEncoder().encode(pdf);
}

// ------------------------------- DOCX -------------------------------

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function documentXml(updatedText: string): string {
  const rawLines = pySplitLines(updatedText);
  const firstContentIdx = rawLines.findIndex((l) => l.trim().length > 0);
  const paragraphs: string[] = [];

  rawLines.forEach((raw, idx) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    let runProps = '<w:sz w:val="20"/><w:color w:val="334155"/>';
    let text = trimmed;
    let spacing = '<w:spacing w:after="60"/>';
    if (idx === firstContentIdx) {
      runProps = '<w:b/><w:sz w:val="36"/><w:color w:val="0F172A"/>';
      spacing = '<w:spacing w:after="40"/>';
    } else if (matchSectionHeader(trimmed)) {
      text = trimmed.toUpperCase();
      runProps = '<w:b/><w:sz w:val="22"/><w:color w:val="1E293B"/>';
      spacing = '<w:spacing w:before="240" w:after="80"/>';
    }
    paragraphs.push(
      `<w:p><w:pPr>${spacing}</w:pPr><w:r><w:rPr>${runProps}</w:rPr>` +
        `<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`,
    );
  });

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body>${paragraphs.join('')}` +
    '<w:sectPr><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr>' +
    '</w:body></w:document>'
  );
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Minimal stored (uncompressed) ZIP archive. */
export function zipStore(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, 0, true); // stored
    local.setUint32(14, crc, true);
    local.setUint32(18, entry.data.length, true);
    local.setUint32(22, entry.data.length, true);
    local.setUint16(26, nameBytes.length, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, entry.data);

    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, entry.data.length, true);
    cen.setUint32(24, entry.data.length, true);
    cen.setUint16(28, nameBytes.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameBytes);

    offset += 30 + nameBytes.length + entry.data.length;
  }

  const centralSize = central.reduce((sum, c) => sum + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const total = all.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of all) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

export function generateDocx(updatedText: string): Uint8Array {
  const encoder = new TextEncoder();
  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '</Types>';
  const rels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '</Relationships>';

  return zipStore([
    { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
    { name: '_rels/.rels', data: encoder.encode(rels) },
    { name: 'word/document.xml', data: encoder.encode(documentXml(updatedText)) },
  ]);
}
