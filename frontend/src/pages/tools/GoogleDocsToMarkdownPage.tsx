import { getToolBySlug } from '../../data/toolsData';
import { GenericToolWrapper } from './GenericToolWrapper';
import UrlToMarkdownTool from '../../components/tools/UrlToMarkdownTool';

const tool = getToolBySlug('google-docs-to-markdown')!;

export default function GoogleDocsToMarkdownPage() {
  return (
    <GenericToolWrapper tool={tool} subtitle="Convert any public Google Doc to clean, structured Markdown — headings, tables, and lists preserved.">
      <UrlToMarkdownTool
        tool={tool}
        placeholder="https://docs.google.com/document/d/…"
        urlLabel="Google Docs URL"
        note={<p>Paste a link to a public Google Doc (“Anyone with the link can view”). The document is fetched and converted in your browser — if Google blocks cross-origin access you will see an error instead of invented output; paste the document text into the paste-to-markdown tool instead.</p>}
      />
    </GenericToolWrapper>
  );
}
