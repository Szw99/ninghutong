import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCareServer } from '../server/index.mjs';
import { buildDevicePreviewProject } from '../scripts/device-preview.mjs';
import test from 'node:test';

const tools = fileURLToPath(new URL('../deploy/experience-tools.mjs', import.meta.url));
const script = fileURLToPath(new URL('../deploy/experience.sh', import.meta.url));
const bash = process.env.CARE_TEST_BASH || (process.platform === 'win32'
  ? join(process.env.ProgramFiles || 'C:/Program Files', 'Git', 'bin', 'bash.exe') : 'bash');
const hasBash = spawnSync(bash, ['-c', 'true'], { windowsHide: true }).status === 0;

async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'ninghutong-experience-test-'));
  t.after(async () => {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}

function run(command, args, options = {}) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(command, args, { ...options, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { output += data; });
    child.on('error', reject);
    child.on('close', code => resolveResult({ code, output }));
  });
}

test('体验版小程序只写独立副本并填入 HTTPS 域名', async t => {
  const directory = await temporary(t);
  const output = join(directory, 'trial');
  const original = new URL('../miniapp/common/config.js', import.meta.url);
  const before = await readFile(original, 'utf8');
  const invalid = await run(process.execPath, [tools, 'miniapp', 'http://trial.example.com', output]);
  assert.notEqual(invalid.code, 0);
  assert.deepEqual(await readdir(directory), []);
  const result = await run(process.execPath, [tools, 'miniapp', 'https://trial.example.com', output]);
  assert.equal(result.code, 0, result.output);
  assert.match(await readFile(join(output, 'common', 'config.js'), 'utf8'), /https:\/\/trial\.example\.com/);
  const app = JSON.parse(await readFile(join(output, 'app.json'), 'utf8'));
  assert.equal(app.usingComponents['page-loading'], '/components/page-loading/index');
  for (const ext of ['js', 'json', 'wxml', 'wxss']) {
    assert.ok((await readFile(join(output, 'components', 'page-loading', 'index.' + ext), 'utf8')).length);
  }
  const { packOptions } = JSON.parse(await readFile(join(output, 'project.config.json'), 'utf8'));
  const hospitalPhoto = 'assets/patient/hospital-demo.jpg';
  const homeMarkup = await readFile(join(output, 'pages', 'home', 'index.wxml'), 'utf8');
  assert.equal(homeMarkup.split(`src="/${hospitalPhoto}"`).length - 1, 2);
  const photo = await readFile(join(output, hospitalPhoto));
  assert.deepEqual(photo.subarray(0, 3), Buffer.from([0xff, 0xd8, 0xff]));
  assert.ok(packOptions.include.some(entry => entry.type === 'file' && entry.value === hospitalPhoto));
  const bookingMarkup = await readFile(join(output, 'pages', 'booking', 'index.wxml'), 'utf8');
  assert.doesNotMatch(bookingMarkup, /reference-home-hero|home-service\.(jpg|webp)/);
  assert.ok(packOptions.ignore.some(entry => entry.type === 'file' && entry.value === 'assets/home-service.jpg'));
  const alias = join(directory, 'source-alias');
  const sourcePath = fileURLToPath(new URL('../miniapp/', import.meta.url));
  await symlink(sourcePath, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const redirected = await run(process.execPath, [tools, 'miniapp', 'https://trial.example.com', join(alias, 'blocked-output')]);
  assert.notEqual(redirected.code, 0);
  assert.match(redirected.output, /源码目录之外/);
  assert.ok(!(await readdir(output)).includes('project.private.config.json'));
  assert.equal(await readFile(original, 'utf8'), before);
  const repeat = await run(process.execPath, [tools, 'miniapp', 'https://another.example.com', output]);
  assert.notEqual(repeat.code, 0);
  assert.match(await readFile(join(output, 'common', 'config.js'), 'utf8'), /https:\/\/trial\.example\.com/);
});

test('真机联调副本只在开发版使用局域网接口和测试密钥', async t => {
  const directory = await temporary(t);
  const preview = { origin: 'http://192.168.1.25:17864', accessKey: 'fixture-key', id: 'test-session' };
  const output = await buildDevicePreviewProject(directory, preview);
  const require = createRequire(import.meta.url);
  const { environment } = require(join(output, 'common/config.js'));
  const { request } = require(join(output, 'common/api.js'));
  const requests = [];
  let version = 'develop';
  globalThis.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: version } }),
    getDeviceInfo: () => ({ platform: 'ios' }),
    request(options) {
      requests.push(options);
      options.success({ statusCode: 200, data: { items: [] } });
    }
  };
  t.after(() => { delete globalThis.wx; });

  assert.equal(environment().local, true);
  await request('/hospital/prices');
  assert.equal(requests[0].url, preview.origin + '/api/hospital/prices');
  assert.equal(requests[0].header['X-Care-Preview-Key'], preview.accessKey);
  for (const nonDevelopment of ['trial', 'release']) {
    version = nonDevelopment;
    assert.equal(environment().local, false);
    assert.equal(environment().preview, null);
    await assert.rejects(request('/hospital/prices'), { code: 'NO_API' });
  }
  assert.equal(requests.length, 1);
  assert.match(await readFile(new URL('../miniapp/common/config.js', import.meta.url), 'utf8'), /const devicePreview = null;/);
  assert.ok(!(await readdir(output)).includes('project.private.config.json'));
});

