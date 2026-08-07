import { buildApp } from './app.js'
import { loadConfig } from './config.js'

const config = loadConfig()
const app = await buildApp(config)

const graceful = async (signal: string) => {
  app.log.info({ signal }, 'Shutting down…')
  await app.close()
  process.exit(0)
}

process.on('SIGTERM', graceful)
process.on('SIGINT', graceful)

await app.listen({ port: config.PORT, host: config.HOST })
