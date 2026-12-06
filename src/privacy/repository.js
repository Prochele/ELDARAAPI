const { randomUUID } = require('node:crypto');

const recordConsent = async (connection, userId, acceptance, sourceKey, eventType = 'ACCEPTED') => {
  if (!acceptance) return;
  // acceptance was validated and time-stamped on the server, never by the phone.
  await connection.query(`INSERT INTO PrivacyConsent
    (ConsentID,UserID,SourceKey,TermsVersion,PrivacyVersion,TermsHash,PrivacyHash,Purpose,EventType,AcceptedAt,RecordedAt)
    VALUES(?,?,?,?,?,?,?,'ACCOUNT_AND_CARE',?,?,UTC_TIMESTAMP(3))`,
  [randomUUID(),userId,sourceKey,acceptance.termsVersion,acceptance.privacyVersion,
    acceptance.terms,acceptance.privacy,eventType,new Date(acceptance.acceptedAt)]);
};

module.exports={recordConsent};
