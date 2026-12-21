/**
 * What a publisher's answer is worth, read from the stored replies: the one place that decides it, so the funnel, the cohorts,
 * the send statistics and the learning all agree (Dec 2026 audit). "Happy to add it, our rate is $130" is worded like a yes and
 * was counted as one: in the live vault all the answers counted as positive were requests for money, so the engine moved the
 * sources that sell links up its queue. Nothing stored is rewritten: older records are read with the current rules.
 */
import {replyCondition} from './mail.mjs';

const conditionOf=r=>r.condition||replyCondition({body:r.excerpt||''});
/**
 * {kind, fee}. `kind`: 'won' (a verified link), 'yes' (a yes with no condition attached), 'open' (a person answered and did not
 * refuse: a question, a neutral answer, a swap or guest-post offer), 'fee' (they ask for money: never a yes and never a reward,
 * we do not buy links), 'declined', or null (no human answer). `fee`: some reply asked for money, whatever came of it.
 */
export function replyOutcome(p){
  const human=(p?.history||[]).filter(h=>h?.type==='reply'&&h.sentiment!=='auto'),conds=human.map(conditionOf),fee=conds.includes('paid')||p?.condition==='paid';
  const as=kind=>({kind,fee});
  if(p?.status==='won')return as('won');
  if(p?.status==='declined')return as(fee?'fee':'declined');
  if(human.some((r,i)=>r.sentiment==='positive'&&!conds[i]))return as('yes');
  if(fee)return as('fee');
  // A positive status with no condition on record (the owner's own mark, or a reply stored without a sentiment) stands as it is.
  if(p?.status==='positive'&&!p.condition&&!conds.some(Boolean))return as('yes');
  if(human.some(r=>r.sentiment!=='negative'))return as('open');
  if(human.length)return as('declined');
  // No human reply on record: an automatic receipt is not an answer, an older record's status still is.
  return as(!(p?.history||[]).some(h=>h?.type==='reply')&&(p?.replied_at||p?.status==='replied')?'open':null);
}
/** Worth learning from: somebody who may link for free answered. */
export const engagedOutcome=kind=>kind==='won'||kind==='yes'||kind==='open';
