/**
 * Browser-only demo service layer.
 *
 * This module used to call the FastAPI backend (/api/...). It now runs the
 * ported deterministic engine (src/engine) entirely on the device: PDF/DOCX
 * parsing, ATS scoring, improvement suggestions and export all happen
 * locally and no resume data leaves the browser. The exported function
 * signatures are unchanged so the UI components did not need to change.
 *
 * AI improvement (the backend's optional Gemini "Layer B") is unavailable in
 * this demo: improveResume always returns aiUsed=false with an explicit
 * disclaimer, and suggestions come from the deterministic local rewriter.
 */
import { ParsedResume, ATSScorecard, ImprovementSuggestion, ExtractedSection } from '../types';
import {
  buildParsedResumeFromText,
  calculateAtsScore,
  exportResume,
  extractContactInfo,
  parseSections,
  suggestImprovements,
} from '../engine';
import { pySplitWords } from '../engine/pyCompat';
import { preserveDocxFormatting } from '../engine/docxPreserve';

export { buildParsedResumeFromText };

const MAX_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024; // backend settings.max_upload_size_bytes
const MIN_SCANNED_CHAR_THRESHOLD = 80; // backend settings.min_scanned_char_threshold

// ------------------------------- Parsing -------------------------------

function validateFileSignature(bytes: Uint8Array, filename: string): 'pdf' | 'docx' {
  /** Mirrors backend/app/parser/extractor.py validate_file_signature. */
  const lowerName = filename.toLowerCase();

  if (bytes.length === 0) {
    throw new Error('Uploaded file is empty (0 bytes).');
  }
  if (bytes.length > MAX_UPLOAD_SIZE_BYTES) {
    const limitMb = MAX_UPLOAD_SIZE_BYTES / (1024 * 1024);
    throw new Error(`File size exceeds the ${limitMb.toFixed(0)} MB upload limit.`);
  }

  if (lowerName.endsWith('.pdf')) {
    const signature = String.fromCharCode(...bytes.slice(0, 5));
    if (signature !== '%PDF-') {
      throw new Error('File has .pdf extension but does not contain a valid PDF signature.');
    }
    return 'pdf';
  }
  if (lowerName.endsWith('.docx')) {
    // DOCX is a ZIP file starting with PK\x03\x04
    if (!(bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) {
      throw new Error('File has .docx extension but does not contain a valid DOCX signature.');
    }
    return 'docx';
  }
  throw new Error('Unsupported file type. Only PDF and DOCX files are accepted.');
}

interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
}

/**
 * Groups positioned text items into lines (top-to-bottom, left-to-right) and
 * reports whether the page looks multi-column: several lines split by a wide
 * horizontal gap at a consistent position. This approximates the backend's
 * PyMuPDF block heuristic.
 */
function pdfPageToText(items: PdfTextItem[]): { text: string; multiColumn: boolean } {
  const lines: Array<{ y: number; items: PdfTextItem[] }> = [];
  for (const item of items) {
    if (!item.str.trim()) continue;
    const line = lines.find((l) => Math.abs(l.y - item.y) <= 2);
    if (line) {
      line.items.push(item);
    } else {
      lines.push({ y: item.y, items: [item] });
    }
  }
  lines.sort((a, b) => b.y - a.y);

  const splitPositions: number[] = [];
  const textLines = lines.map((line) => {
    const sorted = [...line.items].sort((a, b) => a.x - b.x);
    let text = '';
    let prevEnd: number | null = null;
    for (const item of sorted) {
      if (prevEnd !== null) {
        const gap = item.x - prevEnd;
        if (gap > 60 && text.trim().length > 0) {
          splitPositions.push(item.x);
        }
        if (gap > 1 && !text.endsWith(' ') && !item.str.startsWith(' ')) {
          text += ' ';
        }
      }
      text += item.str;
      prevEnd = item.x + item.width;
    }
    return text.trim();
  });

  // Multi-column only if the wide-gap split recurs at a similar x on
  // multiple lines (a single wide gap is usually just a header layout).
  let multiColumn = false;
  for (const pos of splitPositions) {
    if (splitPositions.filter((p) => Math.abs(p - pos) <= 40).length >= 3) {
      multiColumn = true;
      break;
    }
  }

  return { text: textLines.filter(Boolean).join('\n'), multiColumn };
}

