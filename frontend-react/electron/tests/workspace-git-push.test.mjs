import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

const run = promisify(execFile)
const require = createRequire(import.meta.url)
const { fetchRemoteWorkspace, prepareGitPush } = require('../../dist-electron/electron/workspace/workspace-git.cjs')
const { WorkspaceGitAuth } = require('../../dist-electron/electron/workspace/workspace-git-auth.cjs')

function testCipher() {
  const key = randomBytes(32)
  return {
    isAsyncEncryptionAvailable: async () => true,
    async encryptStringAsync(value) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), data])
    },
    async decryptStringAsync(value) {
      const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12))
      decipher.setAuthTag(value.subarray(12, 28))
      return { result: Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8') }
    },
  }
}

function serveGit(root, tls, executable, authenticate) {
  return createServer(tls, (request, response) => {
    const url = new URL(request.url, 'https://localhost')
    if (!authenticate(url, request.headers.authorization, response)) { return }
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

test('HTTPS Git 연동은 인증 범위를 제한하고 확인된 공유 커밋만 push한다', async () => {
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
    const samples = JSON.parse(await readFile(new URL('../../../doc/storage-v1.samples.json', import.meta.url), 'utf8'))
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
    const username = 'git-test'
    const token = 'credential-test-token'
    const basic = `Basic ${Buffer.from(`${username}:${token}`).toString('base64')}`
    const initialHead = await git(remote, 'rev-parse', 'HEAD')
    let requireAuth = false
    let otherRequests = []
    const dumbRequests = []
    server = serveGit(root, { key: await readFile(key), cert: await readFile(cert) }, executable, (url, header, response) => {
      if (url.pathname.startsWith('/redirect.git/')) {
        response.writeHead(302, { Location: url.pathname.replace('/redirect.git/', '/other.git/') + url.search }).end()
        return false
      }
      if (url.pathname.startsWith('/other.git/')) {
        otherRequests.push(header)
        response.writeHead(404).end()
        return false
      }
      if (url.pathname.startsWith('/dumb.git/')) {
        dumbRequests.push(url.pathname)
        if (url.pathname.endsWith('/info/refs')) {
          response.writeHead(200, { 'Content-Type': 'text/plain' }).end(`${initialHead}\trefs/heads/main\n`)
        } else if (url.pathname.endsWith('/HEAD')) {
          response.writeHead(200, { 'Content-Type': 'text/plain' }).end('ref: refs/heads/main\n')
        } else { response.writeHead(404).end() }
        return false
      }
      if (requireAuth && header !== basic) {
        response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Git test"' }).end()
        return false
      }
      return true
    })
    await new Promise(resolve => server.listen(0, 'localhost', resolve))
    const host = `https://localhost:${server.address().port}`
    const origin = `${host}/remote.git`
    await git(local, 'remote', 'add', 'origin', origin)
    // 검증 실행에서만 생성한 인증서를 신뢰합니다. TLS 검증 자체는 켜 둡니다.
    await writeFile(path.join(bin, 'git'), `#!/bin/sh\nGIT_SSL_CAINFO="${cert}" exec "${executable}" "$@"\n`, { mode: 0o755 })
    process.env.PATH = bin + path.delimiter + originalPath
    const apiPath = Object.keys(files).find(name => name.startsWith('apis/'))
    const workspaceId = files['workspace.json'].id
    assert.equal((await prepareGitPush(local, workspaceId)).commits, 0)
    requireAuth = true
    await assert.rejects(fetchRemoteWorkspace(local), { code: 'FILE_READ_FAILED' })
    const authDirectory = path.join(root, 'git-auth')
    const cipher = testCipher()
    const first = new WorkspaceGitAuth(authDirectory, cipher)
    await assert.rejects(new WorkspaceGitAuth(authDirectory).save(origin, username, token), { code: 'FILE_WRITE_FAILED' })
    await assert.rejects(first.save(origin, 'invalid:user', token), { code: 'INVALID_REQUEST' })
    await first.save(origin, username, token)
    const [encrypted] = await readdir(authDirectory)
    const stored = await readFile(path.join(authDirectory, encrypted))
    assert.equal(stored.includes(token), false)
    assert.equal(stored.includes(username), false)
    const restarted = new WorkspaceGitAuth(authDirectory, cipher)
    const authorize = url => restarted.authorization(url)
    assert.equal(await restarted.isSaved(origin), true)
    assert.ok((await fetchRemoteWorkspace(local, authorize)).remote[apiPath])
    await git(local, 'remote', 'set-url', 'origin', `${host}/other.git`)
    await assert.rejects(fetchRemoteWorkspace(local, authorize), { code: 'FILE_READ_FAILED' })
    assert.deepEqual(otherRequests, [undefined])
    otherRequests = []
    const redirect = `${host}/redirect.git`
    await restarted.save(redirect, username, token)
    await git(local, 'remote', 'set-url', 'origin', redirect)
    await assert.rejects(fetchRemoteWorkspace(local, authorize), { code: 'FILE_READ_FAILED' })
    assert.deepEqual(otherRequests, [])
    const dumb = `${host}/dumb.git`
    await restarted.save(dumb, username, token)
    await git(local, 'remote', 'set-url', 'origin', dumb)
    await assert.rejects(fetchRemoteWorkspace(local, authorize), { code: 'FILE_READ_FAILED' })
    assert.equal(dumbRequests[0], '/dumb.git/info/refs')
    assert.ok(dumbRequests.every(request => !request.startsWith('/dumb.git/objects/')))
    await git(local, 'remote', 'set-url', 'origin', origin)
    const review = expected => prepareGitPush(local, workspaceId, expected, undefined, authorize)
    await writeFile(path.join(local, apiPath), JSON.stringify({ ...files[apiPath], url: '/push-check' }))
    await git(local, 'commit', '-am', 'Change API')
    const before = await git(remote, 'rev-parse', 'HEAD')
    const plan = await review()
    assert.equal(plan.commits, 1)
    assert.equal(await git(remote, 'rev-parse', 'HEAD'), before)
    await review(plan)
    assert.equal(await git(remote, 'rev-parse', 'HEAD'), plan.headId)
    assert.equal((await review()).commits, 0)
    await git(peer, 'remote', 'set-url', 'origin', origin)
    const fetched = await fetchRemoteWorkspace(peer, authorize)
    assert.equal(JSON.parse(fetched.base[apiPath]).url, files[apiPath].url)
    assert.equal(JSON.parse(fetched.remote[apiPath]).url, '/push-check')
    await git(peer, 'remote', 'set-url', 'origin', remote)

    await writeFile(path.join(local, 'private.txt'), 'not shared')
    await git(local, 'add', 'private.txt')
    await git(local, 'commit', '-m', 'Unrelated file')
    await assert.rejects(review(), { code: 'INVALID_REQUEST' })
    assert.equal(await git(remote, 'rev-parse', 'HEAD'), plan.headId)
    await git(peer, 'pull', '--ff-only')
    await writeFile(path.join(peer, apiPath), JSON.stringify({ ...files[apiPath], url: '/peer' }))
    await git(peer, 'commit', '-am', 'Peer change')
    await git(peer, 'push', 'origin', 'main')
    await assert.rejects(review(), { code: 'FILE_CONFLICT' })
    await assert.rejects(review(plan), { code: 'FILE_CONFLICT' })
    await restarted.remove(origin)
    assert.equal(await restarted.isSaved(origin), false)
    assert.equal(await restarted.isSaved(redirect), true)
    await assert.rejects(review(), { code: 'FILE_WRITE_FAILED' })
  } finally {
    process.env.PATH = originalPath
    if (server) { await new Promise(resolve => server.close(resolve)) }
    await rm(root, { recursive: true, force: true })
  }
})
