import {
  clearIndexedDbPersistence,
  connectFirestoreEmulator,
  initializeFirestore,
  memoryLocalCache,
  type Firestore,
} from 'firebase/firestore';
import { app, useFirebaseEmulator } from './firebaseApp';

/** Instância compartilhada de Firestore sem inicializar outros serviços Firebase. */
export const publicCatalogDb: Firestore = initializeFirestore(app, {
  localCache: memoryLocalCache(),
  ignoreUndefinedProperties: true,
});

if (useFirebaseEmulator) {
  try {
    connectFirestoreEmulator(
      publicCatalogDb,
      import.meta.env.VITE_FIREBASE_EMULATOR_HOST || 'localhost',
      8080,
    );
  } catch (error) {
    console.warn('[Firebase] Aviso ao conectar Firestore público ao emulador:', error);
  }
}

/**
 * Purge o IndexedDB legado antes que a vitrine ou qualquer serviço use o
 * singleton. A limpeza precisa morar aqui: a fachada Firebase completa pode
 * ser importada só mais tarde, depois que Firestore já iniciou.
 */
const clearLegacyFirestoreCache = (() => {
  try {
    return clearIndexedDbPersistence(publicCatalogDb).catch(error => {
      console.warn('[Firebase] Não foi possível limpar o cache IndexedDB legado do Firestore:', error);
    });
  } catch (error) {
    console.warn('[Firebase] Limpeza do cache legado falhou antes do primeiro uso do Firestore:', error);
    return Promise.resolve();
  }
})();

export const legacyFirestoreCacheCleanup = new Promise<void>(resolve => {
  const timeout = setTimeout(() => {
    console.warn('[Firebase] A limpeza do cache legado demorou; a inicialização seguirá sem cache persistente.');
    resolve();
  }, 1500);
  void clearLegacyFirestoreCache.then(() => {
    clearTimeout(timeout);
    resolve();
  });
});
