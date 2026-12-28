// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    // public/noise holds the vendored noise-suppressor worklet; it is not our code.
    ignores: ['dist/*', 'public/noise/*'],
  },
]);
