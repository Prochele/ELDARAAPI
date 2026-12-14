const test=require('node:test'),assert=require('node:assert/strict'),express=require('express');
const {createDoctorPrescriptionRouter}=require('../src/routes/doctorPrescription.routes');
test('prescription routes enforce access before multipart and bound image uploads',async()=>{
 let saves=0,views=0;
 const service={support:async()=>({available:true}),view:async()=>{views++;return {url:'https://example.invalid/current'};},save:async(id,body,file,actor)=>{saves++;assert.equal(actor,1);assert.equal(body.Feedback,'Synthetic note');assert(Buffer.isBuffer(file.buffer));return {PrescriptionVersion:1};}};
 const authenticate=(req,res,next)=>{if(req.headers.authorization!=='Bearer synthetic')return res.status(401).json({success:false});req.user={UserID:1};next();};
 const personGuard=resolve=>async(req,res,next)=>{if(await resolve(req)!=='1')return res.status(403).json({success:false});next();};
 const resource=(table,key,fn)=>fn;
 const app=express();app.use(createDoctorPrescriptionRouter({service,authenticate,personGuard,appointmentResource:resource}));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 const base='http://127.0.0.1:'+server.address().port;
 try{
  assert.equal((await fetch(base+'/1/prescription')).status,401);
  assert.equal((await fetch(base+'/2/prescription',{headers:{Authorization:'Bearer synthetic'}})).status,403);assert.equal(views,0);
  const view=await fetch(base+'/1/prescription?variant=thumb&version=1',{headers:{Authorization:'Bearer synthetic'}});assert.equal(view.status,200);assert.equal(view.headers.get('cache-control'),'no-store');
  const send=async(size,id='1',auth=true)=>{const body=new FormData();body.append('Feedback','Synthetic note');body.append('ExpectedVersion','0');body.append('UploadRequestId','synthetic');body.append('file',new Blob([Buffer.alloc(size)],{type:'image/jpeg'}),'synthetic.jpg');return fetch(base+'/'+id+'/feedback-prescription',{method:'PUT',headers:auth?{Authorization:'Bearer synthetic'}:{},body});};
  assert.equal((await send(1000000)).status,413);assert.equal(saves,0);
  assert.equal((await send(100,'2')).status,403);assert.equal(saves,0);
  assert.equal((await send(100,'1',false)).status,401);assert.equal(saves,0);
  assert.equal((await send(100)).status,200);assert.equal(saves,1);
  assert.equal((await send(999999)).status,200);assert.equal(saves,2);
 }finally{await new Promise(r=>server.close(r));}
});