/** Port of backend/app/parser/ocr_detector.py detect_scanned_pdf. */
function detectScannedPdf(
  pageCharCounts: number[],
  hasImages: boolean,
): { isScanned: boolean; ocrRecommended: boolean; message: string } {
  const totalPages = pageCharCounts.length;
  if (totalPages === 0) {
    return { isScanned: false, ocrRecommended: false, message: 'Empty document with no pages.' };
  }

  const totalChars = pageCharCounts.reduce((sum, c) => sum + c, 0);
  const pagesWithLittleText = pageCharCounts.filter((c) => c < MIN_SCANNED_CHAR_THRESHOLD).length;
  const avgCharsPerPage = totalChars / totalPages;

  if (totalChars < 40 && hasImages) {
    return {
      isScanned: true,
      ocrRecommended: true,
      message:
        'Scanned PDF detected: The document contains image layers with almost no extractable text. ' +
        'ATS software requires selectable digital text. OCR (Optical Character Recognition) is required ' +
        'to convert this into a searchable, machine-readable format.',
    };
  }

  if (pagesWithLittleText === totalPages && avgCharsPerPage < MIN_SCANNED_CHAR_THRESHOLD && hasImages) {
    return {
      isScanned: true,
      ocrRecommended: true,
      message:
        `Image-heavy document detected: Average extractable text is only ${Math.trunc(avgCharsPerPage)} characters per page. ` +
        'ATS parsers will likely fail to read your experience. Please provide a text-based PDF or DOCX.',
    };
  }

  if (totalChars === 0) {
    return {
      isScanned: true,
      ocrRecommended: true,
      message:
        'Zero text extracted: This document contains no machine-readable text. It is likely a scanned copy or photo. ' +
        'OCR processing is required to extract text.',
    };
  }

  return { isScanned: false, ocrRecommended: false, message: '' };
}

async function parsePdf(bytes: Uint8Array, filename: string): Promise<ParsedResume> {
  const pdfjs = await import('pdfjs-dist');
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  const loadingTask = pdfjs.getDocument({ data: bytes.slice() });
  let doc;
  try {
    doc = await loadingTask.promise;
  } catch (err: any) {
    if (err?.name === 'PasswordException') {
      throw new Error(
        'The PDF document is password-protected or encrypted. Please provide an unencrypted version.',
      );
    }
    throw new Error(`Failed to open PDF document. File may be corrupted: ${err?.message ?? err}`);
  }

  try {
    const pageCount = doc.numPages;
    if (pageCount === 0) {
      throw new Error('PDF document has 0 pages.');
    }

    const warnings: string[] = [];
    const pageTexts: string[] = [];
    const pageCharCounts: number[] = [];
    const linkUris: string[] = [];
    let hasImages = false;
    let hasTablesOrColumns = false;

    const imageOps = new Set(
      [
        pdfjs.OPS.paintImageXObject,
        pdfjs.OPS.paintInlineImageXObject,
        pdfjs.OPS.paintImageMaskXObject,
        pdfjs.OPS.paintImageXObjectRepeat,
        pdfjs.OPS.paintImageMaskXObjectRepeat,
      ].filter((op) => typeof op === 'number'),
    );

    for (let pageIdx = 1; pageIdx <= pageCount; pageIdx += 1) {
      const page = await doc.getPage(pageIdx);
      const textContent = await page.getTextContent();
      const items: PdfTextItem[] = [];
      for (const item of textContent.items) {
        if (!('str' in item)) continue;
        items.push({
          str: item.str,
          x: item.transform[4],
          y: item.transform[5],
          width: item.width,
        });
      }

      const { text: pageText, multiColumn } = pdfPageToText(items);
      if (multiColumn) hasTablesOrColumns = true;
      pageCharCounts.push(pageText.trim().length);
      if (pageText.trim()) pageTexts.push(pageText.trim());

      // Hyperlink annotations often hold LinkedIn/GitHub URLs that
      // never appear as visible text.
      try {
        const annotations = await page.getAnnotations();
        for (const annotation of annotations) {
          const uri = (annotation?.url ?? '').trim();
          if (uri && !linkUris.includes(uri)) linkUris.push(uri);
        }
      } catch {
        // Annotations are best-effort; text extraction already succeeded.
      }

      if (!hasImages) {
        try {
          const operatorList = await page.getOperatorList();
          hasImages = operatorList.fnArray.some((fn: number) => imageOps.has(fn));
        } catch {
          // Image detection is only for the scanned-PDF heuristic.
        }
      }
    }

    const scanned = detectScannedPdf(pageCharCounts, hasImages);
    if (scanned.isScanned) {
      warnings.push(scanned.message);
    }

    let fullRawText = pageTexts.join('\n\n').trim();
    const unseenLinks = linkUris.filter((u) => !fullRawText.includes(u));
    if (unseenLinks.length > 0) {
      fullRawText = `${fullRawText}\n${unseenLinks.join('\n')}`.trim();
    }

    if (hasTablesOrColumns) {
      warnings.push(
        'Possible multi-column or tabular layout detected in PDF. ' +
          'Some older ATS parsers may read across columns, scrambling content.',
      );
    }

    if (pySplitWords(fullRawText).length < 30 && !scanned.isScanned) {
      warnings.push('Very low word count detected. Make sure all resume content is visible and unflattened.');
    }

    return {
      filename,
      file_type: 'pdf',
      page_count: pageCount,
      word_count: pySplitWords(fullRawText).length,
      raw_text: fullRawText,
      contact_info: extractContactInfo(fullRawText),
      sections: parseSections(fullRawText),
      is_scanned_pdf: scanned.isScanned,
      ocr_recommended: scanned.ocrRecommended,
      warnings,
    };
  } finally {
    await loadingTask.destroy();
  }
}

