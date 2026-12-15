const { getDefaultConfig } = require('expo/metro-config');
const { existsSync } = require('node:fs');
const path = require('node:path');

// The app is installed on its own (React Native pins another React than the websites), but it uses the same words and
// rules as the Partners website. They are plain TypeScript without dependencies, so they are bundled from source.
const packages = path.resolve(__dirname, '../../packages');
const config = getDefaultConfig(__dirname);
config.watchFolders = [...(config.watchFolders ?? []), path.join(packages, 'domain/src'), path.join(packages, 'partners-kit/src')];
config.resolver.resolveRequest = (context, name, platform) => {
  const kit = name.match(/^@trust-drive\/partners-kit\/([a-z-]+)$/);
  const file = name === '@trust-drive/domain' ? path.join(packages, 'domain/src/index.ts') : kit ? path.join(packages, 'partners-kit/src', `${kit[1]}.ts`) : null;
  if (file && existsSync(file)) return { type: 'sourceFile', filePath: file };
  return context.resolveRequest(context, name, platform);
};

module.exports = config;
