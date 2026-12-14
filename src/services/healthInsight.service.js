const { randomUUID } = require('node:crypto');
const { number, fail, indiaDate } = require('../utils/careWorkflow');
const { createWellnessService } = require('./wellness.service');
const { createRecordMetadataService } = require('./recordMetadata.service');
const { historyAvailable, recentFeedbackSQL } = require('./doctorFeedbackHistory');
const { schemaAvailable: specialitySchemaAvailable } = require('./doctorSpeciality.service');
const { schemaAvailable: medicineDoctorSchemaAvailable } = require('./medicineDoctor.service');

const roles = ['PT', 'PTA', 'PTASelf', 'PTAFamily', 'CT'];
const LIMIT = 1000;
const utcSql = value => new Date(value).toISOString().replace('T', ' ').replace('Z', '');
const iso = value => value instanceof Date ? value.toISOString() : String(value).replace(' ', 'T').replace(/Z?$/, 'Z');
const instant = value => value == null ? 'Not recorded' : new Intl.DateTimeFormat('en-IN', {
  timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:true,
}).format(new Date(iso(value)));
const calendar = value => new Intl.DateTimeFormat('en-IN', {timeZone:'UTC',day:'2-digit',month:'short',year:'numeric'}).format(new Date(`${value}T00:00:00Z`));
const text = value => value == null || String(value).trim()==='' ? 'Not recorded' : String(value);
const num = (value, digits=1) => value == null ? 'Not recorded' : Number(value).toLocaleString('en-IN',{maximumFractionDigits:digits});
const sleep = value => value == null ? 'Not recorded' : `${Math.floor(Number(value)/60)}h ${Number(value)%60}m`;
const label = value => text(value).replace(/-/g,' ').replace(/^./,c=>c.toUpperCase());
const doctorLabel = row => [row.DoctorName,text(row.Specialist),row.HospitalName,row.Address,
  row.PhoneNumber?`Contact: ${row.PhoneNumber}`:null].filter(value=>value&&String(value).trim()).join('\n');
const medicineDoctorDetail = row => {
  if(row.DoctorSelectionSource==='otc')return {label:'OTC Medicines (Over-The-Counter)',legacy:false};
  const name=String(row.MedicineDoctorName||'').trim().replace(/^(?:dr\.?\s+)+/i,'');
  const legacy=['legacy_appointment','legacy_default'].includes(row.DoctorSelectionSource);
  return {label:`${name?`Dr. ${name}`:'Doctor not recorded'} - ${text(row.MedicineSpecialityName)}${legacy
    ?row.DoctorSelectionSource==='legacy_default'?' (legacy default)':' (legacy link)':''}`,legacy};
};
const windowFor = now => {
  const to=indiaDate(now.getTime()),from=new Date(Date.parse(`${to}T00:00:00Z`)-6*86400000).toISOString().slice(0,10);
  return {from,to,startSql:utcSql(`${from}T00:00:00+05:30`),nowSql:utcSql(now)};
};
const resultSection = (key,title,rows,columns,summary=[]) => ({key,title,state:rows.length?'available':'empty',summary,columns,rows});
const restricted = (key,title) => ({key,title,state:'restricted',summary:['Not available with your access. This personal section is excluded from the Caretaker summary and PDF.'],columns:[],rows:[]});

