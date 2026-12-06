// Callers use fixed event names and minimal structured metadata.
// Never log whole Error objects: database/provider messages may contain records.
const safeError = error => ({
  code: typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,49}$/.test(error.code)
    ? error.code : 'INTERNAL_ERROR',
});
let securitySink;
const setSecuritySink=sink=>{securitySink=sink;};
const persist=(level,message,meta)=>{
  if(!securitySink)return;
  const eventCode=require('node:crypto').createHash('sha256').update(String(message)).digest('hex').slice(0,24);
  Promise.resolve().then(()=>securitySink({type:'INTERNAL',level,eventCode,...safeError(meta)}))
    .catch(()=>console.error('Internal security evidence persistence failed.'));
};

const info = (message, meta = {}) => {
  console.log(`[INFO] ${message}`, meta);
  persist('INFO',message,meta);
};

const error = (message, meta = {}) => {
  console.error(`[ERROR] ${message}`, meta);
  persist('ERROR',message,meta);
};
const warn = (message, meta = {}) => {
  console.warn(`[WARN] ${message}`, meta);
  persist('WARN',message,meta);
};

module.exports = {
  info,
  error,
  warn,
  safeError,
  setSecuritySink,
};
