const Joi = require('joi');

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const fields = 'ID,UserID,ClientID,HeightCm,WeightKg,BMI,RecordedAtUTC';
const inputSchema = Joi.object({
  clientId: Joi.string().pattern(/^[a-zA-Z0-9_-]{16,64}$/).required(),
  heightCm: Joi.number().min(30).max(300).precision(2).required(),
  weightKg: Joi.number().min(0.5).max(700).precision(2).required(),
}).unknown(false).required();
const validate = body => {
  const result = inputSchema.validate(body, { convert: false });
  if (result.error) fail('Enter height from 30 to 300 cm and weight from 0.5 to 700 kg, with at most two decimal places.');
  return result.value;
};
const instant = value => value instanceof Date ? value.toISOString() : new Date(value.replace(' ', 'T') + 'Z').toISOString();
const measurement = row => ({
  id: Number(row.ID), userId: Number(row.UserID),
  heightCm: Number(row.HeightCm), weightKg: Number(row.WeightKg), bmi: Number(row.BMI),
  recordedAt: instant(row.RecordedAtUTC),
});
const cursorFor = row => Buffer.from(JSON.stringify([instant(row.RecordedAtUTC), String(row.ID)])).toString('base64url');
const decodeCursor = cursor => {
  if (typeof cursor !== 'string' || cursor.length > 180 || !/^[A-Za-z0-9_-]+$/.test(cursor)) fail('Invalid history cursor.');
  let parts;
  try { parts = JSON.parse(Buffer.from(cursor, 'base64url').toString()); } catch { fail('Invalid history cursor.'); }
  if (!Array.isArray(parts) || parts.length !== 2 ||
      typeof parts[0] !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(parts[0]) ||
      !Number.isFinite(Date.parse(parts[0])) || typeof parts[1] !== 'string' ||
      !/^[1-9]\d{0,15}$/.test(parts[1]) || !Number.isSafeInteger(Number(parts[1]))) fail('Invalid history cursor.');
  return [parts[0].replace('T', ' ').replace('Z', ''), parts[1]];
};

const createBmiService = ({ pool, clock = () => new Date() }) => {
  const q = async (sql, args) => (await pool.query({ sql, dateStrings: true }, args))[0];
  const owner = async user => {
    if (!user || !Number.isSafeInteger(Number(user.UserID)) || Number(user.UserID) <= 0) fail('Please sign in again.', 401);
    const id = Number(user.UserID);
    const rows = await q('SELECT UserID FROM UserMaster WHERE UserID=? AND StatusID=1', [id]);
    if (!rows.length) fail('This account is no longer active.', 403);
    return id;
  };
  return {
    async history(user, query = {}) {
      const userId = await owner(user);
      if (Object.keys(query).some(key => key !== 'cursor')) fail('Only a history cursor is accepted.');
      const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
      const rows = await q(`SELECT ${fields} FROM BMIMeasurement WHERE UserID=?
        ${cursor ? 'AND (RecordedAtUTC<? OR (RecordedAtUTC=? AND ID<?))' : ''}
        ORDER BY RecordedAtUTC DESC,ID DESC LIMIT 21`,
      cursor ? [userId, cursor[0], cursor[0], cursor[1]] : [userId]);
      return { userId, items: rows.slice(0, 20).map(measurement), nextCursor: rows.length > 20 ? cursorFor(rows[19]) : null };
    },
    async save(user, body) {
      const userId = await owner(user), b = validate(body);
      const recordedAt = clock().toISOString().replace('T', ' ').replace('Z', '');
      const bmi = b.weightKg / ((b.heightCm / 100) ** 2);
      try {
        await q(`INSERT INTO BMIMeasurement(UserID,ClientID,HeightCm,WeightKg,BMI,RecordedAtUTC)
          VALUES(?,?,?,?,?,?)`, [userId, b.clientId, b.heightCm, b.weightKg, bmi, recordedAt]);
      } catch (error) {
        if (error.code !== 'ER_DUP_ENTRY') throw error;
      }
      const [row] = await q(`SELECT ${fields} FROM BMIMeasurement WHERE UserID=? AND ClientID=?`, [userId, b.clientId]);
      if (!row) throw new Error('BMI save could not be confirmed.');
      if (Number(row.HeightCm) !== b.heightCm || Number(row.WeightKg) !== b.weightKg) fail('This save reference was already used. Refresh and try again.', 409);
      return measurement(row);
    },
  };
};
module.exports = { createBmiService };