const createHealthInsightService = ({pool,clock=()=>new Date()}) => {
  const metadata=createRecordMetadataService({pool,clock});
  const q=async(db,sql,args=[]) => (await db.query({sql,dateStrings:true},args))[0];
  // Reuse existing active-person/assignment/plan selection. This feature's Admin
  // exception is confined to its own read-only report; personal APIs are unchanged.
  const people=async user=>{
    if(!user||!roles.includes(user.RoleCode))fail('Health Insight Summary is unavailable for this account.',403);
    const uid=number(user.UserID);
    const viewers=await q(pool,`SELECT U.UserID FROM UserMaster U WHERE U.UserID=? AND U.StatusID=1 AND EXISTS(
      SELECT 1 FROM UserRoleMapping M JOIN RoleMaster R ON R.RoleID=M.RoleID
      WHERE M.UserID=U.UserID AND M.IsActive=1 AND R.RoleCode=?)`,[uid,user.RoleCode]);
    if(!viewers.length)fail('Your account access changed. Please sign in again.',403);
    const current=await createWellnessService({pool,clock}).patrons(user);
    return {items:current.items.map(p=>({id:p.id,name:p.name,isSelf:p.isSelf})),refreshAfterMs:current.refreshAfterMs||0,
      viewerId:uid,accessClass:user.RoleCode==='CT'?'care':'full'};
  };
  const access=async(user,id)=>{
    const target=number(id),available=await people(user),subject=available.items.find(p=>p.id===target);
    if(!subject)fail('You no longer have access to this person’s summary.',403);
    return {subject,accessClass:user.RoleCode==='CT'?'care':'full'};
  };
  const section=async(key,title,load)=>{
    try{return await load();}
    catch(error){
      if(!['ER_NO_SUCH_TABLE','ER_BAD_FIELD_ERROR','INSIGHT_TOO_LARGE'].includes(error.code))throw error;
      return {key,title,state:'unavailable',summary:[error.code==='INSIGHT_TOO_LARGE'
        ? 'This section contains too many records for one report. Its totals are not calculated from a partial list.'
        : 'This record source is currently unavailable. This does not mean no records exist.'],columns:[],rows:[]};
    }
  };
  const rows=async(db,sql,args)=>{
    const found=await q(db,sql,args);
    if(found.length>LIMIT)throw Object.assign(new Error('Section exceeds the report limit'),{code:'INSIGHT_TOO_LARGE'});
    return found;
  };
  const bmi=async(db,id,w)=>section('bmi','Height, weight and BMI',async()=>{
    let entries=await rows(db,`SELECT HeightCm,WeightKg,BMI,RecordedAtUTC FROM BMIMeasurement
      WHERE UserID=? AND RecordedAtUTC BETWEEN ? AND ? ORDER BY RecordedAtUTC DESC,ID DESC LIMIT 1001`,[id,w.startSql,w.nowSql]);
    const summary=['BMI is a screening measure, not a diagnosis.'];
    if(!entries.length){entries=await q(db,`SELECT HeightCm,WeightKg,BMI,RecordedAtUTC FROM BMIMeasurement
      WHERE UserID=? AND RecordedAtUTC<? ORDER BY RecordedAtUTC DESC,ID DESC LIMIT 1`,[id,w.startSql]);
      if(entries.length)summary.unshift('Latest saved measurement is outside the seven-day period; it is not presented as a current measurement.');}
    else summary.unshift(`${entries.length} measurement(s) saved in this period.`);
    return resultSection('bmi','Height, weight and BMI',entries.map(r=>[instant(r.RecordedAtUTC),`${num(r.HeightCm)} cm`,`${num(r.WeightKg)} kg`,num(r.BMI)]),['Recorded (IST)','Height','Weight','BMI (kg/m²)'],summary);
  });
  const medicines=async(db,id,w,now)=>section('medicines','Medicine records',async()=>{
    const hasDoctors=await medicineDoctorSchemaAvailable(db);
    const entries=await rows(db,`SELECT S.ScheduleId,S.ScheduleDate,S.IntakeTime,S.Dosage,S.IsDeleted scheduleDeleted,
      M.MedicineName,M.IsDeleted medicineDeleted,T.IntakeTypeName,L.Status,L.UpdatedDate
      ${hasDoctors?',D.DoctorName MedicineDoctorName,SP.SpecialityName MedicineSpecialityName,M.DoctorSelectionSource':''}
      FROM MedicineSchedule S JOIN MedicineMaster M ON M.MedicineId=S.MedicineId
      ${hasDoctors?`LEFT JOIN DoctorAppointment D ON D.DoctorAppointmentId=M.DoctorAppointmentId AND D.PatronId=M.PatronId
      LEFT JOIN DoctorSpecialityMaster SP ON SP.SpecialityID=COALESCE(S.SpecialityID,M.SpecialityID)`:''}
      LEFT JOIN IntakeTypeMaster T ON T.IntakeTypeId=S.IntakeTypeId
      LEFT JOIN MedicineIntakeLog L ON L.IntakeLogId=(SELECT I.IntakeLogId FROM MedicineIntakeLog I
        WHERE I.ScheduleId=S.ScheduleId AND I.UpdatedDate<=? ORDER BY I.UpdatedDate DESC,I.IntakeLogId DESC LIMIT 1)
      WHERE S.PatronId=? AND M.PatronId=? AND S.ScheduleDate BETWEEN ? AND ?
        AND (S.CreatedDate IS NULL OR S.CreatedDate<=?)
      ORDER BY S.ScheduleDate DESC,S.IntakeTime DESC,S.ScheduleId DESC LIMIT 1001`,[w.nowSql,id,id,w.from,w.to,w.nowSql]);
    const totals={due:0,taken:0,notTaken:0,unrecorded:0,future:0,cancelled:0};
    const data=entries.map(r=>{
      const status=Number(r.Status)===1&&r.Status!==null?'Taken':Number(r.Status)===0&&r.Status!==null?'Not taken':'Unrecorded';
      const cancelled=Number(r.scheduleDeleted)===1||Number(r.medicineDeleted)===1;
      const due=Date.parse(`${r.ScheduleDate}T${String(r.IntakeTime).slice(0,8)}+05:30`)<=now.getTime();
      if(cancelled)totals.cancelled++;else if(!due)totals.future++;else{
        totals.due++;totals[status==='Taken'?'taken':status==='Not taken'?'notTaken':'unrecorded']++;
      }
      return [`${r.MedicineName}\nDosage: ${text(r.Dosage)}\n${text(r.IntakeTypeName)}`,
        `${calendar(r.ScheduleDate)} ${String(r.IntakeTime).slice(0,5)}`,cancelled?'Cancelled':due?'Due':'Not yet due',status,instant(r.UpdatedDate)];
    });
    return {...resultSection('medicines','Medicine records',data,['Medicine / dosage','Scheduled (IST)','Schedule','Recorded status','Status recorded (IST)'],[
      `Due active doses: ${totals.due}. Marked taken: ${totals.taken}; marked not taken: ${totals.notTaken}; unrecorded: ${totals.unrecorded}.`,
      `Not yet due in this period: ${totals.future}. Cancelled stored doses excluded from due totals: ${totals.cancelled}.`,
      'Taken means marked taken; unrecorded does not prove a missed dose. Status recording time is not verified consumption time.',
      'Each scheduled dose is counted once using its latest recorded status. Original cancellation times and earlier schedule versions are not available, so past treatment is not reconstructed.'
    ]),totals,...(hasDoctors?{medicineDoctors:entries.map(medicineDoctorDetail)}:{})};
  });
  const appointments=async(db,id,w)=>section('appointments','Doctor appointments and feedback',async()=>{
    const hasDates=(await metadata.capabilities(db)).feedbackAttribution;
    const hasSpecialities=await specialitySchemaAvailable(db);
    const specialityColumn=hasSpecialities?'COALESCE(SP.SpecialityName,A.Specialist) Specialist':'A.Specialist';
    const specialityJoin=hasSpecialities?'LEFT JOIN DoctorSpecialityMaster SP ON SP.SpecialityID=A.SpecialityID':'';
    if(await historyAvailable(db)){
      const visits=await rows(db,`SELECT A.DoctorAppointmentId,A.AppointmentDate,A.AppointmentTime,A.DoctorName,${specialityColumn},A.HospitalName,A.Address,A.PhoneNumber,
        A.AppointmentDescription,S.StatusName FROM DoctorAppointment A JOIN AppointmentStatusMaster S ON S.StatusId=A.StatusId
        ${specialityJoin}
        WHERE A.PatronId=? AND S.StatusName<>'Deleted' AND A.AppointmentDate BETWEEN ? AND ?
        ORDER BY A.AppointmentDate DESC,A.AppointmentTime DESC,A.DoctorAppointmentId DESC LIMIT 1001`,[id,w.from,w.to]);
      const feedback=await rows(db,recentFeedbackSQL(hasDates,hasSpecialities),[id,w.nowSql,id,...(hasDates?[w.nowSql]:[])]);
      const data=[...visits.map(r=>[
        `${calendar(r.AppointmentDate)} ${String(r.AppointmentTime).slice(0,5)}`,
        doctorLabel(r),text(r.AppointmentDescription),'See latest feedback entries below.',text(r.StatusName)
      ]),...feedback.map(r=>[
        `${calendar(r.AppointmentDate)} ${String(r.AppointmentTime).slice(0,5)}${r.AppointmentDate<w.from||r.AppointmentDate>w.to?'\nAppointment outside report period':''}`,
        doctorLabel(r),text(r.AppointmentDescription),
        `${text(r.Feedback)}\nEntered by: ${r.EnteredBy?(r.EnteredByName||'Name unavailable'):'Not recorded'}\nEntered (IST): ${instant(r.EnteredAtUTC)}${r.EnteredAtUTC?(iso(r.EnteredAtUTC)<iso(w.startSql)?'\nFeedback outside report period':''):'\nEntry date unknown; period cannot be determined.'}`,
        `Feedback entry\n${text(r.StatusName)}`
      ])];
      if(data.length>LIMIT)throw Object.assign(new Error('Section exceeds the report limit'),{code:'INSIGHT_TOO_LARGE'});
      return resultSection('appointments','Doctor appointments and feedback',data,
        ['Appointment (IST)','Doctor / specialty','Issue entered','Feedback entered','Recorded status'],[
          `${visits.length} appointment(s) in the seven-day period. Feedback history follows: latest three entries per matching doctor, across appointments, newest recorded entry first. Older entries are included and labelled separately.`,
          'Matching uses the doctor name, specialty ID where linked, and clinic/contact details for this person. Unmapped older specialty text is matched conservatively. Different or incomplete details may keep visits separate; a name alone does not merge different appointments.',
          'All feedback is entered by users, not independently verified or claimed to be entered by the doctor. Appointment time is separate from feedback-entry time. Unknown historical entry dates/authors are not reconstructed and appear after dated entries.',
          'The latest-three limit affects this report only; earlier saved feedback is retained with its appointment.'
        ]);
    }
    const extra=hasDates?`,A.FeedbackEnteredBy,A.FeedbackEnteredAtUTC,A.FeedbackUpdatedBy,A.FeedbackUpdatedAtUTC,
      NULLIF(TRIM(CONCAT_WS(' ',E.FirstName,E.LastName)),'') FeedbackEnteredByName,
      NULLIF(TRIM(CONCAT_WS(' ',U.FirstName,U.LastName)),'') FeedbackUpdatedByName`:'';
    const query=`SELECT A.DoctorAppointmentId,A.AppointmentDate,A.AppointmentTime,A.DoctorName,${specialityColumn},
      A.AppointmentDescription,A.Feedback,S.StatusName${extra} FROM DoctorAppointment A
      ${specialityJoin}
      ${hasDates?'LEFT JOIN UserMaster E ON E.UserID=A.FeedbackEnteredBy LEFT JOIN UserMaster U ON U.UserID=A.FeedbackUpdatedBy':''}
      JOIN AppointmentStatusMaster S ON S.StatusId=A.StatusId WHERE A.PatronId=? AND S.StatusName<>'Deleted'`;
    const entries=await rows(db,`${query} AND A.AppointmentDate BETWEEN ? AND ?
      ORDER BY A.AppointmentDate DESC,A.AppointmentTime DESC,A.DoctorAppointmentId DESC LIMIT 1001`,[id,w.from,w.to]);
    const older=await q(db,`${query} AND A.AppointmentDate<? AND A.Feedback IS NOT NULL AND TRIM(A.Feedback)<>''
      ORDER BY A.AppointmentDate DESC,A.AppointmentTime DESC,A.DoctorAppointmentId DESC LIMIT 1`,[id,w.from]);
    const notes=['Issue summaries and doctor feedback are entered by users and are not independently verified. Appointment date is separate from feedback-entry time. Missing historical authors/times are not reconstructed.'];
    if(older.length&&!entries.some(r=>r.Feedback&&String(r.Feedback).trim())){
      entries.push(older[0]);notes.unshift('Latest older appointment with recorded feedback is included separately below; it is outside this report period.');
    }
    return resultSection('appointments','Doctor appointments and feedback',entries.map(r=>[
      `${calendar(r.AppointmentDate)} ${String(r.AppointmentTime).slice(0,5)}${r.AppointmentDate<w.from?'\nOutside report period':''}`,
      `${r.DoctorName}\n${text(r.Specialist)}`,text(r.AppointmentDescription),`${text(r.Feedback)}${r.Feedback?`\nEntered by: ${r.FeedbackEnteredBy?(r.FeedbackEnteredByName||'Name unavailable'):'Not recorded'}\nEntered (IST): ${instant(r.FeedbackEnteredAtUTC)}${r.FeedbackUpdatedAtUTC&&(r.FeedbackUpdatedAtUTC!==r.FeedbackEnteredAtUTC||r.FeedbackUpdatedBy!==r.FeedbackEnteredBy)?`\nLast edited by: ${r.FeedbackUpdatedByName||'Name unavailable'}\nLast edited (IST): ${instant(r.FeedbackUpdatedAtUTC)}`:''}`:''}`,text(r.StatusName)
    ]),['Appointment (IST)','Doctor / specialty','Issue entered','Feedback entered','Recorded status'],notes);
  });
  const vitals=async(db,id,w)=>section('vitals','Recorded vitals',async()=>{
    const hasDates=(await metadata.capabilities(db)).measuredAt;
    const entries=await rows(db,`SELECT RecordedAt,${hasDates?'MeasuredAtUTC,':''}Temperature,SystolicBP,DiastolicBP,Pulse,BloodSugar,OxygenSaturation,HeartRate,RespiratoryRate
      FROM Vitals WHERE PatronId=? AND ${hasDates?'COALESCE(MeasuredAtUTC,RecordedAt)':'RecordedAt'} BETWEEN ? AND ? ORDER BY RecordedAt DESC,VitalId DESC LIMIT 1001`,[id,w.startSql,w.nowSql]);
    const fields=[['Temperature','Temperature','°C'],['Pulse','Pulse','BPM'],['BloodSugar','Blood sugar','mg/dL'],['OxygenSaturation','Oxygen saturation','%'],['HeartRate','Heart rate','BPM'],['RespiratoryRate','Breathing rate','breaths/min']];
    return resultSection('vitals','Recorded vitals',entries.map(r=>[`Measured: ${instant(r.MeasuredAtUTC)}\nSaved: ${instant(r.RecordedAt)}${r.MeasuredAtUTC?'':'\nIncluded by saving time; measurement time unknown'}`,[
      `Blood pressure: ${r.SystolicBP==null||r.DiastolicBP==null?'Not recorded':`${r.SystolicBP}/${r.DiastolicBP} mmHg`}`,
      ...fields.map(([key,name,unit])=>`${name}: ${r[key]==null?'Not recorded':`${num(r[key])} ${unit}`}`)
    ].join('\n')]),['Measured / saved (IST)','Values entered'],[
      `${entries.length} vital record(s) included in the period. Values are reproduced without diagnosing or assigning medical risk.`,
      'Known measurement times determine the seven-day period. When measurement time is unknown, the saved time is used and labelled separately. Measurement times are user-entered, not verified by a medical device.'
    ]);
  });
  const facial=async(db,id,w)=>section('facial','Experimental facial-scan estimates',async()=>{
    const entries=await rows(db,`SELECT ScanCompletedAtUTC,RecordedAtUTC,PulseRateBpm,BreathingRatePerMinute,HrvMilliseconds,
      RelaxationIndicator,SignalQuality,QualityScorePercent FROM FacialScanResult
      WHERE UserID=? AND ScanCompletedAtUTC BETWEEN ? AND ? ORDER BY ScanCompletedAtUTC DESC,ID DESC LIMIT 1001`,[id,w.startSql,w.nowSql]);
    return resultSection('facial','Experimental facial-scan estimates',entries.map(r=>[
      `${instant(r.ScanCompletedAtUTC)}\nPhone-reported completion`,
      `Pulse: ${r.PulseRateBpm==null?'Unavailable':`${num(r.PulseRateBpm)} BPM`}\nBreathing: ${r.BreathingRatePerMinute==null?'Unavailable':`${num(r.BreathingRatePerMinute)} breaths/min`}\nHRV: ${r.HrvMilliseconds==null?'Unavailable':`${num(r.HrvMilliseconds)} ms`}\nIndicator: ${r.RelaxationIndicator||'Unavailable'}`,
      `${r.SignalQuality} (${r.QualityScorePercent}%)`,instant(r.RecordedAtUTC)
    ]),['Scan completed (IST)','Experimental estimates','Signal quality','Saved (IST)'],[
      `${entries.length} saved scan(s) in the period. These are experimental wellness estimates, not medical measurements.`,
      'No diagnosis or treatment recommendation is inferred. Missing estimates remain unavailable. Photos, video and camera samples are not included.'
    ]);
  });
  const walking=async(db,id,w)=>section('walking','Walking and steps',async()=>{
    const entries=await rows(db,`SELECT SnapshotDate,Steps,DistanceMeters,DistanceSource FROM WalkingDailySnapshot
      WHERE UserID=? AND SnapshotDate BETWEEN ? AND ? ORDER BY SnapshotDate DESC LIMIT 1001`,[id,w.from,w.to]);
    const total=entries.reduce((n,r)=>n+Number(r.Steps),0);
    return resultSection('walking','Walking and steps',entries.map(r=>[calendar(r.SnapshotDate),num(r.Steps,0),`${num(Number(r.DistanceMeters)/1000,2)} km`,label(r.DistanceSource)]),['IST date','Saved daily steps','Estimated distance','Estimate source'],[
      `${entries.length} of 7 dates have saved daily totals. Total across recorded dates: ${num(total,0)} steps.`,
      ...(entries.length?[`Average across recorded dates only: ${num(total/entries.length,0)} steps.`]:[]),
      'A date without a record is missing, not zero. Daily totals are not added to legacy walking sessions or overlapping phone totals.'
    ]);
  });
  const wellness=async(db,id,w)=>section('wellness','Wellness check-ins',async()=>{
    const entries=await rows(db,`SELECT CheckInDate,Feeling,SleepMinutes,SleepQuality,Mood,PainLevel,PainLocation,Notes
      FROM WellnessCheckIn WHERE PatronID=? AND CheckInDate BETWEEN ? AND ? ORDER BY CheckInDate DESC LIMIT 1001`,[id,w.from,w.to]);
    const slept=entries.filter(r=>r.SleepMinutes!==null);
    return resultSection('wellness','Wellness check-ins',entries.map(r=>[calendar(r.CheckInDate),label(r.Feeling),`${sleep(r.SleepMinutes)}\nQuality: ${label(r.SleepQuality)}`,label(r.Mood),`${r.PainLevel}/10\n${text(r.PainLocation)}`,text(r.Notes)]),['IST date','Wellbeing','Sleep entered','Mood','Discomfort','Notes'],[
      `${entries.length} of 7 dates have check-ins. “Unwell” was recorded on ${entries.filter(r=>r.Feeling==='unwell').length} date(s).`,
      ...(slept.length?[`Average entered sleep across ${slept.length} recorded date(s): ${sleep(Math.round(slept.reduce((n,r)=>n+Number(r.SleepMinutes),0)/slept.length))}.`]:['Sleep duration was not recorded in the available check-ins.']),
      'These are self/user-reported answers, not a clinical assessment. Missing days are not filled in.'
    ]);
  });
  return {
    people,
    async summary(user,id){
      const initial=await access(user,id),now=clock(),w=windowFor(now),target=initial.subject.id;
      const db=await pool.getConnection();let sections;
      try{
        await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await db.query('START TRANSACTION READ ONLY');
        // One consistent read snapshot, no inserts/updates, no existing procedures changed.
        sections=[initial.accessClass==='full'?await bmi(db,target,w):restricted('bmi','Height, weight and BMI'),
          await medicines(db,target,w,now),await appointments(db,target,w),await vitals(db,target,w),
          initial.accessClass==='full'?await facial(db,target,w):restricted('facial','Experimental facial-scan estimates'),
          initial.accessClass==='full'?await walking(db,target,w):restricted('walking','Walking and steps'),await wellness(db,target,w)];
        await db.commit();
      }catch(error){await db.rollback();throw error;}finally{db.release();}
      const current=await access(user,id); // Fresh access after releasing the read snapshot.
      if(current.accessClass!==initial.accessClass)fail('Your access changed. Reload the summary.',403);
      return {version:1,reportId:randomUUID(),mode:'non-ai',generatedAt:now.toISOString(),viewerId:number(user.UserID),
        subject:current.subject,accessClass:current.accessClass,period:{from:w.from,to:w.to,timeZone:'Asia/Kolkata'},sections,
        notices:['This report summarises saved records; it is not a diagnosis, prescription or medical certificate.',
          'Data shown for a linked Patron belongs to that selected Patron, regardless of who entered it.',
          'Facial-scan, Walking and Wellness history covers at most seven retained dates. Missing or restricted information is not assumed to be normal.']};
    },
    async exportAccess(user,id,body){
      if(!body||Object.keys(body).some(k=>!['generatedAt','accessClass'].includes(k))||
        typeof body.generatedAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(body.generatedAt)||
        !Number.isFinite(Date.parse(body.generatedAt))||!['care','full'].includes(body.accessClass))fail('Invalid report reference.');
      if(new Date(body.generatedAt).toISOString()!==body.generatedAt)fail('Invalid report reference.');
      const current=await access(user,id),now=clock(),age=now.getTime()-Date.parse(body.generatedAt);
      if(age< -5000||age>300000||indiaDate(Date.parse(body.generatedAt))!==indiaDate(now.getTime())||current.accessClass!==body.accessClass)
        fail('Refresh the summary before downloading its PDF.',409);
      return {subjectId:current.subject.id,viewerId:number(user.UserID),accessClass:current.accessClass,checkedAt:now.toISOString()};
    },
  };
};
module.exports={createHealthInsightService,windowFor,medicineDoctorDetail};
