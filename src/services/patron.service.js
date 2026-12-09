const patronRepository = require('../repositories/patron.repository');

const createPatron = async (data) => {
  const privacy=require('../privacy/domain');
  privacy.assertAdultDOB(data.dob);
  const authority=privacy.authority(data.authority);
  if(authority)return require('../privacy/patronRegistration').createPatronWithAuthority(require('../config/db'),data,authority);
  const result = await patronRepository.createPatron(data);

  // Do NOT throw error for business validation
  return result;

};

const getPatronList = async (userId, roleCode) => {

  if (!['PTA', 'PTASelf', 'PTAFamily', 'CT'].includes(roleCode)) return [];
  const patrons = (await require('../billing/patronAccess').overviewForUser(require('../config/db'), {UserID:userId,RoleCode:roleCode})).active;

  return patrons;

};

/* ================= GET PATRON DETAILS ================= */

const getPatronDetails = async (ptaUserId, patronId) => {

  const patron = await patronRepository.getPatronDetails(ptaUserId, patronId);

  return patron;
};

/* ================= DELETE PATRON ================= */

const deletePatron = async (ptaUserId, patronId) => {

  const result = await patronRepository.deletePatron(ptaUserId, patronId);

  return result;
};

/* ================= CHECK PATRON LIMIT ================= */

const checkPatronLimit = async (ptaUserId) => {

  const result = await patronRepository.checkPatronLimit(ptaUserId);

  return result;
};

module.exports = {
  createPatron,
  getPatronList,
  getPatronDetails,
  deletePatron,
  checkPatronLimit
};
