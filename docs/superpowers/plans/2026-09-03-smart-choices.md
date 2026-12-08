# Smart Choices (Context-Aware Quick Replies) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make chatbot chips context-aware, visually distinct, attached to messages, and always present after every assistant response — with escalation chips for frustrated users and hot leads.

**Architecture:** The backend already generates `quickReplies` (SmartButtons) via `buildDynamicQuickReplies()` and `suggestedOptions` via the LLM. The pipeline passes both through SSE to the widget. The widget renders them in a detached action panel. The fix is: (1) attach chips to the assistant message DOM element, (2) always render quickReplies even when suggestedOptions is empty, (3) add visual distinction via chip categories, (4) add escalation detection + chips.

**Tech Stack:** TypeScript, vanilla DOM manipulation (widget), conversation-brain scoring logic, SSE streaming

**Spec:** User-provided "Smart Choices — Full Implementation Plan" document

---

## Current State Analysis

| Component | Status | Location |
|-----------|--------|----------|
| `buildDynamicQuickReplies()` | ✅ Works — generates scored SmartButtons from button catalog | `conversation-brain.ts:1563-1641` |
| `suggestedOptions` from LLM | ✅ Works — LLM returns 2-3 text strings | `conversation-brain.ts:2626-2627` |
| Pipeline passes both through SSE | ✅ Works — `quickReplies` + `suggestedOptions` in `ui_state` event | `chat.ts:484` |
| Widget renders chips | ⚠️ Partial — only in action panel, all look identical | `chat-ui.ts:1490-1508` |
| Starter chips on first load | ✅ Works — from `config.starterOptions` | `chat-ui.ts:1524-1526` |
| Escalation chips | ❌ Missing — no frustrated-user or hot-lead detection | — |
| Chips attached to messages | ❌ Missing — chips live in detached action panel | — |
| Visual distinction | ❌ Missing — all chips are plain grey `#f0f0f0` | — |

---

## File Map

| File | Responsibility | Changes |
|------|---------------|---------|
| `engine/packages/widget/src/chat-ui.ts` | Widget UI rendering | Attach chips to messages, visual distinction, escalation UI |
| `engine/packages/widget/src/types.ts` | Widget types | Add `ChipCategory` type, extend `ChatMessage` |
| `engine/packages/widget/src/stream-client.ts` | SSE streaming | Pass `quickReplies` through to `onUiState` callback |
| `engine/packages/conversation-orchestrator/src/conversation-brain.ts` | Chip generation | Add escalation detection, ensure chips always generated |
| `engine/packages/saas-api/src/orchestrator/pipeline.ts` | Pipeline | Ensure `quickReplies` always in response (not just when LLM provides) |
| `engine/packages/widget/src/__tests__/widget.test.ts` | Widget tests | Test chip attachment, visual categories, escalation |

---

## Task 1: Always send quickReplies in pipeline response

**Problem:** The pipeline returns `brainOutput?.quickReplies || []` — if the brain doesn't generate them (e.g. greeting path, off-topic path), quickReplies is empty. The widget then has nothing to render.

**Files:**
- Modify: `engine/packages/saas-api/src/orchestrator/pipeline.ts:325-344`

**Interfaces:**
- Consumes: `brainOutput.quickReplies` from `processConversationBrain`
- Produces: `PipelineResult.quickReplies` always non-empty (min 2 items)

- [ ] **Step 1: Add fallback quickReplies generation in pipeline**

In `pipeline.ts`, after the brain output is received, if `quickReplies` is empty, generate fallback chips based on the conversation stage:

```typescript
// After line 342 (suggestedOptions), add fallback logic:
const finalQuickReplies = (brainOutput?.quickReplies?.length)
  ? brainOutput.quickReplies
  : generateStageFallbackQuickReplies(policyDecision.strategy, state);
```

Add a helper function at the bottom of `pipeline.ts`:

