const validateLoginMobile = value => {
  const mobileNumber = typeof value === 'string' ? value.trim() : '';
  if (mobileNumber.includes('@')) return {
    mobileNumber,
    error: { title: 'Use your mobile number', code: 'EMAIL_LOGIN_UNSUPPORTED',
      message: 'Email login is not supported. Please enter your registered mobile number to receive an OTP.' },
  };
  if (!/^\d{6,15}$/.test(mobileNumber)) return {
    mobileNumber,
    error: { title: 'Enter a valid mobile number', code: 'INVALID_MOBILE_NUMBER',
      message: 'Please enter your registered mobile number using digits only.' },
  };
  return { mobileNumber, error: null };
};
module.exports = { validateLoginMobile };
