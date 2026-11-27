import { createPrisma } from '@hookly/db';
import { createApp } from './app.js';

const port = Number(process.env.PORT ?? 3000);
createApp(createPrisma()).listen(port, () => console.log(`API listening on :${port}`));
