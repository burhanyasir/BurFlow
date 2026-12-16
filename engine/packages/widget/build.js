const path = require('path');

// Use the esbuild JS API: node_modules/esbuild/bin/esbuild is a native
// binary on this platform, so `node <bin>` fails with a SyntaxError and
// the tracked bundle silently stays stale.
const esbuild = require(path.resolve(__dirname, '../../node_modules/esbuild'));

const src = path.resolve(__dirname, 'src/index.ts');
const out = path.resolve(__dirname, 'dist/widget.js');

esbuild.buildSync({
  entryPoints: [src],
  bundle: true,
  target: 'es2022',
  format: 'iife',
  minify: true,
  outfile: out,
});

console.log('Build complete:', out);