test('体验版探针核对真实应用，Nginx 模板使用 HTTPS 和本机服务地址', async t => {
  const app = createCareServer({
    mode: 'production', adminUsername: 'trial-admin', adminPassword: 'fixture-only-password',
    releaseId: 'trial-green',
    wechat: { appId: 'wx0123456789abcdef', appSecret: 'fixture-only-secret' },
  });
  t.after(app.close);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const status = await run(process.execPath, [tools, 'probe', origin, 'trial-green']);
  assert.equal(status.code, 0, status.output);
  const wrongVersion = await run(process.execPath, [tools, 'probe', origin, 'trial-blue']);
  assert.notEqual(wrongVersion.code, 0);
  assert.match(wrongVersion.output, /版本不一致/);
  const publicStatus = await run(process.execPath, [tools, 'probe', origin]);
  assert.equal(publicStatus.code, 0, publicStatus.output);

  const render = await run(process.execPath, [tools, 'nginx', 'trial.example.com', '/etc/tls/chain.pem', '/etc/tls/key.pem']);
  assert.equal(render.code, 0, render.output);
  assert.match(render.output, /return 301 https:\/\/trial\.example\.com\$request_uri/);
  assert.match(render.output, /ssl_certificate_key \/etc\/tls\/key\.pem/);
  assert.match(render.output, /proxy_pass http:\/\/127\.0\.0\.1:17863/);
  assert.match(render.output, /proxy_set_header Host \$host/);
  const invalid = await run(process.execPath, [tools, 'nginx', 'trial.example.com', '/tmp/chain;invalid', '/etc/tls/key.pem']);
  assert.notEqual(invalid.code, 0);
  assert.doesNotMatch(invalid.output, /ssl_certificate/);
});

test('回环检查允许暂缺微信配置，公网检查仍要求居家预约可用', async t => {
  const app = createCareServer({
    mode: 'production', adminUsername: 'trial-admin', adminPassword: 'fixture-only-password',
    releaseId: 'trial-private',
  });
  t.after(app.close);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const origin = `http://127.0.0.1:${app.server.address().port}`;

  const local = await run(process.execPath, [tools, 'probe-private', origin, 'trial-private']);
  assert.equal(local.code, 0, local.output);
  assert.match(local.output, /微信登录与居家预约尚未配置/);
  const publicResult = await run(process.execPath, [tools, 'probe', origin, 'trial-private']);
  assert.notEqual(publicResult.code, 0);
  const wrongRelease = await run(process.execPath, [tools, 'probe-private', origin, 'other-version']);
  assert.match(wrongRelease.output, /版本不一致/);
  const wrongOrigin = await run(process.execPath, [tools, 'probe-private', origin.replace('127.0.0.1', 'localhost')]);
  assert.match(wrongOrigin.output, /127\.0\.0\.1/);

  const demo = createCareServer({ mode: 'demo', releaseId: 'trial-demo' });
  t.after(demo.close);
  demo.server.listen(0, '127.0.0.1');
  await once(demo.server, 'listening');
  const demoOrigin = `http://127.0.0.1:${demo.server.address().port}`;
  const rejectedDemo = await run(process.execPath, [tools, 'probe-private', demoOrigin, 'trial-demo']);
  assert.notEqual(rejectedDemo.code, 0);
  assert.match(rejectedDemo.output, /功能开关/);
});

