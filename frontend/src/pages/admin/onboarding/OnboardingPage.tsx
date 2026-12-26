import { useEffect } from 'react';
import { useOnboardingState, STEPS } from './onboarding-context';
import { onboardingContinueGate } from './onboarding-gates';
import { useAuth } from '../../../lib/auth-context';
import { useToast } from '../../../components/ui/Toast';
import { Step1Welcome } from './steps/Step1Welcome';
import { Step2Workspace } from './steps/Step2Workspace';
import { Step3Knowledge } from './steps/Step3Knowledge';
import { Step4Processing } from './steps/Step4Processing';
import { Step5Customize } from './steps/Step5Customize';
import { Step6Embed } from './steps/Step6Embed';
import { Step7Verify } from './steps/Step7Verify';
import { Step8FirstChat } from './steps/Step8FirstChat';
import { Step9Success } from './steps/Step9Success';
import { classifyBusinessType, firstChatQuestionPhrase } from '../../../lib/business-kind-core';
import { canRunOnboarding } from '../../../lib/owner-powers-core';
import { Button } from '../../../components/ui/Button';
import { progressAttrs } from '../../../hooks/progressCore';
import { ArrowLeft, ArrowRight, Check, HelpCircle } from 'lucide-react';

function HelpPanel({ stepId, industry }: { stepId: string; industry?: string }) {
  const tips: Record<string, string> = {
    welcome: 'Deploy your autonomous AI sales agent: teach it your website once, and it qualifies, answers, and captures leads around the clock.',
    workspace: 'Your workspace is your digital sales employee\'s home base — brand, offers, industry, and the website it learns from.',
    knowledge: 'Give your agent your website first — products, pricing, and proof. Documents add depth when you want it.',
    processing: 'BurFlow is building its sales knowledge from your sources — what to recommend, how to qualify, and when to capture the lead.',
    customize: 'Dress your digital sales employee in your brand and point visitors toward the right next step.',
    embed: 'One install code puts your agent on every page of your site.',
    verify: "Check the install code is live on your site — or explicitly skip and check later. No fake green ticks.",
    'first-chat': `Put your sales agent through ${firstChatQuestionPhrase(classifyBusinessType(industry))} — discovery, qualification, and handoff.`,
    success: 'Review exactly what is live, what is still pending, and where your sales agent goes to work next.',
  };

  return (
    <div className="mb-6 rounded-2xl border border-hairline bg-ember-soft p-4">
      <div className="flex items-start gap-3">
        <HelpCircle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-foreground">Need help?</p>
          <p className="mt-1 text-sm text-muted-foreground">{tips[stepId] || 'Follow the steps below to set up your chat.'}</p>
        </div>
      </div>
    </div>
  );
}

