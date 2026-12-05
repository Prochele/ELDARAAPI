const test=require('node:test'),assert=require('node:assert/strict');
const {createObjectEraser}=require('../src/privacy/objectErasure');
test('versioned erasure removes every exact-key version/marker while preserving prefix neighbours',async()=>{
  let remaining=[{Key:'pta/1/a.jpg',VersionId:'old'},{Key:'pta/1/a.jpg',VersionId:'new'},{Key:'pta/1/a.jpg.other',VersionId:'neighbour'}];
  let markers=[{Key:'pta/1/a.jpg',VersionId:'marker'}];const deletions=[];
  const client={send:async command=>{
    switch(command.constructor.name){
      case 'GetBucketVersioningCommand':return {Status:'Enabled'};
      case 'ListObjectVersionsCommand':return {Versions:remaining,DeleteMarkers:markers};
      case 'DeleteObjectsCommand':{
        for(const item of command.input.Delete.Objects){deletions.push(item);remaining=remaining.filter(v=>v.Key!==item.Key||v.VersionId!==item.VersionId);markers=markers.filter(v=>v.Key!==item.Key||v.VersionId!==item.VersionId);}
        return {};
      }
      case 'HeadObjectCommand':throw Object.assign(new Error('absent'),{name:'NotFound'});
      default:throw Error('Unexpected storage operation');
    }
  }};
  const erase=createObjectEraser({client,bucket:'synthetic-bucket'});
  const result=await erase({userId:1,files:[{s3_key:'pta/1/a.jpg'}]});
  assert.equal(result.verified,true);assert.equal(result.removedVersions,3);
  assert.deepEqual(remaining,[{Key:'pta/1/a.jpg.other',VersionId:'neighbour'}]);
  assert.deepEqual(deletions.map(d=>d.VersionId),['old','new','marker']);
  assert.equal((await erase({userId:1,files:[{s3_key:'pta/1/a.jpg'}]})).removedVersions,0);
});
test('object erasure refuses cross-subject keys, deletion errors and failed absence verification',async()=>{
  let calls=0;
  const erase=createObjectEraser({bucket:'synthetic-bucket',client:{send:async command=>{
    calls++;
    if(command.constructor.name==='GetBucketVersioningCommand')return {Status:'Enabled'};
    if(command.constructor.name==='ListObjectVersionsCommand')return {Versions:[{Key:'pta/1/a.jpg',VersionId:'locked'}]};
    if(command.constructor.name==='DeleteObjectsCommand')return {Errors:[{Code:'AccessDenied'}]};
    throw Error('Unexpected operation');
  }}});
  await assert.rejects(erase({userId:1,files:[{s3_key:'pta/2/private.jpg'}]}),e=>e.status===403);assert.equal(calls,0);
  await assert.rejects(erase({userId:1,files:[{s3_key:'pta/1/a.jpg'}]}),/not fully confirmed/);
  const remains=createObjectEraser({bucket:'synthetic-bucket',client:{send:async()=>({})}});
  await assert.rejects(remains({userId:1,files:[{s3_key:'pta/1/a.jpg'}]}),/remains accessible/);
});