async function parseDocx(bytes: Uint8Array, filename: string): Promise<ParsedResume> {
  const mammoth = (await import('mammoth')).default;
  let html: string;
  try {
    const result = await mammoth.convertToHtml({
      arrayBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    });
    html = result.value;
  } catch (err: any) {
    throw new Error(
      `Failed to open DOCX document. File may be corrupted or not a valid Word document: ${err?.message ?? err}`,
    );
  }

  const warnings: string[] = [];
  const paragraphsText: string[] = [];
  const dom = new DOMParser().parseFromString(html, 'text/html');

  // Note: mammoth converts the document body only, so header/footer text
  // (which the backend extracted via python-docx) is not available here.
  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      const tag = child.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) {
        const txt = (child.textContent ?? '').trim();
        if (txt) paragraphsText.push(`\n${txt}\n`);
      } else if (tag === 'li') {
        const txt = (child.textContent ?? '').trim();
        if (txt) paragraphsText.push(`• ${txt}`);
      } else if (tag === 'table') {
        warnings.push(
          'Document contains tables. Some ATS systems struggle to extract text sequentially from table cells. ' +
            'Consider standard paragraph and bullet formatting.',
        );
        for (const row of Array.from(child.querySelectorAll('tr'))) {
          const rowCells = Array.from(row.querySelectorAll('td, th'))
            .map((cell) => (cell.textContent ?? '').trim())
            .filter(Boolean);
          // Deduplicate contiguous identical cells from merged columns
          const dedupedCells: string[] = [];
          for (const cellTxt of rowCells) {
            if (dedupedCells.length === 0 || cellTxt !== dedupedCells[dedupedCells.length - 1]) {
              dedupedCells.push(cellTxt);
            }
          }
          if (dedupedCells.length > 0) {
            paragraphsText.push(dedupedCells.join(' | '));
          }
        }
      } else if (tag === 'p') {
        const txt = (child.textContent ?? '').trim();
        if (txt) paragraphsText.push(txt);
      } else {
        walk(child);
      }
    }
  };
  walk(dom.body);

  const fullRawText = paragraphsText.join('\n').trim();
  if (fullRawText.length === 0) {
    throw new Error('DOCX document contains no readable text.');
  }

  const wordCount = pySplitWords(fullRawText).length;
  return {
    filename,
    file_type: 'docx',
    page_count: Math.max(1, Math.floor(wordCount / 450)), // Heuristic estimation for docx
    word_count: wordCount,
    raw_text: fullRawText,
    contact_info: extractContactInfo(fullRawText),
    sections: parseSections(fullRawText),
    is_scanned_pdf: false,
    ocr_recommended: false,
    warnings,
  };
}

export async function parseResume(file: File): Promise<ParsedResume> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fileType = validateFileSignature(bytes, file.name);
  return fileType === 'pdf' ? parsePdf(bytes, file.name) : parseDocx(bytes, file.name);
}

// ------------------------------- Analysis -------------------------------

