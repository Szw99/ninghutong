import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openStore } from './store.mjs';

const firstOwner = 'wechat:' + 'a'.repeat(64);
const otherOwner = 'wechat:' + 'b'.repeat(64);

test('SQLite 管理端授权可重试，撤权清理全部管理会话且保留其他身份', (t) => {
  const store = openStore(':memory:', 'production');
  t.after(store.close);

  assert.equal(store.managerAccess(firstOwner), false);
  assert.equal(store.newManagerSession(firstOwner), null);
  assert.throws(() => store.newSession('manager', firstOwner));
  assert.throws(() => store.newSession('manager', 'local-manager'));
  assert.throws(() => store.grantManagerAccess('local-manager'));
  assert.throws(() => store.revokeManagerAccess('local-manager'));
  assert.equal(store.revokeManagerAccess(firstOwner), null);
  assert.deepEqual(store.listManagerAccess(), []);

  const active = store.grantManagerAccess(firstOwner);
  assert.equal(active.active, true);
  assert.equal(active.revokedAt, null);
  assert.deepEqual(store.grantManagerAccess(firstOwner), active);
  assert.equal(store.managerAccess(firstOwner), true);
  const managerA = store.newManagerSession(firstOwner);
  const managerB = store.newManagerSession(firstOwner);
  const patient = store.newSession('patient', firstOwner);
  store.grantManagerAccess(otherOwner);
  const otherManager = store.newManagerSession(otherOwner);
  assert.notEqual(managerA, managerB);
  assert.equal(store.session(managerA).role, 'manager');

  const revoked = store.revokeManagerAccess(firstOwner);
  assert.equal(revoked.active, false);
  assert.ok(revoked.revokedAt);
  assert.deepEqual(store.revokeManagerAccess(firstOwner), revoked);
  assert.equal(store.managerAccess(firstOwner), false);
  assert.equal(store.newManagerSession(firstOwner), null);
  assert.equal(store.session(managerA) ?? null, null);
  assert.equal(store.session(managerB) ?? null, null);
  assert.equal(store.session(patient).role, 'patient');
  assert.equal(store.session(otherManager).role, 'manager');
  assert.ok(store.listManagerAccess().some((entry) => entry.ownerKey === firstOwner && !entry.active));

  assert.equal(store.grantManagerAccess(firstOwner).active, true);
  assert.equal(store.session(managerA) ?? null, null);
  assert.equal(store.session(store.newManagerSession(firstOwner)).role, 'manager');
});

test('SQLite 原有空授权数据库升级后保留患者和本地联调身份', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'ninghutong-manager-store-'));
  const dbPath = join(directory, 'care.sqlite');
  t.after(() => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(dbPath + suffix, { force: true });
    rmdirSync(directory);
  });

  const previous = openStore(dbPath, 'local');
  const patient = previous.newSession('patient', firstOwner);
  const localManager = previous.newSession('manager', 'local-manager');
  previous.close();
  const schema = new DatabaseSync(dbPath);
  try {
    schema.exec('DROP TABLE IF EXISTS manager_access; PRAGMA user_version = 4');
  } finally {
    schema.close();
  }

  const upgraded = openStore(dbPath, 'local');
  try {
    assert.deepEqual(upgraded.listManagerAccess(), []);
    assert.equal(upgraded.session(patient).role, 'patient');
    assert.equal(upgraded.session(localManager).role, 'manager');
    assert.equal(upgraded.managerAccess(firstOwner), false);
  } finally {
    upgraded.close();
  }
});
