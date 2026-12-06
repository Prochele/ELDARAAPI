const {randomUUID}=require('node:crypto');
const {requireReady,evidence,context,sqlDate,inTransaction}=require('./restrictedRetention');
const {calendarYearAfter,DPDP_CORE_EFFECTIVE_AT}=require('./retentionPolicy');
const versions={
  UserMaster:{keys:['UserID'],subject:'UserID',fields:['FirstName','LastName','MobileNumber','EmailID','DOB','GenderID','GeoMappingID']},
  DailyActivity:{keys:['DailyActivityId'],subject:'UserId',fields:['UserId','ActivityDate','ActivityTime','CategoryId','ActivityDescription','IsNotified']},
  WalkingGoal:{keys:['UserID'],subject:'UserID',fields:['DailySteps','WeeklySteps','StrideCm','Version','UpdatedAt']},
  WellnessCheckIn:{keys:['ID'],subject:'PatronID',fields:['Feeling','SleepMinutes','SleepQuality','Mood','PainLevel','PainLocation','Notes','UpdatedByID','UpdatedAt','Version']},
  WellnessAssistance:{keys:['ID'],subject:'PatronID',fields:['State','UpdatedByID','UpdatedAt','ResolvedAt','Version']},
  CaretakerRating:{keys:['CaretakerRatingId'],subject:'PatronId',fields:['Rating','Comments']},
  Vitals:{keys:['VitalId'],subject:'PatronId',fields:['PatronId','Temperature','SystolicBP','DiastolicBP','Pulse','BloodSugar','OxygenSaturation','HeartRate','RespiratoryRate','RecordedAt']},
  DoctorAppointment:{keys:['DoctorAppointmentId'],subject:'PatronId',fields:['PatronId','AppointmentDate','AppointmentTime','DoctorName','Specialist','HospitalName','Address','PhoneNumber','AppointmentDescription','Feedback']},
  MedicineMaster:{keys:['MedicineId'],subject:'PatronId',fields:['PatronId','MedicineName','MedicineTypeId','FromDate','ToDate','TimeZone']},
  CareWorkPreferences:{keys:['CaretakerID'],subject:'CaretakerID',fields:['Accepting','WorkType']},
  CareReview:{keys:['AssignmentID'],subjectSelect:'(SELECT PTAID FROM CareAssignment WHERE ID=Root.AssignmentID)',fields:['Rating','Feedback','Reply']},
};
const q=async(db,sql,args=[])=>(await db.query({sql,dateStrings:true},args))[0];
const retainedVersion=async(pool,{table,where,args=[],mutate,connection},options={})=>{
  const spec=versions[table];if(!spec||/;|--|\/\*/.test(where))throw Error('Unsupported retained version plan.');
  const c=requireReady(options);
  if(!c.enabled||c.now<DPDP_CORE_EFFECTIVE_AT)return mutate(connection||pool);
  const run=async db=>{
    await q(db,'SELECT ID FROM RetentionMutex WHERE ID=1 FOR UPDATE');
    const fields=[...new Set([...spec.keys,...(spec.subject?[spec.subject]:[]),...spec.fields])];
    const select=`SELECT ${fields.map(k=>`Root.\`${k}\``).join(',')}${spec.subjectSelect?`,${spec.subjectSelect} subject`:''} FROM \`${table}\` Root`;
    const before=await q(db,`${select} WHERE ${where} LIMIT 501 FOR UPDATE`,args);if(before.length>500)throw Error('Version retention needs a smaller batch.');
    const result=await mutate(db);
    for(const old of before){
      const keys=Object.fromEntries(spec.keys.map(k=>[k,old[k]]));
      const [after]=await q(db,`${select} WHERE ${spec.keys.map(k=>`Root.\`${k}\`=?`).join(' AND ')}`,Object.values(keys));
      if(!after||JSON.stringify(old)===JSON.stringify(after))continue;
      const subject=Number(spec.subject?old[spec.subject]:old.subject);if(!Number.isSafeInteger(subject)||subject<=0)throw Error('Version retention subject is unresolved.');
      const id=randomUUID(),stateId=randomUUID(),until=sqlDate(calendarYearAfter(c.now)),capturedAt=sqlDate(c.now);
      const envelope=c.crypto.seal({subjectId:subject,table,keys,row:old,capturedAt,retainUntil:until},context('CARE',id));
      await q(db,'INSERT INTO RetentionArchive(ArchiveID,SubjectID,EntityTable,CapturedAt,RetainUntil,PayloadEnvelope) VALUES(?,?,?,?,?,?)',[id,subject,table,capturedAt,until,JSON.stringify(envelope)]);
      await evidence(db,c,'ROW_VERSION',subject,{table,keys,retainedCopy:{archiveId:id,envelope},stateId,
        currentState:c.crypto.seal({subjectId:subject,table,keys,changes:Object.fromEntries(spec.fields.map(k=>[k,after[k]]))},context('POST_STATE',stateId))});
    }
    return result;
  };
  return connection?run(connection):inTransaction(pool,run);
};
module.exports={retainedVersion,versions};
