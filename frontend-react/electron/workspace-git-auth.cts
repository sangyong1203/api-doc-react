import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { WorkspaceError } from './workspace-format.cjs'

type CredentialCipher = Pick<typeof import('electron').safeStorage, 'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync'>
type Credentials = { username: string; token: string }
const MAX_ENCRYPTED_BYTES = 64 * 1024
function hasControlCharacters(value: string): boolean {
  return [...value].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
}

function optionalStat(file: string) {
  return lstat(file).catch(error => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') { return undefined }
    throw error
  })
}

function validateCredentials(username: unknown, token: unknown): Credentials {
  if (typeof username !== 'string' || username.trim() !== username || !username || username.length > 256
    || username.includes(':') || hasControlCharacters(username)
    || typeof token !== 'string' || token.trim() !== token || !token || token.length > 4096 || hasControlCharacters(token)) {
    throw new WorkspaceError('INVALID_REQUEST', 'Git 사용자 이름과 액세스 토큰을 확인해 주세요.')
  }
  return { username, token }
}

/** HTTPS origin URL은 Main이 읽은 값만 사용합니다. 파일명과 암호화된 본문을 모두 URL에 묶습니다. */
export class WorkspaceGitAuth {
  constructor(private readonly directory: string, private readonly cipher?: CredentialCipher) {}

  private file(origin: string): string {
    return path.join(this.directory, createHash('sha256').update(origin).digest('hex') + '.bin')
  }

  private async savedFile(origin: string): Promise<string | undefined> {
    const directory = await optionalStat(this.directory)
    if (!directory) { return undefined }
    if (!directory.isDirectory() || directory.isSymbolicLink()) { throw new WorkspaceError('PATH_NOT_ALLOWED') }
    const file = this.file(origin)
    const entry = await optionalStat(file)
    if (!entry) { return undefined }
    if (!entry.isFile() || entry.isSymbolicLink()) { throw new WorkspaceError('PATH_NOT_ALLOWED') }
    return file
  }

  async isSaved(origin: string): Promise<boolean> {
    return Boolean(await this.savedFile(origin))
  }

  async save(origin: string, username: unknown, token: unknown): Promise<void> {
    const credentials = validateCredentials(username, token)
    const cipher = this.cipher
    if (!cipher || !await cipher.isAsyncEncryptionAvailable().catch(() => false)) {
      throw new WorkspaceError('FILE_WRITE_FAILED', 'OS 암호화 저장소를 사용할 수 없습니다.')
    }
    const file = this.file(origin)
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      const encrypted = await cipher.encryptStringAsync(JSON.stringify({ origin, ...credentials }))
      if (!encrypted.length || encrypted.length > MAX_ENCRYPTED_BYTES) { throw new Error() }
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      await this.savedFile(origin)
      try {
        await writeFile(temporary, encrypted, { flag: 'wx', mode: 0o600 })
        await rename(temporary, file)
      }
      finally { await rm(temporary, { force: true }).catch(() => {}) }
    } catch {
      throw new WorkspaceError('FILE_WRITE_FAILED', 'Git 인증 정보를 저장하지 못했습니다.')
    }
  }

  async remove(origin: string): Promise<void> {
    const file = await this.savedFile(origin)
    if (file) {
      await rm(file, { force: true }).catch(() => {
        throw new WorkspaceError('FILE_WRITE_FAILED', '저장된 Git 인증 정보를 삭제하지 못했습니다.')
      })
    }
  }

  async authorization(origin: string): Promise<string | undefined> {
    try {
      const file = await this.savedFile(origin)
      if (!file) { return undefined }
      const cipher = this.cipher
      if (!cipher) { throw new Error() }
      const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
      let encrypted: Buffer
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || !stat.size || stat.size > MAX_ENCRYPTED_BYTES) { throw new Error() }
        encrypted = Buffer.alloc(stat.size)
        const { bytesRead } = await handle.read(encrypted, 0, encrypted.length, 0)
        if (bytesRead !== encrypted.length) { throw new Error() }
      } finally { await handle.close() }
      const { result } = await cipher.decryptStringAsync(encrypted)
      const payload = JSON.parse(result)
      if (payload.origin !== origin) { throw new Error() }
      const { username, token } = validateCredentials(payload.username, payload.token)
      return `Basic ${Buffer.from(`${username}:${token}`, 'utf8').toString('base64')}`
    } catch {
      throw new WorkspaceError('FILE_READ_FAILED', '저장된 Git 인증 정보를 사용할 수 없습니다. Git 인증 설정에서 다시 저장해 주세요.')
    }
  }
}
