// Run: node --test tests/knowledge-upload.test.ts   (from frontend/)
// Regression: PDF/DOCX knowledge upload used to send file.text() binary
// garbage to the server, index zero/garbage chunks, and still show
// "uploaded 100%". prepareKnowledgeUpload must extract real text in the
// browser and throw (failed status) when extraction yields nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, deflateRawSync } from 'node:zlib';
import { prepareKnowledgeUpload } from '../src/lib/knowledge-upload.ts';

/** Minimal DOCX (ZIP with one deflated word/document.xml entry). */
function makeDocx(documentXml: string): File {
  const name = Buffer.from('word/document.xml');
  const data = deflateRawSync(Buffer.from(documentXml));
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0); // local file header signature
  header.writeUInt16LE(20, 4); // version needed
  header.writeUInt16LE(8, 8); // method: deflate
  header.writeUInt32LE(data.length, 18); // compressed size
  header.writeUInt32LE(Buffer.byteLength(documentXml), 22); // uncompressed size
  header.writeUInt16LE(name.length, 26); // filename length
  return new File([Buffer.concat([header, name, data])], 'price-list.docx');
}

/** Minimal PDF with one FlateDecode content stream. */
function makePdf(contentStream: string): File {
  const compressed = deflateSync(Buffer.from(contentStream));
  const bytes = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length ' + compressed.length + ' /Filter /FlateDecode >>\nstream\n'),
    compressed,
    Buffer.from('\nendstream\nendobj\n%%EOF'),
  ]);
  return new File([bytes], 'price-list.pdf');
}

test('DOCX upload extracts real text and sends it as plain text', async () => {
  const file = makeDocx(
    '<?xml version="1.0"?><w:document><w:body>' +
    '<w:p><w:r><w:t>Cooling Vest</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>Price A$59.95, free shipping</w:t></w:r></w:p>' +
    '</w:body></w:document>',
  );
  const payload = await prepareKnowledgeUpload(file);
  assert.equal(payload.filename, 'price-list.docx');
  assert.equal(payload.sourceType, 'text');
  assert.match(payload.content, /Cooling Vest/);
  assert.match(payload.content, /A\$59\.95/);
  assert.doesNotMatch(payload.content, /�/);
});

test('PDF upload extracts text from FlateDecode stream', async () => {
  const file = makePdf('BT /F1 12 Tf (Cooling Vest) Tj (Price A$59.95) Tj ET');
  const payload = await prepareKnowledgeUpload(file);
  assert.equal(payload.filename, 'price-list.pdf');
  assert.equal(payload.sourceType, 'text');
  assert.match(payload.content, /Cooling Vest/);
  assert.match(payload.content, /A\$59\.95/);
});

test('empty DOCX extraction throws instead of uploading nothing', async () => {
  const file = makeDocx('<?xml version="1.0"?><w:document><w:body><w:p/></w:body></w:document>');
  await assert.rejects(() => prepareKnowledgeUpload(file), /No extractable text/);
});

test('scanned/image-only PDF extraction throws instead of uploading nothing', async () => {
  const file = makePdf('q 612 0 0 792 0 0 cm /Im1 Do Q');
  await assert.rejects(() => prepareKnowledgeUpload(file), /No extractable text/);
});

test('legacy .doc is rejected honestly', async () => {
  const file = new File([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3])], 'old.doc');
  await assert.rejects(() => prepareKnowledgeUpload(file), /\.doc files are not supported/);
});

test('empty TXT throws; markdown keeps markdown sourceType', async () => {
  await assert.rejects(
    () => prepareKnowledgeUpload(new File(['   \n'], 'empty.txt')),
    /is empty/,
  );
  const payload = await prepareKnowledgeUpload(new File(['# Prices\nVest A$59.95'], 'prices.md'));
  assert.equal(payload.sourceType, 'markdown');
  assert.match(payload.content, /Vest A\$59\.95/);
});
