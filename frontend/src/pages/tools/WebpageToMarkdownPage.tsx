import { getToolBySlug } from '../../data/toolsData';
import { GenericToolWrapper } from './GenericToolWrapper';
import UrlToMarkdownTool from '../../components/tools/UrlToMarkdownTool';

const tool = getToolBySlug('webpage-to-markdown')!;

export default function WebpageToMarkdownPage() {
  return (
    <GenericToolWrapper tool={tool} subtitle="Enter any webpage URL and convert it to clean, structured Markdown — perfect for documentation, content migration, and archiving.">
      <UrlToMarkdownTool
        tool={tool}
        placeholder="https://example.com"
        urlLabel="Webpage URL"
        note={<p>The page is fetched and converted in your browser. Some sites block cross-origin requests — if that happens you will see an error instead of invented output; paste the page HTML into the HTML-to-markdown tool instead.</p>}
      />
    </GenericToolWrapper>
  );
}