```typescript
function generateStageFallbackQuickReplies(strategy: string, state: any): any[] {
  const stageChips: Record<string, Array<{id: string; label: string; action: string; payload: string; variant: string; category: string}>> = {
    greeting: [
      { id: 'fb_pricing', label: 'View Pricing', action: 'send_text', payload: 'What are your pricing plans?', variant: 'secondary', category: 'pricing' },
      { id: 'fb_features', label: 'Key Features', action: 'send_text', payload: 'What features do you offer?', variant: 'secondary', category: 'features' },
      { id: 'fb_demo', label: 'Book a Demo', action: 'navigate', payload: '/signup', variant: 'primary', category: 'demo' },
    ],
    discovery: [
      { id: 'fb_pricing', label: 'View Pricing', action: 'send_text', payload: 'Tell me about pricing', variant: 'secondary', category: 'pricing' },
      { id: 'fb_demo', label: 'Book a Demo', action: 'navigate', payload: '/signup', variant: 'primary', category: 'demo' },
    ],
    qualification: [
      { id: 'fb_book', label: 'Book Appointment', action: 'navigate', payload: '/contact', variant: 'primary', category: 'demo' },
      { id: 'fb_pricing', label: 'View Pricing', action: 'send_text', payload: 'What are the pricing options?', variant: 'secondary', category: 'pricing' },
    ],
  };
  return stageChips[strategy] || stageChips.discovery;
}
```

- [ ] **Step 2: Verify pipeline always returns quickReplies**

Grep for `quickReplies:` in `pipeline.ts` and ensure every return path includes non-empty quickReplies. The early-return paths (human takeover, brain failure) should also have fallback chips.

- [ ] **Step 3: Commit**

```bash
git add engine/packages/saas-api/src/orchestrator/pipeline.ts
git commit -m "feat: pipeline always returns quickReplies with stage-based fallbacks"
```

---

## Task 2: Pass quickReplies through SSE to widget

**Problem:** The SSE `ui_state` event sends `quickReplies` but the widget's `onUiState` callback only receives `suggestedOptions` (text strings), not the full SmartButton objects with categories/variants.

**Files:**
- Modify: `engine/packages/widget/src/stream-client.ts:55,114-121`
- Modify: `engine/packages/widget/src/types.ts:88`

**Interfaces:**
- Consumes: SSE `ui_state` event with `quickReplies` field
- Produces: `onUiState` callback receives `quickReplies` as 4th parameter

- [ ] **Step 1: Update StreamClientOptions type to include quickReplies**

In `types.ts`, update the `onUiState` callback signature:

```typescript
// Line 88, change:
onUiState?: (uiState: ConversationUIState | undefined, cta?: Record<string, unknown>, suggestedOptions?: string[]) => void;
// To:
onUiState?: (uiState: ConversationUIState | undefined, cta?: Record<string, unknown>, suggestedOptions?: string[], quickReplies?: SmartButton[]) => void;
```

- [ ] **Step 2: Pass quickReplies in stream-client.ts**

In `stream-client.ts`, update the three places where `onUiState` is called to include `data.quickReplies`:

```typescript
// Line 55 — in the initial ui_state parse:
options.onUiState(data.uiState, data.cta, data.suggestedOptions, data.quickReplies);

// Line 114-115 — in the streaming event handler:
if (options.onUiState && (event.suggestedOptions || event.uiState || event.cta || event.quickReplies)) {
  options.onUiState(event.uiState, event.cta, event.suggestedOptions, event.quickReplies);
}

// Line 121 — in the complete handler:
if (options.onUiState) options.onUiState(event.uiState, event.cta, event.suggestedOptions, event.quickReplies);
```

- [ ] **Step 3: Commit**

```bash
git add engine/packages/widget/src/types.ts engine/packages/widget/src/stream-client.ts
git commit -m "feat: stream-client passes quickReplies SmartButtons to onUiState callback"
```

---

## Task 3: Store and render quickReplies in widget

**Problem:** The widget stores `suggestedOptions` (strings) but ignores `quickReplies` (SmartButtons with categories, variants, icons). Chips are rendered in the action panel, not attached to messages.

**Files:**
- Modify: `engine/packages/widget/src/chat-ui.ts:341,1306-1312,1453-1517`

