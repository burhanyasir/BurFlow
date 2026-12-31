/**
 * Compound info+booking turns (hunt 04:53 PKT 2026-12-31).
 *
 * Live defect: "teeth cleaning ki price kitni hai aur appointment
 * kaise book hota hai?" / "vegetarian options hain kya menu mein,
 * aur table booking kaise hoti hai?" opened the booking flow in
 * the route — before the answer pipeline — so only the booking
 * name prompt came back and the info half (price / veg options)
 * was swallowed. The brain's compound completion already answers
 * a missing info half from this tenant's KB (or declines it by
 * name); it simply never ran on a booking reply. Run that same
 * verifier over a fresh booking turn's reply: single-part booking
 * asks pass through untouched, a compound info half is answered
 * first, then the booking prompt follows.
 */
import {
  chipLanguageFor,
  completeCompoundAnswer,
} from '@conversation-engine/conversation-orchestrator';

export function bookingReplyWithInfoHalf(
  message: string,
  reply: string,
  knowledge: string,
): string {
  try {
    return completeCompoundAnswer(
      message, reply, knowledge || '', chipLanguageFor(message),
    ).text;
  } catch {
    return reply;
  }
}
