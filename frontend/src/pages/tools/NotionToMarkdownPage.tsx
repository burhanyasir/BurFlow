import { getToolBySlug } from '../../data/toolsData';
import { GenericToolWrapper } from './GenericToolWrapper';
import UrlToMarkdownTool from '../../components/tools/UrlToMarkdownTool';

const tool = getToolBySlug('notion-to-markdown')!;

export default function NotionToMarkdownPage() {
  return (
    <GenericToolWrapper tool={tool} subtitle="Convert any public Notion page to clean, structured Markdown — headings, lists, callouts, and code blocks preserved.">
      <UrlToMarkdownTool
        tool={tool}
        placeholder="https://your-workspace.notion.site/page-id"
        urlLabel="Notion page URL"
        note={<p>Paste a link to a public Notion page (“Share → Anyone with the link”). The page is fetched and converted in your browser — if Notion blocks cross-origin access you will see an error instead of invented output; paste the page text into the paste-to-markdown tool instead.</p>}
      />
    </GenericToolWrapper>
  );
}
