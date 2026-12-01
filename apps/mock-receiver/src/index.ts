import { configFromEnv, createReceiver } from './receiver.js';

const config = configFromEnv();
const { app } = createReceiver(config);
const port = Number(process.env.MOCK_RECEIVER_PORT ?? 4000);
app.listen(port, () =>
  console.log(
    `mock receiver on :${port} (fail ${config.failRate}, slow ${config.slowRate} up to ${config.maxDelayMs}ms, ${config.secrets.length} secret(s))`,
  ),
);
