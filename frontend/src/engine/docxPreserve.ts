/**
 * Format-preserving DOCX export.
 *
 * A .docx file is a ZIP of XML parts. Instead of regenerating the document
 * from plain text (which loses the user's fonts, colours, columns, tables,
 * numbering, headers/footers and spacing), this module edits the original
 * package in place:
 *
 *   1. Read every ZIP entry (stored or deflated) from the uploaded file.
 *   2. In the text-bearing parts (document, headers, footers, footnotes,
 *      endnotes, comments), find the paragraph containing each accepted
 *      change's original text and replace only that text span.
 *   3. Re-zip every part. Parts that were not edited keep their exact
 *      decompressed bytes, so styles.xml, numbering.xml, theme, fonts,
 *      images and relationships are preserved untouched.
 *
 * Text in Word is often split across several runs (<w:r>/<w:t>) by spell
 * check, formatting changes or editing history, so matching is done on the
 * concatenated paragraph text with a character map back to the individual
 * text nodes. The replacement is written into the first run of the matched
 * span (keeping that run's formatting) and the remaining runs in the span
 * are cleared; text before/after the span in the same paragraph is kept.
 *
 * Matching is whitespace- and punctuation-normalised and ignores a leading
 * bullet character, because extraction adds "• " to list items whose bullet
 * actually comes from numbering.xml and is not present in the XML text.
 * Changes that cannot be located are reported back as `unapplied` rather
 * than silently dropped, so the UI can warn the user.
 */
import { zipStore, type AcceptedChange } from './exporter';

export interface DocxPreserveResult {
  bytes: Uint8Array;
  applied: AcceptedChange[];
  unapplied: AcceptedChange[];
}

interface ZipEntry {
  name: string;
  data: Uint8Array;
}

// ------------------------------- ZIP reading -------------------------------

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress DOCX files (no DecompressionStream).');
  }
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Reads a ZIP archive via its central directory. Supports the stored (0)
 * and deflate (8) methods Word produces; anything else is rejected so the
 * caller can fall back to the regenerated export.
 */
