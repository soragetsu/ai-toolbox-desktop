import { buildApp } from './app'
import { loadConfig } from './config'

const app = buildApp(loadConfig())
app.listen({ port: Number(process.env.PORT ?? 8787), host: process.env.HOST ?? '0.0.0.0' }).catch((e) => {
  app.log.error(e)
  process.exit(1)
})
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => void app.close().then(() => process.exit(0)))
