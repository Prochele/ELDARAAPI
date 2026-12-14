const test=require('node:test'),assert=require('node:assert/strict');
const dbPath=require.resolve('../src/config/db');
const previous=require.cache[dbPath];let mode='success',queries=[];
require.cache[dbPath]={id:dbPath,filename:dbPath,loaded:true,exports:{query:async(sql,args)=>{
 queries.push(sql);
 if(mode==='auth-error')throw Error('private-token SQL password');
 if(sql.includes('UserTokens'))return [args[0]==='test-token'?[{UserID:1,RoleCode:'PTA'}]:[]];
 if(mode==='lookup-error')throw Error('private-token SQL password');
 assert.match(sql,/WHERE IsActive=1 ORDER BY SpecialityName ASC,SpecialityID ASC/);
 return [[{SpecialityID:2,SpecialityName:'Cardiology'},{SpecialityID:27,SpecialityName:'Dentistry'}]];
}}};
const router=require('../src/routes/master.routes');
const request=token=>new Promise((resolve,reject)=>{
 const req={method:'GET',url:'/doctor-specialities',headers:token?{authorization:'Bearer '+token}:{}};
 const res={statusCode:200,set(){return this;},status(n){this.statusCode=n;return this;},json(body){resolve({status:this.statusCode,body});}};
 router.handle(req,res,e=>reject(e||Error('Route not handled')));
});
test('specialty lookup is authenticated, ID-based and contains safe failures',async()=>{
 queries=[];assert.equal((await request()).status,401);assert.equal(queries.length,0);
 assert.equal((await request('wrong')).status,401);
 const ok=await request('test-token');assert.equal(ok.status,200);assert.equal(ok.body.data[1].SpecialityID,27);
 for(const failure of ['auth-error','lookup-error']){mode=failure;const r=await request('test-token');assert.equal(r.status,503);assert.doesNotMatch(JSON.stringify(r),/private-token|SQL|password/);}
 if(previous)require.cache[dbPath]=previous;else delete require.cache[dbPath];
});
