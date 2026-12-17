import { motion } from 'framer-motion';
import { PageSection } from '../../components/ui/PageSection';
import { Accordion } from '../../components/ui/Accordion';
import type { AccordionItem } from '../../components/ui/Accordion';

const faqItems: AccordionItem[] = [
  { id: 'hallucination', trigger: 'How does BurFlow prevent incorrect or hallucinated answers?', content: 'BurFlow retrieves from your published knowledge bases and website content, verifies claims against those sources where that check applies, and is designed to clarify or decline honestly when support is missing. That reduces invented answers; it cannot guarantee none ever occur.' },
  { id: 'setup-time', trigger: 'How fast can we set up and launch?', content: 'Most teams deploy in under 10 minutes. Simply create a workspace, upload your existing PDF, text, or FAQ files, customize your widget colors, and paste the embed script on your site.' },
  { id: 'branding', trigger: 'Can we remove all BurFlow branding?', content: 'Yes. The Advanced tier includes white-label branding. You can adjust theme colors, upload custom icons, modify messaging, and disable platform attribution completely.' },
  { id: 'overage', trigger: 'What happens if our message volume exceeds our monthly allocation?', content: 'Usage is shown in your dashboard against your plan limits. Paid plans currently begin with an activation request while online checkout is not configured, so an upgrade is not instant self-serve checkout today.' }
];

export default function FAQPage() {
  return (
    <>
      <PageSection
        title="Frequently Asked Questions"
        size="md"
        className="pt-20 md:pt-28"
        containerClassName="max-w-2xl"
      >
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.5 }}
        >
          <Accordion items={faqItems} />
        </motion.div>
      </PageSection>
    </>
  );
}
