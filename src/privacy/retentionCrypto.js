const {randomBytes,createCipheriv,createDecipheriv,createHash}=require('node:crypto');
const fail=()=>{throw Object.assign(new Error('Restricted retention is unavailable; review the protected key configuration.'),{status:503});};
const createRetentionCrypto=config=>{
  if(!config||typeof config.current!=='string'||!/^[-a-zA-Z0-9_]{1,50}$/.test(config.current)||!config.keys)fail();
  const keys=new Map();
  for(const [id,value] of Object.entries(config.keys)){
    if(!/^[-a-zA-Z0-9_]{1,50}$/.test(id)||typeof value!=='string')fail();
    const key=Buffer.from(value,'base64');if(key.length!==32||key.toString('base64')!==value)fail();
    keys.set(id,key);
  }
  if(!keys.has(config.current))fail();
  const aad=context=>Buffer.from(JSON.stringify(context));
  return {
    keyFingerprints:()=>[...keys.values()].map(key=>createHash('sha256').update(key).digest('hex')),
    seal(value,context){
      const body=Buffer.from(JSON.stringify(value));if(body.length>1048576)fail();
      const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',keys.get(config.current),iv);
      cipher.setAAD(aad(context));
      return {v:1,keyId:config.current,iv:iv.toString('base64'),
        ciphertext:Buffer.concat([cipher.update(body),cipher.final()]).toString('base64'),tag:cipher.getAuthTag().toString('base64')};
    },
    open(envelope,context){
      try{
        const e=typeof envelope==='string'?JSON.parse(envelope):envelope;
        if(e?.v!==1||!keys.has(e.keyId))fail();
        const iv=Buffer.from(e.iv,'base64'),tag=Buffer.from(e.tag,'base64');
        if(iv.length!==12||tag.length!==16)fail();
        const cipher=createDecipheriv('aes-256-gcm',keys.get(e.keyId),iv);cipher.setAAD(aad(context));cipher.setAuthTag(tag);
        return JSON.parse(Buffer.concat([cipher.update(Buffer.from(e.ciphertext,'base64')),cipher.final()]).toString('utf8'));
      }catch{fail();}
    },
  };
};
const cryptoFromEnvironment=(source=process.env,variable='RETENTION_KEYRING_JSON')=>{
  try{return createRetentionCrypto(JSON.parse(source[variable]));}catch{fail();}
};
module.exports={createRetentionCrypto,cryptoFromEnvironment};
