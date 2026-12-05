const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const express=require('express');
const {createPrivacyRouter}=require('../src/privacy/routes');
const d=require('../src/privacy/domain');
test('privacy HTTP routes require authentication, use its identity and fail clearly before activation',async()=>{
  const previous=process.env.PRIVACY_CONTROLS_ENABLED;
  process.env.PRIVACY_CONTROLS_ENABLED='false';
  let recorded=null,alreadyRecorded=false;
  const app=express();app.use(express.json());
  app.use('/api/privacy',createPrivacyRouter({repository:{
    summary:async userId=>({requests:[{id:`owned-by-${userId}`}],consents:[],analyticsEnabled:false}),
    submit:async(userId,body)=>{recorded={userId,body};return {id:'request-123',state:alreadyRecorded?'APPROVED':'SUBMITTED',existing:alreadyRecorded};},
  },authenticate:(req,res,next)=>{
    if(req.headers.authorization!=='Bearer owner-session')return res.status(401).json({success:false});
    req.user={UserID:7,RoleCode:'PTA'};next();
  }}));
  const server=http.createServer(app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${server.address().port}/api/privacy`;
  const call=async(path,body,token='owner-session')=>{
    const response=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,body:await response.json(),cache:response.headers.get('cache-control')};
  };
  try{
    assert.equal((await call('/config')).body.data.enabled,false);
    assert.equal((await call('/me',undefined,'other-session')).status,401);
    const disabled=await call('/requests',{type:'DELETION',details:'Delete my account',clientKey:'request-key-123'});
    assert.equal(disabled.status,503);assert.equal(recorded,null);assert.match(disabled.body.message,/No request has been submitted/);
    const notice=await call(`/notices/${d.POLICY_VERSION}`,undefined,'');
    assert.equal(notice.status,200);assert.deepEqual(notice.body.data.hashes,d.documentHashes());
    process.env.PRIVACY_CONTROLS_ENABLED='true';
    const summary=await call('/me');assert.equal(summary.body.data.userId,7);assert.equal(summary.cache,'no-store');
    assert.equal((await call('/requests',{type:'DELETION',details:'Delete my account',clientKey:'request-key-123',userId:99})).status,400);
    const result=await call('/requests',{type:'DELETION',details:'Delete my account',clientKey:'request-key-123'});
    assert.equal(recorded.userId,7);assert.equal(result.body.data.state,'SUBMITTED');assert.match(result.body.data.message,/Submission itself does not delete/);
    alreadyRecorded=true;
    const retry=await call('/requests',{type:'DELETION',details:'Delete my account',clientKey:'request-key-123'});
    assert.equal(retry.body.data.state,'APPROVED');assert.match(retry.body.data.message,/actions may already have occurred/);
    assert.equal((await call('/requests/request-123/cancel',{})).status,400);
    assert.equal((await call('/consent',{})).status,400);
  }finally{
    if(previous===undefined)delete process.env.PRIVACY_CONTROLS_ENABLED;else process.env.PRIVACY_CONTROLS_ENABLED=previous;
    await new Promise(resolve=>server.close(resolve));server.closeAllConnections();
  }
});
