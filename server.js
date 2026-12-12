/* Yerel çalıştırma: npm start */
'use strict';
try { process.loadEnvFile('.env'); } catch {} // .env varsa yükle (Node 20.12+)
const app = require('./src/app');
const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`\n  Emlak-Veritabani API → http://localhost:${PORT}\n`));
