import { build } from 'esbuild';
const out = process.argv[2] || 'dist';
await build({ entryPoints: ['src/fb.js'], bundle: true, format: 'esm', minify: true, target: ['safari16', 'chrome110'], outfile: `${out}/fb.bundle.js`, legalComments: 'none' });
await build({ entryPoints: ['src/sw.js'], bundle: true, format: 'iife', minify: true, target: ['safari16', 'chrome110'], outfile: `${out}/firebase-messaging-sw.js`, legalComments: 'none' });
console.log('built');
