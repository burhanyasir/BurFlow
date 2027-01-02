import { Suspense, lazy, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { BrowserRouter, Navigate, Routes, Route } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ThemeProvider } from './theme/ThemeProvider';
import { ToastProvider } from './components/ui/Toast';
import { AuthProvider } from './lib/auth-context';
import { PublicLayout } from './layouts/PublicLayout';
import { ProtectedRoute, PublicOnlyRoute, AdminRoute, OwnerRoute } from './lib/protected-route';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SEO } from './components/SEO';
// The landing page is eager — it's the first paint. Everything else loads on
// demand so the marketing site ships a fraction of the JavaScript.
import LandingPage from './pages/landing/LandingPageV3';

const FeaturesPage = lazy(() => import('./pages/features/FeaturesPage'));
const PricingPage = lazy(() => import('./pages/pricing/PricingPage'));
const AboutPage = lazy(() => import('./pages/about/AboutPage'));
const ContactPage = lazy(() => import('./pages/contact/ContactPage'));
const FAQPage = lazy(() => import('./pages/faq/FAQPage'));
const BlogPage = lazy(() => import('./pages/blog/BlogPage'));
const BlogArticlePage = lazy(() => import('./pages/blog/BlogArticlePage'));
const ComparisonPage = lazy(() => import('./pages/comparison/ComparisonPage'));
const ComparisonArticle = lazy(() => import('./pages/comparison/ComparisonArticle'));
const IntegrationsHub = lazy(() => import('./pages/integrations/IntegrationsHub'));
const IntegrationArticle = lazy(() => import('./pages/integrations/IntegrationArticle'));
const AlternativesPage = lazy(() => import('./pages/alternatives/AlternativesPage'));
const CaseStudiesPage = lazy(() => import('./pages/case-studies/CaseStudiesPage'));
const ROICalculator = lazy(() => import('./pages/tools/ROICalculator'));
const DefinitiveGuide = lazy(() => import('./pages/guides/DefinitiveGuide'));
const DocsPage = lazy(() => import('./pages/docs/DocsPage'));
const WidgetPage = lazy(() => import('./pages/docs/WidgetPage'));
const ApiPage = lazy(() => import('./pages/docs/ApiPage'));
const QuickStartPage = lazy(() => import('./pages/docs/QuickStartPage'));
const KnowledgePage = lazy(() => import('./pages/docs/KnowledgePage'));
const IntegrationsPage = lazy(() => import('./pages/docs/IntegrationsPage'));
const TrustCenterPage = lazy(() => import('./pages/trust/TrustCenterPage'));
const DemoPage = lazy(() => import('./pages/demo/DemoPage'));
const ToolsPage = lazy(() => import('./pages/tools/ToolsPage'));
const LeadLeakCalculatorPage = lazy(() => import('./pages/tools/LeadLeakCalculatorPage'));
const ChatbotRoiCalculatorPage = lazy(() => import('./pages/tools/ChatbotRoiCalculatorPage'));
const FaqGeneratorPage = lazy(() => import('./pages/tools/FaqGeneratorPage'));
const WebpageToMarkdownPage = lazy(() => import('./pages/tools/WebpageToMarkdownPage'));
const SitemapValidatorPage = lazy(() => import('./pages/tools/SitemapValidatorPage'));
const AiPromptGeneratorPage = lazy(() => import('./pages/tools/AiPromptGeneratorPage'));
const AiChatWithWebsitePage = lazy(() => import('./pages/tools/AiChatWithWebsitePage'));
const DocumentToMarkdownPage = lazy(() => import('./pages/tools/DocumentToMarkdownPage'));
const ConversationAnalysisPage = lazy(() => import('./pages/tools/ConversationAnalysisPage'));
const PromptOptimizerPage = lazy(() => import('./pages/tools/PromptOptimizerPage'));
const ChatTextDataPage = lazy(() => import('./pages/tools/ChatTextDataPage'));
const ChatDocumentDataPage = lazy(() => import('./pages/tools/ChatDocumentDataPage'));
const ChatPdfDataPage = lazy(() => import('./pages/tools/ChatPdfDataPage'));
const ChatWordDataPage = lazy(() => import('./pages/tools/ChatWordDataPage'));
const ReplyGeneratorPage = lazy(() => import('./pages/tools/ReplyGeneratorPage'));
const AnswerGeneratorPage = lazy(() => import('./pages/tools/AnswerGeneratorPage'));
const EmailResponseGeneratorPage = lazy(() => import('./pages/tools/EmailResponseGeneratorPage'));
const LetterGeneratorPage = lazy(() => import('./pages/tools/LetterGeneratorPage'));
const BlogTitleGeneratorPage = lazy(() => import('./pages/tools/BlogTitleGeneratorPage'));
const ChatbotNameGeneratorPage = lazy(() => import('./pages/tools/ChatbotNameGeneratorPage'));
const SaasBrandNameGeneratorPage = lazy(() => import('./pages/tools/SaasBrandNameGeneratorPage'));
const EmailSignatureGeneratorPage = lazy(() => import('./pages/tools/EmailSignatureGeneratorPage'));
const WebsiteFaqGeneratorPage = lazy(() => import('./pages/tools/WebsiteFaqGeneratorPage'));
const CustomerServiceScriptGeneratorPage = lazy(() => import('./pages/tools/CustomerServiceScriptGeneratorPage'));
const PdfToFaqGeneratorPage = lazy(() => import('./pages/tools/PdfToFaqGeneratorPage'));
const WebpageToFaqGeneratorPage = lazy(() => import('./pages/tools/WebpageToFaqGeneratorPage'));
const DocxToFaqGeneratorPage = lazy(() => import('./pages/tools/DocxToFaqGeneratorPage'));
const HtmlToFaqGeneratorPage = lazy(() => import('./pages/tools/HtmlToFaqGeneratorPage'));
const GoogleDocsToFaqGeneratorPage = lazy(() => import('./pages/tools/GoogleDocsToFaqGeneratorPage'));
const NotionToFaqGeneratorPage = lazy(() => import('./pages/tools/NotionToFaqGeneratorPage'));
const PdfToMarkdownPage = lazy(() => import('./pages/tools/PdfToMarkdownPage'));
const CsvToMarkdownPage = lazy(() => import('./pages/tools/CsvToMarkdownPage'));
const JsonToMarkdownPage = lazy(() => import('./pages/tools/JsonToMarkdownPage'));
const DocxToMarkdownPage = lazy(() => import('./pages/tools/DocxToMarkdownPage'));
const RtfToMarkdownPage = lazy(() => import('./pages/tools/RtfToMarkdownPage'));
const HtmlToMarkdownPage = lazy(() => import('./pages/tools/HtmlToMarkdownPage'));
const PasteToMarkdownPage = lazy(() => import('./pages/tools/PasteToMarkdownPage'));
const NotionToMarkdownPage = lazy(() => import('./pages/tools/NotionToMarkdownPage'));
const GoogleDocsToMarkdownPage = lazy(() => import('./pages/tools/GoogleDocsToMarkdownPage'));
const XmlToMarkdownPage = lazy(() => import('./pages/tools/XmlToMarkdownPage'));
const SitemapFinderPage = lazy(() => import('./pages/tools/SitemapFinderPage'));
const XmlSitemapGeneratorPage = lazy(() => import('./pages/tools/XmlSitemapGeneratorPage'));
const SitemapUrlExtractorPage = lazy(() => import('./pages/tools/SitemapUrlExtractorPage'));
const SitemapUrlComparisonPage = lazy(() => import('./pages/tools/SitemapUrlComparisonPage'));
const SitemapSplitMergerPage = lazy(() => import('./pages/tools/SitemapSplitMergerPage'));
const SitemapAnalyticsPage = lazy(() => import('./pages/tools/SitemapAnalyticsPage'));
const SitemapIndexGeneratorPage = lazy(() => import('./pages/tools/SitemapIndexGeneratorPage'));
const SitemapRobotsGeneratorPage = lazy(() => import('./pages/tools/SitemapRobotsGeneratorPage'));
const SitemapFrequencyAnalyzerPage = lazy(() => import('./pages/tools/SitemapFrequencyAnalyzerPage'));
const WebsiteUrlExtractorPage = lazy(() => import('./pages/tools/WebsiteUrlExtractorPage'));
const DesignSystemPage = lazy(() => import('./pages/dev/DesignSystemPage'));
const PrivacyPage = lazy(() => import('./pages/trust/PrivacyPage'));
const ChangelogPage = lazy(() => import('./pages/trust/ChangelogPage'));
const StatusPage = lazy(() => import('./pages/trust/StatusPage'));
const MethodologyPage = lazy(() => import('./pages/trust/MethodologyPage'));
const SecurityPage = lazy(() => import('./pages/trust/SecurityPage'));
const CompliancePage = lazy(() => import('./pages/trust/CompliancePage'));
const UptimePage = lazy(() => import('./pages/trust/UptimePage'));
const SubprocessorsPage = lazy(() => import('./pages/trust/SubprocessorsPage'));
const DpaPage = lazy(() => import('./pages/trust/DpaPage'));
const ResponsibleAIPage = lazy(() => import('./pages/trust/ResponsibleAIPage'));
const GroundedAnswersPage = lazy(() => import('./pages/trust/GroundedAnswersPage'));
const TermsPage = lazy(() => import('./pages/legal/TermsPage'));
const RefundPage = lazy(() => import('./pages/legal/RefundPage'));
const CookiesPage = lazy(() => import('./pages/legal/CookiesPage'));

