const test=require('node:test'),assert=require('node:assert/strict');
const {createHealthInsightRouter}=require('../src/routes/healthInsight.routes');
const logger=require('../src/utils/logger.util');
test('summary and authentication failures expose/log no SQL, credentials or health text',async t=>{
  const messages=[];t.mock.method(logger,'error',(...args)=>messages.push(args));
  const error=Object.assign(new Error('SELECT private_health FROM secret WHERE token=private-session'),{code:'ER_TEST'});
  for(const authFailure of [false,true]){
    const router=createHealthInsightRouter({service:{people:async()=>{throw error;}},authenticate:(req,res,next)=>authFailure?next(error):next()});
    const response=await new Promise((resolve,reject)=>{
      const req={method:'GET',url:'/people',query:{},headers:{}};
      const res={statusCode:200,set(){return this;},status(n){this.statusCode=n;return this;},json(body){resolve({status:this.statusCode,body});}};
      router.handle(req,res,err=>reject(err||new Error('Unhandled request')));
    });
    assert.equal(response.status,503);assert.doesNotMatch(JSON.stringify(response),/SELECT|private_health|private-session/);
  }
  assert.equal(messages.length,2);assert.doesNotMatch(JSON.stringify(messages),/SELECT|private_health|private-session/);
});