**Interfaces:**
- Consumes: `quickReplies` from `onUiState` callback
- Produces: Chips rendered below the assistant message bubble

- [ ] **Step 1: Add quickReplies state field**

In `chat-ui.ts`, add a field near line 341:

```typescript
private suggestedOptions: string[] = [];
private quickReplies: SmartButton[] = [];  // ADD THIS
```

- [ ] **Step 2: Capture quickReplies in onUiState callback**

In the `streamResponse` method (line 1306), update the callback:

```typescript
onUiState: (uiState, cta, suggestedOptions, quickReplies) => {
  this.uiState = uiState || this.uiState || null;
  this.cta = cta || this.cta || null;
  if (Array.isArray(suggestedOptions)) {
    this.suggestedOptions = suggestedOptions;
  }
  if (Array.isArray(quickReplies) && quickReplies.length > 0) {
    this.quickReplies = quickReplies;
  }
  this.renderUiState();
},
```

- [ ] **Step 3: Clear quickReplies when user sends a message**

In `clearUiState()` (line 1638), add:

```typescript
private clearUiState(): void {
  this.uiState = null;
  this.cta = null;
  this.suggestedOptions = [];
  this.quickReplies = [];  // ADD THIS
  // ... rest unchanged
}
```

Also clear in `send()` before streaming starts.

- [ ] **Step 4: Commit**

```bash
git add engine/packages/widget/src/chat-ui.ts
git commit -m "feat: widget stores quickReplies SmartButtons from SSE events"
```

---

## Task 4: Attach chips to assistant messages

**Problem:** Chips render in the action panel at the bottom, detached from the message that generated them. They should appear directly below the assistant's message bubble.

**Files:**
- Modify: `engine/packages/widget/src/chat-ui.ts:1320-1332,1374-1432`

**Interfaces:**
- Consumes: `this.quickReplies` and `this.suggestedOptions` after streaming completes
- Produces: Chip container DOM element appended to the message's `el` div

- [ ] **Step 1: Add renderMessageChips method**

Add a new method after `renderMessage` (around line 1432):

```typescript
private renderMessageChips(msgEl: HTMLDivElement, chips: SmartButton[], options: string[]): void {
  // Remove any existing chips on this message
  msgEl.querySelectorAll('.cw-message-chips').forEach(el => el.remove());
  if (chips.length === 0 && options.length === 0) return;

  const container = document.createElement('div');
  container.className = 'cw-message-chips';
  container.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;padding-left:26px;';

  // Render SmartButtons (from quickReplies) with category styling
  chips.slice(0, 3).forEach((chip) => {
    const btn = document.createElement('button');
    btn.className = `cw-chip cw-chip-${chip.category || 'default'}`;
    btn.textContent = chip.label;
    btn.style.cssText = this.getChipStyles(chip);
    btn.addEventListener('click', () => {
      if (this.isStreaming) return;
      if (chip.action === 'navigate' && chip.payload) {
        window.open(chip.payload, '_blank');
      } else {
        if (this.inputEl) this.inputEl.value = chip.payload || chip.label;
        this.clearUiState();
        this.send();
      }
    });
    container.appendChild(btn);
  });

  // If no SmartButtons, render suggestedOptions as plain chips
  if (chips.length === 0) {
    options.slice(0, 3).forEach((opt) => {
      const btn = document.createElement('button');
      btn.className = 'cw-chip cw-chip-followup';
      btn.textContent = opt;
      btn.style.cssText = this.getChipStyles({ category: 'followup', variant: 'secondary' } as SmartButton);
      btn.addEventListener('click', () => {
        if (this.isStreaming) return;
        if (this.inputEl) this.inputEl.value = opt;
        this.clearUiState();
        this.send();
      });
      container.appendChild(btn);
    });
  }

  msgEl.appendChild(container);
}
```

- [ ] **Step 2: Add getChipStyles method for category-based styling**