const DashboardPage = lazy(() => import('./pages/admin/dashboard/DashboardPage'));
const AnalyticsDashboard = lazy(() => import('./pages/admin/analytics/AnalyticsDashboard'));
const BillingDashboard = lazy(() => import('./pages/admin/billing/BillingDashboard'));
const AdminManualBilling = lazy(() => import('./pages/admin/billing/AdminManualBilling'));
const OwnerAdminPanel = lazy(() => import('./pages/admin/owner/OwnerAdminPanel'));
const SignupDashboard = lazy(() => import('./pages/admin/owner/SignupDashboard'));
const CitationDashboard = lazy(() => import('./pages/admin/citations/CitationDashboard'));
const ConversationDashboard = lazy(() => import('./pages/admin/conversations/ConversationDashboard'));
const ConversationDetailPage = lazy(() => import('./pages/admin/conversations/ConversationDetailPage'));
const NotificationsPage = lazy(() => import('./pages/admin/notifications/NotificationsPage'));
const VisitorDetailPage = lazy(() => import('./pages/admin/visitors/VisitorDetailPage'));
const InsightsDashboard = lazy(() => import('./pages/admin/insights/InsightsDashboard'));
const KnowledgeDashboard = lazy(() => import('./pages/admin/knowledge/KnowledgeDashboard'));
const DataSourcesPage = lazy(() => import('./pages/admin/data-sources/DataSourcesPage'));
const LeadInboxPage = lazy(() => import('./pages/admin/leads/LeadInboxPage'));
const AgentWorkspacePage = lazy(() => import('./pages/admin/agent/workspace/AgentWorkspacePage'));
const UnansweredDashboard = lazy(() => import('./pages/admin/unanswered/UnansweredDashboard'));
const WidgetDashboard = lazy(() => import('./pages/admin/widget/WidgetDashboard'));
const FollowUpQueuePage = lazy(() => import('./pages/admin/followups/FollowUpQueuePage'));
const AutopilotHubPage = lazy(() => import('./pages/admin/autopilot/AutopilotHubPage'));
const SettingsPage = lazy(() => import('./pages/admin/settings/SettingsPage'));
const RequestsPage = lazy(() => import('./pages/admin/requests/RequestsPage'));
const TeamPage = lazy(() => import('./pages/admin/team/TeamPage'));
const SupportPage = lazy(() => import('./pages/admin/support/SupportPage'));
const LoginPage = lazy(() => import('./pages/auth/LoginPage'));
const SignupPage = lazy(() => import('./pages/auth/SignupPage'));
const AcceptInvitePage = lazy(() => import('./pages/auth/AcceptInvitePage'));
const GoogleCallbackPage = lazy(() => import('./pages/auth/GoogleCallbackPage'));
const VerifyEmailPage = lazy(() => import('./pages/auth/VerifyEmailPage'));
const ResetPasswordPage = lazy(() => import('./pages/auth/ResetPasswordPage'));
const ForgotPasswordPage = lazy(() => import('./pages/auth/ForgotPasswordPage'));
const OnboardingPage = lazy(() =>
  import('./pages/admin/onboarding/OnboardingPage').then((m) => ({ default: m.OnboardingPage }))
);

