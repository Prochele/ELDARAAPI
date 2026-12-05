const express=require('express');
const rateLimit=require('express-rate-limit');
const d=require('./domain');
const createPrivacyRouter=({repository,authenticate})=>{
  const router=express.Router();
  router.use((req,res,next)=>{res.set('Cache-Control','no-store');next();});
  const handle=fn=>async(req,res,next)=>{
    try { res.set('Cache-Control','no-store'); res.json({success:true,data:await fn(req)}); }
    catch(e){ if(e.status) return res.status(e.status).json({success:false,message:e.message}); next(e); }
  };
  router.get('/config',handle(async()=>({enabled:d.enabled(),policyVersion:d.POLICY_VERSION,support:d.SUPPORT,requestTypes:d.TYPES})));
  router.get('/notices/:version',handle(async req=>{
    if(req.params.version!==d.POLICY_VERSION) d.fail('Notice version not found.',404);
    return {version:d.POLICY_VERSION,documents:d.document(),hashes:d.documentHashes()};
  }));
  router.use(authenticate);
  router.use(rateLimit({windowMs:60000,limit:30,standardHeaders:true,legacyHeaders:false}));
  router.use((req,res,next)=>{
    if(!d.enabled()) return res.status(503).json({success:false,message:'Privacy requests are not available in the app yet. Contact info@prochele.com. No request has been submitted.'});
    next();
  });
  router.get('/me',handle(async req=>{
    const userId=d.identity(req.user);
    return {userId,...await repository.summary(userId)};
  }));
  router.post('/requests',handle(async req=>{
    const result=await repository.submit(d.identity(req.user),d.request(req.body));
    return {...result,message:result.existing
      ?'This request was already recorded. Check its current status and support response; reviewed actions may already have occurred.'
      :'Your request is recorded for review. Submission itself does not delete records or change your login. Identity or authority checks may be needed.'};
  }));
  router.post('/requests/:id/cancel',handle(req=>{
    if(!Number.isInteger(req.body?.version)||req.body?.version<1) d.fail('Refresh your request before cancelling.');
    return repository.cancel(d.identity(req.user),req.params.id,req.body?.version);
  }));
  router.post('/consent',handle(req=>repository.accept(d.identity(req.user),d.consent(req.body?.consent,new Date(),{required:true}),d.clientKey(req.body?.clientKey))));
  router.put('/preferences',handle(req=>{
    if(typeof req.body?.analyticsEnabled!=='boolean'||!Number.isInteger(req.body?.version)||req.body?.version<0) d.fail('A valid preference and version are required.');
    return repository.preference(d.identity(req.user),req.body?.analyticsEnabled,d.clientKey(req.body?.clientKey),req.body?.version);
  }));
  return router;
};
module.exports={createPrivacyRouter};
