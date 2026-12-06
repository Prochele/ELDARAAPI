const {createHash}=require('node:crypto');
const POLICY_VERSION='2026-12-05';
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const hash=value=>createHash('sha256').update(value).digest('hex');
const document=()=>require('./documents/2026-12-05.json');
const assertAdultDOB=(value,now=new Date())=>{
  if(value==null||value==='')return;
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))fail('Use a valid date of birth.');
  const date=new Date(`${value}T00:00:00.000Z`);
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==value)fail('Use a valid date of birth.');
  const today=new Date(now.getTime()+330*60000);
  const age=today.getUTCFullYear()-date.getUTCFullYear()-
    (today.getUTCMonth()<date.getUTCMonth()||today.getUTCMonth()===date.getUTCMonth()&&today.getUTCDate()<date.getUTCDate()?1:0);
  if(age<18)fail('ELDARA account and patron registration is for adults aged 18 or above.');
};
const documentHashes = () => ({
  terms: hash(JSON.stringify(document().terms)), privacy: hash(JSON.stringify(document().privacy)),
});
const consent = (value, now = new Date(), { required = process.env.PRIVACY_REQUIRE_REGISTRATION_CONSENT === 'true' } = {}) => {
  if (value == null) {
    if (required) fail('Read and agree to the current Terms and Privacy Policy before registering.');
    return null; // Never invent acceptance for older clients/accounts.
  }
  if (value.termsVersion !== POLICY_VERSION || value.privacyVersion !== POLICY_VERSION ||
      value.termsAccepted !== true || value.coreProcessingAccepted !== true)
    fail('Read the current Terms and Privacy Policy and make each choice explicitly.');
  return { termsVersion: POLICY_VERSION, privacyVersion: POLICY_VERSION,
    acceptedAt: now.toISOString(), ...documentHashes() };
};

module.exports={POLICY_VERSION,fail,consent,assertAdultDOB,documentHashes};