const pageVariants = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0, transition: { duration: 0.35, ease: 'easeOut' as const } },
  exit: { opacity: 0, y: -8, transition: { duration: 0.2, ease: 'easeIn' as const } }
};

function AnimatedPage({ children }: { children: React.ReactNode }) {
  return (
    <motion.div variants={pageVariants} initial="initial" animate="animate" exit="exit">
      {children}
    </motion.div>
  );
}

function PublicRoute({ children }: { children: React.ReactNode }) {
  return <PublicLayout><AnimatedPage>{children}</AnimatedPage></PublicLayout>;
}

function PageLoader() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center">
      <div role="status" aria-label="Loading" className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--color-accent-600)] border-t-transparent" />
    </div>
  );
}

function ScrollRestoration() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (!hash) window.scrollTo(0, 0);
  }, [pathname, hash]);
  return null;
}

function RoutesWithAnimation() {
  const location = useLocation();
  return (
    <Suspense fallback={<PageLoader />}>
      <AnimatePresence mode="wait">
        <Routes location={location} key={location.pathname}>
        {/* Public Routes */}
        <Route path="/" element={<AnimatedPage><LandingPage /></AnimatedPage>} />
        <Route path="/features" element={<PublicRoute><SEO title="Features | BurFlow" description="What BurFlow's AI sales agent does on your website: grounded answers from your own content, visitor qualification, lead capture, and demo requests your team confirms." canonicalPath="/features" /><FeaturesPage /></PublicRoute>} />
        <Route path="/pricing" element={<PublicRoute><PricingPage /></PublicRoute>} />
        <Route path="/about" element={<PublicRoute><SEO title="About | BurFlow" description="About BurFlow, the AI website sales agent that learns your offer from your website and helps visitors compare options, qualify themselves, and request a demo." canonicalPath="/about" /><AboutPage /></PublicRoute>} />
        <Route path="/contact" element={<PublicRoute><SEO title="Contact | BurFlow" description="Contact the BurFlow team with questions about the AI sales agent, pricing, or setting it up on your website." canonicalPath="/contact" /><ContactPage /></PublicRoute>} />
        <Route path="/faq" element={<PublicRoute><SEO title="FAQ | BurFlow" description="Frequently asked questions about BurFlow: how the AI sales agent learns your website, what it can answer, pricing, and setup." canonicalPath="/faq" /><FAQPage /></PublicRoute>} />
        <Route path="/blog" element={<PublicRoute><BlogPage /></PublicRoute>} />
        <Route path="/blog/:slug" element={<PublicRoute><BlogArticlePage /></PublicRoute>} />
        <Route path="/compare" element={<PublicRoute><ComparisonPage /></PublicRoute>} />
        <Route path="/compare/:slug" element={<PublicRoute><ComparisonArticle /></PublicRoute>} />
        <Route path="/integrations" element={<PublicRoute><IntegrationsHub /></PublicRoute>} />
        <Route path="/integrations/:slug" element={<PublicRoute><IntegrationArticle /></PublicRoute>} />
        <Route path="/alternatives" element={<PublicRoute><AlternativesPage /></PublicRoute>} />
        <Route path="/case-studies" element={<PublicRoute><CaseStudiesPage /></PublicRoute>} />
        <Route path="/tools/roi-calculator" element={<PublicRoute><ROICalculator /></PublicRoute>} />
        <Route path="/guides/ai-sales-agents" element={<PublicRoute><DefinitiveGuide /></PublicRoute>} />
        <Route path="/docs" element={<PublicRoute><DocsPage /></PublicRoute>} />
        <Route path="/docs/widget" element={<PublicRoute><WidgetPage /></PublicRoute>} />
        <Route path="/docs/api" element={<PublicRoute><ApiPage /></PublicRoute>} />
        <Route path="/docs/quick-start" element={<PublicRoute><QuickStartPage /></PublicRoute>} />
        <Route path="/docs/knowledge" element={<PublicRoute><KnowledgePage /></PublicRoute>} />
        <Route path="/docs/integrations" element={<PublicRoute><IntegrationsPage /></PublicRoute>} />
        <Route path="/trust" element={<PublicRoute><SEO title="Trust Center | BurFlow" description="BurFlow trust center: security, privacy, compliance, uptime, subprocessors, and how grounded answers work." canonicalPath="/trust" /><TrustCenterPage /></PublicRoute>} />
        <Route path="/trust/security" element={<PublicRoute><SEO title="Security | BurFlow" description="How BurFlow protects workspace data, conversations, and knowledge-base content." canonicalPath="/trust/security" /><SecurityPage /></PublicRoute>} />
        <Route path="/trust/compliance" element={<PublicRoute><SEO title="Compliance | BurFlow" description="How BurFlow handles workspace conversation and knowledge-base data, and how customers can request export or deletion." canonicalPath="/trust/compliance" /><CompliancePage /></PublicRoute>} />
        <Route path="/trust/privacy" element={<PublicRoute><SEO title="Privacy | BurFlow" description="BurFlow privacy information: what data the AI sales agent processes and how it is handled." canonicalPath="/privacy" /><PrivacyPage /></PublicRoute>} />
        <Route path="/trust/uptime" element={<PublicRoute><SEO title="Uptime | BurFlow" description="BurFlow service uptime and availability information." canonicalPath="/trust/uptime" /><UptimePage /></PublicRoute>} />
        <Route path="/trust/subprocessors" element={<PublicRoute><SEO title="Subprocessors | BurFlow" description="The subprocessors BurFlow uses to provide the AI sales agent service." canonicalPath="/trust/subprocessors" /><SubprocessorsPage /></PublicRoute>} />
        <Route path="/trust/dpa" element={<PublicRoute><SEO title="Data Processing Addendum | BurFlow" description="BurFlow's data processing addendum for customers." canonicalPath="/trust/dpa" /><DpaPage /></PublicRoute>} />
        <Route path="/trust/responsible-ai" element={<PublicRoute><SEO title="Responsible AI | BurFlow" description="How BurFlow approaches responsible AI: grounded answers, honest declines when information is missing, and human handover." canonicalPath="/trust/responsible-ai" /><ResponsibleAIPage /></PublicRoute>} />
        <Route path="/trust/grounded-answers" element={<PublicRoute><SEO title="Grounded Answers | BurFlow" description="How BurFlow grounds AI answers in your own website content, with citations to the source passage used." canonicalPath="/trust/grounded-answers" /><GroundedAnswersPage /></PublicRoute>} />
        <Route path="/privacy" element={<PublicRoute><SEO title="Privacy | BurFlow" description="BurFlow privacy information: what data the AI sales agent processes and how it is handled." canonicalPath="/privacy" /><PrivacyPage /></PublicRoute>} />
        <Route path="/changelog" element={<PublicRoute><SEO title="Changelog | BurFlow" description="BurFlow product updates and release notes." canonicalPath="/changelog" /><ChangelogPage /></PublicRoute>} />
        <Route path="/status" element={<PublicRoute><SEO title="System Status | BurFlow" description="Current BurFlow system status." canonicalPath="/status" /><StatusPage /></PublicRoute>} />
        <Route path="/methodology" element={<PublicRoute><SEO title="How Grounding Works | BurFlow" description="How BurFlow grounding works: answers are retrieved from your own content and verified before they are shown to visitors." canonicalPath="/methodology" /><MethodologyPage /></PublicRoute>} />
        <Route path="/terms" element={<PublicRoute><SEO title="Terms of Service | BurFlow" description="The terms that govern use of the BurFlow AI sales agent service." canonicalPath="/terms" /><TermsPage /></PublicRoute>} />
        <Route path="/cookies" element={<PublicRoute><SEO title="Cookie Policy | BurFlow" description="How BurFlow uses cookies on its website and widget." canonicalPath="/cookies" /><CookiesPage /></PublicRoute>} />
        <Route path="/refund" element={<PublicRoute><SEO title="Refund & Cancellation Policy | BurFlow" description="How cancelling a BurFlow subscription works, when paid access ends, and when a refund is available." canonicalPath="/refund" /><RefundPage /></PublicRoute>} />
        <Route path="/refunds" element={<Navigate to="/refund" replace />} />
        <Route path="/demo" element={<PublicRoute><DemoPage /></PublicRoute>} />
        <Route path="/free-tools" element={<PublicRoute><ToolsPage /></PublicRoute>} />
        <Route path="/tools" element={<Navigate to="/free-tools" replace />} />
        <Route path="/tools/lead-leak-calculator" element={<PublicRoute><LeadLeakCalculatorPage /></PublicRoute>} />
        <Route path="/tools/chatbot-roi-calculator" element={<PublicRoute><ChatbotRoiCalculatorPage /></PublicRoute>} />
        <Route path="/tools/faq-generator" element={<PublicRoute><FaqGeneratorPage /></PublicRoute>} />
        <Route path="/tools/webpage-to-markdown" element={<PublicRoute><WebpageToMarkdownPage /></PublicRoute>} />
        <Route path="/tools/sitemap-validator" element={<PublicRoute><SitemapValidatorPage /></PublicRoute>} />
        <Route path="/tools/ai-prompt-generator" element={<PublicRoute><AiPromptGeneratorPage /></PublicRoute>} />
        <Route path="/tools/ai-chat-with-website" element={<PublicRoute><AiChatWithWebsitePage /></PublicRoute>} />
        <Route path="/tools/document-to-markdown" element={<PublicRoute><DocumentToMarkdownPage /></PublicRoute>} />
        <Route path="/tools/conversation-analysis" element={<PublicRoute><ConversationAnalysisPage /></PublicRoute>} />
        <Route path="/tools/prompt-optimizer" element={<PublicRoute><PromptOptimizerPage /></PublicRoute>} />
        <Route path="/tools/chat-text-data" element={<PublicRoute><ChatTextDataPage /></PublicRoute>} />
        <Route path="/tools/chat-document-data" element={<PublicRoute><ChatDocumentDataPage /></PublicRoute>} />
        <Route path="/tools/chat-pdf-data" element={<PublicRoute><ChatPdfDataPage /></PublicRoute>} />
        <Route path="/tools/chat-word-data" element={<PublicRoute><ChatWordDataPage /></PublicRoute>} />
        <Route path="/tools/reply-generator" element={<PublicRoute><ReplyGeneratorPage /></PublicRoute>} />
        <Route path="/tools/answer-generator" element={<PublicRoute><AnswerGeneratorPage /></PublicRoute>} />
        <Route path="/tools/email-response-generator" element={<PublicRoute><EmailResponseGeneratorPage /></PublicRoute>} />
        <Route path="/tools/letter-generator" element={<PublicRoute><LetterGeneratorPage /></PublicRoute>} />
        <Route path="/tools/blog-title-generator" element={<PublicRoute><BlogTitleGeneratorPage /></PublicRoute>} />
        <Route path="/tools/chatbot-name-generator" element={<PublicRoute><ChatbotNameGeneratorPage /></PublicRoute>} />
        <Route path="/tools/saas-brand-name-generator" element={<PublicRoute><SaasBrandNameGeneratorPage /></PublicRoute>} />
        <Route path="/tools/email-signature-generator" element={<PublicRoute><EmailSignatureGeneratorPage /></PublicRoute>} />
        <Route path="/tools/website-faq-generator" element={<PublicRoute><WebsiteFaqGeneratorPage /></PublicRoute>} />
        <Route path="/tools/customer-service-script-generator" element={<PublicRoute><CustomerServiceScriptGeneratorPage /></PublicRoute>} />
        <Route path="/tools/pdf-to-faq-generator" element={<PublicRoute><PdfToFaqGeneratorPage /></PublicRoute>} />
        <Route path="/tools/webpage-to-faq-generator" element={<PublicRoute><WebpageToFaqGeneratorPage /></PublicRoute>} />
        <Route path="/tools/docx-to-faq-generator" element={<PublicRoute><DocxToFaqGeneratorPage /></PublicRoute>} />
        <Route path="/tools/html-to-faq-generator" element={<PublicRoute><HtmlToFaqGeneratorPage /></PublicRoute>} />
        <Route path="/tools/google-docs-to-faq-generator" element={<PublicRoute><GoogleDocsToFaqGeneratorPage /></PublicRoute>} />
        <Route path="/tools/notion-to-faq-generator" element={<PublicRoute><NotionToFaqGeneratorPage /></PublicRoute>} />
        <Route path="/tools/pdf-to-markdown" element={<PublicRoute><PdfToMarkdownPage /></PublicRoute>} />
        <Route path="/tools/csv-to-markdown" element={<PublicRoute><CsvToMarkdownPage /></PublicRoute>} />
        <Route path="/tools/json-to-markdown" element={<PublicRoute><JsonToMarkdownPage /></PublicRoute>} />
        <Route path="/tools/docx-to-markdown" element={<PublicRoute><DocxToMarkdownPage /></PublicRoute>} />
        <Route path="/tools/rtf-to-markdown" element={<PublicRoute><RtfToMarkdownPage /></PublicRoute>} />
        <Route path="/tools/html-to-markdown" element={<PublicRoute><HtmlToMarkdownPage /></PublicRoute>} />
        <Route path="/tools/paste-to-markdown" element={<PublicRoute><PasteToMarkdownPage /></PublicRoute>} />
        <Route path="/tools/notion-to-markdown" element={<PublicRoute><NotionToMarkdownPage /></PublicRoute>} />
        <Route path="/tools/google-docs-to-markdown" element={<PublicRoute><GoogleDocsToMarkdownPage /></PublicRoute>} />
        <Route path="/tools/xml-to-markdown" element={<PublicRoute><XmlToMarkdownPage /></PublicRoute>} />
        <Route path="/tools/sitemap-finder" element={<PublicRoute><SitemapFinderPage /></PublicRoute>} />
        <Route path="/tools/xml-sitemap-generator" element={<PublicRoute><XmlSitemapGeneratorPage /></PublicRoute>} />
        <Route path="/tools/sitemap-url-extractor" element={<PublicRoute><SitemapUrlExtractorPage /></PublicRoute>} />
        <Route path="/tools/sitemap-url-comparison" element={<PublicRoute><SitemapUrlComparisonPage /></PublicRoute>} />
        <Route path="/tools/sitemap-split-merger" element={<PublicRoute><SitemapSplitMergerPage /></PublicRoute>} />
        <Route path="/tools/sitemap-analytics" element={<PublicRoute><SitemapAnalyticsPage /></PublicRoute>} />
        <Route path="/tools/sitemap-index-generator" element={<PublicRoute><SitemapIndexGeneratorPage /></PublicRoute>} />
        <Route path="/tools/sitemap-robots-generator" element={<PublicRoute><SitemapRobotsGeneratorPage /></PublicRoute>} />
        <Route path="/tools/sitemap-frequency-analyzer" element={<PublicRoute><SitemapFrequencyAnalyzerPage /></PublicRoute>} />
        <Route path="/tools/website-url-extractor" element={<PublicRoute><WebsiteUrlExtractorPage /></PublicRoute>} />
        <Route path="/design-system" element={<PublicRoute><SEO title="Design System | BurFlow" description="Internal BurFlow design system reference." canonicalPath="/design-system" noIndex /><DesignSystemPage /></PublicRoute>} />

        {/* Auth Routes */}
        <Route path="/login" element={<PublicOnlyRoute><LoginPage /></PublicOnlyRoute>} />
        <Route path="/signup" element={<PublicOnlyRoute><SignupPage /></PublicOnlyRoute>} />
        <Route path="/auth/google/callback" element={<GoogleCallbackPage />} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />

        {/* Admin Dashboard Routes */}
        <Route path="/invite/:token" element={<ProtectedRoute><AcceptInvitePage /></ProtectedRoute>} />
        <Route path="/dashboard" element={<ProtectedRoute><DashboardPage /></ProtectedRoute>} />
        <Route path="/agent" element={<ProtectedRoute><AgentWorkspacePage /></ProtectedRoute>} />
        {/* Overview duplicated the Command centre; old links land there. */}
        <Route path="/dashboard/executive" element={<Navigate to="/dashboard" replace />} />
        <Route path="/dashboard/conversations" element={<ProtectedRoute><ConversationDashboard /></ProtectedRoute>} />
        <Route path="/dashboard/conversations/:sessionId" element={<ProtectedRoute><ConversationDetailPage /></ProtectedRoute>} />
        <Route path="/dashboard/notifications" element={<ProtectedRoute><NotificationsPage /></ProtectedRoute>} />
        <Route path="/dashboard/visitors/:sessionId" element={<ProtectedRoute><VisitorDetailPage /></ProtectedRoute>} />
        <Route path="/dashboard/knowledge" element={<ProtectedRoute><KnowledgeDashboard /></ProtectedRoute>} />
        <Route path="/dashboard/data-sources" element={<ProtectedRoute><DataSourcesPage /></ProtectedRoute>} />
        <Route path="/dashboard/analytics" element={<ProtectedRoute><AnalyticsDashboard /></ProtectedRoute>} />
        <Route path="/dashboard/leads" element={<ProtectedRoute><LeadInboxPage /></ProtectedRoute>} />
        <Route path="/dashboard/requests" element={<ProtectedRoute><RequestsPage /></ProtectedRoute>} />
        <Route path="/dashboard/team" element={<ProtectedRoute><AdminRoute><TeamPage /></AdminRoute></ProtectedRoute>} />
        <Route path="/dashboard/support" element={<ProtectedRoute><SupportPage /></ProtectedRoute>} />
        <Route path="/dashboard/insights" element={<ProtectedRoute><AdminRoute><InsightsDashboard /></AdminRoute></ProtectedRoute>} />
        <Route path="/dashboard/billing" element={<ProtectedRoute><BillingDashboard /></ProtectedRoute>} />
        <Route path="/dashboard/billing/manual" element={<OwnerRoute><AdminManualBilling /></OwnerRoute>} />
        <Route path="/owner" element={<OwnerAdminPanel />} />
        <Route path="/owner/signups" element={<OwnerRoute><SignupDashboard /></OwnerRoute>} />
        <Route path="/dashboard/owner" element={<Navigate to="/owner" replace />} />
        <Route path="/dashboard/widget" element={<ProtectedRoute><WidgetDashboard /></ProtectedRoute>} />
        <Route path="/dashboard/unanswered" element={<ProtectedRoute><AdminRoute><UnansweredDashboard /></AdminRoute></ProtectedRoute>} />
        <Route path="/dashboard/citations" element={<ProtectedRoute><AdminRoute><CitationDashboard /></AdminRoute></ProtectedRoute>} />
        <Route path="/dashboard/followups" element={<ProtectedRoute><AdminRoute><FollowUpQueuePage /></AdminRoute></ProtectedRoute>} />
        <Route path="/dashboard/autopilot" element={<ProtectedRoute><AdminRoute><AutopilotHubPage /></AdminRoute></ProtectedRoute>} />
        <Route path="/dashboard/settings" element={<ProtectedRoute><AdminRoute><SettingsPage /></AdminRoute></ProtectedRoute>} />
        <Route path="/dashboard/onboarding" element={<ProtectedRoute><OnboardingPage /></ProtectedRoute>} />

        {/* 404 catch-all */}
        <Route path="*" element={<PublicRoute>
          <SEO title="Page not found | BurFlow" description="This page does not exist." canonicalPath="/404" noIndex />
          <div className="mx-auto max-w-xl px-4 py-32 text-center">
            <h1 className="text-4xl font-bold text-[var(--color-neutral-900)]">404</h1>
            <p className="mt-4 text-[var(--color-neutral-500)]">This page doesn't exist yet.</p>
            <a href="/" className="mt-6 inline-flex min-h-6 items-center gap-2 text-sm font-semibold text-[var(--color-accent-600)] hover:text-[var(--color-accent-700)]">
              ← Back to home
            </a>
          </div>
        </PublicRoute>} />
        </Routes>
      </AnimatePresence>
    </Suspense>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <ToastProvider>
          <BrowserRouter>
            <ErrorBoundary>
              <ScrollRestoration />
              <RoutesWithAnimation />
            </ErrorBoundary>
          </BrowserRouter>
        </ToastProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
