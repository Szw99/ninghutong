# 医护小程序正式工程

当前版本为本地联调阶段。患者端、管理端和后台管理系统读取同一套服务端订单。居家预约提交后由护理公司回电确认，费用在线下办理。页面、样式、布局和操作按客户已通过的 Demo 验收。

## 本地启动

在本目录用 Node.js 24 运行：

```powershell
npm ci
npm test
npm start
```

服务默认监听 `127.0.0.1:17862`，数据存放在 `data/care.sqlite`。开发数据目录与原 Demo 的浏览器数据独立。使用临时数据文件时，在启动前把 `CARE_DB` 指向临时路径。已确认的公开热线可通过 `CARE_COMPANY_PHONE` 配置。

- 用微信开发者工具导入 `miniapp`。电脑模拟器和扫码开发预览均可长按首页陪护服务标题，选择患者端登录或进入管理端。患者端登录在电脑模拟器提供两个测试账号，手机扫码开发预览通过我的订单使用微信登录。手机管理端查单需要小程序可访问的 HTTPS 接口和已授权的值守微信账号。
- 浏览器访问 [后台管理系统](http://127.0.0.1:17862/admin/)，用本机开发账号 `dev-admin` 和测试密码 `dev-care-2026` 登录。
- 患者端点居家陪护，填被照护人，选自理程度，再填地址、联系人和电话。提交后从结果页查看编号和详情。管理端、后台管理系统可按该编号搜索，用详情核对同一预约、联系电话和自理程度。

## 手机扫码联调

手机和电脑连接同一个 Wi-Fi。在本目录运行 `node scripts/device-preview.mjs <电脑局域网IPv4>`，把命令输出的真机联调目录导入微信开发者工具，点预览生成新二维码。扫码后到医院陪护选择项目，再进我的订单登录测试账号 A，核对样例订单。用同一个联调项目的模拟器查看管理端和手机创建的测试订单。

真机联调使用独立的内存数据和模拟付款，最多运行 4 小时。关闭运行窗口会结束联调并清空本次数据。真机联调目录仅用于开发扫码预览。

## 医院陪护本地联调

在本目录运行 `npm run demo`，可从患者端选择医院陪护档位、确认报价、手写签字、模拟付款、查看订单并提交退款申请。默认仍使用本机 `127.0.0.1:17862`，因此在同一端口启动前先结束原来的 `npm start`，或另设 `APP_PORT` 并在联调副本中同步调整小程序本机接口地址。演示默认数据库为 `data/care-demo.sqlite`。另设 `CARE_DB` 时使用联调专用文件。

本机联调账号可在 `data/.env.demo` 中设置 `CARE_ADMIN_USERNAME` 和 `CARE_ADMIN_PASSWORD`。该配置由 `npm run demo` 读取。

保留联调服务窗口，在本目录另开终端运行 `npm run devtools:check`。检查通过后，用微信开发者工具打开本目录的 `miniapp`，点医院陪护 → 陪护项目，确认能读取当前价目，再继续签字和模拟下单。检查从主项目读取实际接口地址，并识别服务未启动、旧服务没有价格接口和普通模式未开启模拟交易。

扫码开发预览后，长按首页陪护服务标题，验证两个菜单项都可进入对应页面。在当前联调项目的模拟器中，用鼠标分别点患者端本机账号 A、B，确认每次登录后返回上一页。再到管理端实点铃铛、服务分类、筛选和订单详情，逐项确认面板打开、列表切换或页面跳转。接口检查和直接调用页面方法只记录为代码联调结果。出现搜索能输入但按钮无反应时，记下当前调试基础库版本；如正在使用灰度版，在详情 → 本地设置换成非灰度版，重新编译后用相同按钮对照。

在后台管理系统左侧点医院陪护价格设置。价目表预置九档，管理员可新增项目，也可编辑现有项目的名称、计费单位和金额。保存后，新下单使用新报价，已有订单保留下单时的信息。若确认页报价被调价或协议更新影响，患者需重新查看和签字。患者可在填写页选择今天或之后的护理开始日期和 1 至 365 天预付天数，底部即时显示预计预付金额。联调按每个预付日 24 小时计算，12 小时档每个预付日计两个周期。订单同时保存开始日期、预付天数、下单报价和签署记录。患者本人、管理端和后台管理系统可按同一订单号核对，签署正文和笔迹只对下单患者及后台管理员开放。退款申请仅变更联调订单状态，本机普通启动和正式模式均关闭模拟下单及退款提交。`/demo/` 提供原版对照。

正式启用医院订单前，需确定正式同意书、计费起止时点、不满一个周期的规则、特殊病区和节假日收费，以及预付或全付、收款时点和收款主体。配置正式规则后再联调实际付款。

## 使用 MySQL

服务器使用 MySQL 8.0.17 或更新的 MySQL 8。为每个环境创建一个专用空库和应用账号。应用账号只需该库的 `CREATE`、`SELECT`、`INSERT`、`UPDATE`、`DELETE` 权限。服务首次连接时自动建表并记录运行环境。体验环境使用测试数据，现有本地 SQLite 文件可继续用于本机联调。

已有数据库在升级时需补建 `orders` 和 `sessions` 的性能索引。部署时可由数据库管理员补建，或临时向应用账号授予这两张表的 `ALTER` 权限，由服务启动时完成。缺少权限或等待表锁超时时，服务会在启动日志提示并使用现有索引继续运行。补建完成后可通过 `settings` 表的 `index_version = 1` 确认，业务结构版本 `schema_version` 保持为 3。

| 启动变量 | 设置 |
| --- | --- |
| `CARE_DB_DRIVER` | 设为 `mysql` 启用 MySQL。默认 `sqlite` 时按 `CARE_DB` 或本地默认路径运行。 |
| `CARE_MYSQL_DATABASE`、`CARE_MYSQL_USER`、`CARE_MYSQL_PASSWORD` | 专用库名和应用账号凭据。通过服务器环境注入密码。 |
| `CARE_MYSQL_SOCKET` | Linux 同机部署时填 MySQL socket 路径，例如 `/var/run/mysqld/mysqld.sock`。 |
| `CARE_MYSQL_HOST`、`CARE_MYSQL_PORT`、`CARE_MYSQL_CA_FILE` | TCP 连接的主机和端口默认 `127.0.0.1:3306`。配置 TLS 时填写可信 CA 文件路径，用证书对应的主机名连接。 |

安装依赖后运行 `npm start`。配置或数据库连接失败会停止启动。后续启动必须使用相同的环境标记。库内的体验数据与正式运营数据分开存放。

MySQL 集成回归使用独立测试账号。将 `CARE_TEST_MYSQL_URL` 指向测试实例且不带库名，授予该账号创建和删除 `ninghutong_integration_` 前缀临时库的权限。若使用私有 CA，另设 `CARE_TEST_MYSQL_CA`。运行 `npm test` 时会建临时库并自动清理。

### 备份及恢复演练

在装有 `mysql` 和 `mysqldump` 的机器上，从本目录运行。`CARE_MYSQL_OPTION_FILE` 指向包含 `[client]` 连接配置的文件。同机用 MySQL socket，Linux 上该文件设为仅持有人可访问，例如 `chmod 600`。备份账号对应用库使用只读权限，恢复账号的权限限定在另外创建的空库。

```bash
export CARE_MYSQL_OPTION_FILE=/etc/ninghutong/backup-client.cnf
export CARE_MYSQL_DATABASE=ninghutong_trial
npm run mysql:backup -- data/backups
```

命令会输出备份目录。数据库备份和校验清单要一起保存。备份含预约资料，副本应存放在只有运维人员能访问的位置，并留一份在服务器之外。数据库升级期间暂停备份。

```bash
export CARE_MYSQL_OPTION_FILE=/etc/ninghutong/restore-client.cnf
npm run mysql:restore -- data/backups/实际备份目录名 ninghutong_trial_recovery
```

先创建独立空库 `ninghutong_trial_recovery`。恢复前检查文件校验值，恢复后检查环境、版本、数据表、订单数量和登录会话。服务可连接恢复库，用原环境配置试查一笔已知订单并核对内容。账号及订单继续有效，用户需重新登录。为避免已撤权人员从旧备份恢复权限，管理端授权需要按当前名单重新登记。接回体验或正式流量前，先用独立地址验收恢复库。

运行备份恢复回归时，再设置 `CARE_TEST_MYSQL_OPTION_FILE` 指向隔离测试实例的客户端配置。该回归会真实备份、恢复和清理临时库。

## 代码入口

| 目录 | 内容 |
| --- | --- |
| `server` | Node HTTP 服务、SQLite 与 MySQL 持久化、身份及会话校验、预约、查单、管理查询 |
| `miniapp` | 微信小程序的患者端和管理端 |
| `web-admin` | 后台管理系统 |
| `tests` | 共用接口、重启持久化、分页、权限与重复提交回归 |

患者接口使用服务端发放的会话令牌，后台管理系统使用同源会话 Cookie。居家提交的字段为 `patient`、`selfCare`、`address`、`floor`、`contact`、`phone`、`note`，请求头须含 `Idempotency-Key`。其中 `selfCare` 只接受自理、半自理、不能自理。历史订单的空档位保持原样。同一身份用相同请求键和内容重试时返回原订单。

| 方法及路径 | 返回 |
| --- | --- |
| `GET /api/health`、`GET /api/config` | 连通状态、院名、热线和功能开关 |
| `POST /api/auth/local`、`POST /api/auth/admin` | 本机开发身份或后台会话 |
| `POST /api/auth/wechat` | 微信登录、患者首次登记及已授权值守人员的管理端会话 |
| `GET /api/auth/session`、`POST /api/auth/logout` | 检查或注销会话 |
| `POST /api/patient/orders` | 创建居家预约并返回订单 |
| `GET /api/patient/orders`、`GET /api/patient/orders/:id` | 本人订单分页及详情 |
| `GET /api/manage/orders`、`GET /api/manage/orders/:id` | 管理列表、搜索、筛选及详情 |
| `GET /api/manage/overview`、`GET /api/manage/recent` | 概况计数及最近三笔订单 |
| `POST /api/demo/patient/hospital-orders` | 本机演示专用，提交医院陪护并记录模拟付款结果 |
| `POST /api/demo/patient/orders/:id/refund` | 本机演示专用，登记本人模拟订单的退款申请 |

管理列表和患者列表每页最多六笔。小程序管理端用 `nextCursor` 请求下一批，加载期间如果有新单，仍按原来的位置接着读。后台列表电话用于搜索，完整号码在详情显示。字段校验失败返回对应字段错误，重复键与原内容不符返回冲突。服务端复查身份和订单归属。

## 定版对照

本机 [原型患者端](http://127.0.0.1:17862/demo/#patient)、[原型管理端](http://127.0.0.1:17862/demo/#mobile) 和 [原型后台](http://127.0.0.1:17862/demo/#desktop) 直接读取原 Demo 文件。后台实际入口复用原版的两份样式。小程序开发者工具中的实际预约走正式系统接口。按 [开发任务拆解的 DV 项](../开发任务拆解.md#客户定版-demo-逐屏拆解与验收) 对照页面，真实系统的订单与原型模拟数据各自独立。

## 体验版部署

在阿里云 Ubuntu 24.04 或 Alibaba Cloud Linux 3 主机上安装系统可用的 Node.js 24、MySQL 8.0.18 或更新的 MySQL 8，以及 Nginx。对外提供体验版时准备域名及有效的 HTTPS 证书。命令在项目的 `正式系统` 目录运行。

1. 用 `sudo mysql < deploy/experience-database.sql` 创建专用库和数据库账号。首次创建时将生成的数据库密码写入 `/etc/ninghutong/experience.env`。参照 `deploy/experience.env.example` 填写其余配置，文件属主为 root，权限设为 `600`。
2. 运行 `sudo bash deploy/experience.sh setup 域名 证书绝对路径 私钥绝对路径`，生成 HTTPS 反向代理和系统服务。使用 `mysqld.service` 的主机在 `setup` 命令末尾加 `mysqld.service`，并在环境文件中用 `CARE_MYSQL_SOCKET` 填写该主机的 MySQL socket。运行 `sudo bash deploy/experience.sh deploy trial-001` 安装并检查该版本。修改代码后使用新的版本号发布。
3. 运行 `node deploy/experience-tools.mjs probe https://体验版域名` 检查公网接口。运行 `node deploy/experience-tools.mjs miniapp https://体验版域名 新目录名` 生成独立小程序副本。配置微信后台的请求域名后，从开发者工具上传该副本并设置体验版。

替换已有版本前先备份 MySQL。可通过 `sudo bash deploy/experience.sh rollback trial-001` 切回已验证的程序版本。若数据库结构已升级且旧程序不兼容，先把备份恢复到独立数据库，用旧程序验证后，再按恢复结果调整体验服务的数据库配置。

### 备案期间验证服务器内部服务

创建体验库并填写管理员和数据库配置后，可以先运行 `sudo bash deploy/experience.sh setup-private mysqld.service` 和 `sudo bash deploy/experience.sh deploy-private trial-001`。使用 Ubuntu 的 `mysql.service` 时可省略服务名。该流程将应用绑定到 `127.0.0.1:17863`，可先验证后台和数据库。微信登录及居家预约要等服务器配置 AppSecret 后再验证。

运行 `node deploy/experience-tools.mjs probe-private http://127.0.0.1:17863 trial-001` 检查本机版本和微信配置状态。切到公网时，补齐 HTTPS 和微信配置，使用相同的 MySQL 服务名运行 `setup`，随后执行 `deploy` 和公网探针。

### 管理端授权

微信身份由服务器校验。管理端仅对已授权的账号签发会话，撤权会撤销该账号现有的管理端会话。真实值守人员名单确认后，在联调中核对该人员本人的微信身份和服务端返回的 `accountId`，再用服务端命令授权。小程序管理端页面路径是 `pages/manage/index`。

授权命令在当前体验版的发布目录运行。读取体验配置文件，并使用该服务对应的独立 MySQL 库：

```bash
sudo env CARE_MODE=production CARE_DB_DRIVER=mysql \
  CARE_MYSQL_DATABASE=ninghutong_experience CARE_MYSQL_USER=ninghutong_experience \
  CARE_MYSQL_SOCKET=/run/mysqld/mysqld.sock \
  node --env-file=/etc/ninghutong/experience.env scripts/manager-access.mjs list
```

查看账号标识用 `list`。授予或撤销权限时，将结尾的 `list` 换为 `grant` 或 `revoke`，后面填写已核对的账号标识。

## 正式接入条件

本机开发身份和固定测试账号仅用于本地。正式配置使用独立数据库及管理员凭据。

患者提交居家预约或打开我的订单时，小程序使用 `wx.login`。首次登录自动登记患者账号，同一微信账号登录后仍可查询自己的订单。表单联系电话继续由患者填写。微信密钥和微信会话密钥均不下发到小程序。

服务器同时配置 `CARE_WECHAT_APPID`、`CARE_WECHAT_APPSECRET` 后可联调患者登录和居家预约。体验版使用部署脚本打包带 HTTPS 接口地址的副本，并在微信公众平台登记对应请求域名。真实值守账号开通、手机号授权和历史订单关联按项目待确认编号处理。

### 微信支付和新单订阅消息

医院陪护使用护理公司商户号。启用前须确认正式计费规则及同意书，核对商户号和本小程序 AppID 的绑定，配置微信支付公钥、商户 API 证书序列号及私钥、APIv3 密钥和公网 HTTPS 回调。私钥由服务账号读取安全存储中的文件。填写 `deploy/experience.env.example` 中的支付配置，回调地址使用业务域名的 `/api/wechat/pay/notify`。同意书 JSON 沿用 `hospitalAgreement` 的字段结构，使用独立于联调协议的版本号。配置齐全后再启用 `CARE_WECHAT_PAY_ENABLED=1`。

医院订单以服务器保存的预付金额申请微信收银台。服务端以微信验签回调或查单确认付款，验证订单、付款人及金额后，仅入账一次。当前联调流程中，未确认到账的支付尝试可从原患者端处理上笔付款，确认到账后才进入三端订单列表。实际退款流程按 C06 另行联调。

值守提醒在居家预约保存成功和医院陪护确认到账时分别入队。通过 `CARE_WECHAT_NOTICE_FILE` 配置订阅消息，文件填写 `recipientOpenids`、`miniprogramState` 及 `templates.home`、`templates.hospital`。每个模板填写 `id` 和 `fields`，字段映射按实际模板选用 `serviceType`、`occurredAt`、`summary` 和 `orderReference`。接收账号须取得管理端授权，并在新单提醒中主动订阅。一次性模板每次允许一次发送，是否支持长期订阅以微信后台模板为准。网络中断导致送达结果无法确认时，队列记录待核实，避免自动重复发送。

本地联调使用替身微信接口，运行 `node --test server/wechat-integration.test.mjs server/wechat-pay.test.mjs server/wechat-order-notices.test.mjs`。实际付款及真机消息送达须在获准的 HTTPS 联调环境验证。
