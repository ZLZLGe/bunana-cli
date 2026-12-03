# BuNaNa CLI

在网关的「密钥」页点「一键配置 CLI」，复制命令到终端。浏览器会打开本机控制台。每张工具卡都能单独选模型、接入、测试和恢复。每次模型测试会发送一个简短请求。预览使用本机测试上游。

## 本地试用

需要 Node.js 18.18 或更高版本和 npm。预览网页使用已审核网关的本地实例。测试账号为 `preview`，密码由本地预览提供。复制的命令固定从当前回环地址下载对应版本的安装包。预览配置在用户家目录的 `.bunana-preview/<网页端口>/` 中。首次访问控制台请使用终端给出的完整链接，有效期一分钟。终端输入 `o` 并回车可重新打开。关闭服务后工具配置会继续生效。

已安装本地包时可运行下列命令，将 `端口` 替换为预览网页的端口。普通网关的命令省略 `--local-preview`。工具名称为 `claude`、`codex`、`gemini`、`opencode`。

```sh
bunana --local-preview=http://127.0.0.1:端口 status
bunana --local-preview=http://127.0.0.1:端口 --terminal
bunana --local-preview=http://127.0.0.1:端口 doctor
bunana --local-preview=http://127.0.0.1:端口 restore codex
bunana --local-preview=http://127.0.0.1:端口 logout --restore
```

`restore` 遇到手动修改会列出冲突，可以在网页逐项选择，也可用 `--keep` 或 `--replace`。整文件恢复使用 `restore 工具 --snapshot=baseline` 或某次快照编号，会先备份当前文件。会话与包含凭据的备份只保存在当前用户的私有目录。更换分组会影响同一把 Key 的其他调用。

早期试用版的快照若使用了相对配置路径，整份恢复该旧快照时，请用 `--snapshot-dir=原项目的绝对路径` 指定所属项目。新快照会自动记录完整位置。

## 本地构建和验收

```sh
npm ci
npm test
npm run bundle:local
npm run preview:build -- ../bananacode-gateway-cli-setup
npm run preview:serve
```

`artifacts/bunana-0.1.0.tgz` 包含命令、网页与解析器，运行时无需额外安装库。预览构建从本地网关仓库导出已审核的网页，在隔离副本中替换命令的安装来源；依赖使用该网关已安装的 `web/node_modules`。生产网关接口没有依赖 Git 提交号。兼容的网关升级后可延用配对和工具配置。

在仅含 `preview` 和 `previewroot` 的本地预览网关数据库上运行 `python3 preview/seed.py <测试数据库路径>`，重启本地网关以加载测试路由，并启动 `node preview/upstream.mjs`。预览默认使用网页 41325、网关 41326、测试上游 41327。已有上述实例时直接运行 `node preview/acceptance.mjs`。该脚本需要本机 Chrome，使用全新的浏览器配置、临时家目录及测试账号，从网页复制命令后走完整流程。
