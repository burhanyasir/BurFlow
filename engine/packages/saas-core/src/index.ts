export {
  createDatabase, configureSqliteConnection, startWalCheckpointing,
  walCheckpointStatus, WAL_JOURNAL_SIZE_LIMIT_BYTES,
} from './db/database';
export type {
  WalCheckpointHandle, WalCheckpointHandleStatus, WalCheckpointStatus,
} from './db/database';
export { SqliteDatabase } from './db/sqlite';
export type {
  SqlDatabase, SqlStatement, SqlRunResult, DatabaseDialect,
  AsyncSqlDatabase, AsyncQueryOptions, AsyncTransactionOptions, AsyncPoolStats,
} from './db/types';
export { isPostgresDatabase } from './db/types';
export { rewritePlaceholders } from './db/pg/placeholder';
export type { RewrittenSql } from './db/pg/placeholder';
export { PgDatabase } from './db/pg/pg-database';
export type { PgDatabaseOptions } from './db/pg/pg-database';
export { PgPoolDatabase, DEFAULT_QUERY_TIMEOUT_MS } from './db/pg/pg-pool';
export type { PgPoolOptions, PgPoolLike, PgPoolClientLike } from './db/pg/pg-pool';
export { AsyncSqliteDatabase } from './db/async-sqlite';
export type { AsyncSqliteOptions } from './db/async-sqlite';
export {
  createPrimaryDatabase, assertSaaSMigrationsApplied, LATEST_REQUIRED_MIGRATION,
  createAsyncDatabase, isAsyncDbPoolEnabled, asyncDbPoolMax,
} from './db/select';
export type { CreatePrimaryDatabaseOptions, CreateAsyncDatabaseOptions } from './db/select';
export { serializeError, deserializeError, coerceRows } from './db/pg/protocol';
export type { WorkerOp, WorkerReply, QueryReply } from './db/pg/protocol';
export {
  UserRepository, TenantRepository, ApiKeyRepository,
  ConversationRepository, MessageRepository, UsageRepository,
  KnowledgeBaseRepository, KbDocumentRepository, OnboardingProgressRepository,
  WidgetConfigRepository, RefreshTokenRepository, AnalyticsRepository,
  SubscriptionRepository, InvoiceRepository, PaymentRepository,
  BillingEventRepository, PaddleCustomerRepository,
  UnansweredQuestionRepository, UnansweredQuestionClusterRepository, deriveUnansweredTopic,
  CLUSTER_TOPIC_MAX, SUGGESTION_TITLE_MAX, SUGGESTION_DESCRIPTION_MAX,
  UNANSWERED_QUESTION_MAX, CLUSTER_QUESTION_PATTERN_MAX, UNANSWERED_TOPIC_SCAN_MAX,
  GAP_ID_MAX, GAP_TIMESTAMP_MAX,
  KNOWLEDGE_GAP_LIST_MAX, SUGGESTION_GENERATE_MAX,
  KnowledgeSuggestionRepository, CitationAnalyticsRepository,
  ConversationInsightsRepository,
  // Enterprise
  TeamMemberRepository, InvitationRepository, ActivityRepository,
  AuditLogRepository, EnhancedApiKeyRepository,
  WebhookRepository, WebhookDeliveryRepository,
  MAX_WEBHOOKS_PER_TENANT, MAX_API_KEYS_PER_TENANT, MAX_WORKSPACES_PER_OWNER, ResourceLimitError,
  UptimeRepository, SecurityStatusRepository, IncidentRepository,
  ComplianceDocumentRepository, DpaRepository, SubprocessorRepository,
  TopicResponseTemplateRepository,
  HandoffRequestRepository,
  LeadRepository,
  WebsiteScanRepository, ScannedPageRepository, KbChunkRepository,
  INDEXED_KB_DOCUMENT_STATUSES, PROCESSING_KB_DOCUMENT_STATUSES,
  SignupEventRepository, assertTenantId,
} from './db/repositories';
export type { LeadUpsertData, LeadUpsertOutcome } from './db/repositories';
export {
  hashPassword, comparePassword, hasUsablePassword, isValidBcryptHash, unusablePasswordHash,
  hashPasswordAsync, comparePasswordAsync, generateApiKeyAsync, verifyApiKeyAsync,
  asyncBcryptStats, ASYNC_BCRYPT_MAX_CONCURRENT,
  NO_PASSWORD_HASH_PREFIX, generateToken, verifyToken,
  generateApiKey, verifyApiKey, generateId, slugify,
  generateVerificationToken, generateResetToken, isExpired,
  isApiKeyExpired, normalizeApiKeyExpiry,
  API_KEY_PERMISSIONS, defaultApiKeyPermissions,
  normalizeApiKeyPermissions, effectiveApiKeyPermissions, apiKeyCan,
  hashToken,
} from './auth';
export type { ApiKeyPermissionName } from './auth';
export { LeadService } from './services/lead-service';
export type { LeadServiceHooks, LeadUpsertResult, UpsertLeadInput } from './services/lead-service';
export { WhatsAppClient, WhatsAppNotConfiguredError, chunkWhatsAppText, WHATSAPP_TEXT_MAX } from './services/whatsapp-client';
export type { WhatsAppClientConfig, WhatsAppSendResult } from './services/whatsapp-client';
export { SessionHandoffService, TAKEOVER_ACKNOWLEDGEMENT } from './services/session-handoff';
export { AnalyticsService } from './services/analytics';
export {
  WebsiteScannerService, computeNextScanAt, hashContent, cleanHtml, extractJsonLdText,
  chunkText, extractLinks, isSameOrigin, isSameSiteUrl, validateRootUrl, extractTitle,
  sanitizeCrawledContent, mergeDuplicatePages, scanHostKey, MAX_CRAWL_URL_CHARS,
} from './services/website-scanner';
export type {
  CrawlPage, ScannerOptions, ScanStartOptions, ScannerDeps, CrawlDetailedResult,
  DueScanProgress, DueScanProgressCallback,
} from './services/website-scanner';
export { BrandExtractor } from './services/brand-extractor';
export { linearRemoveHtmlComments } from './services/structured-data';
export {
  parseSaleRecords, saleStatusAt, pickSaleRecord, formatSalePolicyRecord, saleEndScores, saleKeepScores,
  effectiveSaleWindow, formatSaleAutoExtendLines, parseSaleAutoExtend,
  formatSaleDateText, formatSaleTimeText, honestSaleWording,
  parseProductPriceRecords, detectPriceConflicts, dedupeProductPriceRecords,
  formatPriceConflictAlert, normalizeProductKey, evaluateShrinkGuard,
  verifyRescanToken, lastSyncedAt,
} from './services/kb-data-integrity';
export type {
  SaleRecord, SaleStatus, ProductPriceRecord, PriceConflict,
  DedupedProductRow, ShrinkGuardVerdict,
  SaleAutoExtend, EffectiveSaleWindow, SaleWindowInput,
} from './services/kb-data-integrity';
// Typed catalogue (Phase 1 dec30): scan-time rows + server quote.
// Phase 2 reads quotes from here, never from KB chunk text.
export {
  catalogueProductId, decimalToCents, formUnits, isCatalogueForm,
  parseCatalogueRecords, parseCatalogueJsonLd, markCatalogueConflicts,
  quoteFromCatalogue, formatCatalogueCents,
} from './catalogue/catalogue';
export type {
  CatalogueForm, CatalogueStatus, CatalogueRow, ParsedCatalogueRow,
  ParseCatalogueOptions, ParseCatalogueResult, CatalogueConflict,
  CatalogueQuote, CatalogueQuotePart, QuoteOptions,
} from './catalogue/catalogue';
export {
  ensureCatalogueSchema, writeCatalogueScan, writeCatalogueScanAsync,
  getCatalogueRows, getCatalogueRowsAsync,
  quoteTenantProduct, syncCatalogueFromTexts, syncCatalogueFromTextsAsync,
  listCatalogueConflicts,
  approveCataloguePrice, dismissCatalogueRow,
} from './catalogue/catalogue-store';
export type {
  CatalogueScanResult, GetCatalogueRowsOptions, CatalogueTextSource,
  CatalogueConflictGroup,
} from './catalogue/catalogue-store';
// Typed records (Phase 1 slice A jan1 + feature kind Phase 4):
// six record kinds on the
// catalogue table family; flag defaults off, chat path untouched.
export {
  SOURCE_KINDS, POLICY_TOPICS, QUOTE_CONFIDENCE_FLOOR,
  SOURCE_SHAPE_CONFIDENCE, LEGACY_CATALOGUE_CONFIDENCE,
  isRecordKind, isSourceKind, recordIdentityId, typedIdentityId,
  confidenceForSourceShape, effectiveConfidence, canGroundClaim,
  typedRecordId, typedRecordRowId, typedOptionId,
  validateTypedRecord, flattenTypedRecord, regroupTypedRows,
  typedRowValueSignature, markTypedConflicts,
  coreTitleTokens, titleHasGarbleTokens, recordsAreDuplicates,
  duplicateClusters, recordTrustCompare,
} from './catalogue/typed-records';
export type {
  RecordStatus, SourceKind, Availability, PriceBasis,
  PlanPeriod, PolicyTopic, PolicySale, BookingField,
  TypedRecordBase, ProductOption, ProductRecord, ServiceOption,
  ServiceRecord, PlanOption, PlanRecord, PolicyRecord,
  BookingOptionRecord, FeatureRecord, TypedRecord, TypedRecordInput,
  SourceShape, TypedRecordRow, TypedConflict,
} from './catalogue/typed-records';
export {
  writeTypedRecords, writeTypedRecordsAsync, getTypedRows, getTypedRecords,
  getTypedRowsAsync, getTypedRecordsAsync,
  listTypedConflicts, approveTypedRecord, dismissTypedRecord,
} from './catalogue/typed-store';
export type {
  TypedWriteResult, GetTypedRowsOptions, GetTypedRecordsOptions,
  TypedConflictGroup,
} from './catalogue/typed-store';
export {
  TYPED_PLAN_MODE_ENV, TYPED_PLAN_MODE_FLAG_KEY,
  parseTypedPlanMode, resolveTypedPlanMode,
  resolveTypedPlanModeWithSource, typedPlanModeFromEnv,
  readTypedPlanModeOverride, readTypedPlanModeOverrideAsync,
} from './catalogue/typed-plan-mode';
export type {
  TypedPlanMode, TypedPlanModeSource,
} from './catalogue/typed-plan-mode';
// Typed extractors (Phase 1 slice B jan1) + extractor->store bridge
// (integration jan1): scan-time only, flag-gated, chat untouched.
export {
  extractTypedRecords, policyFromSaleRecord, policyTopicOf,
  bookingKindOf, fragmentReason, extractedIdentityId, CONFIDENCE,
} from './catalogue/typed-extractors';
export type {
  ExtractedRecord, ExtractedConflict, ExtractTypedResult,
  ExtractTypedOptions, OwnerReviewItem, FragmentReason,
} from './catalogue/typed-extractors';
export {
  writeExtractedTypedRecords, writeExtractedTypedRecordsAsync,
  syncTypedRecordsFromTexts, syncTypedRecordsFromTextsAsync,
} from './catalogue/typed-extract-store';
export type {
  TypedExtractWriteResult, TypedSyncResult,
} from './catalogue/typed-extract-store';
// Typed Plan schema + validator + candidate supply (Phase 2 slice A
// jan1) + deterministic executor (slice B jan1): pure shadow-safe
// modules, answer path untouched. Plan types have ONE canonical
// home (typed-plan.ts); the executor consumes them, no duplicates.
export {
  PLAN_INTENTS, MAX_CANDIDATES, MAX_SUBREQUESTS,
  MAX_CANDIDATE_IDS_PER_SUBREQUEST, MAX_QUANTITY, FILLER_TOKENS,
  LISTING_INTENTS, maxCandidateIdsForIntent,
  buildCandidateSupply, recordAllowedByCapability,
  intentAllowedByCapability, contentTokensOf,
  uncoveredContentTokens, quantityStatedInSpan, validateTypedPlan,
} from './catalogue/typed-plan';
export type {
  PlanIntent, PlanSpan, PlanSubrequest, TypedPlan, PlanCandidate,
  CandidateSupply, CandidateSupplyOptions, ContentToken,
  PlanRejectionReason, RejectedSubrequest, CapabilityResponseFacet,
  PlanValidation, PlanValidationContext,
} from './catalogue/typed-plan';
export {
  executePlan, ATTRIBUTE_CONCEPTS, attributeConceptsInText,
} from './catalogue/typed-executor';
// Typed claim-ledger verifier + §3.6 failure seam (Phase 3 slice
// B jan1): pure, renderer-agnostic, nothing in chat path yet.
export {
  verifyRenderedReply, runGuardedTypedTurn, handoffText,
} from './catalogue/typed-verifier';
export type {
  RenderedSegment, VerifyRenderedInput, OffendingKind,
  OffendingClaim, VerifierIncident, VerifyResult,
  GuardedTurnDeps, GuardedTurnResult,
} from './catalogue/typed-verifier';
export type {
  ExecutorCapabilities, ExecutorContext, ClaimOperand, Claim,
  QuotePart, QuoteResult, PricedOption, PriceResult, PolicyResult,
  AttributeConcept, AttributeVerdict, AttributeResult,
  PlanPricingEntry, PlanPricingResult, BookingResult, ListingOption,
  ListingEntry, ListingResult, NonAnswerKind,
  NonAnswerResult, SubResult, BasketResult, DeclineEvent,
  ExecutorOutput,
} from './catalogue/typed-executor';
// Deterministic renderer (Phase 3 slice A jan1, integrated):
// templates en + roman-urdu over SubResults/ledger only; the ONE
// canonical verifier is verifyRenderedReply above (the slice-A
// duplicate verifyRenderedClaims was deleted at integration).
// Answer path untouched, flag default off.
export { renderExecution } from './catalogue/typed-renderer';
export type {
  RendererLocale, RenderCard, RenderCta, RenderSegment,
  RenderedReply, ClaimVerification, RenderOptions,
} from './catalogue/typed-renderer';
export { assertPublicUrl, resolvePublicUrl, createPublicUrlResolver, isPrivateHostname, isPrivateIpAddress, isAllowedUrlPort, isAllowedRedirectTarget, SsrfBlockedError } from './services/ssrf-guard';
export type { AssertPublicUrlOptions, DnsLookupAll, ResolvedPublicUrl, PublicUrlResolver } from './services/ssrf-guard';
export { fetchPublicUrl } from './services/safe-fetch';
export type { FetchPublicUrlOptions } from './services/safe-fetch';
export type { BrandExtractorOptions } from './services/brand-extractor';
export type {
  AnalyticsTimeframe, SummaryMetrics, TopicBreakdown, TopicCount,
  StarterOptionStats, StarterOptionStat, VisitorIntentCategory, ResolutionAnalytics,
} from './services/analytics';
export { classifyMessageIntent, VISITOR_INTENT_CATEGORIES } from './services/analytics';
export {
  extractContactDetails,
  determineQualificationStatus,
  mapScoreToBuyingIntent,
  buildLeadData,
  hasContactInfo,
} from './services/lead-extraction';
export type { ContactDetails, BuildLeadDataInput, BuiltLeadData } from './services/lead-extraction';
export type { JwtPayload } from './auth';
export {
  MailerService,
  createNodemailerSmtpTransport,
  createResendTransport,
  createConsoleMailTransport,
  renderLeadAlertEmail,
  renderWelcomeEmail,
  renderPasswordResetEmail,
} from './services/mailer';
export type {
  MailMessage,
  MailTransport,
  SmtpConfig,
  ResendConfig,
  LeadAlertData,
  MailerOptions,
  NodemailerLike,
} from './services/mailer';
export type {
  User, Tenant, TenantApiKey, Conversation, Message, ConversationMessageSummary,
  UsageRecord, TenantSettings, KnowledgeBase, KbDocument, KbChunk,
  UserRole, SubscriptionPlan, SubscriptionStatus, IngestionStatus,
  OnboardingProgress, OnboardingStep, OnboardingStatus,
  WidgetConfig, RefreshToken, AnalyticsEvent, Subscription,
  Invoice, Payment, BillingEvent, BillingEventType,
  UnansweredQuestion, UnansweredQuestionCluster,
  KnowledgeSuggestion, CitationAnalytics,
  ConversationInsights, UnansweredQuestionStats, UsageAlert,
  // Enterprise
  TeamMember, TeamRole, Invitation, ActivityEvent,
  AuditLogEntry, EnhancedApiKey, ApiKeyPermission, ApiKeyUsageStats,
  Webhook, WebhookEvent, WebhookDelivery,
  UptimeHistory, SecurityStatus, SecurityStatusType,
  Incident, IncidentSeverity, IncidentStatus,
  ComplianceDocument, DpaDocument, Subprocessor,
  TopicResponseTemplate,
  Lead, LeadSource, QualificationStatus, BuyingIntentLevel,
  SessionState, SessionNote, InboxPriority, ResolutionKind,
  ScanStatus, ScanSchedule, ScanCrawlMode, ScannedPageStatus,
  WebsiteScan, ScannedPage, PaddleCustomer,
  WhiteLabelBranding,
} from './types';
export type { BrandIntelligence } from './types';
export { INBOX_PRIORITIES } from './types';
export type { HandoffRequest } from './db/repositories';
export {
  WHOP_TIERS, WHOP_TIERS_BY_ID, WHOP_TRIAL_DAYS,
  getTierById, getTierWhopPlanId, findPlanByWhopPlanId, getTierCheckoutUrl, isWhopConfigured,
  whopCheckoutConfigState, whopVariantId,
} from './config/whop-plans';
export type {
  WhopTierConfig, WhopPriceConfig, WhopCountryPriceOverride, WhopCheckoutConfigState,
} from './config/whop-plans';
export { WHOP_PLANS, getPlanLimits, effectivePlanId, isSubscriptionEntitled, PAST_DUE_GRACE_DAYS, PAST_DUE_GRACE_ACTION, pastDueGraceEndsAt } from './config/plan-limits';
export type { EntitlementSubscription } from './config/plan-limits';
export type { WhopPlanConfig, PlanLimits } from './config/plan-limits';
// Plan/quota catalog only. StripeClient and the Stripe checkout types are
// quarantined �?" Whop is the sole billing provider and no production code
// may reach Stripe anymore.
export { getPlanConfig, normalizePlanId, isUnlimited, UNLIMITED_THRESHOLD } from './stripe';
export type { PlanConfig, StripePlanConfig } from './stripe';
export { deriveWidgetDefaults } from './widget-defaults/derive';
export type { WidgetDerivedDefaults, DerivedStarterButton, DerivedBusinessType } from './widget-defaults/derive';
// Canonical capability config (Phase 1 slice C): one Vertical /
// CapabilityConfig for every surface, defined in core-types.
export {
  VERTICALS, BOOKING_KINDS, RECORD_KINDS,
  VERTICAL_STARTERS, VERTICAL_CTAS,
  capabilityConfigForVertical, capabilityConfigFromProfile,
  applyOwnerOverrides, bookingKindForVertical, verticalFromAlias,
  verticalFromDerivedBusinessType, derivedBusinessTypeFromVertical,
  bookingKindForTypeText, isClinicTypeText,
  serializeCapabilityConfig, parseCapabilityConfig,
  capabilityConfigFromSettings, capabilityConfigSettingsPatch,
  CAPABILITY_CONFIG_VERSION,
} from '@conversation-engine/core-types';
export type {
  Vertical, BookingKind, RecordKind, CapabilityTools, CapabilityConfig,
  CapabilityOverrides, CapabilityConfigOptions, CapabilityProfileLike,
  StoredCapabilityConfig,
} from '@conversation-engine/core-types';
// Canonical widget allowed-domains (class fix jan1): one normalizer /
// matcher / seeder / origin gate for auth middleware, widget routes,
// repository writes and the backfill script mirror.
export {
  MAX_ALLOWED_DOMAINS, normalizeDomainEntry, normalizeAllowedDomains,
  originHost, matchesAllowlist, domainsForWebsite, unionAllowedDomains,
  evaluateWidgetOrigin, hasCustomerDomain,
} from './widget/allowed-domains';
export type { WidgetOriginConfig, WidgetOriginVerdict } from './widget/allowed-domains';
