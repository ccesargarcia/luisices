const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { HttpsError } = require('../common/runtimeCompat');
const { onCall, onSchedule } = require('../common/sentryFunctions');
const {
  handleCommitStoreProductGallery: commitCore,
  handleDeleteStoreProducts: deleteCore,
  handleProcessStoreProductGalleryTombstones: workerCore,
} = require('./storeProductGalleryCore');

function wrapError(error) {
  if (error instanceof HttpsError) throw error;
  if (error?.code) throw new HttpsError(error.code, error.message, error.details);
  throw error;
}

async function handleCommitStoreProductGallery(request, options = {}) {
  try {
    return await commitCore(
      request,
      options.firestore || getFirestore(),
      options.storage || getStorage(),
      { nowFn: options.nowFn },
    );
  } catch (error) { return wrapError(error); }
}

async function handleDeleteStoreProducts(request, options = {}) {
  try {
    return await deleteCore(request, options.firestore || getFirestore(), { nowFn: options.nowFn });
  } catch (error) { return wrapError(error); }
}

async function handleProcessStoreProductGalleryTombstones(options = {}) {
  return workerCore(options.firestore || getFirestore(), options.storage || getStorage(), options);
}

const commitStoreProductGallery = onCall({ cors: true, maxInstances: 10 }, handleCommitStoreProductGallery);
const deleteStoreProductsWithGallery = onCall({ cors: true, maxInstances: 10 }, handleDeleteStoreProducts);
const processStoreProductGalleryTombstones = onSchedule({
  schedule: 'every 5 minutes',
  timeZone: 'America/Sao_Paulo',
  region: 'us-central1',
  timeoutSeconds: 300,
  maxInstances: 1,
}, handleProcessStoreProductGalleryTombstones);

module.exports = {
  commitStoreProductGallery,
  deleteStoreProductsWithGallery,
  handleCommitStoreProductGallery,
  handleDeleteStoreProducts,
  handleProcessStoreProductGalleryTombstones,
  processStoreProductGalleryTombstones,
};
