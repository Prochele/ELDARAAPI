const { createHash } = require('node:crypto');

const POLICY_VERSION = '2026-12-05';
const SUPPORT = { name: 'ELDARA Customer Support', email: 'info@prochele.com' };
const TYPES = ['ACCESS', 'CORRECTION', 'DELETION', 'WITHDRAWAL', 'GRIEVANCE', 'NOMINATION'];
const enabled = () => process.env.PRIVACY_CONTROLS_ENABLED === 'true';
const fail = (message, status = 400) => { const error = new Error(message); error.status = status; throw error; };
const hash = value => createHash('sha256').update(value).digest('hex');
const identity = user => {
  const id = Number(user?.UserID);
  if (!Number.isSafeInteger(id) || id <= 0) fail('Sign in to manage your privacy requests.', 401);
  return id;
};
const clientKey = value => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(value)) fail('A valid request reference is required.');
  return value;
};
const document = () => require('./documents/2026-12-05.json');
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
const authority=value=>{
  if(value==null){if(process.env.PRIVACY_REQUIRE_REGISTRATION_CONSENT==='true')fail('Confirm the adult patron\'s permission or your legal authority before adding a record.');return null;}
  if(!enabled())fail('Privacy controls are not available yet. Your record has not been created.',503);
  if(value.confirmed!==true||value.noticeVersion!==POLICY_VERSION||!['ADULT_PERMISSION','LEGAL_AUTHORITY'].includes(value.basis))fail('Confirm the current authority declaration explicitly.');
  return {basis:value.basis,noticeVersion:POLICY_VERSION};
};
const documentHashes = () => ({
  terms: hash(JSON.stringify(document().terms)), privacy: hash(JSON.stringify(document().privacy)),
});
const consent = (value, now = new Date(), { required = process.env.PRIVACY_REQUIRE_REGISTRATION_CONSENT === 'true' } = {}) => {
  if (value == null) {
    if (required) fail('Read and agree to the current Terms and Privacy Policy before registering.');
    return null; // Never invent acceptance for older clients/accounts.
  }
  if (!enabled()) fail('Privacy controls are not available yet. Please try again later.', 503);
  if (value.termsVersion !== POLICY_VERSION || value.privacyVersion !== POLICY_VERSION ||
      value.termsAccepted !== true || value.coreProcessingAccepted !== true)
    fail('Read the current Terms and Privacy Policy and make each choice explicitly.');
  return { termsVersion: POLICY_VERSION, privacyVersion: POLICY_VERSION,
    acceptedAt: now.toISOString(), ...documentHashes() };
};
const request = body => {
  if (!body || Object.keys(body).some(k => !['type', 'details', 'clientKey'].includes(k)))
    fail('Only the request type, details and request reference are accepted.');
  if (!TYPES.includes(body.type)) fail('Select a supported privacy request type.');
  const details = typeof body.details === 'string' ? body.details.trim() : '';
  if (details.length < 5 || details.length > 2000) fail('Describe your request in 5 to 2000 characters. Do not include credentials or unnecessary health information.');
  return { type: body.type, details, clientKey: clientKey(body.clientKey), payloadHash: hash(JSON.stringify([body.type, details])) };
};
module.exports = { POLICY_VERSION, SUPPORT, TYPES, enabled, fail, hash, identity, clientKey, consent, request, document, documentHashes, assertAdultDOB, authority };
