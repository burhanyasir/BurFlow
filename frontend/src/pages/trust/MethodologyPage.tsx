export default function MethodologyPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-16">
      <h1 className="text-3xl font-bold tracking-tight text-[var(--color-neutral-900)]">How Grounding Works</h1>
      <p className="mt-4 text-lg text-[var(--color-neutral-500)]">How retrieval, verification, and honest declines reduce invented answers — without claiming they are impossible.</p>
      <div className="mt-10 space-y-8">
        <section>
          <h2 className="text-xl font-semibold text-[var(--color-neutral-900)]">1. Ingest your website</h2>
          <p className="mt-2 text-[var(--color-neutral-600)] leading-relaxed">
            BurFlow crawls your public pages, extracts product details, pricing, FAQs, and service descriptions,
            then chunks and embeds them into a searchable knowledge base.
          </p>
        </section>
        <section>
          <h2 className="text-xl font-semibold text-[var(--color-neutral-900)]">2. Retrieve before responding</h2>
          <p className="mt-2 text-[var(--color-neutral-600)] leading-relaxed">
            Every visitor question is matched against your knowledge base using keyword search, blended with vector (semantic) search when an embedding provider is configured.
            The relevant excerpts are passed to the LLM as context.
          </p>
        </section>
        <section>
          <h2 className="text-xl font-semibold text-[var(--color-neutral-900)]">3. Generate with evidence</h2>
          <p className="mt-2 text-[var(--color-neutral-600)] leading-relaxed">
            The LLM drafts a response from the retrieved excerpts, and verification checks claims against
            those sources where that check applies. Where citations are enabled, visitors can see the
            source used. This makes invented pricing and policies much less likely, not impossible.
          </p>
        </section>
        <section>
          <h2 className="text-xl font-semibold text-[var(--color-neutral-900)]">4. Score confidence</h2>
          <p className="mt-2 text-[var(--color-neutral-600)] leading-relaxed">
            Retrieval strength and verification results help decide whether to answer, clarify, or decline
            honestly. Your team can review conversations and improve the knowledge base where answers fall short.
          </p>
        </section>
      </div>
    </div>
  );
}