```typescript
private getChipStyles(chip: SmartButton): string {
  const uc = this.config.primaryColor || '#006248';
  const base = 'border-radius:16px;padding:6px 14px;font-size:12px;cursor:pointer;white-space:nowrap;transition:all .15s;font-weight:500;border:1px solid;';

  const variants: Record<string, string> = {
    primary: `background:${uc};color:#fff;border-color:${uc};`,
    secondary: `background:#f0f4ff;color:#374151;border-color:#d0d7e8;`,
    outline: `background:transparent;color:${uc};border-color:${uc};`,
  };

  const categories: Record<string, string> = {
    demo: `background:${uc};color:#fff;border-color:${uc};`,
    pricing: 'background:#f0fdf4;color:#166534;border-color:#bbf7d0;',
    features: 'background:#f0f4ff;color:#374151;border-color:#d0d7e8;',
    escalation: 'background:#fef2f2;color:#991b1b;border-color:#fecaca;',
    qualification: 'background:#fffbeb;color:#92400e;border-color:#fde68a;',
    sales: `background:${uc};color:#fff;border-color:${uc};`,
    support: 'background:#f0f4ff;color:#374151;border-color:#d0d7e8;',
    followup: 'background:#f9fafb;color:#6b7280;border-color:#e5e7eb;',
  };

  return base + (categories[chip.category || ''] || variants[chip.variant || 'secondary'] || variants.secondary);
}
```

- [ ] **Step 3: Render chips on message after streaming completes**

In `streamResponse`, update the `onComplete` callback (line 1320):

```typescript
onComplete: (fullContent) => {
  if (fullContent) assistantMsg.content = fullContent;
  assistantMsg.streaming = false;
  this.updateMessageContent(assistantMsg);
  this.hideTypingIndicator();
  this.isStreaming = false;
  this.updateSendButton();
  this.scrollToBottom();

  // Render chips directly on the assistant message
  const msgEl = this.messagesEl?.querySelector(`[data-message-id="${assistantMsg.id}"]`) as HTMLDivElement;
  if (msgEl) {
    this.renderMessageChips(msgEl, this.quickReplies, this.suggestedOptions);
  }

  if (this.suggestedOptions.length > 0 || this.quickReplies.length > 0 || this.uiState || this.cta) {
    this.renderUiState();
  } else {
    this.clearUiState();
  }
},
```

- [ ] **Step 4: Commit**

```bash
git add engine/packages/widget/src/chat-ui.ts
git commit -m "feat: chips attach directly below assistant messages with category styling"
```

---

## Task 5: Add escalation detection and chips

**Problem:** Frustrated users and hot leads never get "Talk to a human" or "Book now" chips. Need to detect escalation signals and inject escalation chips.

**Files:**
- Modify: `engine/packages/conversation-orchestrator/src/conversation-brain.ts:1563-1641`
- Modify: `engine/packages/conversation-orchestrator/src/conversation-brain.ts:2508`

**Interfaces:**
- Consumes: `ciResult` (conversation intelligence) with frustration/buying intent signals
- Produces: Escalation SmartButtons in `quickReplies` when signals detected

- [ ] **Step 1: Add escalation button candidates to BUTTON_CATALOG**

In `conversation-brain.ts`, after the existing `BUTTON_CATALOG` array (line 1403), add escalation buttons:

```typescript
const ESCALATION_BUTTONS: ButtonCandidate[] = [
  { id: 'btn_talk_human', label: 'Talk to a human', payload: '/contact', action: 'navigate', variant: 'outline', category: 'escalation', defaultScore: 80, icon: 'user', locale: 'en-US', tags: ['human', 'agent', 'frustrated'] },
  { id: 'btn_book_now', label: 'Book now', payload: '/booking', action: 'navigate', variant: 'primary', category: 'escalation', defaultScore: 85, icon: 'calendar', locale: 'en-US', tags: ['book', 'urgent', 'hot'] },
  { id: 'btn_need_help', label: 'I need help', payload: 'I need help with something specific', action: 'send_text', variant: 'outline', category: 'escalation', defaultScore: 75, icon: 'life-ring', locale: 'en-US', tags: ['help', 'stuck'] },
];
```

- [ ] **Step 2: Add escalation detection function**

```typescript
function detectEscalationSignals(
  message: string,
  ciResult: ConversationIntelligenceResult,
  memory: ConversationMemoryData,
): { isEscalated: boolean; reason: string } {
  const msg = message.toLowerCase();

  // Frustration signals
  const frustrationKeywords = /frustrat|angry|annoyed|waste|terrible|awful|worst|hate|ridiculous|unacceptable|furious|livid|disgusted/i;
  if (frustrationKeywords.test(msg)) return { isEscalated: true, reason: 'frustration' };

  // Repetition frustration (asked same thing 3+ times)
  if (memory.repeatedQuestionCount >= 3) return { isEscalated: true, reason: 'repetition' };

  // Explicit human request
  const humanRequest = /talk to (a )?human|speak to (a )?(human|person|someone|agent)|real person|actual person/i;
  if (humanRequest.test(msg)) return { isEscalated: true, reason: 'human_request' };

  // High buying intent + urgency
  if (ciResult.buyingIntentScore >= 70 && /now|today|immediately|asap|urgent|right away/i.test(msg)) {
    return { isEscalated: true, reason: 'hot_lead' };
  }

  // Multiple negative sentiment turns
  if (memory.turnCount >= 3 && memory.mood === 'frustrated') return { isEscalated: true, reason: 'sustained_frustration' };

  return { isEscalated: false, reason: '' };
}
```

- [ ] **Step 3: Inject escalation chips in buildDynamicQuickReplies**

In `buildDynamicQuickReplies` (line 1563), add escalation logic after the candidates are built:

```typescript
// After line 1614 (topButtons), before the fallback section:
const escalation = detectEscalationSignals(message, ciResult, memory);
if (escalation.isEscalated) {
  // Prepend escalation buttons, they bypass normal scoring
  const escalationButtons = ESCALATION_BUTTONS
    .filter(btn => !recentLabels.has(btn.label.toLowerCase()))
    .slice(0, 2)
    .map(btn => ({
      ...btn,
      score: 100,  // Always top-ranked
      reason: `Escalation: ${escalation.reason}`,
    }));
  return [...escalationButtons, ...replies].slice(0, MAX_QUICK_REPLIES);
}
```

- [ ] **Step 4: Ensure quickReplies always generated (remove empty returns)**

In `processConversationBrainInner`, find all places where `quickReplies: []` is returned (lines 2195, 2240, 2296, 2331, 2366, 2395, 2936) and replace with a call to `buildDynamicQuickReplies` or a minimal fallback:

```typescript
// Replace each `quickReplies: []` with:
quickReplies: buildDynamicQuickReplies(message, plan, memory, ciResult, input.businessProfile),
```

For the greeting path (line 2331), use greeting-specific chips:

```typescript
quickReplies: [
  { id: 'greet_pricing', label: 'View Pricing', action: 'send_text', payload: 'What are your pricing plans?', variant: 'secondary', category: 'pricing', score: 50 },
  { id: 'greet_demo', label: 'Book a Demo', action: 'navigate', payload: '/signup', variant: 'primary', category: 'demo', score: 55 },
  { id: 'greet_features', label: 'Key Features', action: 'send_text', payload: 'What features do you offer?', variant: 'secondary', category: 'features', score: 40 },
],
```

- [ ] **Step 5: Commit**

```bash
git add engine/packages/conversation-orchestrator/src/conversation-brain.ts
git commit -m "feat: escalation chips for frustrated users and hot leads"
```

---

## Task 6: Visual distinction for chip categories

**Problem:** All chips look identical (plain grey). Need visual hierarchy: primary (solid color), secondary (subtle), escalation (red/warning), pricing (green).

**Files:**
- Modify: `engine/packages/widget/src/chat-ui.ts` (the `getChipStyles` method from Task 4)

**Interfaces:**
- Consumes: `chip.category` and `chip.variant` from SmartButton
- Produces: Different CSS styles per category

- [ ] **Step 1: Verify getChipStyles handles all categories**

The `getChipStyles` method from Task 4 already handles: `demo`, `pricing`, `features`, `escalation`, `qualification`, `sales`, `support`, `followup`. Verify the styles render correctly by checking the color contrast.

- [ ] **Step 2: Add hover/active states**

Update the chip event listeners in `renderMessageChips` to include hover effects:

```typescript
btn.addEventListener('mouseenter', () => {
  btn.style.transform = 'translateY(-1px)';
  btn.style.boxShadow = '0 2px 8px rgba(0,0,0,0.1)';
});
btn.addEventListener('mouseleave', () => {
  btn.style.transform = '';
  btn.style.boxShadow = '';
});
```

- [ ] **Step 3: Commit**

```bash
git add engine/packages/widget/src/chat-ui.ts
git commit -m "feat: chip hover effects and visual polish"
```

---

## Task 7: Update tests

**Files:**
- Modify: `engine/packages/widget/src/__tests__/widget.test.ts`
- Modify: `engine/packages/conversation-orchestrator/src/__tests__/conversation-brain.test.ts`

- [ ] **Step 1: Add widget test for quickReplies rendering**

In `widget.test.ts`, add a test that verifies chips appear on assistant messages:

```typescript
it('renders quickReplies chips below assistant message', async () => {
  // Setup: mock SSE with quickReplies in ui_state
  // Assert: .cw-message-chips exists below the assistant message
  // Assert: chip count matches quickReplies length
  // Assert: chip category class is applied
});
```

- [ ] **Step 2: Add brain test for escalation detection**

In `conversation-brain.test.ts`, add a test:

```typescript
it('generates escalation chips when frustration detected', () => {
  // Setup: memory with repeatedQuestionCount >= 3
  // Assert: quickReplies contains btn_talk_human
  // Assert: escalation button has score 100
});
```

- [ ] **Step 3: Run all tests**

```bash
cmd /c "cd /d D:\Proj Chatbot\engine && node node_modules\vitest\vitest.mjs run packages\widget packages/conversation-orchestrator"
```

- [ ] **Step 4: Commit**

```bash
git add engine/packages/widget/src/__tests__/widget.test.ts engine/packages/conversation-orchestrator/src/__tests__/conversation-brain.test.ts
git commit -m "test: Smart Choices chip rendering and escalation tests"
```

---

## Task 8: Rebuild widget dist and sync

- [ ] **Step 1: Rebuild**

```bash
cmd /c "cd /d D:\Proj Chatbot\engine\packages\widget && node build.js"
```

- [ ] **Step 2: Sync to frontend**

```bash
cmd /c "cd /d D:\Proj Chatbot\engine\packages\widget && node -e "const fs=require('fs');fs.copyFileSync('dist/widget.js','../../../frontend/public/widget.js');fs.copyFileSync('dist/widget.js','../../../frontend/public/widget/widget.js');console.log('Synced')""
```

- [ ] **Step 3: Force-add dist**

```bash
git add -f engine/packages/widget/dist/widget.js
```

- [ ] **Step 4: Typecheck**

```bash
cmd /c "cd /d D:\Proj Chatbot\engine && node node_modules\typescript\bin\tsc --noEmit --pretty"
```

- [ ] **Step 5: Final commit and push**

```bash
git add -A
git commit -m "feat: Smart Choices — context-aware chips with escalation"
git push burflow recovery/full-integration
git checkout main
git merge recovery/full-integration --no-edit
git push burflow main
git checkout recovery/full-integration
```

---

## Verification

After deployment, test on the live site:

1. **Starter chips**: Open widget → verify 3 starter chips appear in welcome section
2. **Follow-up chips**: Send "What do you offer?" → verify chips appear BELOW the assistant response
3. **Category styling**: Verify pricing chips are green, demo chips are solid color, escalation chips are red
4. **Escalation**: Send "This is frustrating, I've asked 3 times" → verify "Talk to a human" chip appears
5. **Click behavior**: Click a chip → verify it sends the payload as a message
6. **No duplicates**: Send multiple messages → verify old chips don't persist
