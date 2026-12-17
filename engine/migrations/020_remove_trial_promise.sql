-- 020_remove_trial_promise.sql
-- There is no 14-day trial: new accounts start on the Free plan and
-- paid plans activate after Whop payment. Remove the trial promise
-- from the seeded BurFlow SaaS knowledge (009) and widget profile
-- (010) so the public widget cannot quote it. Guarded by LIKE
-- '%trial%' so operator-edited rows are not overwritten. Note: chunk
-- embeddings are not regenerated here; retrieval returns the updated
-- content text, and a knowledge rescan refreshes embeddings.
DO $$
BEGIN
  UPDATE kb_chunks
  SET content = 'BurFlow pricing: start on the Free plan ($0/month, no credit card required) within Free plan limits, and upgrade to Starter, Pro or Advanced when you need more volume or features. Paid plans activate after checkout. Annual billing saves 20% versus monthly.',
      metadata = '{"title":"Free Plan & Annual Pricing","category":"pricing"}'
  WHERE id = 'chunk-bf-price-2' AND content LIKE '%trial%';

  UPDATE kb_chunks
  SET content = 'Q: Can I see how BurFlow performs before buying? A: Yes — start on the Free plan at bur-flow.vercel.app (no credit card required) and test live answers within Free plan limits. You can also book a live demo where our team walks you through the platform and answers your specific questions.',
      metadata = '{"title":"Trying BurFlow","category":"faq"}'
  WHERE id = 'chunk-bf-faq-6' AND content LIKE '%trial%';

  UPDATE widget_configs
  SET business_profile = '{
        "primary_goal": "start_free",
        "brandTone": "friendly, professional, helpful",
        "cta": {
          "type": "start_free",
          "label": "Start Free",
          "link": "https://bur-flow.vercel.app/signup"
        },
        "top_offers": [
          "Free plan — no credit card required",
          "Annual plans save 20%",
          "Setup in under 5 minutes"
        ]
      }',
      greeting = 'Hi! I''m BurFlow AI. I can help you find the right plan, answer questions about features, or get started on the Free plan. What would you like to know?',
      updated_at = NOW()
  WHERE tenant_id = 'burflow-saas' AND business_profile LIKE '%trial%';
END $$;
