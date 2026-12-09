import { cp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../miniapp/', import.meta.url));
const allowedFiles = ['app.js', 'app.json', 'app.wxss', 'project.config.json', 'assets', 'common', 'components', 'pages'];
const domain = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;
const certificatePath = /^\/[a-zA-Z0-9._/-]+$/;

function isIn(path, directory) {
  if (process.platform === 'win32') {
    path = path.toLowerCase();
    directory = directory.toLowerCase();
  }
  return path === directory || path.startsWith(directory + sep);
}

async function prepareMiniapp(origin, target) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || !domain.test(url.hostname) || url.port || url.username || url.password
      || url.pathname !== '/' || url.search || url.hash) throw new Error('请填写小程序的 HTTPS 业务域名，不带路径或端口。');
  const absoluteTarget = resolve(target);
  const targetPath = join(await realpath(dirname(absoluteTarget)), basename(absoluteTarget));
  const sourcePath = await realpath(source);
  if (isIn(targetPath, sourcePath)) throw new Error('请在源码目录之外生成体验版副本。');
  const project = JSON.parse(await readFile(join(source, 'project.config.json'), 'utf8'));
  if (!/^wx[a-f0-9]{16}$/.test(project.appid)) throw new Error('小程序项目尚未配置实际 AppID。');
  const configuration = await readFile(join(source, 'common/config.js'), 'utf8');
  const originLine = /^const releaseOrigin = [^\r\n]*;\r?$/gm;
  if ([...configuration.matchAll(originLine)].length !== 1) throw new Error('找不到唯一的小程序体验版域名配置项。');

  await mkdir(targetPath);
  try {
    for (const name of allowedFiles) await cp(join(source, name), join(targetPath, name), { recursive: true, force: false });
    await writeFile(join(targetPath, 'common/config.js'), configuration.replace(originLine, match =>
      `const releaseOrigin = ${JSON.stringify(url.origin)};${match.endsWith('\r') ? '\r' : ''}`));
  } catch (error) {
    const currentPath = await realpath(targetPath);
    if (currentPath === targetPath && !isIn(currentPath, sourcePath)) await rm(currentPath, { recursive: true, force: true });
    throw error;
  }
  console.log('已生成体验版小程序副本', targetPath);
}

function renderNginx(hostname, chain, privateKey) {
  if (!domain.test(hostname) || !certificatePath.test(chain) || !certificatePath.test(privateKey)) {
    throw new Error('请填写 HTTPS 域名和证书、私钥的绝对路径。');
  }
  console.log(`# Managed by Ninghutong experience setup
server {
    listen 80;
    server_name ${hostname};
    return 301 https://${hostname}$request_uri;
}

server {
    listen 443 ssl;
    server_name ${hostname};
    ssl_certificate ${chain};
    ssl_certificate_key ${privateKey};
    ssl_protocols TLSv1.2 TLSv1.3;

    location / {
        proxy_pass http://127.0.0.1:17863;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
    }
}`);
}

async function renderUnit(mysqlUnit) {
  if (!['mysql.service', 'mysqld.service'].includes(mysqlUnit)) {
    throw new Error('MySQL 服务名必须为 mysql.service 或 mysqld.service。');
  }
  const template = await readFile(new URL('./ninghutong-experience.service', import.meta.url), 'utf8');
  process.stdout.write(template.replaceAll('mysql.service', mysqlUnit));
}

async function probe(origin, expectedRelease, privateOnly) {
  const url = new URL(origin);
  if (privateOnly && (url.protocol !== 'http:' || url.hostname !== '127.0.0.1'
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash)) {
    throw new Error('回环检查只接受 http://127.0.0.1 的本机接口地址。');
  }
  const request = path => fetch(new URL(path, origin), { redirect: 'manual', signal: AbortSignal.timeout(3000) });
  const [health, config, manager, comparison, admin] = await Promise.all([
    request('/api/health'), request('/api/config'), request('/api/manage/orders'), request('/demo/'), request('/admin/'),
  ]);
  if (!health.ok || !config.ok) throw new Error('体验版健康检查未通过。');
  const { ok, releaseId } = await health.json();
  if (ok !== true) throw new Error('体验版健康检查未通过。');
  if (expectedRelease && releaseId !== expectedRelease) throw new Error('体验版运行版本不一致。');
  const { features } = await config.json();
  if (typeof features?.homeBooking !== 'boolean' || (!privateOnly && !features.homeBooking)
      || typeof features.hospitalBooking !== 'boolean' || features.demoComparison !== false
      || features.demoTransactions !== false || manager.status !== 401 || comparison.status !== 404 || !admin.ok) {
    throw new Error('体验版功能开关、权限或后台页面检查未通过。');
  }
  if (privateOnly) {
    console.log(features.homeBooking
      ? '回环启动检查通过，已配置微信登录与居家预约。'
      : '回环启动检查通过，微信登录与居家预约尚未配置。');
  }
}

const [operation, ...args] = process.argv.slice(2);
try {
  if (operation === 'miniapp' && args.length === 2) await prepareMiniapp(...args);
  else if (operation === 'nginx' && args.length === 3) renderNginx(...args);
  else if (operation === 'unit' && args.length === 1) await renderUnit(args[0]);
  else if (['probe', 'probe-private'].includes(operation) && (args.length === 1 || args.length === 2)) {
    await probe(args[0], args[1], operation === 'probe-private');
  } else {
    throw new Error('用法：miniapp <HTTPS 域名> <新目录>，nginx <域名> <证书> <私钥>，unit <MySQL 服务名>，或 probe|probe-private <接口地址> [版本号]。');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
