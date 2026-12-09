import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDevicePreview } from './device-preview-server.mjs';

const source = fileURLToPath(new URL('../miniapp/', import.meta.url));
const dataDir = fileURLToPath(new URL('../data/', import.meta.url));
const projectFiles = ['app.js', 'app.json', 'app.wxss', 'project.config.json', 'assets', 'common', 'components', 'pages'];

export async function buildDevicePreviewProject(directory, preview) {
  await mkdir(directory, { recursive: true });
  const projectDir = await mkdtemp(join(directory, '真机联调-'));
  for (const name of projectFiles) {
    await cp(join(source, name), join(projectDir, name), { recursive: true });
  }
  const configPath = join(projectDir, 'common/config.js');
  const configuration = await readFile(configPath, 'utf8');
  const placeholder = /^const devicePreview = null;\r?$/m;
  if (!placeholder.test(configuration)) throw new Error('缺少真机联调配置项');
  await writeFile(configPath, configuration.replace(placeholder, () => `const devicePreview = ${JSON.stringify(preview)};`));

  const projectConfigPath = join(projectDir, 'project.config.json');
  const project = JSON.parse(await readFile(projectConfigPath, 'utf8'));
  project.projectname = '医护小程序真机联调';
  await writeFile(projectConfigPath, JSON.stringify(project, null, 2) + '\n');
  return projectDir;
}

async function seedSampleOrder(origin, accessKey) {
  const send = async (path, data, headers = {}) => {
    const response = await fetch(origin + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Care-Preview-Key': accessKey, ...headers },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error('真机样例订单初始化失败，HTTP ' + response.status);
    return response.json();
  };
  const session = await send('/api/auth/local', { identity: 'patient' });
  const authorization = { Authorization: 'Bearer ' + session.token };
  await send('/api/patient/orders', {
    patient: '联调样例', selfCare: '自理', address: '联调样例地址', contact: '测试联系人', phone: '00000000000',
  }, { ...authorization, 'Idempotency-Key': 'device-preview-sample' });
  await send('/api/auth/logout', {}, authorization);
}

async function main(host) {
  if (!host) throw new Error('用法：node scripts/device-preview.mjs 电脑局域网IPv4');
  const accessKey = randomBytes(32).toString('base64url');
  const service = await startDevicePreview({ host, accessKey });
  try {
    await seedSampleOrder(service.origin, accessKey);
    const directory = await buildDevicePreviewProject(dataDir, { origin: service.origin, accessKey, id: randomUUID() });
    const close = async () => { await service.close(); };
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
    setTimeout(close, 4 * 60 * 60 * 1000).unref();
    console.log('真机联调项目', directory);
    console.log('局域网服务', service.origin);
    console.log('手机与电脑连接同一 Wi-Fi。服务最长运行 4 小时，结束时清空本次内存数据。');
  } catch (error) {
    await service.close();
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv[2]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
