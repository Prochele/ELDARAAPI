const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createWellnessService}=require('../src/services/wellness.service');

test('retained family medicine intake is view-only and ownership checks still apply',async()=>{
  const source=fs.readFileSync(require.resolve('../src/middlewares/careAccess.middleware'),'utf8');
  const module={exports:{}};let owns=true,paidChecks=0;
  const pool={query:async()=>[owns?[{UserID:2}]:[]]};
  vm.runInNewContext(source,{module,require:name=>{
    if(name==='../config/db')return pool;
    if(name==='../utils/careWorkflow')return require('../src/utils/careWorkflow');
    if(name==='../billing/access')return {assertPaidFamilyWrite:async()=>{paidChecks++;throw Object.assign(new Error('Expired'),{status:402});}};
    throw new Error(name);
  }});
  const {guard}=module.exports;
  const call=async options=>{
    let status=200,continued=false;
    const response={status(value){status=value;return this;},json(){}};
    await guard(async()=>2,options)({user:{UserID:1,RoleCode:'PTA'},method:'POST'},response,error=>{if(error)throw error;continued=true;});
    return {status,continued};
  };
  assert.deepEqual(await call({existingMedicineIntake:true}),{status:402,continued:false});
  assert.equal(paidChecks,1);
  assert.deepEqual(await call(),{status:402,continued:false});
  owns=false;
  assert.deepEqual(await call({existingMedicineIntake:true}),{status:403,continued:false});
  assert.equal(paidChecks,2);
});

test('expired and explicitly downgraded family wellness stays readable, self care stays writable',async()=>{
  const previous={billing:process.env.BILLING_INDIA_ENABLED,plan:process.env.PLAN_CONTROLS_ENABLED};
  process.env.BILLING_INDIA_ENABLED='true';process.env.PLAN_CONTROLS_ENABLED='true';
  let owner={id:1,planCode:'PREMIUM',monthlyPrice:799,planEndDate:'2020-01-01',hadPaidAccess:0};
  const pool={query:async(query,args)=>{
    const sql=typeof query==='string'?query:query.sql;
    if(sql.includes('PM.PlanCode'))return [[owner]];
    if(sql.includes('SELECT DISTINCT P.UserID'))return [[{id:Number(args.at(-1)),name:'Existing account'}]];
    if(sql.includes('SELECT U.MemberGroupID'))return [[{MemberGroupID:1,PlanCode:owner.planCode,MonthlyPrice:owner.monthlyPrice,PlanEndDate:owner.planEndDate}]];
    if(sql.includes('SELECT U.UserID,U.FirstName'))return [[{UserID:2}]];
    if(sql.includes('SELECT PatronIDs'))return [[]];
    if(sql.includes('SELECT P.MonthlyPrice'))return [[{MonthlyPrice:owner.monthlyPrice,PlanEndDate:owner.planEndDate}]];
    if(sql.includes('INSERT INTO WellnessCheckIn'))return [{insertId:10}];
    throw new Error(`Unexpected query: ${sql}`);
  }};
  const service=createWellnessService({pool,clock:()=>new Date('2026-12-05T08:00:00Z')});
  const user={UserID:1,RoleCode:'PTA'};
  const input={date:'2026-12-05',feeling:'well',sleepMinutes:420,sleepQuality:'rested',mood:'calm',painLevel:0,painLocation:'',notes:''};
  try{
    assert.equal((await service.scope(user,2)).canWrite,false);
    await assert.rejects(service.create(user,2,input),e=>e.status===402);
    assert.equal((await service.create(user,1,input)).id,10);
    owner={...owner,planCode:'BASIC',monthlyPrice:0,planEndDate:null,hadPaidAccess:1};
    assert.equal((await service.scope(user,2)).canWrite,false);
    await assert.rejects(service.create(user,2,input),e=>e.status===402);
    assert.equal((await service.create(user,1,input)).id,10);
    owner={...owner,planCode:'PREMIUM',monthlyPrice:799,planEndDate:'2030-01-01'};
    assert.equal((await service.scope(user,2)).canWrite,true);
  }finally{
    for(const [key,value]of Object.entries({BILLING_INDIA_ENABLED:previous.billing,PLAN_CONTROLS_ENABLED:previous.plan})){
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
  }
});
