const {randomUUID}=require('node:crypto');
const {cryptoFromEnvironment}=require('./retentionCrypto');
const {evidence,inTransaction}=require('./restrictedRetention');

const createSecurityAudit=(pool,{enabled=process.env.RESTRICTED_RETENTION_ENABLED==='true',crypto,clock=()=>Date.now(),maxPending=1000}={})=>{
  if(enabled)crypto=crypto||cryptoFromEnvironment(process.env,'SECURITY_KEYRING_JSON');
  let pending=0,failures=0;const active=new Set();
  const record=payload=>{
    if(!enabled)return Promise.resolve(true);
    if(pending>=maxPending){failures++;if(failures%1000===1)console.error('Security evidence backlog limit reached; operator attention required.');return Promise.resolve(false);}
    pending++;
    const work=inTransaction(pool,db=>evidence(db,{crypto,now:clock()},'SECURITY',payload.subjectId||null,payload)).then(()=>true)
      .catch(()=>{failures++;console.error('Security evidence persistence failed; operator attention required.');return false;})
      .finally(()=>{pending--;active.delete(work);});
    active.add(work);return work;
  };
  const middleware=async(req,res,next)=>{
    if(!enabled)return next();
    const started=clock(),requestId=randomUUID();
    res.once('finish',()=>{
      // Route template only: no query string, parameter values, headers or body.
      const route=typeof req.route?.path==='string'?`${req.baseUrl||''}${req.route.path}`:'/unmatched';
      void record({type:'HTTP',stage:'COMPLETED',requestId,route:route.slice(0,200),method:req.method,status:res.statusCode,
        subjectId:Number.isSafeInteger(Number(req.user?.UserID))?Number(req.user.UserID):null,
        peerAddress:req.socket?.remoteAddress||null,durationMs:Math.max(0,clock()-started)});
    });
    // Persist a minimal receipt before accepting work. A hard process failure
    // after the response cannot remove all evidence that the request arrived.
    const accepted=await record({type:'HTTP',stage:'RECEIVED',requestId,route:'/pending-routing',method:req.method,
      peerAddress:req.socket?.remoteAddress||null});
    if(!accepted)return res.status(503).json({success:false,message:'Service temporarily unavailable. Please try again shortly.',data:null});
    next();
  };
  return {middleware,record,drain:()=>Promise.all([...active]),state:()=>({enabled,pending,failures})};
};
module.exports={createSecurityAudit};
