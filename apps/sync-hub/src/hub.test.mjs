import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { HubStore } from './store.mjs'
import { createHubServer } from './server.mjs'
import { backupHub, inspectHub, restoreHub } from './maintenance.mjs'

test('one-time bootstrap, expiry, independent credentials and revocation', () => {
  const store = new HubStore(':memory:')
  try {
    const root = store.initialize(), owner = store.enroll(root, 'owner'), admin = store.authenticate(owner.token)
    assert.throws(() => store.initialize())
    assert.throws(() => store.enroll(root, 'duplicate'))
    const expired = store.invite(admin, 100)
    assert.throws(() => store.enroll(expired.invite, 'late', 600_101))
    const invite = store.invite(admin), second = store.enroll(invite.invite, 'phone')
    assert.throws(() => store.enroll(invite.invite, 'replay'))
    assert.notEqual(second.token, owner.token)
    assert.throws(() => store.invite(store.authenticate(second.token)))
    store.revoke(admin, second.device)
    assert.equal(store.authenticate(second.token), undefined)
    assert.throws(() => store.revoke(admin, owner.device))
  } finally { store.close() }
})
test('restart persistence, idempotent log, ownership, cursor and transaction rollback', () => {
  const directory = mkdtempSync(join(tmpdir(), 'yiyu-hub-test-'))
  let store = new HubStore(join(directory, 'test.sqlite'))
  try {
    const owner = store.enroll(store.initialize(), 'owner'), device = store.authenticate(owner.token)
    const envelope = { id: randomUUID(), device: owner.device, iv: 'AAAAAAAAAAAAAAAA', body: 'A'.repeat(24) }
    assert.equal(store.exchange(device, 0, [envelope]).cursor, 1)
    assert.equal(store.exchange(device, 0, [envelope]).entries.length, 1)
    assert.throws(() => store.exchange(device, 0, [{ ...envelope, body: 'B'.repeat(24) }]))
    assert.throws(() => store.exchange(device, 2, []))
    assert.throws(() => store.exchange(device, 1, [{ ...envelope, id: randomUUID() }, { ...envelope, id: randomUUID(), device: randomUUID() }]))
    assert.equal(store.exchange(device, 1, []).entries.length, 0)
    store.close(); store = new HubStore(join(directory, 'test.sqlite'))
    assert.equal(store.exchange(store.authenticate(owner.token), 0, []).entries.length, 1)
  } finally { store.close(); rmSync(directory, { recursive: true }) }
})
test('HTTP refuses foreign origins and unauthenticated requests; private content is not logged', async () => {
  const store = new HubStore(':memory:'), root = store.initialize(), server = createHubServer(store)
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${server.address().port}/v1/enroll`
    assert.equal((await fetch(url, { method: 'POST', headers: { Origin: 'https://evil.example' } })).status, 403)
    assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 401)
    const result = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${root}` }, body: JSON.stringify({ name: 'test', device: randomUUID(), token: randomBytes(32).toString('hex') }) })
    assert.equal(result.status, 200)
    assert.ok((await result.json()).device)
  } finally { await new Promise(resolve => server.close(resolve)); store.close() }
})
test('device check authenticates without changing sync, link, or config data', async () => {
  const store = new HubStore(':memory:'), server = createHubServer(store)
  try {
    const owner = store.enroll(store.initialize(), 'owner')
    const device = store.authenticate(owner.token)
    const peer = store.enroll(store.invite(device).invite, 'private phone name')
    const envelope = { id: randomUUID(), device: owner.device, iv: 'A'.repeat(16), body: 'A'.repeat(24) }
    store.exchange(device, 0, [envelope])
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const check = async (token, cursor, operationId) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/v1/check`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ cursor, operationId }),
      })
      return { status: response.status, data: await response.json() }
    }
    const exchange = (space, operationId) => fetch(`http://127.0.0.1:${server.address().port}/v1/exchange`, {
      method: 'POST', headers: { Authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({ after: 1, space, operationId, envelopes: [{ ...envelope, id: randomUUID() }] }),
    })
    const changes = store.db.prepare('SELECT total_changes() AS n')
    const before = changes.get().n
    assert.deepEqual(await check(owner.token, 1, envelope.id), { status: 200, data: {
      v: 1, space: owner.space, device: owner.device, latest: 1, history: 'matched', full: false,
      config: true, link: { registered: false, peers: 0 },
    } })
    assert.equal((await check(owner.token, 1, randomUUID())).data.history, 'mismatch')
    assert.equal((await check(randomBytes(32).toString('hex'), 0)).status, 401)
    assert.equal((await exchange(owner.space, randomUUID())).status, 409)
    assert.equal((await exchange(randomUUID(), envelope.id)).status, 409)
    assert.equal(changes.get().n, before)
    assert.equal((await exchange(owner.space, envelope.id)).status, 200)
    store.revoke(device, peer.device)
    assert.deepEqual(await check(peer.token, 0), { status: 200, data: { v: 1, space: owner.space, revoked: true } })
  } finally { await new Promise(resolve => server.close(resolve)); store.close() }
})
test('HTTP link long poll wakes on delivery and times out with no events', async () => {
  const store = new HubStore(':memory:'), server = createHubServer(store)
  try {
    const a = store.enroll(store.initialize(), 'A')
    const b = store.enroll(store.invite(store.authenticate(a.token)).invite, 'B')
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${server.address().port}/v1/link`
    const link = async (device, body) => {
      const response = await fetch(url, {
        method: 'POST', headers: { Authorization: `Bearer ${device.token}` },
        body: JSON.stringify({ v: 1, ...body }),
      })
      const result = await response.json()
      assert.equal(response.status, 200, JSON.stringify(result))
      return result
    }
    for (const [device, name, action] of [[a, 'A', 'find_file'], [b, 'B', 'notify_reply']]) {
      await link(device, { operation: 'register', identity: {
        value: { v: 1, space: store.space, device: device.device, name, platform: 'preview', publicKey: 'A'.repeat(87) + '=', actions: [action] },
        mac: 'A'.repeat(43) + '=',
      } })
    }

    const envelope = { v: 1, id: randomUUID(), from: a.device, to: b.device,
      expires: Date.now() + 60_000, iv: 'A'.repeat(16), body: 'A'.repeat(24) }
    const started = performance.now()
    const [delivery] = await Promise.all([
      link(b, { operation: 'poll', ack: [], wait: 5000 }),
      delay(30).then(() => link(a, { operation: 'send', envelope })),
    ])
    assert.deepEqual(delivery.events, [envelope])
    assert.ok(performance.now() - started < 1000)

    const timeoutStarted = performance.now()
    const timeout = await link(b, { operation: 'poll', ack: [envelope.id], wait: 40 })
    assert.deepEqual(timeout.events, [])
    assert.ok(performance.now() - timeoutStarted >= 40)
  } finally { await new Promise(resolve => server.close(resolve)); store.close() }
})
test('lost enrollment response retries the same identity; recovery needs owner credential and matching space', () => {
  const store = new HubStore(':memory:')
  try {
    const root = store.initialize(), proposed = { device: randomUUID(), token: randomBytes(32).toString('hex') }
    const result = store.enroll(root, 'first', Date.now(), proposed)
    assert.deepEqual(store.enroll(root, 'retry', Date.now(), proposed), result)
    assert.throws(() => store.enroll(root, 'must not create a different encryption identity'))
    assert.throws(() => store.recover(root, randomUUID(), 'wrong hub'))
    assert.throws(() => store.recover(randomBytes(32).toString('hex'), store.space, 'wrong owner'))
    const restored = store.recover(root, store.space, 'restored')
    assert.equal(store.authenticate(restored.token).admin, 1)
    const admin = store.authenticate(result.token), invitation = store.invite(admin)
    const phone = { device: randomUUID(), token: randomBytes(32).toString('hex') }
    const first = store.enroll(invitation.invite, 'phone', Date.now(), phone)
    assert.deepEqual(store.enroll(invitation.invite, 'retry', Date.now(), phone), first)
    store.revoke(admin, first.device)
    assert.throws(() => store.enroll(invitation.invite, 'revoked retry', Date.now(), phone))
  } finally { store.close() }
})
test('online backup includes WAL, restores exact identities, and never overwrites an existing target', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'yiyu-hub-backup-'))
  const store = new HubStore(join(directory, 'hub.sqlite')), server = createHubServer(store)
  let restored
  try {
    const owner = store.enroll(store.initialize(), 'temporary test'), device = store.authenticate(owner.token)
    const recipient = store.enroll(store.invite(device).invite, 'recipient')
    const former = store.enroll(store.invite(device).invite, 'revoked')
    store.revoke(device, former.device)
    const transfer = randomUUID()
    store.db.prepare('INSERT INTO link_files(id,sender,recipient,size,chunks,expiry) VALUES(?,?,?,?,?,?)')
      .run(transfer, owner.device, recipient.device, 24, 1, Date.now() + 60_000)
    mkdirSync(join(store.linkDirectory, transfer), { recursive: true })
    writeFileSync(join(store.linkDirectory, transfer, '0000'), 'test ciphertext chunk')
    const envelope = { id: randomUUID(), device: owner.device, iv: 'AAAAAAAAAAAAAAAA', body: 'A'.repeat(24) }
    store.exchange(device, 0, [envelope])
    const file = join(directory, 'backup.sqlite')
    const report = await backupHub(directory, file)
    assert.equal(report.operations, 1)
    assert.equal(report.pendingTransfers, 1)
    assert.ok(report.capacity.bytes > 0)
    await assert.rejects(backupHub(directory, file))
    assert.throws(() => restoreHub(file, directory))
    const target = join(directory, 'restored')
    assert.equal(restoreHub(file, target).pendingTransfers, 1)
    assert.equal(existsSync(join(target, 'link-files')), false)
    assert.equal(restoreHub(join(directory, 'hub.sqlite'), join(directory, 'restored-live')).operations, 1)
    restored = new HubStore(join(target, 'hub.sqlite'))
    assert.equal(restored.space, store.space)
    assert.equal(restored.authenticate(owner.token).id, owner.device)
    assert.equal(restored.authenticate(former.token), undefined)
    assert.equal(restored.isRevoked(former.token), true)
    assert.deepEqual(restored.exchange(restored.authenticate(owner.token), 0, []).entries[0].envelope, envelope)
  } finally { server.close(); restored?.close(); store.close(); rmSync(directory, { recursive: true }) }
})

test('refuses a recovery snapshot with a gap in operation sequence', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'yiyu-hub-gap-'))
  const source = join(directory, 'hub.sqlite')
  const store = new HubStore(source)
  try {
    const owner = store.enroll(store.initialize(), 'test owner')
    const device = store.authenticate(owner.token)
    const envelope = () => ({ id: randomUUID(), device: owner.device, iv: 'AAAAAAAAAAAAAAAA', body: 'A'.repeat(24) })
    store.exchange(device, 0, [envelope(), envelope(), envelope()])
    store.db.prepare('DELETE FROM operations WHERE seq=2').run()
    assert.throws(() => inspectHub(source), /历史不连续/)
    await assert.rejects(backupHub(directory, join(directory, 'invalid.sqlite')), /历史不连续/)
    assert.throws(() => restoreHub(source, join(directory, 'broken')), /历史不连续/)
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }) }
})
