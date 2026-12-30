import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.omnistream.app',
  appName: 'OmniStream',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    cleartext: true,
  },
  android: {
    allowMixedContent: true,
    backgroundColor: '#090B10',
  },
  plugins: {
    // CRITICAL: Keep global CapacitorHttp fetch patching DISABLED so hls.js relative URLs,
    // binary video streaming, and Supabase Auth work reliably.
    // Native IPTV playlist/EPG downloads call CapacitorHttp.get() directly inside src/services/iptvTransport.ts.
    CapacitorHttp: {
      enabled: false,
    },
  },
};

export default config;
