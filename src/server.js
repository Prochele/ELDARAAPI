// const app = require('./app');

// const PORT = process.env.PORT || 3000;

// app.listen(PORT, () => {
//   console.log(`🚀 ELDARA API running on port ${PORT}`);
// });


// const app = require('./app');

// const PORT = process.env.PORT || 3000;

// const { startScheduler } = require('./services/scheduler.service');

// startScheduler();

// app.listen(PORT, '0.0.0.0', () => {
//   console.log(`🚀 ELDARA API running on port ${PORT}`);
// });

const app = require('./app');
const PORT = process.env.PORT || 3000;

const { startScheduler } = require('./services/scheduler.service');

(async () => {
  try {
    const privacyRuntime=await require('./privacy/runtime').startPrivacyRuntime(require('./config/db'),app.locals.securityAudit);
    app.locals.privacyRuntime=privacyRuntime;
    require('./services/doctorPrescriptionRuntime').startDoctorPrescriptionCleanup();
    // start background jobs
    startScheduler();
    require('./billing/worker').startBillingWorker();
    require('./services/careNotice.service').startCareNoticeWorker();
    require('./services/careReportEmail.service').startCareReportEmailWorker();
    require('./services/wellnessCleanup.service').startWellnessCleanup(
      require('./services/wellness.service').createWellnessService({ pool: require('./config/db') })
    );

    require('./services/walkingCleanup.service').startWalkingCleanup(
      require('./services/walking.service').createWalkingService({ pool: require('./config/db') })
    );
    require('./services/facialScanCleanup.service').startFacialScanCleanup(
      require('./services/facialScan.service').createFacialScanService({ pool: require('./config/db') })
    );
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`🚀 ELDARA API running on port ${PORT}`);
    });

  } catch (err) {
    require('./utils/logger.util').error('Startup failed', require('./utils/logger.util').safeError(err));
  }
})();
