import { generateApiKey } from '@hookly/shared';
import { createPrisma } from '../src/index.js';

const DEMO_APP_NAME = 'Demo App';
const prisma = createPrisma();

try {
  // Only the hash is stored, so re-running rotates the demo key instead of recovering it.
  const { key, prefix, hash } = generateApiKey();
  const existing = await prisma.app.findFirst({ where: { name: DEMO_APP_NAME } });
  const data = { apiKeyHash: hash, apiKeyPrefix: prefix };
  const app = existing
    ? await prisma.app.update({ where: { id: existing.id }, data })
    : await prisma.app.create({ data: { name: DEMO_APP_NAME, ...data } });

  console.log(`${existing ? 'Rotated key for' : 'Created'} "${app.name}" (${app.id})`);
  console.log(`API key (shown once, save it now): ${key}`);
} finally {
  await prisma.$disconnect();
}
