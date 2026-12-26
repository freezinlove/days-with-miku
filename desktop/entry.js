// Dispatch before taking the desktop single-instance lock or opening user data.
if (process.send && process.env.MIKU_WEB_READER && process.argv.includes('--miku-web-reader')) {
  await import('./web-reader.js');
} else {
  await import('./main.js');
}