export async function analyzeResume(
  resumeText: string,
  jobDescription?: string,
  filename?: string,
  parsedResume?: ParsedResume,
): Promise<ATSScorecard> {
  if (!resumeText || !resumeText.trim()) {
    throw new Error('Resume text cannot be empty.');
  }

  let parsed: ParsedResume;
  if (parsedResume && parsedResume.raw_text === resumeText) {
    // Unedited upload/sample: score the parsed structure as-is, exactly as
    // the backend route did with a supplied parsed_resume.
    parsed = parsedResume;
  } else if (parsedResume) {
    // The user edited the extracted text: re-derive sections/contact/word
    // count from the current text instead of scoring stale structure, while
    // keeping document-level facts (format, pages, layout warnings).
    parsed = {
      ...parsedResume,
      raw_text: resumeText,
      word_count: pySplitWords(resumeText).length,
      contact_info: extractContactInfo(resumeText),
      sections: parseSections(resumeText),
    };
  } else {
    parsed = buildParsedResumeFromText(resumeText, filename || 'resume.pdf');
  }

  return calculateAtsScore(parsed, jobDescription ?? null);
}

// ----------------------------- Improvement ------------------------------

export async function improveResume(
  resumeText: string,
  jobDescription?: string,
  sections?: ExtractedSection[],
  useAI: boolean = false,
): Promise<{ suggestions: ImprovementSuggestion[]; aiUsed: boolean; disclaimer: string }> {
  if (!resumeText || !resumeText.trim()) {
    throw new Error('Resume text cannot be empty.');
  }

  const suggestions = suggestImprovements(resumeText, jobDescription ?? null, sections ?? null);

  const disclaimer = useAI
    ? 'AI improvement is unavailable in this browser-only demo — nothing is sent to an AI service and no data leaves your device. ' +
      'Showing deterministic local rule-based suggestions instead. Replace bracketed placeholders like [X%] with your real measured results.'
    : 'Generated using the local rule-based engine (Layer A), entirely in your browser — no data leaves your device. ' +
      'Replace bracketed placeholders like [X%] with your real measured results; never estimate a metric.';

  return { suggestions, aiUsed: false, disclaimer };
}

export async function checkHealth(): Promise<boolean> {
  // The engine runs locally; there is no backend to be unhealthy.
  return true;
}

// ------------------------------- Export ---------------------------------

export interface ExportResult {
  blob: Blob;
  downloadName: string;
  /** True when the uploaded DOCX was edited in place, keeping its formatting. */
  preservedFormatting: boolean;
  /** Accepted changes that could not be located in the original document. */
  unappliedCount: number;
  warning?: string;
}

export async function exportResumeDocument(
  resumeText: string,
  fileType: string = 'pdf',
  acceptedChanges: { original_text: string; suggested_text: string }[],
  filename?: string,
  targetFormat?: string,
  originalFile?: File | null,
): Promise<ExportResult> {
  if (!resumeText || !resumeText.trim()) {
    throw new Error('Resume text cannot be empty.');
  }

  const effectiveFormat = (targetFormat || fileType || 'pdf').toLowerCase();
  const originalIsDocx =
    !!originalFile && originalFile.name.toLowerCase().endsWith('.docx');

  // Format-preserving path: edit the uploaded DOCX in place so the user's
  // fonts, colours, layout, tables and headers/footers survive. Only the
  // accepted bullet text changes. Falls back to the regenerated export if
  // the original package cannot be edited.
  if (effectiveFormat.includes('docx') && originalIsDocx && originalFile) {
    try {
      const originalBytes = new Uint8Array(await originalFile.arrayBuffer());
      const result = await preserveDocxFormatting(originalBytes, acceptedChanges);
      const cleanBase = (filename || originalFile.name || 'resume').replace(/\.(pdf|docx)$/i, '');
      return {
        blob: new Blob([result.bytes as BlobPart], {
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }),
        downloadName: `${cleanBase}_Updated.docx`,
        preservedFormatting: true,
        unappliedCount: result.unapplied.length,
        warning:
          result.unapplied.length > 0
            ? `${result.unapplied.length} accepted change(s) could not be located in your original ` +
              'document (the text may have been edited after upload), so they were not applied. ' +
              'Your original formatting was preserved for the rest.'
            : undefined,
      };
    } catch (err: any) {
      const fallback = exportResume(resumeText, fileType, acceptedChanges, filename, targetFormat);
      return {
        ...fallback,
        preservedFormatting: false,
        unappliedCount: 0,
        warning:
          'Your original DOCX could not be edited in place ' +
          `(${err?.message ?? 'unknown error'}), so a clean ATS-formatted document was generated instead.`,
      };
    }
  }

  // Regenerated export (PDF, or DOCX when the upload was not a DOCX).
  const generated = exportResume(resumeText, fileType, acceptedChanges, filename, targetFormat);
  return { ...generated, preservedFormatting: false, unappliedCount: 0 };
}
