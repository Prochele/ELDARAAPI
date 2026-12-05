const { randomUUID } = require('node:crypto');
const d = require('./domain');

const recordConsent = async (connection, userId, acceptance, sourceKey, eventType = 'ACCEPTED') => {
  if (!acceptance) return;
  // acceptance was validated and time-stamped on the server, never by the phone.
  await connection.query(`INSERT INTO PrivacyConsent
    (ConsentID,UserID,SourceKey,TermsVersion,PrivacyVersion,TermsHash,PrivacyHash,Purpose,EventType,AcceptedAt,RecordedAt)
    VALUES(?,?,?,?,?,?,?,'ACCOUNT_AND_CARE',?,?,UTC_TIMESTAMP(3))`,
  [randomUUID(),userId,sourceKey,acceptance.termsVersion,acceptance.privacyVersion,
    acceptance.terms,acceptance.privacy,eventType,new Date(acceptance.acceptedAt)]);
};

const createPrivacyRepository = pool => {
  const rows = async (sql, values = [], db = pool) => (await db.query(sql, values))[0];
  const transaction = async work => {
    const c = await pool.getConnection();
    try { await c.beginTransaction(); const result = await work(c); await c.commit(); return result; }
    catch (error) { await c.rollback(); throw error; }
    finally { c.release(); }
  };
  const listRequests = userId => rows(`SELECT RequestID id,RequestType type,RequestDetails details,State state,
    Version version,UserResponse response,CreatedAt createdAt,UpdatedAt updatedAt
    FROM PrivacyRequest WHERE UserID=? ORDER BY CreatedAt DESC,RequestID DESC LIMIT 50`, [userId]);
  const getRequest = (userId, id, db = pool) => rows('SELECT * FROM PrivacyRequest WHERE UserID=? AND RequestID=?', [userId,id], db).then(r => r[0]);
  const summary = async userId => {
    const [consents, preferences, requests] = await Promise.all([
      rows(`SELECT TermsVersion termsVersion,PrivacyVersion privacyVersion,TermsHash termsHash,PrivacyHash privacyHash,
        Purpose purpose,EventType eventType,AcceptedAt acceptedAt,RecordedAt recordedAt
        FROM PrivacyConsent WHERE UserID=? ORDER BY RecordedAt DESC LIMIT 50`, [userId]),
      rows('SELECT AnalyticsEnabled analyticsEnabled,Version version FROM PrivacyPreference WHERE UserID=?', [userId]),
      listRequests(userId),
    ]);
    return { consents, requests, analyticsEnabled: !!Number(preferences[0]?.analyticsEnabled), preferenceVersion: preferences[0]?.version || 0 };
  };
  const submit = async (userId, body) => {
    // Unique ownership/key + content check make retries safe without merging different requests.
    try {
      return await transaction(async c => {
        const id = randomUUID();
        await rows(`INSERT INTO PrivacyRequest(RequestID,UserID,ClientKey,RequestType,RequestDetails,PayloadHash,CreatedAt,UpdatedAt)
          VALUES(?,?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE RequestID=RequestID`, [id,userId,body.clientKey,body.type,body.details,body.payloadHash],c);
        // Let the unique index serialize insert/retry before reading. Locking an
        // absent key first can deadlock and race the winner's eventual commit.
        const [saved]=await rows('SELECT * FROM PrivacyRequest WHERE UserID=? AND ClientKey=?',[userId,body.clientKey],c);
        if(!saved||saved.PayloadHash!==body.payloadHash)d.fail('That request reference was already used for different details.',409);
        if(saved.RequestID!==id)return {id:saved.RequestID,state:saved.State,existing:true};
        await rows(`INSERT INTO PrivacyRequestEvent(EventID,RequestID,Version,State,Actor,CreatedAt)
          VALUES(?,?,1,'SUBMITTED',?,UTC_TIMESTAMP(3))`,[randomUUID(),id,`user:${userId}`],c);
        return { id, state:'SUBMITTED', existing:false };
      });
    } catch (e) {
      if (e.code !== 'ER_DUP_ENTRY' && e.code !== 'ER_LOCK_DEADLOCK') throw e;
      const prior = (await rows('SELECT * FROM PrivacyRequest WHERE UserID=? AND ClientKey=?',[userId,body.clientKey]))[0];
      if (!prior || prior.PayloadHash !== body.payloadHash) d.fail('Request conflict. Refresh your request history before retrying.',409);
      return { id:prior.RequestID,state:prior.State,existing:true };
    }
  };
  const accept = async (userId, acceptance, key) => {
    const matches=record=>record.TermsVersion===acceptance.termsVersion&&record.PrivacyVersion===acceptance.privacyVersion&&record.TermsHash===acceptance.terms&&record.PrivacyHash===acceptance.privacy;
    try {
      return await transaction(async c => {
        // The real subject row exists already and supplies a stable lock even
        // before the first acceptance row has been created.
        const [subject]=await rows('SELECT UserID FROM UserMaster WHERE UserID=? FOR UPDATE',[userId],c);
        if(!subject)d.fail('Account not found.',404);
        const [existing]=await rows('SELECT * FROM PrivacyConsent WHERE UserID=? AND SourceKey=? FOR UPDATE',[userId,`account:${key}`],c);
        if(existing&&!matches(existing))d.fail('That acceptance reference was already used for different notices.',409);
        if(!existing)await recordConsent(c,userId,acceptance,`account:${key}`);
        return {recorded:true};
      });
    }catch(error){
      if(!['ER_DUP_ENTRY','ER_LOCK_DEADLOCK'].includes(error.code))throw error;
      const [existing]=await rows('SELECT * FROM PrivacyConsent WHERE UserID=? AND SourceKey=?',[userId,`account:${key}`]);
      if(!existing||!matches(existing))d.fail('Acceptance conflict. Refresh your acceptance records before retrying.',409);
      return {recorded:true};
    }
  };
  const preference = (userId, allowed, key, expectedVersion) => transaction(async c => {
    await rows('INSERT IGNORE INTO PrivacyPreference(UserID,AnalyticsEnabled,UpdatedAt) VALUES(?,0,UTC_TIMESTAMP(3))',[userId],c);
    const [current] = await rows('SELECT Version,AnalyticsEnabled FROM PrivacyPreference WHERE UserID=? FOR UPDATE',[userId],c);
    const [prior] = await rows('SELECT AnalyticsEnabled FROM PrivacyPreferenceEvent WHERE UserID=? AND ClientKey=?',[userId,key],c);
    if (prior) {
      if (!!Number(prior.AnalyticsEnabled) !== allowed) d.fail('That preference reference was already used.',409);
      return { saved:true, analyticsEnabled:!!Number(current.AnalyticsEnabled),version:current.Version };
    }
    // Version 0 means the first explicit choice; the implicit default is off.
    if (Number(expectedVersion) !== Number(current.Version) && !(Number(expectedVersion)===0 && Number(current.Version)===1))
      d.fail('Privacy preferences changed on another device. Refresh before saving.',409);
    await rows('UPDATE PrivacyPreference SET AnalyticsEnabled=?,Version=Version+1,UpdatedAt=UTC_TIMESTAMP(3) WHERE UserID=?',[allowed?1:0,userId],c);
    await rows(`INSERT INTO PrivacyPreferenceEvent(EventID,UserID,ClientKey,AnalyticsEnabled,PolicyVersion,UpdatedAt)
      VALUES(?,?,?,?,?,UTC_TIMESTAMP(3))`,[randomUUID(),userId,key,allowed?1:0,d.POLICY_VERSION],c);
    return { saved:true, analyticsEnabled:allowed,version:Number(current.Version)+1 };
  });
  const cancel = (userId,id,version) => transaction(async c => {
    const [item] = await rows('SELECT * FROM PrivacyRequest WHERE RequestID=? AND UserID=? FOR UPDATE',[id,userId],c);
    if (!item) d.fail('Request not found.',404);
    if (item.Version!==version || !['SUBMITTED','AWAITING_IDENTITY','NEEDS_INFORMATION','IN_REVIEW'].includes(item.State))
      d.fail('This request changed or can no longer be cancelled. Refresh its status.',409);
    const nextVersion=version+1;
    await rows("UPDATE PrivacyRequest SET State='CANCELLED',Version=?,UpdatedAt=UTC_TIMESTAMP(3) WHERE RequestID=?",[nextVersion,id],c);
    await rows(`INSERT INTO PrivacyRequestEvent(EventID,RequestID,Version,State,Actor,CreatedAt)
      VALUES(?,?,?,'CANCELLED',?,UTC_TIMESTAMP(3))`,[randomUUID(),id,nextVersion,`user:${userId}`],c);
    return { id,state:'CANCELLED' };
  });
  return { summary, submit, accept, preference, cancel, listRequests, getRequest, transaction, rows };
};
module.exports={createPrivacyRepository,recordConsent};
