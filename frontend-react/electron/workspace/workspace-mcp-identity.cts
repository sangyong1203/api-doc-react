import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { McpIdentity } from './workspace-mcp.cjs'
import { WorkspaceError } from './workspace-format.cjs'

type CredentialCipher = Pick<typeof import('electron').safeStorage, 'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync'>

export class WorkspaceMcpIdentity {
  constructor(private readonly file: string, private readonly cipher: CredentialCipher) {}

  async read(): Promise<McpIdentity | undefined> {
    try {
      const handle = await open(this.file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(error => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') { return undefined }
        throw error
      })
      if (!handle) { return undefined }
      let encrypted: Buffer
      try {
        const info = await handle.stat()
        if (!info.isFile() || info.size < 1 || info.size > 4096) { throw new Error() }
        encrypted = Buffer.alloc(info.size)
        const { bytesRead } = await handle.read(encrypted, 0, info.size, 0)
        if (bytesRead !== info.size) { throw new Error() }
      } finally { await handle.close() }
      const { result } = await this.cipher.decryptStringAsync(encrypted)
      const data = JSON.parse(result)
      if (!Number.isInteger(data.port) || data.port < 1 || data.port > 65535
        || typeof data.token !== 'string' || !/^[0-9a-f]{64}$/.test(data.token)) { throw new Error() }
      return { port: data.port, token: data.token }
    } catch {
      throw new WorkspaceError('FILE_READ_FAILED', '저장된 MCP 연결 설정을 읽을 수 없습니다. OS 보안 저장소를 확인해 주세요.')
    }
  }

  async save(identity: McpIdentity): Promise<void> {
    const temporary = `${this.file}.${randomUUID()}.tmp`
    try {
      if (!await this.cipher.isAsyncEncryptionAvailable()) { throw new Error() }
      const encrypted = await this.cipher.encryptStringAsync(JSON.stringify(identity))
      if (!encrypted.length || encrypted.length > 4096) { throw new Error() }
      await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 })
      await writeFile(temporary, encrypted, { flag: 'wx', mode: 0o600 })
      await rename(temporary, this.file)
    } catch {
      throw new WorkspaceError('FILE_WRITE_FAILED', 'MCP 연결 설정을 저장할 수 없습니다. OS 보안 저장소를 확인해 주세요.')
    } finally { await rm(temporary, { force: true }).catch(() => {}) }
  }
}
