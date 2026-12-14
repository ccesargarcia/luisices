const moduleInitializationStartedAt = process.hrtime.bigint();
const { getFirestore } = require('firebase-admin/firestore');
const { HttpsError } = require('firebase-functions/v2/https');
const { onCall } = require('../common/sentryFunctions');
const { withFirstInvocationSpan } = require('../common/sentry');
const { assertActiveSession } = require('../common/helpers');
const { handleSoftDeleteOrder } = require('./softDeleteOrderCore');

const softDeleteOrder = onCall({ cors: true, maxInstances: 10 }, withFirstInvocationSpan(
  'softDeleteOrder',
  async (request) => {
    await assertActiveSession(request);
    try {
      return await handleSoftDeleteOrder(request, getFirestore());
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      if (err?.code) throw new HttpsError(err.code, err.message, err.details);
      throw err;
    }
  },
  () => Number((Number(process.hrtime.bigint() - moduleInitializationStartedAt) / 1e6).toFixed(2)),
));

module.exports = { softDeleteOrder, handleSoftDeleteOrder };
