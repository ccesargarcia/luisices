import { connectFunctionsEmulator, getFunctions } from 'firebase/functions';
import { resolveFunctionsCustomDomain } from '../app/utils/betaHost';
import { app, useFirebaseEmulator } from './firebaseApp';

const customDomain = resolveFunctionsCustomDomain(import.meta.env.VITE_FUNCTIONS_CUSTOM_DOMAIN);
export const publicFunctions = customDomain ? getFunctions(app, customDomain) : getFunctions(app);

if (useFirebaseEmulator) {
  try {
    connectFunctionsEmulator(
      publicFunctions,
      import.meta.env.VITE_FIREBASE_EMULATOR_HOST || 'localhost',
      5001,
    );
  } catch (error) {
    console.warn('[Firebase] Aviso ao conectar Functions públicas ao emulador:', error);
  }
}
