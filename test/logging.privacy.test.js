const test=require('node:test');
const assert=require('node:assert/strict');
const {safeError}=require('../src/utils/logger.util');

const loadWithMocks=(t,path,mocks)=>{
  const saved=[];
  for(const [dependency,exports] of Object.entries(mocks)){
    const id=require.resolve(dependency);saved.push([id,require.cache[id]]);
    require.cache[id]={id,filename:id,loaded:true,exports};
  }
  const id=require.resolve(path);saved.push([id,require.cache[id]]);delete require.cache[id];
  t.after(()=>{for(const [key,value] of saved.reverse()){
    if(value)require.cache[key]=value;else delete require.cache[key];
  }});
  return require(id);
};
const captureConsole=t=>{
  const logs=[];
  for(const method of ['log','error','warn'])t.mock.method(console,method,(...args)=>logs.push(args));
  return logs;
};

test('OTP login does not log the submitted OTP, phone or returned session data',async t=>{
  const logs=captureConsole(t),result={success:true,data:{token:'synthetic-private-session'}};
  const controller=loadWithMocks(t,'../src/controllers/auth.controller',{
    '../src/services/auth.service':{authenticateUserService:async input=>{
      assert.equal(input.otp,'synthetic-otp');return result;
    }},
  });
  let sent;
  const res={status:status=>{assert.equal(status,200);return res;},json:body=>{sent=body;}};
  await controller.generateLoginOtp({body:{mobileNumber:'synthetic-phone',otp:'synthetic-otp'}},res,error=>{throw error;});
  assert.equal(sent,result);assert.deepEqual(logs,[]);
});

test('medicine failure neither logs nor returns SQL or health details',async t=>{
  const logs=captureConsole(t);
  const sensitiveError=Object.assign(new Error('SELECT private-prescription WHERE email=private-email'),{
    code:'ER_PARSE_ERROR',sql:'private-prescription',parameters:['private-email'],
  });
  const controller=loadWithMocks(t,'../src/controllers/medicineSchedule.controller',{
    '../src/services/medicineSchedule.service':{getMedicineSchedule:async()=>{throw sensitiveError;}},
  });
  let sent;
  const res={status:status=>{assert.equal(status,500);return res;},json:body=>{sent=body;}};
  await controller.getMedicineSchedule({params:{patronId:'synthetic-patron'}},res);
  const output=JSON.stringify({logs,sent});
  assert.equal(/private-prescription|private-email|SELECT/.test(output),false);
  assert.match(output,/ER_PARSE_ERROR/);assert.equal(sent.success,0);
});

test('safe error evidence drops raw messages, nested objects and malformed codes',()=>{
  assert.deepEqual(safeError({code:'ER_ACCESS_DENIED_ERROR',message:'private-password',sql:'private-record'}),{code:'ER_ACCESS_DENIED_ERROR'});
  assert.deepEqual(safeError({code:'private@example.com'}),{code:'INTERNAL_ERROR'});
  assert.deepEqual(safeError(null),{code:'INTERNAL_ERROR'});
});
