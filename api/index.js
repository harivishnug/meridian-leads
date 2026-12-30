// Vercel entry point: the whole API runs as one function. vercel.json sends every /api request here and serves the
// built web app (dist/) as static files. See "Hosting on Vercel" in the README for what does not work there.
export { app as default } from '../server/index.js';
