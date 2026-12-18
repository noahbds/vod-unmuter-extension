// Settings for Mozilla's web-ext tool (npm run lint, npm run dev). It works
// on the built extension in dist/. npm run dev starts it on the build's
// watch mode (tools/build/watch.mjs), which rebuilds dist/ after each edit:
// web-ext then reloads the extension.
export default {
  sourceDir: 'dist/firefox',
  artifactsDir: 'dist/web-ext-artifacts',
  lint: {
    // docs/RELEASE.md expects 0 errors and 0 warnings.
    warningsAsErrors: true,
  },
  run: {
    startUrl: ['https://www.twitch.tv/'],
    browserConsole: false,
  },
};
