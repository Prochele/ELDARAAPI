const test=require('node:test'),assert=require('node:assert/strict');
const dbPath=require.resolve('../src/config/db');
const previous=require.cache[dbPath];let lookups=0;
require.cache[dbPath]={id:dbPath,filename:dbPath,loaded:true,exports:{query:async(sql,args)=>{
 if(sql.includes('UserTokens'))return [args[0]==='synthetic-token'?[{UserID:10,RoleCode:'PTA'}]:[]];
 if(sql.includes('SELECT P.UserID FROM UserMaster'))return [String(args[0])==='10'?[{UserID:10}]:[]];
 if(sql.includes('information_schema.COLUMNS'))return [[{},{},{},{}]];
 if(sql.includes('FROM DoctorAppointment A')){lookups++;return [[{DoctorAppointmentId:1,DoctorName:'Synthetic',SpecialityID:2,SpecialityName:'Cardiology'}]];}
 throw new Error('Unexpected synthetic query');
}}};
const router=require('../src/routes/medicine.routes');
const request=(patron,token)=>new Promise((resolve,reject)=>{
 const req={method:'GET',url:'/doctors/'+patron,headers:token?{authorization:'Bearer '+token}:{}};
 const res={statusCode:200,status(n){this.statusCode=n;return this;},json(body){resolve({status:this.statusCode,body});}};
 router.handle(req,res,e=>reject(e||Error('Not handled')));
});
test('medicine doctor lookup requires current session and same existing person permissions',async()=>{
 assert.equal((await request(10)).status,401);assert.equal(lookups,0);
 assert.equal((await request(30,'synthetic-token')).status,403);assert.equal(lookups,0);
 const result=await request(10,'synthetic-token');assert.equal(result.status,200);assert.equal(result.body.data[0].label,'Dr. Synthetic - Cardiology');assert.equal(lookups,1);
 if(previous)require.cache[dbPath]=previous;else delete require.cache[dbPath];
});
