import { protocol } from 'electron'
import { register } from 'tsx/esm/api'

protocol.registerSchemesAsPrivileged([{ scheme: 'rk-layer', privileges: { standard: true, secure: true, bypassCSP: false, supportFetchAPI: false, corsEnabled: false, stream: false, allowServiceWorkers: false, codeCache: false } }])
register()
await import('./generate.ts')
