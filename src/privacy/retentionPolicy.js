const d=require('./domain');
const DPDP_CORE_EFFECTIVE_AT=Date.parse('2027-05-13T00:00:00+05:30');
const IST_OFFSET_MS=330*60000;

// Calendar anniversary, not 365 * 24 hours. Leap-day anniversaries roll
// forward to 1 March rather than risk erasing a day before a full period.
const calendarYearAfter=value=>{
  const instant=new Date(value).getTime();
  if(!Number.isFinite(instant))d.fail('Record a valid retention processing date.');
  const date=new Date(instant+IST_OFFSET_MS);
  date.setUTCFullYear(date.getUTCFullYear()+1);
  return new Date(date.getTime()-IST_OFFSET_MS).toISOString();
};

// This enforces the reviewed erasure floor. It is not a backup/log store,
// an automatic deletion job, or proof of the supplied processing evidence.
const enforceRetentionFloor=(review,{now=Date.now()}={})=>{
  const eraseAt=Date.parse(review?.eraseNotBefore);
  if(!Number.isFinite(eraseAt))d.fail('Record the permitted erasure date.',409);
  let floor=0;
  if(now>=DPDP_CORE_EFFECTIVE_AT){
    const last=Date.parse(review.dpdpLastProcessedAt);
    if(!Number.isFinite(last)||last>now||typeof review.processingEvidenceReference!=='string'||
      review.processingEvidenceReference.trim().length<5)
      d.fail('DPDP retention requires the verified last-processing date and evidence before erasure.',409);
    // Existing data still processed when the provision commences cannot be
    // treated as having completed its minimum solely before commencement.
    floor=Date.parse(calendarYearAfter(Math.max(last,DPDP_CORE_EFFECTIVE_AT)));
  }
  if(review.lawfulHolds!==undefined&&!Array.isArray(review.lawfulHolds))
    d.fail('Record each lawful retention hold with its reason and end date.',409);
  for(const hold of review.lawfulHolds||[]){
    if(typeof hold?.reason!=='string'||hold.reason.trim().length<5||
      typeof hold.evidenceReference!=='string'||hold.evidenceReference.trim().length<5)
      d.fail('A lawful hold needs a specific reason and evidence reference.',409);
    if(hold.until===null)d.fail('Resolve the open lawful hold before erasure.',409);
    const until=Date.parse(hold.until);
    if(!Number.isFinite(until))d.fail('Record a valid lawful-hold end date.',409);
    floor=Math.max(floor,until);
  }
  if(eraseAt<floor||now<floor)d.fail('The applicable legal retention minimum or hold has not elapsed.',409);
  return {earliestPermittedAt:floor?new Date(floor).toISOString():null};
};
module.exports={calendarYearAfter,enforceRetentionFloor,DPDP_CORE_EFFECTIVE_AT};
