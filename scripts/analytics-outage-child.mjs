if (!process.send) throw new Error('Run this helper through the browser outage test.');

const reportStage = (stage) => {
  if (process.connected) process.send({ stage });
};
reportStage('loading-modules');
const { NestFactory } = await import('@nestjs/core');
const { AppModule } = await import('../dist/app.module.js');
reportStage('creating-app');
const app = await NestFactory.create(AppModule, {
  logger: false,
  abortOnError: false,
});
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  try {
    await app.close();
  } finally {
    if (process.connected) process.disconnect();
  }
}

process.once('message', shutdown);
process.once('disconnect', shutdown);
reportStage('initializing-listener');
await app.listen(0, '127.0.0.1');
process.send(await app.getUrl());
