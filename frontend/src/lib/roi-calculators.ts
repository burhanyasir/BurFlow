/**
 * Pure math for the public ROI / lead-leak calculators.
 *
 * Honesty rule: every multiplier that shapes a result is an explicit,
 * visitor-editable assumption passed in by the caller and shown beside the
 * result. Nothing in here invents an uplift, a benchmark, a close rate, or a
 * labour rate — if the visitor sets an assumption to zero, the corresponding
 * value is zero.
 */

export interface RoiAssumptions {
  monthlyVisitors: number;
  /** Current visitor -> demo conversion, percent. */
  currentConversionPct: number;
  avgDealValue: number;
  supportHoursPerWeek: number;
  /** Fully-loaded support labour rate, $/hour. */
  supportRatePerHour: number;
  /** Assumed conversion multiplier (1 = no change). Visitor's assumption. */
  conversionUplift: number;
  /** Assumed demo -> customer close rate, percent. */
  closeRatePct: number;
  /** Assumed share of repetitive support time saved, percent. */
  timeSavingPct: number;
  /** Monthly plan cost the ROI is measured against. */
  planCostPerMonth: number;
}

export interface RoiEstimate {
  assumedConversionPct: number;
  additionalDemosPerMonth: number;
  /** additionalDemos * closeRate * dealValue — never demos at full value. */
  additionalRevenuePerMonth: number;
  timeSavedHoursPerWeek: number;
  supportSavingsPerMonth: number;
  totalMonthlyValue: number;
  annualValue: number;
  roiPct: number;
}

/** Weeks per month used to turn weekly hours into a monthly figure. */
export const WEEKS_PER_MONTH = 52 / 12;

export function estimateRoi(a: RoiAssumptions): RoiEstimate {
  const assumedConversionPct = a.currentConversionPct * a.conversionUplift;
  const additionalDemosPerMonth = Math.round(
    (a.monthlyVisitors * (assumedConversionPct - a.currentConversionPct)) / 100,
  );
  const additionalRevenuePerMonth = Math.round(
    additionalDemosPerMonth * (a.closeRatePct / 100) * a.avgDealValue,
  );
  const timeSavedHoursPerWeek = a.supportHoursPerWeek * (a.timeSavingPct / 100);
  const supportSavingsPerMonth = Math.round(
    timeSavedHoursPerWeek * a.supportRatePerHour * WEEKS_PER_MONTH,
  );
  const totalMonthlyValue = additionalRevenuePerMonth + supportSavingsPerMonth;
  return {
    assumedConversionPct,
    additionalDemosPerMonth,
    additionalRevenuePerMonth,
    timeSavedHoursPerWeek,
    supportSavingsPerMonth,
    totalMonthlyValue,
    annualValue: totalMonthlyValue * 12,
    roiPct:
      a.planCostPerMonth > 0
        ? Math.round(((totalMonthlyValue - a.planCostPerMonth) / a.planCostPerMonth) * 100)
        : 0,
  };
}

export interface LeadLeakAssumptions {
  monthlyVisitors: number;
  /** Average annual contract value per closed customer. */
  acv: number;
  currentQualifiedLeadsPerMonth: number;
  /**
   * Visitor -> qualified-lead rate the visitor chooses to compare against,
   * percent. This is the visitor's own assumption, NOT a sourced benchmark.
   */
  assumedConversionPct: number;
  /** Assumed qualified-lead -> customer close rate, percent. */
  closeRatePct: number;
  /** Assumed share of the gap that could be captured, percent. */
  captureSharePct: number;
}

export interface LeadLeakEstimate {
  assumedQualifiedLeadsPerMonth: number;
  /** Gap vs the visitor's assumed rate — illustrative, not measured loss. */
  gapLeadsPerMonth: number;
  captureRatePct: number;
  /** Gap valued only after the assumed close rate: gap * closeRate * ACV. */
  gapValuePerYear: number;
  gapValuePerMonth: number;
  /** Hypothetical: gap value * assumed capture share. */
  hypotheticalRecoveredPerMonth: number;
  hypotheticalRecoveredPerYear: number;
}

export function estimateLeadLeak(a: LeadLeakAssumptions): LeadLeakEstimate {
  const assumedQualifiedLeadsPerMonth = Math.round(
    (a.monthlyVisitors * a.assumedConversionPct) / 100,
  );
  const gapLeadsPerMonth = Math.max(0, assumedQualifiedLeadsPerMonth - a.currentQualifiedLeadsPerMonth);
  const gapValuePerYear = gapLeadsPerMonth * 12 * (a.closeRatePct / 100) * a.acv;
  const gapValuePerMonth = gapValuePerYear / 12;
  const hypotheticalRecoveredPerMonth = gapValuePerMonth * (a.captureSharePct / 100);
  return {
    assumedQualifiedLeadsPerMonth,
    gapLeadsPerMonth,
    captureRatePct:
      assumedQualifiedLeadsPerMonth === 0
        ? 0
        : Math.min(100, (a.currentQualifiedLeadsPerMonth / assumedQualifiedLeadsPerMonth) * 100),
    gapValuePerYear,
    gapValuePerMonth,
    hypotheticalRecoveredPerMonth,
    hypotheticalRecoveredPerYear: hypotheticalRecoveredPerMonth * 12,
  };
}

export interface ChatbotRoiAssumptions {
  monthlyTickets: number;
  minutesPerTicket: number;
  hourlyRate: number;
  /** Assumed share of tickets resolved without a human, percent. */
  deflectionPct: number;
  chatbotCostPerMonth: number;
}

export interface ChatbotRoiEstimate {
  hoursPerMonth: number;
  supportCostPerMonth: number;
  deflectedTickets: number;
  savedHoursPerMonth: number;
  savingsBeforeCost: number;
  /** May be negative — never clamped, so a bad assumption stays visible. */
  netMonthly: number;
  netAnnual: number;
  roiPct: number;
  /** Months to cover one month of cost from net savings; null if net <= 0. */
  paybackMonths: number | null;
}

export function estimateChatbotRoi(a: ChatbotRoiAssumptions): ChatbotRoiEstimate {
  const hoursPerMonth = (a.monthlyTickets * a.minutesPerTicket) / 60;
  const supportCostPerMonth = hoursPerMonth * a.hourlyRate;
  const deflectedTickets = Math.round(a.monthlyTickets * (a.deflectionPct / 100));
  const savedHoursPerMonth = (deflectedTickets * a.minutesPerTicket) / 60;
  const savingsBeforeCost = savedHoursPerMonth * a.hourlyRate;
  const netMonthly = savingsBeforeCost - a.chatbotCostPerMonth;
  return {
    hoursPerMonth,
    supportCostPerMonth,
    deflectedTickets,
    savedHoursPerMonth,
    savingsBeforeCost,
    netMonthly,
    netAnnual: netMonthly * 12,
    roiPct: a.chatbotCostPerMonth > 0 ? (netMonthly / a.chatbotCostPerMonth) * 100 : 0,
    paybackMonths: netMonthly > 0 ? a.chatbotCostPerMonth / netMonthly : null,
  };
}