export async function readZipEntries(bytes: Uint8Array): Promise<ZipEntry[]> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // End of central directory record: scan backwards for its signature,
  // allowing for a trailing ZIP comment.
  let eocd = -1;
  const minPos = Math.max(0, bytes.length - 22 - 0xffff);
  for (let i = bytes.length - 22; i >= minPos; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a valid ZIP/DOCX file (no central directory).');

  const entryCount = view.getUint16(eocd + 10, true);
  let pos = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];

  for (let n = 0; n < entryCount; n += 1) {
    if (view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error('Corrupt ZIP central directory.');
    }
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const nameLength = view.getUint16(pos + 28, true);
    const extraLength = view.getUint16(pos + 30, true);
    const commentLength = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(bytes.slice(pos + 46, pos + 46 + nameLength));

    if (view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`Corrupt ZIP local header for ${name}.`);
    }
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = bytes.slice(dataStart, dataStart + compressedSize);

    let data: Uint8Array;
    if (method === 0) {
      data = compressed;
    } else if (method === 8) {
      data = await inflateRaw(compressed);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}.`);
    }
    entries.push({ name, data });
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

// ------------------------------ XML helpers --------------------------------

function decodeXmlText(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function encodeXmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Normalises text for matching while remembering where each normalised
 * character came from in the raw string. Collapses whitespace runs, maps
 * curly quotes/dashes and non-breaking spaces to their plain equivalents.
 */
function normalizeWithMap(raw: string): { text: string; map: number[] } {
  const chars: string[] = [];
  const map: number[] = [];
  let pendingSpaceAt = -1;

  for (let i = 0; i < raw.length; i += 1) {
    let ch = raw[i];
    if (ch === '‘' || ch === '’') ch = "'";
    else if (ch === '“' || ch === '”') ch = '"';
    else if (ch === '–' || ch === '—') ch = '-';
    else if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') ch = ' ';

    if (ch === ' ') {
      if (chars.length > 0 && pendingSpaceAt < 0) pendingSpaceAt = i;
      continue;
    }
    if (pendingSpaceAt >= 0) {
      chars.push(' ');
      map.push(pendingSpaceAt);
      pendingSpaceAt = -1;
    }
    chars.push(ch);
    map.push(i);
  }
  return { text: chars.join(''), map };
}

function normalizeTarget(text: string): string {
  // Extraction prefixes list items with a bullet that lives in
  // numbering.xml, not in the paragraph text.
  const stripped = text.trim().replace(/^[•●▪▸·\-*]\s+/, '');
  return normalizeWithMap(stripped).text;
}

interface TextNode {
  /** Offsets of the inner text within the paragraph XML. */
  innerStart: number;
  innerEnd: number;
  /** Full <w:t ...> opening tag, so xml:space can be added if needed. */
  openTag: string;
  text: string;
  /** Offset of this node's text within the concatenated paragraph text. */
  paraStart: number;
}

function paragraphTextNodes(paragraphXml: string): { nodes: TextNode[]; text: string } {
  const nodes: TextNode[] = [];
  let text = '';
  // <w:t>, <w:tab/> and <w:br/>/<w:cr/> all contribute visible text.
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab|br|cr)(?:\s[^>]*)?\/>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(paragraphXml)) !== null) {
    if (match[2]) {
      text += ' ';
      continue;
    }
    const inner = match[1];
    const innerStart = match.index + match[0].indexOf('>') + 1;
    const decoded = decodeXmlText(inner);
    nodes.push({
      innerStart,
      innerEnd: innerStart + inner.length,
      openTag: paragraphXml.slice(match.index, innerStart),
      text: decoded,
      paraStart: text.length,
    });
    text += decoded;
  }
  return { nodes, text };
}

/**
 * Replaces the raw character span [spanStart, spanEnd) of the paragraph
 * text with `replacement`, preserving surrounding runs and formatting.
 * Returns the updated paragraph XML, or null if the span covers no text
 * node (e.g. it only covers a tab/break).
 */
function replaceSpan(
  paragraphXml: string,
  nodes: TextNode[],
  spanStart: number,
  spanEnd: number,
  replacement: string,
): string | null {
  const overlapping = nodes.filter(
    (node) => node.paraStart < spanEnd && node.paraStart + node.text.length > spanStart,
  );
  if (overlapping.length === 0) return null;

  const first = overlapping[0];
  const last = overlapping[overlapping.length - 1];
  const prefix = first.text.slice(0, Math.max(0, spanStart - first.paraStart));
  const suffix = last.text.slice(Math.max(0, spanEnd - last.paraStart));

  const newTextByNode = new Map<TextNode, string>();
  for (const node of overlapping) newTextByNode.set(node, '');
  newTextByNode.set(first, prefix + replacement + (first === last ? suffix : ''));
  if (first !== last) newTextByNode.set(last, suffix);

  // Rewrite nodes back-to-front so earlier offsets stay valid.
  let result = paragraphXml;
  for (const node of [...overlapping].reverse()) {
    const newText = newTextByNode.get(node) ?? '';
    let openTag = node.openTag;
    if (/^\s|\s$/.test(newText) && !openTag.includes('xml:space')) {
      openTag = openTag.replace(/>$/, ' xml:space="preserve">');
    }
    result =
      result.slice(0, node.innerStart - node.openTag.length) +
      openTag +
      encodeXmlText(newText) +
      result.slice(node.innerEnd);
  }
  return result;
}

/**
 * Applies as many of `pending` as can be found in one XML part.
 * `consumed` tracks paragraph indexes already edited for a given original
 * text, so duplicate bullets are matched to successive occurrences.
 */
function applyChangesToXmlPart(
  partName: string,
  xml: string,
  pending: AcceptedChange[],
  consumed: Set<string>,
): { xml: string; applied: AcceptedChange[] } {
  const applied: AcceptedChange[] = [];
  let remaining = [...pending];

  const paragraphRe = /<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;
  let result = '';
  let lastIndex = 0;
  let paragraphIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = paragraphRe.exec(xml)) !== null) {
    result += xml.slice(lastIndex, match.index);
    let paragraphXml = match[0];
    lastIndex = match.index + match[0].length;
    const thisParagraph = paragraphIndex;
    paragraphIndex += 1;

    if (remaining.length > 0) {
      const { nodes, text } = paragraphTextNodes(paragraphXml);
      if (text.trim()) {
        const normalized = normalizeWithMap(text);
        for (const change of [...remaining]) {
          const target = normalizeTarget(change.original_text ?? '');
          if (!target) continue;
          let at = normalized.text.indexOf(target);
          if (at < 0) {
            at = normalized.text.toLowerCase().indexOf(target.toLowerCase());
          }
          if (at < 0) continue;

          const key = `${partName}@@${target}@@${thisParagraph}`;
          if (consumed.has(key)) continue;

          const spanStart = normalized.map[at];
          const spanEnd = normalized.map[at + target.length - 1] + 1;
          const updated = replaceSpan(
            paragraphXml,
            nodes,
            spanStart,
            spanEnd,
            (change.suggested_text ?? '').trim(),
          );
          if (updated === null) continue;

          paragraphXml = updated;
          consumed.add(key);
          applied.push(change);
          remaining = remaining.filter((c) => c !== change);
          // Paragraph text changed; move on to the next paragraph rather
          // than matching further changes against stale offsets.
          break;
        }
      }
    }
    result += paragraphXml;
  }
  result += xml.slice(lastIndex);
  return { xml: result, applied };
}

const TEXT_PART_RE =
  /^word\/(document|header\d+|footer\d+|footnotes|endnotes|comments)\.xml$/;

/**
 * Returns a copy of the uploaded DOCX with the accepted changes applied
 * in place, preserving the original formatting. With no accepted changes
 * the original bytes are returned unchanged.
 */
export async function preserveDocxFormatting(
  originalBytes: Uint8Array,
  acceptedChanges: AcceptedChange[],
): Promise<DocxPreserveResult> {
  const changes = acceptedChanges.filter(
    (c) => (c.original_text ?? '').trim() && (c.suggested_text ?? '').trim(),
  );
  if (changes.length === 0) {
    return { bytes: originalBytes, applied: [], unapplied: [] };
  }

  const entries = await readZipEntries(originalBytes);
  if (!entries.some((e) => e.name === 'word/document.xml')) {
    throw new Error('Uploaded file is not a Word document (missing word/document.xml).');
  }

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const consumed = new Set<string>();
  let pending = [...changes];
  const applied: AcceptedChange[] = [];

  // Document body first, then headers/footers and the rest.
  const ordered = [...entries].sort((a, b) => {
    const rank = (name: string) => (name === 'word/document.xml' ? 0 : 1);
    return rank(a.name) - rank(b.name);
  });
  const updatedByName = new Map<string, Uint8Array>();

  for (const entry of ordered) {
    if (pending.length === 0) break;
    if (!TEXT_PART_RE.test(entry.name)) continue;
    const xml = decoder.decode(entry.data);
    const outcome = applyChangesToXmlPart(entry.name, xml, pending, consumed);
    if (outcome.applied.length > 0) {
      updatedByName.set(entry.name, encoder.encode(outcome.xml));
      applied.push(...outcome.applied);
      pending = pending.filter((c) => !outcome.applied.includes(c));
    }
  }

  const outEntries = entries.map((entry) => ({
    name: entry.name,
    data: updatedByName.get(entry.name) ?? entry.data,
  }));

  return { bytes: zipStore(outEntries), applied, unapplied: pending };
}
