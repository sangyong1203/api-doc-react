import { constants } from 'node:fs'
import { copyFile, lstat, mkdtemp, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { WorkspaceError } from '../workspace/workspace-format.cjs'

/** 서버가 제안한 이름을 플랫폼 공통으로 사용할 수 있는 단일 파일명으로 제한합니다. */
export function responseFilename(disposition?: string): string {
  const extended = /(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;]*)/i.exec(disposition ?? '')
  const regular = /(?:^|;)\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/i.exec(disposition ?? '')
  let name = regular?.[1]?.replace(/\\(["\\])/g, '$1') ?? regular?.[2] ?? ''
  if (extended) {
    try { name = decodeURIComponent(extended[1].trim()) } catch { /* 일반 파일명을 사용합니다. */ }
  }
  name = name.split(/[\\/]/).at(-1) ?? ''
  name = Array.from(name.trim().replace(/[<>:"|?*]/g, '_'), character => {
    const code = character.charCodeAt(0)
    return code < 32 || code === 127 || /[\u202A-\u202E\u2066-\u2069]/.test(character) ? '_' : character
  }).slice(0, 60).join('').replace(/^[. ]+|[. ]+$/g, '')
  if (!name || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) { return 'response.bin' }
  return name
}

async function existingFile(target: string) {
  const info = await lstat(target, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') { return null }
    throw error
  })
  if (info && !info.isFile()) { throw new WorkspaceError('FILE_WRITE_FAILED', '일반 파일에만 저장할 수 있습니다.') }
  return info
}

/** 네이티브 창에서 선택한 경로에만 쓰고, 덮어쓰기 전에 기존 파일 상태를 다시 확인합니다. */
export async function writeResponseFile(target: string, bytes: Buffer, confirmOverwrite: () => Promise<boolean>, assertCurrent: () => void) {
  let temporaryDirectory: string | undefined
  let temporaryFile: string | undefined
  try {
    const existing = await existingFile(target)
    if (existing && !await confirmOverwrite()) { return 'cancelled' as const }
    assertCurrent()
    temporaryDirectory = await mkdtemp(path.join(path.dirname(target), '.apidoc-response-'))
    temporaryFile = path.join(temporaryDirectory, 'body')
    await writeFile(temporaryFile, bytes, { flag: 'wx', mode: 0o600 })
    if (existing) {
      const current = await existingFile(target)
      if (!current || current.dev !== existing.dev || current.ino !== existing.ino || current.ctimeNs !== existing.ctimeNs) {
        throw new WorkspaceError('FILE_WRITE_FAILED', '저장 대상이 변경됐습니다. 파일을 다시 선택해 주세요.')
      }
      assertCurrent()
      await rename(temporaryFile, target)
    } else {
      assertCurrent()
      await copyFile(temporaryFile, target, constants.COPYFILE_EXCL)
    }
    return 'saved' as const
  } catch (error) {
    if (error instanceof WorkspaceError) { throw error }
    throw new WorkspaceError('FILE_WRITE_FAILED', '응답 파일을 저장할 수 없습니다. 경로와 쓰기 권한을 확인해 주세요.')
  } finally {
    if (temporaryFile) { await unlink(temporaryFile).catch(() => {}) }
    if (temporaryDirectory) { await rmdir(temporaryDirectory).catch(() => {}) }
  }
}
