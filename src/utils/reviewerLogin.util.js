// Explicit server configuration only; never embed real reviewer accounts/codes
// in the mobile application or change authentication for ordinary users.
const normalizeIdentifier = value => String(value || '').trim().toLowerCase();

const parseReviewerAccounts = raw => {
  if (!raw) return [];
  const entries = JSON.parse(raw);
  if (!Array.isArray(entries) || entries.length > 20) throw new Error('Invalid reviewer configuration');
  const identifiers = new Set();
  return entries.map(entry => {
    if (!entry || !Number.isSafeInteger(entry.userId) || entry.userId <= 0 ||
        !['PT', 'PTA', 'CT'].includes(entry.roleCode) ||
        typeof entry.otp !== 'string' || !/^\d{6}$/.test(entry.otp) ||
        !Array.isArray(entry.identifiers) || entry.identifiers.length === 0) {
      throw new Error('Invalid reviewer configuration');
    }
    const names = entry.identifiers.map(value => {
      if (typeof value !== 'string') throw new Error('Invalid reviewer configuration');
      const name = normalizeIdentifier(value);
      if (!name || identifiers.has(name)) throw new Error('Invalid reviewer configuration');
      identifiers.add(name);
      return name;
    });
    return { userId: entry.userId, roleCode: entry.roleCode, otp: entry.otp, identifiers: names };
  });
};

module.exports = { normalizeIdentifier, parseReviewerAccounts };