export function OnboardingPage() {
  const state = useOnboardingState();
  const { addToast } = useToast();
  const currentStepInfo = STEPS[state.data.currentStep];
  const progress = ((state.data.currentStep) / (STEPS.length - 1)) * 100;
  const progressBar = progressAttrs(
    Math.round(progress),
    100,
    `Onboarding progress: step ${state.data.currentStep + 1} of ${STEPS.length}${currentStepInfo ? `, ${currentStepInfo.label}` : ''}`,
  );
  const isLastStep = state.data.currentStep >= STEPS.length - 1;
  const isFirstStep = state.data.currentStep === 0;

  const { user, isAuthenticated, loading: authLoading } = useAuth();
  // Every write in this wizard is owner/admin server-side (workspace
  // save, knowledge import, widget config/verify, onboarding
  // progress), but the route opens for any role — mirror the gate so
  // viewer/support members get an honest who-can panel, not a wizard
  // whose saves all 403 (or, tenant-less via the findByOwner list, a
  // createWorkspace that mints them a separate workspace and swaps
  // their session token). Same class as dash0232/dash0353/dash0432.
  const canRun = canRunOnboarding(user?.role);

  useEffect(() => {
    if (!authLoading && isAuthenticated && canRun) {
      state.restoreWorkspace().catch(() => {});
    }
  }, [authLoading, isAuthenticated, canRun, state.restoreWorkspace]);

  const renderStep = () => {
    switch (state.data.currentStep) {
      case 0: return <Step1Welcome onStart={() => state.markStepComplete(0)} />;
      case 1: return <Step2Workspace data={state.data.workspace} onChange={state.updateWorkspace} onCreateWorkspace={state.createWorkspace} />;
      case 2: return <Step3Knowledge
        data={state.data.knowledge}
        workspaceWebsite={state.data.workspace.website}
        workspaceIndustry={state.data.workspace.industry}
        onRemoveFile={state.removeFile}
        onAddWebsite={state.addWebsite}
        onRemoveWebsite={state.removeWebsite}
        onUpdateFaqs={state.updateFaqs}
        onUploadFile={state.uploadFile}
        onSubmitFaqs={state.submitFaqs}
        onCrawlWebsites={state.crawlWebsites}
      />;
      case 3: return <Step4Processing
        industry={state.data.workspace.industry}
        knowledge={state.data.knowledge}
        processing={state.data.processing}
        onCheckStatus={state.checkProcessingStatus}
      />;
      case 4: return <Step5Customize industry={state.data.workspace.industry} data={state.data.custom} businessProfile={state.getBusinessProfile()} onChange={state.updateCustom} />;
      case 5: return <Step6Embed
        agentId={state.data.embed.agentId}
        widgetToken={state.data.embed.widgetToken}
        snippet={state.data.embed.snippet}
        primaryColor={state.data.custom.primaryColor}
        onGenerateToken={state.generateWidgetToken}
        onUpdateConfig={state.updateWidgetConfig}
        onGetSnippet={state.getWidgetSnippet}
      />;
      case 6: return <Step7Verify
        industry={state.data.workspace.industry}
        verified={state.data.embed.widgetVerified}
        skipped={state.data.embed.verifySkipped}
        snippet={state.data.embed.snippet}
        website={state.data.workspace.website}
        onVerify={state.verifyInstallation}
        onSkip={state.skipVerification}
      />;
      case 7: return <Step8FirstChat
        industry={state.data.workspace.industry}
        agentId={state.data.embed.agentId}
        messages={state.data.testMessages}
        businessProfile={state.getBusinessProfile()}
        onSend={state.sendTestMessage}
      />;
      case 8: return <Step9Success
        data={state.data}
        onComplete={state.completeOnboarding}
        onReset={state.resetOnboarding}
      />;
      default: return null;
    }
  };

  const handleNext = async () => {
    console.log('[Onboarding] handleNext clicked, step:', state.data.currentStep, 'knowledge:', {
      files: state.data.knowledge.files.length,
      faqs: state.data.knowledge.faqs,
      websites: state.data.knowledge.websites,
      completedSteps: state.data.completedSteps,
    });
    if (state.data.currentStep === 1) {
      // Always persist Step 2 edits: signup auto-creates the tenant,
      // so "tenant exists" must not skip saving name/website/industry.
      try {
        await state.saveWorkspace();
      } catch (err: any) {
        addToast(err?.message || 'Failed to save your workspace — your changes were not saved. Try again.', 'error');
        return;
      }
      state.markStepComplete(1);
    } else if (state.data.currentStep === 4) {
      try {
        await state.updateWidgetConfig();
      } catch (err: any) {
        // Do not mark complete or advance on a failed save.
        addToast(err?.message || 'Failed to save widget config — your changes were not saved. Try again.', 'error');
        return;
      }
      state.markStepComplete(4);
    } else if (state.data.currentStep === 6) {
      // Continue is gated: only a verified install or an explicit skip
      // moves past this step — never a silent pass.
      if (!state.data.embed.widgetVerified && !state.data.embed.verifySkipped) {
        addToast('Verify the install, or choose "Skip for now" to continue without verifying.', 'error');
        return;
      }
      state.markStepComplete(6);
    } else {
      // Knowledge / Processing / Embed / First-chat: advance only when
      // the step's real precondition holds; otherwise say why and stay.
      const gate = onboardingContinueGate(state.data.currentStep, state.data);
      if (gate.blocker) {
        addToast(gate.blocker, 'error');
        return;
      }
      if (gate.warning) addToast(gate.warning, 'info');
      state.markStepComplete(state.data.currentStep);
    }
  };

  if (!authLoading && !canRun) {
    return (
      <div className="dash-shell min-h-screen bg-background text-foreground">
        <div className="sticky top-0 z-10 border-b border-hairline bg-surface">
          <div className="max-w-5xl mx-auto px-4 py-3 flex items-center gap-3">
            <span className="font-display text-lg font-bold tracking-tight text-foreground">BurFlow</span>
            <span className="rounded-full bg-ember-soft px-2.5 py-1 text-xs font-semibold text-primary">Onboarding</span>
          </div>
        </div>
        <div className="dash-main max-w-5xl mx-auto px-4 py-4 sm:py-6">
          <div className="rounded-3xl border border-hairline bg-surface p-4 shadow-soft sm:p-6">
            <h2 className="text-lg font-bold tracking-tight">Owners and admins only</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Setting up the workspace — business details, importing your
              website and documents, the install code and verifying it —
              is done by workspace owners and admins, so the setup steps
              are not shown for your role. Ask the workspace owner if
              setup still needs finishing — nothing is broken or missing,
              and your access to the rest of the dashboard is unchanged.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="dash-shell min-h-screen bg-background text-foreground">
      <div className="sticky top-0 z-10 border-b border-hairline bg-surface">
        <div className="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="font-display text-lg font-bold tracking-tight text-foreground">BurFlow</span>
            <span className="rounded-full bg-ember-soft px-2.5 py-1 text-xs font-semibold text-primary">Onboarding</span>
          </div>
          {state.data.currentStep > 1 && state.data.currentStep < 9 && (
            <button
              type="button"
              onClick={() => {
                // "Start Over" must start over: a bare jump to step 1
                // kept completed ticks, embed token and the verified
                // flag, so gates passed on the old setup. Reset the
                // local progress (same reset as Step 9); the workspace
                // and imported business info on the server stay.
                if (window.confirm('Start over? This clears your setup progress on this device. Your workspace and imported business info are not deleted.')) {
                  state.resetOnboarding();
                }
              }}
              className="inline-flex min-h-11 items-center rounded-full px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              Start Over
            </button>
          )}
        </div>
        <div className="h-1.5 bg-surface-2" {...progressBar.attrs}>
          <div className="h-full bg-primary motion-safe:transition-all motion-safe:duration-500 motion-safe:ease-out" style={{ width: `${progressBar.pct ?? 0}%` }} />
        </div>
      </div>

      <div className="dash-main max-w-5xl mx-auto px-4 py-4 sm:py-6">
        <div className="flex gap-6">
          {state.data.currentStep < 9 && (
            <aside className="hidden lg:block w-56 shrink-0">
              <nav className="sticky top-24 space-y-1">
                {STEPS.map((step) => {
                  const isActive = state.data.currentStep === step.step;
                  const isCompleted = state.data.completedSteps.includes(step.step);
                  const displayNum = step.step;
                  return (
                    <button
                      key={step.id}
                      type="button"
                      disabled={!isCompleted && !isActive}
                      aria-current={isActive ? 'step' : undefined}
                      aria-label={`Step ${displayNum + 1} of ${STEPS.length}: ${step.label}${isCompleted ? ' (completed)' : ''}`}
                      onClick={() => (isCompleted || isActive) && state.goToStep(step.step)}
                      className={`flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm transition-colors ${
                        isActive ? 'bg-ember-soft font-semibold text-primary' :
                        isCompleted ? 'text-muted-foreground hover:bg-surface-2 hover:text-foreground' :
                        'cursor-not-allowed text-muted-foreground/70'
                      }`}
                    >
                      <span aria-hidden="true" className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                        isActive ? 'bg-primary text-primary-foreground' :
                        isCompleted ? 'bg-success-300/25 text-success-500' :
                        'bg-surface-2 text-muted-foreground'
                      }`}>
                        {isCompleted && !isActive ? <Check className="size-3.5" /> : displayNum + 1}
                      </span>
                      <span className="truncate">{step.label}</span>
                      {step.time && <span className="ml-auto text-xs text-muted-foreground">{step.time}</span>}
                    </button>
                  );
                })}
              </nav>
            </aside>
          )}

          <main className="min-w-0 flex-1">
            {currentStepInfo && (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 lg:hidden">
                <p className="text-sm font-semibold text-foreground">
                  Step {state.data.currentStep + 1} of {STEPS.length}
                  <span className="font-normal text-muted-foreground"> — {currentStepInfo.label}</span>
                </p>
                {currentStepInfo.time && <span className="text-xs text-muted-foreground">{currentStepInfo.time}</span>}
              </div>
            )}
            <div className="rounded-3xl border border-hairline bg-surface p-4 shadow-soft sm:p-6">
              {currentStepInfo && currentStepInfo.id !== 'welcome' && currentStepInfo.id !== 'success' && (
                <HelpPanel stepId={currentStepInfo.id} industry={state.data.workspace.industry} />
              )}
              {renderStep()}

              {!isFirstStep && !isLastStep && (
                <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-5 sm:mt-8 sm:pt-6">
                  <Button variant="secondary" onClick={state.prevStep}>
                    <ArrowLeft aria-hidden="true" className="size-4" /> Back
                  </Button>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-muted-foreground">Step {state.data.currentStep + 1} of {STEPS.length}</span>
                    <Button
                      onClick={handleNext}
                      disabled={state.data.currentStep === 6 && !state.data.embed.widgetVerified && !state.data.embed.verifySkipped}
                    >
                      {state.data.currentStep === 7 ? 'Finish' : <>Continue <ArrowRight aria-hidden="true" className="size-4" /></>}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}
