import { getToolBySlug } from '../../data/toolsData';
import { GenericToolWrapper } from './GenericToolWrapper';
import TextGeneratorTool from '../../components/tools/TextGeneratorTool';
import { ANSWER_GENERATOR } from '../../lib/tools/textgen';

const tool = getToolBySlug('answer-generator')!;

export default function AnswerGeneratorPage() {
  return (
    <GenericToolWrapper
      tool={tool}
      subtitle="Turn a question into a structured answer outline — a drafting template to fill in with verified facts, not a knowledge source."
    >
      <TextGeneratorTool
        tool={tool}
        template={ANSWER_GENERATOR}
        resultLabel="Answer outline (template — fill in verified facts)"
      />
    </GenericToolWrapper>
  );
}