test('两种 MySQL 服务名可渲染，systemd 默认 socket 允许配置覆盖', async () => {
  for (const unit of ['mysql.service', 'mysqld.service']) {
    const result = await run(process.execPath, [tools, 'unit', unit]);
    assert.equal(result.code, 0, result.output);
    const name = unit.replace('.', '\\.');
    assert.match(result.output, new RegExp(`^After=network\\.target ${name}$`, 'm'));
    assert.match(result.output, new RegExp(`^Requires=${name}$`, 'm'));
    assert.match(result.output, /^Environment=CARE_MYSQL_SOCKET=\/run\/mysqld\/mysqld\.sock$/m);
    assert.match(result.output, /^EnvironmentFile=\/etc\/ninghutong\/experience\.env$/m);
    assert.match(result.output, /^ExecStart=.*CARE_MODE=production .*APP_HOST=127\.0\.0\.1 APP_PORT=17863 /m);
    assert.doesNotMatch(result.output, /^ExecStart=.*CARE_MYSQL_SOCKET=/m);
  }
  const rejected = await run(process.execPath, [tools, 'unit', 'nginx.service']);
  assert.notEqual(rejected.code, 0);
  assert.doesNotMatch(rejected.output, /ExecStart/);
});

test('回环安装只写入应用启动文件并重读 systemd', { skip: !hasBash }, async t => {
  const directory = await temporary(t);
  const shell = `
source "$1"
app_root="$2"
unit_file="$app_root/trial.service"
nginx_site="$app_root/nginx.conf"
log="$app_root/calls"
id() { return 1; }
useradd() { printf '%s\\n' useradd >> "$log"; }
nginx() { printf '%s\\n' nginx >> "$log"; return 1; }
systemctl() { printf '%s\\n' "$1" >> "$log"; }
trap cleanup EXIT
setup_private mysqld.service
`;
  const result = await run(bash, ['-c', shell, 'test', script, directory]);
  assert.equal(result.code, 0, result.output);
  assert.match(await readFile(join(directory, 'trial.service'), 'utf8'), /^Requires=mysqld\.service$/m);
  assert.equal(await readFile(join(directory, 'start.sh'), 'utf8'),
    await readFile(new URL('../deploy/experience-start.sh', import.meta.url), 'utf8'));
  assert.deepEqual((await readdir(directory)).sort(), ['calls', 'start.sh', 'trial.service']);
  assert.deepEqual((await readFile(join(directory, 'calls'), 'utf8')).trim().split(/\r?\n/), ['useradd', 'daemon-reload']);
});

