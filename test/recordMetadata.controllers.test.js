const test=require('node:test'),assert=require('node:assert/strict'),Module=require('node:module');
test('controllers bind entry authors to the authenticated login, reject spoofed feedback metadata and keep dates additive',async()=>{
  const captures={};const replacements={
    '../src/repositories/doctorAppointment.repository':{addFeedback:async(...args)=>{captures.feedback=args;return {Message:'Saved'};}},
    '../src/repositories/vitals.repository':{insertVitals:async data=>{captures.vitals=data;return 10;},metadataSupport:async()=>({version:1,measuredAt:true,feedbackAttribution:true})},
    '../src/config/db':{query:async()=>[[]]},
  };const saved=[];
  try{
    for(const [name,value]of Object.entries(replacements)){const key=require.resolve(name);saved.push([key,require.cache[key]]);const m=new Module(key);m.exports=value;m.loaded=true;require.cache[key]=m;}
    const doctor=require('../src/controllers/doctorAppointment.controller'),vitals=require('../src/controllers/vitals.controller');
    const response=()=>({statusCode:200,status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}});
    const errors=[];await doctor.addFeedback({user:{UserID:42},body:{DoctorAppointmentId:9,Feedback:'Entered text'}},response(),e=>errors.push(e));
    assert.deepEqual(captures.feedback,[9,'Entered text',42]);assert.equal(errors.length,0);
    for(const field of ['FeedbackEnteredBy','FeedbackEnteredAtUTC','FeedbackUpdatedBy','createdBy'])await doctor.addFeedback({user:{UserID:42},body:{DoctorAppointmentId:9,Feedback:'Spoof', [field]:99}},response(),e=>errors.push(e));
    assert.equal(errors.length,4);assert.ok(errors.every(e=>e.status===400));assert.deepEqual(captures.feedback,[9,'Entered text',42]);
    const res=response();await vitals.insertVitals({user:{UserID:42},body:{patronId:2,pulse:72,createdBy:999,measuredAt:'2026-12-07T04:30:00.000Z'}},res,e=>{throw e;});
    assert.equal(captures.vitals.createdBy,42);assert.equal(res.body.measuredAt,'2026-12-07T04:30:00.000Z');
    const router=require('../src/routes/vitals.routes');
    const result=await new Promise((resolve,reject)=>router.handle({method:'GET',url:'/metadata-support',headers:{},query:{}},{...response(),json(body){resolve({status:this.statusCode,body});}},reject));
    assert.equal(result.status,401);
  }finally{for(const [key,value]of saved){if(value)require.cache[key]=value;else delete require.cache[key];}}
});
