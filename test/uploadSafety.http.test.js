const test=require('node:test'),assert=require('node:assert/strict');
const http=require('node:http'),express=require('express');
const {safeFileUpload}=require('../src/middlewares/uploadSafety.middleware');
test('multipart validation rejects disguised files before any storage handler and preserves valid uploads',async()=>{
  const app=express();let stored=0;
  app.post('/upload',safeFileUpload,(req,res)=>{stored++;res.json({type:req.file.mimetype,patronId:req.body.entity_id});});
  app.use((error,req,res,next)=>res.status(error.status||500).json({message:error.message}));
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${server.address().port}/upload`;
  const send=async(bytes,type,name='prescription.jpg')=>{
    const body=new FormData();body.append('file',new Blob([bytes],{type}),name);body.append('entity_type','pta');body.append('entity_id','1');
    return fetch(origin,{method:'POST',body});
  };
  try{
    assert.equal((await send('MZ executable','image/jpeg')).status,415);assert.equal(stored,0);
    const good=await send(new Uint8Array([255,216,255,224]),'image/jpeg');
    assert.equal(good.status,200);assert.deepEqual(await good.json(),{type:'image/jpeg',patronId:'1'});assert.equal(stored,1);
    assert.equal((await send('<svg/>','image/svg+xml','report.svg')).status,415);assert.equal(stored,1);
    assert.equal((await send('','image/jpeg')).status,400);assert.equal(stored,1);
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