test('体验版发布检查失败后恢复上一版本，重复发布同一版本不会反复安装', { skip: !hasBash }, async t => {
  const directory = await temporary(t);
  const base = join(directory, 'install');
  const source = join(directory, 'source');
  const commands = join(directory, 'bin');
  const log = join(directory, 'calls');
  await Promise.all([mkdir(base), mkdir(source), mkdir(commands)]);
  await Promise.all([mkdir(join(source, 'server')), mkdir(join(source, 'web-admin')), mkdir(join(source, 'scripts'))]);
  await Promise.all(['package.json', 'package-lock.json'].map(name =>
    copyFile(new URL('../' + name, import.meta.url), join(source, name))));
  await writeFile(join(source, 'server', 'index.mjs'), '/* isolated fixture */\n');
  await writeFile(join(source, 'scripts', 'mysql-backup.mjs'), '/* isolated fixture */\n');
  await writeFile(join(source, 'web-admin', 'index.html'), '<title>test</title>\n');
  await writeFile(join(commands, 'npm'), '#!/usr/bin/env bash\nprintf "npm\n" >> "$CARE_RELEASE_TEST_LOG"\n', { mode: 0o755 });
  await writeFile(join(commands, 'systemctl'), '#!/usr/bin/env bash\nprintf "%s\n" "$1" >> "$CARE_RELEASE_TEST_LOG"\n', { mode: 0o755 });

  const server = createServer(async (req, res) => {
    const release = (await readFile(join(base, 'current'), 'utf8').catch(() => '')).trim();
    const healthy = release !== 'bad';
    const releaseId = release === 'stale' ? 'good' : release;
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/health') return res.end(JSON.stringify({ ok: healthy, releaseId }));
    if (req.url === '/api/config') return res.end(JSON.stringify({ features: {
      homeBooking: !release.startsWith('private'), hospitalBooking: false, demoComparison: false, demoTransactions: false,
    } }));
    res.statusCode = req.url === '/admin/' ? 200 : req.url === '/api/manage/orders' ? 401 : 404;
    res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolveClose => server.close(resolveClose)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const shell = 'source "$1"; app_root="$2"; source_dir="$3"; loopback_origin="$4"; nginx_site="$app_root/nginx-trial.conf"; probe_retries=1; probe_delay=0; shift 4; run_release "$@"';
  const call = (...args) => run(bash, ['-c', shell, 'test', script, base, source, origin, ...args], {
    env: { ...process.env, PATH: commands + delimiter + process.env.PATH, CARE_RELEASE_TEST_LOG: log },
  });
  const good = await call('deploy', 'good');
  assert.equal(good.code, 0, good.output);
  assert.equal((await readFile(join(base, 'current'), 'utf8')).trim(), 'good');
  const repeat = await call('deploy', 'good');
  assert.equal(repeat.code, 0, repeat.output);
  assert.deepEqual((await readFile(log, 'utf8')).trim().split(/\r?\n/).filter(value => ['npm', 'restart'].includes(value)), ['npm', 'restart']);
  const bad = await call('deploy', 'bad');
  assert.notEqual(bad.code, 0, bad.output);
  assert.equal((await readFile(join(base, 'current'), 'utf8')).trim(), 'good');
  assert.match(bad.output, /已恢复/);
  const stale = await call('deploy', 'stale');
  assert.notEqual(stale.code, 0, stale.output);
  assert.equal((await readFile(join(base, 'current'), 'utf8')).trim(), 'good');
  assert.match(stale.output, /已恢复/);
  const next = await call('deploy', 'next');
  assert.equal(next.code, 0, next.output);
  const rollback = await call('rollback', 'good');
  assert.equal(rollback.code, 0, rollback.output);
  assert.equal((await readFile(join(base, 'current'), 'utf8')).trim(), 'good');
  const strict = await call('deploy', 'private-one');
  assert.notEqual(strict.code, 0, strict.output);
  assert.equal((await readFile(join(base, 'current'), 'utf8')).trim(), 'good');
  const loopback = await call('deploy-private', 'private-one');
  assert.equal(loopback.code, 0, loopback.output);
  assert.match(loopback.output, /回环启动检查/);
  assert.equal((await readFile(join(base, 'current'), 'utf8')).trim(), 'private-one');
  const privateRollback = await call('rollback-private', 'good');
  assert.equal(privateRollback.code, 0, privateRollback.output);
  await writeFile(join(base, 'nginx-trial.conf'), '# existing public proxy');
  const existingProxy = await call('deploy-private', 'private-one');
  assert.notEqual(existingProxy.code, 0, existingProxy.output);
  assert.match(existingProxy.output, /公网代理/);
  assert.equal((await readFile(join(base, 'current'), 'utf8')).trim(), 'good');
});
