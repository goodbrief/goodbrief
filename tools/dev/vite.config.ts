import { defineConfig, mergeConfig } from 'vite';
import baseConfig from '../../vite.config.ts';

// Explicit local-only configuration. Production continues to use vite.config.ts.
export default defineConfig((environment) => {
  if (process.env.VITE_FIREBASE_PROJECT_ID !== 'demo-goodbrief-local') {
    throw new Error('The local emulator profile requires demo-goodbrief-local');
  }
  const base = typeof baseConfig === 'function' ? baseConfig(environment) : baseConfig;
  return mergeConfig(base, {
    plugins: [{
      name: 'goodbrief-local-auth-emulator',
      enforce: 'pre',
      transform(source, id) {
        if (!id.split('?')[0].endsWith('/src/lib/firebase-auth.ts')) return;
        const marker = 'const auth = getAuth(app);';
        if (source.split(marker).length !== 2) throw new Error('Review the changed Firebase initialization before using the emulator profile');
        return 'import { connectAuthEmulator } from "firebase/auth";\n' + source.replace(marker,
          marker + '\nconnectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });');
      },
    }],
  });
});
