import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

const run = promisify(execFile)
const require = createRequire(import.meta.url)
const { prepareGitPush } = require('../dist-electron/electron/workspace-git.cjs')

function serveGit(root, tls, executable) {
  return createServer(tls, (request, response) => {
    const url = new URL(request.url, 'https://localhost')
    const child = spawn(executable, ['http-backend'], { env: {
      ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1), REQUEST_METHOD: request.method, CONTENT_TYPE: request.headers['content-type'],
      CONTENT_LENGTH: request.headers['content-length'], HTTP_GIT_PROTOCOL: request.headers['git-protocol'],
    } })
    request.pipe(child.stdin).on('error', () => {})
    const output = []
    child.stdout.on('data', chunk => output.push(chunk))
    child.stderr.resume()
    child.once('close', code => {
      const data = Buffer.concat(output)
      const offset = data.indexOf('\r\n\r\n')
      if (code !== 0 || offset < 0) { response.writeHead(500).end(); return }
      for (const line of data.subarray(0, offset).toString().split('\r\n')) {
        const separator = line.indexOf(':')
        const name = line.slice(0, separator), value = line.slice(separator + 1).trim()
        if (name.toLowerCase() === 'status') { response.statusCode = Number(value.slice(0, 3)) }
        else if (separator > 0) { response.setHeader(name, value) }
      }
      response.end(data.subarray(offset + 4))
    })
  })
}

test('HTTPS push는 확인 이후에만 진행되며 원격 선행·공유 파일 밖의 변경을 거부한다', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'apidoc-push-https-'))
  const local = path.join(root, 'local'), peer = path.join(root, 'peer'), remote = path.join(root, 'remote.git')
  const bin = path.join(root, 'bin'), cert = path.join(root, 'cert.pem'), key = path.join(root, 'key.pem')
  const executable = (await run('which', ['git'])).stdout.trim()
  const originalPath = process.env.PATH
  const git = async (cwd, ...args) => (await run(executable, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', ...args], { cwd })).stdout.trim()
  let server
  try {
    await Promise.all([mkdir(local), mkdir(bin)])
    const samples = JSON.parse(await readFile(new URL('../../doc/storage-v1.samples.json', import.meta.url), 'utf8'))
    const files = samples.valid.find(item => item.name === 'main').files
    for (const [name, data] of Object.entries(files)) {
      const file = path.join(local, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, JSON.stringify(data))
    }
    await git(local, 'init', '-b', 'main')
    await git(local, 'add', '.')
    await git(local, 'commit', '-m', 'Initial workspace')
    await git(root, 'clone', '--bare', '--no-hardlinks', local, remote)
    await git(remote, 'config', 'http.receivepack', 'true')
    await git(root, 'clone', '--local', remote, peer)
    await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost', '-days', '1', '-keyout', key, '-out', cert])
    server = serveGit(root, { key: await readFile(key), cert: await readFile(cert) }, executable)
    await new Promise(resolve => server.listen(0, 'localhost', resolve))
    await git(local, 'remote', 'add', 'origin', `https://localhost:${server.address().port}/remote.git`)
    // 검증 실행에서만 생성한 인증서를 신뢰합니다. TLS 검증 자체는 켜 둡니다.
    await writeFile(path.join(bin, 'git'), `#!/bin/sh\nGIT_SSL_CAINFO="${cert}" exec "${executable}" "$@"\n`, { mode: 0o755 })
    process.env.PATH = bin + path.delimiter + originalPath
    const apiPath = Object.keys(files).find(name => name.startsWith('apis/'))
    const workspaceId = files['workspace.json'].id
    await writeFile(path.join(local, apiPath), JSON.stringify({ ...files[apiPath], url: '/push-check' }))
    await git(local, 'commit', '-am', 'Change API')
    const before = await git(remote, 'rev-parse', 'HEAD')
    const plan = await prepareGitPush(local, workspaceId)
    assert.equal(plan.commits, 1)
    assert.equal(await git(remote, 'rev-parse', 'HEAD'), before)
    await prepareGitPush(local, workspaceId, plan)
    assert.equal(await git(remote, 'rev-parse', 'HEAD'), plan.headId)
    assert.equal((await prepareGitPush(local, workspaceId)).commits, 0)

    await writeFile(path.join(local, 'private.txt'), 'not shared')
    await git(local, 'add', 'private.txt')
    await git(local, 'commit', '-m', 'Unrelated file')
    await assert.rejects(prepareGitPush(local, workspaceId), { code: 'INVALID_REQUEST' })
    assert.equal(await git(remote, 'rev-parse', 'HEAD'), plan.headId)
    await git(peer, 'pull', '--ff-only')
    await writeFile(path.join(peer, apiPath), JSON.stringify({ ...files[apiPath], url: '/peer' }))
    await git(peer, 'commit', '-am', 'Peer change')
    await git(peer, 'push', 'origin', 'main')
    await assert.rejects(prepareGitPush(local, workspaceId), { code: 'FILE_CONFLICT' })
    await assert.rejects(prepareGitPush(local, workspaceId, plan), { code: 'FILE_CONFLICT' })
  } finally {
    process.env.PATH = originalPath
    if (server) { await new Promise(resolve => server.close(resolve)) }
    await rm(root, { recursive: true, force: true })
  }
})
