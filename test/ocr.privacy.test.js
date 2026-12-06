const test=require('node:test');
const assert=require('node:assert/strict');
const {createRequire}=require('node:module');

test('stateless OCR opts out of response storage and keeps prescription extraction working',async t=>{
  const localRequire=createRequire(__filename);
  const envPath=localRequire.resolve('../src/config/env');
  const servicePath=localRequire.resolve('../src/services/ocr.service');
  const priorEnv=require.cache[envPath],priorService=require.cache[servicePath];
  require.cache[envPath]={id:envPath,filename:envPath,loaded:true,exports:{
    OPENAI_API_KEY:'synthetic-test-secret',OPENAI_BASE_URL:'https://ocr.example.invalid/v1',
    OPENAI_MODEL:'synthetic-model',OPENAI_INPUT_PROMPT:'Extract medicine fields',
  }};
  delete require.cache[servicePath];
  t.after(()=>{
    if(priorEnv)require.cache[envPath]=priorEnv;else delete require.cache[envPath];
    if(priorService)require.cache[servicePath]=priorService;else delete require.cache[servicePath];
  });
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://ocr.example.invalid/v1/responses');
    const body=JSON.parse(options.body);
    assert.equal(body.store,false);
    assert.equal(body.input[0].content[1].image_url,'https://files.example.invalid/synthetic-prescription');
    assert.equal(JSON.stringify(body).includes('synthetic-subject'),false);
    return {ok:true,json:async()=>({output:[{content:[{json:{medicine_name:'Synthetic medicine',generic_name:'NC',strength:'5 mg',form:'tablet'}}]}]})};
  });
  const {extractOCR}=require(servicePath);
  const result=await extractOCR('synthetic-subject',{imageUrl:'https://files.example.invalid/synthetic-prescription'});
  assert.equal(result.medicineName,'Synthetic medicine');
  assert.equal(result.genericName,null);assert.equal(result.strength,'5 mg');
  const logs=[];
  t.mock.method(console,'error',(...args)=>logs.push(args));
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({
    output:[{content:[{text:'Synthetic sensitive prescription text: not JSON'}]}],
  })}));
  await assert.rejects(()=>extractOCR('synthetic-subject',{imageUrl:'https://files.example.invalid/synthetic-prescription'}),/OCR parsing failed/);
  assert.deepEqual(logs,[['[ERROR] OCR parsing failed',{code:'INVALID_OCR_RESPONSE'}]]);
});
