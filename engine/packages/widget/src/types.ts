export interface WidgetConfig {
  apiUrl: string;
  tenantId?: string;
  apiKey?: string;
  widgetToken?: string;
  sessionId?: string;
  title?: string;
  subtitle?: string;
  primaryColor?: string;
  accentColor?: string;
  avatarUrl?: string;
  greeting?: string;
  greetingText?: string;
  position?: 'bottom-right' | 'bottom-left';
  widgetPosition?: 'bottom-right' | 'bottom-left' | 'right' | 'left';
  theme?: 'light' | 'dark' | 'auto';
  themeMode?: 'light' | 'dark' | 'auto';
  companyName?: string;
  launcherText?: string;
  logoUrl?: string;
  autoOpen?: boolean;
  autoOpenDelay?: number;
  customCss?: string;
  suggestedActions?: SmartButton[];
  businessProfile?: Record<string, unknown>;
  starterOptions?: string[];
  locale?: string;
  /** Visitor behavior signals (aggregate funnel). Default on; opt-outs honored. */
  behaviorEnabled?: boolean;
  /** Once-per-session contextual help on hesitation / exit intent. Default on. */
  proactiveEnabled?: boolean;
  /** Site-provided consent state for behavior signals. */
  behaviorConsent?: 'granted' | 'denied';
  /** Built-in visitor consent prompt + footer privacy link for
   *  behavior signals. Default on; set false (embed
   *  data-consent-prompt="off") when the site runs its own consent
   *  banner and flips window.BurFlowConsent itself. */
  consentPromptEnabled?: boolean;
  /** White-label (Advanced): hide the "Powered by BurFlow" footer.
   *  Server-computed from plan + stored branding flag; the widget
   *  only honours the boolean it is given. Default false. */
  hideBranding?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  streaming?: boolean;
  /** 'agent' marks a message sent by a human operator during takeover. */
  sender?: 'agent';
  /** Server-side sequence number used to dedupe polled operator messages. */
  sequenceNumber?: number;
  /** Stable server message id (operator messages) — dedupe key that
   *  survives reload alongside sequenceNumber. */
  serverId?: string;
  /** fe0053: failed-turn bubble (unavailable copy or cut-off partial)
   *  carries its retry context so the Try again button survives
   *  persistence — without it a reload restored the partial as the
   *  complete answer and the unavailable copy as a dead instruction. */
  retry?: { userMessage: string; idempotencyKey?: string };
  /** The welcome/greeting bubble. Persisted so history restore and
   *  cross-tab merge can tell a second tab's (or an ephemeral-session)
   *  greeting apart from a real answer and keep exactly one — id-only
   *  dedupe kept both, so the greeting reappeared after the answer. */
  welcome?: boolean;
}

export interface SmartButton {
  id: string;
  label: string;
  action: 'send_text' | 'select_choice' | 'navigate' | 'open_modal';
  payload: string;
  icon?: string;
  variant?: 'primary' | 'secondary' | 'outline' | 'ghost';
  category?: string;
  reason?: string;
}

export interface ActiveCard {
  type: 'pricing' | 'demo_booking' | 'lead_form' | 'code_snippet' | 'trust_summary' | string;
  data: Record<string, unknown>;
}

export interface ConversationUIState {
  /** Server conversation state, e.g. 'handoff' when a human should take over. */
  state?: string;
  buttons: SmartButton[];
  suggestedActions: SmartButton[];
  activeCard?: ActiveCard;
  promptQuestion?: string;
  productCards?: any[];
  citations?: any[];
}

export interface StreamEvent {
  type: 'token' | 'done' | 'complete' | 'error' | 'ui_state';
  content?: string;
  finishReason?: string;
  turnId?: string;
  fullContent?: string;
  error?: string;
  uiState?: ConversationUIState;
  cta?: Record<string, unknown>;
  suggestedOptions?: string[];
  quickReplies?: SmartButton[];
  productCards?: any[];
  citations?: any[];
  humanTakeover?: boolean;
  isFallback?: boolean;
  code?: string;
  unavailableReason?: string;
  traceId?: string;
  strategy?: string;
}

export interface StreamClientOptions {
  apiUrl: string;
  tenantId?: string;
  apiKey?: string;
  widgetToken?: string;
  sessionId?: string;
  message?: string;
  /** Caller-supplied idempotency key (cross-tab send lock reuses the
   *  same key when the same text is retried after a dead tab). */
  idempotencyKey?: string;
  onToken: (delta: string) => void;
  onDone: (finishReason: string) => void;
  onComplete: (fullContent: string, turnId: string) => void;
  onUiState?: (uiState: ConversationUIState | undefined, cta?: Record<string, unknown>, suggestedOptions?: string[], quickReplies?: SmartButton[], productCards?: any[], citations?: any[]) => void;
  onHumanTakeover?: () => void;
  /** Called when a 401/403 forced a public-token refresh mid-send,
   *  so the widget config keeps the fresh token for later turns. */
  onTokenRefreshed?: (token: string) => void;
  onError: (error: string) => void;
  signal?: AbortSignal;
}
