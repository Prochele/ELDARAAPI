const { errorResponse } = require('../utils/response.util');

const createAuthenticateSession = (db,{retentionEnabled=()=>process.env.RESTRICTED_RETENTION_ENABLED==='true'}={}) => async (req, res, next) => {
  try {
    const token = req.headers['authorization'];

    if (!token) {
      return errorResponse(res, 'Session token required', 401);
    }

    const accessToken = token.replace('Bearer ', '');

    const [rows] = await db.query(
      `SELECT
         UT.UserID,
         RM.RoleCode
       FROM UserTokens UT
       INNER JOIN UserMaster ActiveUser ON ActiveUser.UserID=UT.UserID AND ActiveUser.StatusID=1
       LEFT JOIN UserRoleMapping URM
         ON URM.UserID = UT.UserID AND URM.IsActive=1
       LEFT JOIN RoleMaster RM
         ON RM.RoleID = URM.RoleID
       WHERE UT.AccessToken = ?
         AND UT.IsActive = TRUE
       LIMIT 1`,
      [accessToken]
    );

    if (rows.length === 0) {
      return errorResponse(res, 'Invalid session', 401);
    }

    req.user = {
      UserID: rows[0].UserID,
      RoleCode: rows[0].RoleCode
    };
    if(retentionEnabled())await db.query(
      'UPDATE PrivacyProcessingEnd SET ReopenedAt=UTC_TIMESTAMP(3) WHERE SubjectID=? AND ReopenedAt IS NULL',[req.user.UserID]);

    next();
  } catch (error) {
    next(error);
  }
};

module.exports = (req,res,next)=>createAuthenticateSession(require('../config/db'))(req,res,next);
module.exports.createAuthenticateSession=createAuthenticateSession;
