// Starter for Hostinger Node.js hosting: its runner loads the entry file with require(),
// which can't load the app directly (ES modules with top-level await). This loads it with import().
import('./src/index.js').catch((e) => {
  console.error(e);
  process.exit(1);
});
