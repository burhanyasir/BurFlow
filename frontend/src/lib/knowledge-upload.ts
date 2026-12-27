/**
 * Prepare a knowledge-base upload payload from a user-picked file.
 *
 * The /knowledge/upload API takes inline text `content`; it cannot parse
 * binary PDF/DOCX bytes (the server parsers only see a JSON string, and
 * `file.text()` UTF-8-decodes binary into replacement-character garbage).
 * PDF/DOCX therefore go through the real client-side extractor first and
 * the extracted plain text is uploaded as sourceType 'text' — sending it
 * as 'pdf'/'docx' would make the server parsers mangle/drop it again.
 *
 * Empty extraction is an error, never a silent "uploaded": callers surface
 * the thrown message as the file's failed status.
 */
export interface PreparedKnowledgeUpload {
  filename: string;
  sourceType: string;
  content: string;
}

function textSourceType(filename: string): string {
  const normalized = filename.toLowerCase();
  if (normalized.endsWith('.md') || normalized.endsWith('.markdown')) return 'markdown';
  if (normalized.endsWith('.html') || normalized.endsWith('.htm')) return 'html';
  if (normalized.endsWith('.faq')) return 'faq';
  return 'text';
}

export async function prepareKnowledgeUpload(file: File): Promise<PreparedKnowledgeUpload> {
  const normalized = file.name.toLowerCase();

  if (normalized.endsWith('.doc')) {
    throw new Error('Legacy .doc files are not supported. Save the document as .docx (or PDF/TXT/Markdown) and try again.');
  }

  if (normalized.endsWith('.pdf') || normalized.endsWith('.docx')) {
    // Dynamic import keeps the extractor out of the main bundle until a
    // binary document is actually uploaded.
    const { extractTextFromFile } = await import('./tools/extract.ts');
    const { text } = await extractTextFromFile(file);
    if (!text.trim()) {
      throw new Error(`No readable text could be extracted from \u2068${file.name}\u2069. Nothing was uploaded — try a text-based PDF/DOCX, or paste the content instead.`);
    }
    return { filename: file.name, sourceType: 'text', content: text };
  }

  const content = await file.text();
  if (!content.trim()) {
    throw new Error(`\u2068${file.name}\u2069 is empty — nothing was uploaded. Add some text and try again.`);
  }
  return { filename: file.name, sourceType: textSourceType(file.name), content };
}
