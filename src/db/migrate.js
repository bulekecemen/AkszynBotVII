// Jalankan migrasi saja: node src/db/migrate.js
import { getDb, closeDb } from './index.js';

getDb();
console.log('[db] semua migrasi selesai.');
closeDb();
