import { describe, expect, it } from 'vitest';
import { preserveDocxFormatting, readZipEntries } from './docxPreserve';
import { crc32, zipStore } from './exporter';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>' +
  '<w:rPr><w:color w:val="1F4E79"/><w:sz w:val="32"/></w:rPr></w:style></w:styles>';

/** A resume whose bullet text is split across runs, as Word often saves it. */
function sampleDocx(): Uint8Array {
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' +
    '<w:r><w:rPr><w:b/></w:rPr><w:t>Jane Doe</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>' +
    '<w:r><w:rPr><w:color w:val="333333"/></w:rPr><w:t xml:space="preserve">Worked on </w:t></w:r>' +
    '<w:r><w:rPr><w:i/></w:rPr><w:t>backend</w:t></w:r>' +
    '<w:r><w:t xml:space="preserve"> services &amp; APIs.</w:t></w:r></w:p>' +
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Python</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:p><w:r><w:t>Docker</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    '<w:sectPr><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr>' +
    '</w:body></w:document>';
  const headerXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:p><w:r><w:t>jane@example.com</w:t></w:r></w:p></w:hdr>';

  return zipStore([
    { name: '[Content_Types].xml', data: encoder.encode('<Types/>') },
    { name: 'word/document.xml', data: encoder.encode(documentXml) },
    { name: 'word/styles.xml', data: encoder.encode(STYLES_XML) },
    { name: 'word/header1.xml', data: encoder.encode(headerXml) },
  ]);
}

async function partText(bytes: Uint8Array, name: string): Promise<string> {
  const entries = await readZipEntries(bytes);
  const entry = entries.find((e) => e.name === name);
  if (!entry) throw new Error(`missing part ${name}`);
  return decoder.decode(entry.data);
}

describe('preserveDocxFormatting', () => {
  it('replaces a bullet split across runs and keeps the first run formatting', async () => {
    const result = await preserveDocxFormatting(sampleDocx(), [
      {
        original_text: '• Worked on backend services & APIs.',
        suggested_text: 'Built backend services & APIs serving [N] daily requests.',
      },
    ]);

    expect(result.applied).toHaveLength(1);
    expect(result.unapplied).toHaveLength(0);

    const document = await partText(result.bytes, 'word/document.xml');
    expect(document).toContain('Built backend services &amp; APIs serving [N] daily requests.');
    expect(document).not.toContain('Worked on');
    // Original structure and formatting survive: heading style, bullet
    // numbering, table, section margins and the first run's colour.
    expect(document).toContain('w:val="Heading1"');
    expect(document).toContain('<w:numId w:val="1"/>');
    expect(document).toContain('<w:tbl>');
    expect(document).toContain('w:top="720"');
    expect(document).toContain('<w:color w:val="333333"/>');
    expect(document).toContain('Jane Doe');
  });

  it('leaves untouched parts byte-identical', async () => {
    const result = await preserveDocxFormatting(sampleDocx(), [
      { original_text: 'Worked on backend services & APIs.', suggested_text: 'Built APIs.' },
    ]);
    const styles = await partText(result.bytes, 'word/styles.xml');
    expect(styles).toBe(STYLES_XML);
    const header = await partText(result.bytes, 'word/header1.xml');
    expect(header).toContain('jane@example.com');
  });

  it('applies changes in headers as well as the body', async () => {
    const result = await preserveDocxFormatting(sampleDocx(), [
      { original_text: 'jane@example.com', suggested_text: 'jane.doe@example.com' },
    ]);
    expect(result.applied).toHaveLength(1);
    expect(await partText(result.bytes, 'word/header1.xml')).toContain('jane.doe@example.com');
  });

  it('reports changes it cannot locate instead of dropping them', async () => {
    const result = await preserveDocxFormatting(sampleDocx(), [
      { original_text: 'Managed a team of twelve engineers.', suggested_text: 'Led 12 engineers.' },
    ]);
    expect(result.applied).toHaveLength(0);
    expect(result.unapplied).toHaveLength(1);
    expect(await partText(result.bytes, 'word/document.xml')).toContain('Worked on');
  });

  it('returns the original bytes unchanged when nothing is accepted', async () => {
    const original = sampleDocx();
    const result = await preserveDocxFormatting(original, []);
    expect(result.bytes).toBe(original);
  });

  it('reads deflated entries, as produced by Word', async () => {
    // Rebuild the sample with document.xml deflated (ZIP method 8).
    const entries = await readZipEntries(sampleDocx());
    const document = entries.find((e) => e.name === 'word/document.xml')!;
    const compressed = new Uint8Array(
      await new Response(
        new Blob([document.data as BlobPart])
          .stream()
          .pipeThrough(new CompressionStream('deflate-raw')),
      ).arrayBuffer(),
    );

    const name = encoder.encode('word/document.xml');
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, 8, true); // deflate
    local.setUint32(14, crc32(document.data), true);
    local.setUint32(18, compressed.length, true);
    local.setUint32(22, document.data.length, true);
    local.setUint16(26, name.length, true);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(10, 8, true);
    central.setUint32(16, crc32(document.data), true);
    central.setUint32(20, compressed.length, true);
    central.setUint32(24, document.data.length, true);
    central.setUint16(28, name.length, true);

    const centralSize = 46 + name.length;
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, 1, true);
    end.setUint16(10, 1, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, 30 + name.length + compressed.length, true);

    const parts = [
      new Uint8Array(local.buffer),
      name,
      compressed,
      new Uint8Array(central.buffer),
      name,
      new Uint8Array(end.buffer),
    ];
    const deflated = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
    let pos = 0;
    for (const part of parts) {
      deflated.set(part, pos);
      pos += part.length;
    }

    const result = await preserveDocxFormatting(deflated, [
      { original_text: 'Worked on backend services & APIs.', suggested_text: 'Built APIs.' },
    ]);
    expect(result.applied).toHaveLength(1);
    expect(await partText(result.bytes, 'word/document.xml')).toContain('Built APIs.');
  });
});
