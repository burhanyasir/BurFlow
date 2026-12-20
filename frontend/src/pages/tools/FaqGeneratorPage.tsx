import { getToolBySlug } from '../../data/toolsData';
import { GenericToolWrapper } from './GenericToolWrapper';
import FaqSourceTool from '../../components/tools/FaqSourceTool';

const tool = getToolBySlug('faq-generator')!;

export default function FaqGeneratorPage() {
  return (
    <GenericToolWrapper
      tool={tool}
      subtitle="Turn your real content — a webpage URL, pasted text, or an uploaded file — into a clean FAQ set. Questions and answers are drafted from your source, never invented from a topic name."
    >
      <FaqSourceTool tool={tool} urlLabel="Webpage URL" />
    </GenericToolWrapper>
  );
}
