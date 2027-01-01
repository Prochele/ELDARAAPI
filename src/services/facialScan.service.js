const Joi = require('joi');
const { facialScanWindow } = require('../utils/facialScanRetention');
const ALGORITHM_VERSION = 'restored-1.9.13-be72f6d-v1';
const fail = (message, status=400) => { throw Object.assign(new Error(message), { status }); };
const columns = 'ID,UserID,PulseRateBpm,BreathingRatePerMinute,HrvMilliseconds,RelaxationIndicator,SignalQuality,QualityScorePercent,AlgorithmVersion,ScanCompletedAtUTC,RecordedAtUTC';
const inputSchema = Joi.object({
  clientId: Joi.string().pattern(/^[A-Za-z0-9_-]{16,64}$/).required(),
  pulseRate: Joi.number().integer().min(42).max(180).allow(null).required(),
  respiratoryRate: Joi.number().integer().min(8).max(28).allow(null).required(),
  heartRateVariability: Joi.number().min(5).max(120).allow(null).required(),
  relaxationIndicator: Joi.string().valid('Relaxed pattern','Balanced pattern','Elevated pattern').allow(null).required(),
  quality: Joi.string().valid('Good','Fair').required(),
  qualityScore: Joi.number().integer().min(45).max(100).required(),
  algorithmVersion: Joi.string().valid(ALGORITHM_VERSION).required(),
  scanCompletedAt: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/).required(),
}).unknown(false).required();
const sqlTime = iso => iso.replace('T',' ').replace('Z','');
const instant = value => value instanceof Date ? value.toISOString() : new Date(value.replace(' ','T')+'Z').toISOString();
const result = row => ({
  id:Number(row.ID),userId:Number(row.UserID),
  pulseRate:row.PulseRateBpm===null?null:Number(row.PulseRateBpm),
  respiratoryRate:row.BreathingRatePerMinute===null?null:Number(row.BreathingRatePerMinute),
  heartRateVariability:row.HrvMilliseconds===null?null:Number(row.HrvMilliseconds),
  relaxationIndicator:row.RelaxationIndicator,quality:row.SignalQuality,qualityScore:Number(row.QualityScorePercent),
  algorithmVersion:row.AlgorithmVersion,scanCompletedAt:instant(row.ScanCompletedAtUTC),recordedAt:instant(row.RecordedAtUTC),
});
const cursorFor = row => Buffer.from(JSON.stringify([instant(row.RecordedAtUTC),String(row.ID)])).toString('base64url');
const decodeCursor = cursor => {
  if(typeof cursor!=='string'||cursor.length>180||!/^[A-Za-z0-9_-]+$/.test(cursor))fail('Invalid history cursor.');
  let p;try{p=JSON.parse(Buffer.from(cursor,'base64url').toString());}catch{fail('Invalid history cursor.');}
  if(!Array.isArray(p)||p.length!==2||typeof p[0]!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(p[0])||
    !Number.isFinite(Date.parse(p[0]))||typeof p[1]!=='string'||!/^[1-9]\d{0,15}$/.test(p[1])||!Number.isSafeInteger(Number(p[1])))fail('Invalid history cursor.');
  return [sqlTime(p[0]),p[1]];
};
const createFacialScanService = ({pool,clock=()=>new Date()}) => {
  const q=async(sql,args)=>(await pool.query({sql,dateStrings:true},args))[0];
  const owner=async user=>{
    if(!user||!Number.isSafeInteger(Number(user.UserID))||Number(user.UserID)<=0)fail('Please sign in again.',401);
    const userId=Number(user.UserID);
    const rows=await q('SELECT UserID FROM UserMaster WHERE UserID=? AND StatusID=1',[userId]);
    if(!rows.length)fail('This account is no longer active.',403);
    return userId;
  };
  return {
    async history(user,query={}){
      const userId=await owner(user);
      if(Object.keys(query).some(k=>k!=='cursor'))fail('Only a history cursor is accepted.');
      const cursor=query.cursor===undefined?null:decodeCursor(query.cursor),w=facialScanWindow(clock());
      const args=[userId,w.cutoffSql];
      if(cursor)args.push(cursor[0],cursor[0],cursor[1]);
      const rows=await q(`SELECT ${columns} FROM FacialScanResult WHERE UserID=? AND ScanCompletedAtUTC>=?
        ${cursor?'AND (RecordedAtUTC<? OR (RecordedAtUTC=? AND ID<?))':''}
        ORDER BY RecordedAtUTC DESC,ID DESC LIMIT 21`,args);
      return {userId,items:rows.slice(0,20).map(result),nextCursor:rows.length>20?cursorFor(rows[19]):null,
        retentionDays:7,oldestScanDate:w.oldestDate};
    },
    async save(user,body){
      const userId=await owner(user),validated=inputSchema.validate(body,{convert:false});
      if(validated.error)fail('Only a completed Good or Fair scan and its supported result fields can be saved.');
      const b=validated.value,now=clock();
      if(!Number.isFinite(Date.parse(b.scanCompletedAt))||new Date(b.scanCompletedAt).toISOString()!==b.scanCompletedAt)fail('Invalid scan completion date.');
      if(Date.parse(b.scanCompletedAt)>now.getTime()+300000)fail('Your phone time appears ahead. Check automatic date/time and scan again.');
      if(b.scanCompletedAt<facialScanWindow(now).cutoff)fail('This scan is outside the seven-day history. Please scan again.');
      if((b.quality==='Good')!==(b.qualityScore>=70))fail('Scan quality and score do not match.');
      const relaxation=b.heartRateVariability===null?null:b.heartRateVariability>=45?'Relaxed pattern':b.heartRateVariability>=25?'Balanced pattern':'Elevated pattern';
      if(b.relaxationIndicator!==relaxation)fail('The saved indicator must match the displayed scan result.');
      try{
        await q(`INSERT INTO FacialScanResult(UserID,ClientID,PulseRateBpm,BreathingRatePerMinute,HrvMilliseconds,RelaxationIndicator,
          SignalQuality,QualityScorePercent,AlgorithmVersion,ScanCompletedAtUTC,RecordedAtUTC) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        [userId,b.clientId,b.pulseRate,b.respiratoryRate,b.heartRateVariability,b.relaxationIndicator,b.quality,b.qualityScore,b.algorithmVersion,sqlTime(b.scanCompletedAt),sqlTime(now.toISOString())]);
      }catch(error){if(error.code!=='ER_DUP_ENTRY')throw error;}
      const [row]=await q(`SELECT ${columns} FROM FacialScanResult WHERE UserID=? AND ClientID=?`,[userId,b.clientId]);
      if(!row)throw new Error('Scan save could not be confirmed.');
      const saved=result(row);
      for(const key of ['pulseRate','respiratoryRate','heartRateVariability','relaxationIndicator','quality','qualityScore','algorithmVersion','scanCompletedAt']){
        if(saved[key]!==b[key])fail('This save reference was already used for a different scan. Please scan again.',409);
      }
      return saved;
    },
    async cleanup(){
      const w=facialScanWindow(clock());let removed=0;
      for(let batch=0;batch<100;batch++){
        const r=await q('DELETE FROM FacialScanResult WHERE ScanCompletedAtUTC<? ORDER BY ScanCompletedAtUTC,ID LIMIT 500',[w.cutoffSql]);
        removed+=r.affectedRows;if(r.affectedRows<500)break;
      }
      return {removed};
    },
  };
};
module.exports={createFacialScanService,ALGORITHM_VERSION};
