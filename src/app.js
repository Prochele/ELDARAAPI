
console.log("STEP 1");
const express = require('express');
console.log("STEP 2");
const authRoutes = require('./routes/auth.routes');
console.log("STEP 3");
const dailyActivityRoutes = require('./routes/dailyActivity.routes');
console.log("STEP 4");
const geoRoutes = require('./routes/geo.routes');   // ✅ ADD THIS
console.log("STEP 5");
const otpRoutes = require('./routes/otp.routes');
console.log("STEP 6");
const errorHandler = require('./middlewares/error.middleware');
console.log("STEP 7");
const signupRoutes = require('./routes/signup.routes');
console.log("STEP 8");
const patronRoutes = require('./routes/patron.routes');
console.log("STEP 9");
const fileRoutes = require('./routes/file.routes');
console.log("STEP 10");
const doctorAppointmentRoutes = require('./routes/doctorAppointment.routes');
console.log("STEP 11");
const ocrRoutes = require('./routes/ocr.routes');
console.log("STEP 12");
const masterRoutes = require('./routes/master.routes');
console.log("STEP 13");
const medicineRoutes = require('./routes/medicine.routes');
console.log("STEP 14");
const deviceRoutes = require('./routes/device.routes');
console.log("STEP 15");
const caretakerRoutes = require('./routes/caretaker.routes');
const accountRoutes = require('./routes/account.routes');
const paymentRoutes = require('./routes/payment.routes');
const planRoutes = require('./routes/plan.routes');
const adminRoutes = require('./routes/admin.routes');
const app = express();
const securityAudit=require('./privacy/securityAudit').createSecurityAudit(require('./config/db'));
app.locals.securityAudit=securityAudit;
app.use(securityAudit.middleware);
const medicineScheduleRoutes = require('./routes/medicineSchedule.routes');
console.log("STEP 16");
const vitalsRoutes = require('./routes/vitals.routes');
console.log("STEP 17");

/**
 * Global middlewares
 */
app.use((req, res, next) => {
  const allowedOrigin = process.env.ADMIN_WEB_ORIGIN || '*';

  res.header('Access-Control-Allow-Origin', allowedOrigin);
  res.header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type,Authorization');

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }

  next();
});

app.use(express.json());

const path = require('path');
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

/**
 * Routes
 */
app.use('/api/auth', authRoutes);
app.use('/api/daily-activity', dailyActivityRoutes);
app.use('/api/geo', geoRoutes);   // ✅ ADD THIS
app.use('/api/otp', otpRoutes);
app.use('/api/signup', signupRoutes);
app.use('/api/patron', patronRoutes);
app.use('/api/file', fileRoutes);
app.use('/api/doctor-appointments', doctorAppointmentRoutes);
app.use('/api/ocr', ocrRoutes);
app.use('/api/master', masterRoutes);
app.use('/api/medicine', medicineRoutes);

app.use('/api/medicine-schedule', medicineScheduleRoutes);

app.use('/api/vitals', vitalsRoutes);

app.use('/api/device', deviceRoutes);
app.use('/api/caretaker', caretakerRoutes);
app.use('/api/admin/care-reports', require('./routes/careModeration.routes'));
app.use('/api/care', require('./routes/careWorkflow.routes'));
app.use('/api/wellness', require('./routes/wellness.routes').createWellnessRouter({
  service: require('./services/wellness.service').createWellnessService({ pool: require('./config/db') }),
  authenticate: require('./middlewares/session.middleware'),
}));
app.use('/api/account', accountRoutes);
app.use('/api/health-insights', require('./routes/healthInsight.routes').createHealthInsightRouter({
  service: require('./services/healthInsight.service').createHealthInsightService({ pool: require('./config/db') }),
  authenticate: require('./middlewares/session.middleware'),
}));
app.use('/api/bmi', require('./routes/bmi.routes').createBmiRouter({
  service: require('./services/bmi.service').createBmiService({ pool: require('./config/db') }),
  authenticate: require('./middlewares/session.middleware'),
}));
app.use('/api/facial-scans', require('./routes/facialScan.routes').createFacialScanRouter({
  service: require('./services/facialScan.service').createFacialScanService({ pool: require('./config/db') }),
  authenticate: require('./middlewares/session.middleware'),
}));
app.use('/api/privacy', require('./privacy/routes').createPrivacyRouter({
  repository: require('./privacy/repository').createPrivacyRepository(require('./config/db')),
  authenticate: require('./middlewares/session.middleware'),
}));
app.use('/api/walking', require('./routes/walking.routes').createWalkingRouter({
  service: require('./services/walking.service').createWalkingService({ pool: require('./config/db') }),
  authenticate: require('./middlewares/session.middleware'),
}));
app.use('/api/payments', paymentRoutes);
app.use('/api/billing', require('./billing/routes').router);
app.use('/api/plans', planRoutes);
app.use('/api/admin', adminRoutes);
/**
 * Health check
 */
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'UP',
    message: 'ELDARA API is running',
    version: require('../package.json').version,
    revision: process.env.RAILWAY_GIT_COMMIT_SHA || null,
  });
});

/**
 * Error handler (MUST be last)
 */
app.use(errorHandler);

module.exports = app;
