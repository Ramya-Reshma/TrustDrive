const { existsSync } = require('node:fs');
const { join } = require('node:path');

// Phone alerts need the Firebase project's google-services.json next to this file; without it the app builds without them.
module.exports = ({ config }) => ({
  ...config,
  android: { ...config.android, ...(existsSync(join(__dirname, 'google-services.json')) ? { googleServicesFile: './google-services.json' } : {}) },
});
