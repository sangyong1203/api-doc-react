import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

const { responseFilename, writeResponseFile } = createRequire(import.meta.url)('../../dist-electron/electron/request-runner/http-response-file.cjs')

test('서버 파일명을 해석하고 경로와 예약 이름을 제거한다', () => {
  assert.equal(responseFilename("attachment; filename=old.bin; filename*=UTF-8''%ED%95%9C%EA%B8%80.bin"), '한글.bin')
  assert.equal(responseFilename('attachment; filename="../../sample;1.bin"'), 'sample;1.bin')
  assert.equal(responseFilename("attachment; filename=fallback.bin; filename*=UTF-8''%FF"), 'fallback.bin')
  assert.equal(responseFilename('attachment; filename=CON.txt'), 'response.bin')
  assert.equal(responseFilename(), 'response.bin')
})

test('원본 바이트를 저장하고 승인된 파일만 교체한다', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'apidoc-response-file-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const target = path.join(directory, 'response.bin')
  const bytes = Buffer.of(0, 255, 10, 128)
  const assertCurrent = () => {}

  assert.equal(await writeResponseFile(target, bytes, () => assert.fail('새 파일에 덮어쓰기 확인이 표시됨'), assertCurrent), 'saved')
  assert.deepEqual(await readFile(target), bytes)
  assert.equal(await writeResponseFile(target, Buffer.of(1), async () => false, assertCurrent), 'cancelled')
  assert.deepEqual(await readFile(target), bytes)
  assert.equal(await writeResponseFile(target, Buffer.of(1), async () => true, assertCurrent), 'saved')
  assert.deepEqual(await readFile(target), Buffer.of(1))

  await assert.rejects(writeResponseFile(target, bytes, async () => {
    await writeFile(target, '다른 작업의 변경')
    return true
  }, assertCurrent), { code: 'FILE_WRITE_FAILED' })
  assert.equal(await readFile(target, 'utf8'), '다른 작업의 변경')
  await assert.rejects(writeResponseFile(directory, bytes, async () => true, assertCurrent), { code: 'FILE_WRITE_FAILED' })
  assert.deepEqual(await readdir(directory), ['response.bin'])
})
