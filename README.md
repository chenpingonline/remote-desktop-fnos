<div align="center">

<img src="packaging/remote-desktop/ICON_256.PNG" alt="远程桌面应用图标" width="112" />

# 远程桌面 for fnOS

**在浏览器中使用 Windows RDP 和 VNC 远程桌面**

把常用电脑保存为连接，在多个桌面间切换、复制粘贴内容，或在连接前唤醒局域网设备。

[![最新版本](https://img.shields.io/github/v/release/chenpingonline/remote-desktop-fnos?display_name=tag)](https://github.com/chenpingonline/remote-desktop-fnos/releases/latest)
[![下载量](https://img.shields.io/github/downloads/chenpingonline/remote-desktop-fnos/total)](https://github.com/chenpingonline/remote-desktop-fnos/releases)

[下载安装包](https://github.com/chenpingonline/remote-desktop-fnos/releases/latest) · [更新日志](CHANGELOG.md) · [兼容性说明](docs/COMPATIBILITY.md) · [问题反馈](https://github.com/chenpingonline/remote-desktop-fnos/issues)

</div>

![“我的连接”界面示例，可查看设备连通状态、收藏连接或唤醒设备](docs/images/connections.png)

## 安装与首次连接

从上方“下载安装包”进入 GitHub Releases，按 **NAS 的处理器架构**选择 FPK。安装包内置桌面引擎，无需在 NAS 上另外安装 Docker、Java 或 Node.js。

| NAS 处理器 | 安装包文件名 |
| --- | --- |
| Intel 或 AMD 64 位（x86_64） | `remote-desktop-<版本>-x86.fpk` |
| ARM 64 位（ARM64） | `remote-desktop-<版本>-arm.fpk` |

1. 在飞牛「应用中心 → 手动安装」中选择下载的 FPK。升级已有安装时，选择对应架构的新版 FPK 即可。每个包都附有同名的 `.sha256` 校验文件。
2. 在目标电脑上启用 **Windows 远程桌面（RDP）** 或 **VNC 服务**，并确认 NAS 能访问该电脑的服务端口。
3. 打开「远程桌面 → 我的连接 → 新建连接」，选择协议，填写名称、主机地址和端口。如果目标 VNC 服务允许免认证，在「认证方式」中选择「无密码」后保存。
4. 在连接卡片上点击「连接」，按提示选择凭据或输入登录信息。RDP 由 FreeRDP 自动协商。首次遇到自签名证书时，核对指纹后可保存信任。旧式 RDP 无法校验对端身份时，每次连接都需单独确认。

Windows 本地账户使用空密码时，RDP 连接只需填写用户名。目标 Windows 须允许该账户以空密码远程登录，默认策略会拒绝此类登录。

## 主要功能

| 功能 | 使用方式 |
| --- | --- |
| 多桌面切换 | 在不同标签页中操作多台电脑，可缩放、全屏、发送特殊按键或重新连接。点击图钉可取消固定工具栏，移到或轻点顶部中央重新展开，浮动时不会改变远程分辨率。 |
| 连接与凭据管理 | 分组、收藏和搜索常用连接，查看端口状态、延迟和会话记录。每位用户管理自己的连接，保存的凭据使用 AES-256-GCM 加密。 |
| RDP 声音 | 在浏览器里播放远端 Windows 的声音。如果浏览器限制自动播放，连接后点击一次远程桌面即可。 |
| 显示与画质 | RDP 支持自动、预设或自定义分辨率。单屏始终启用 HiDPI，按本机屏幕像素密度调整显示。双屏布局使用两个并排的 1920 × 1080 逻辑屏幕，可在工具栏切换屏幕，或在会话设置中分别打开两个可操作的浏览器窗口。RDP 可调色深和 GFX，VNC 可调 JPEG 画质和压缩级别（需远端支持相关编码）。两个协议的帧率上限均可选自动、15、30、60、120 帧/秒或不限制，重连后生效。 |
| 下载到本机 | 启用 RDP 文件剪贴板后，在远程电脑复制文件或文件夹，打开「文件传输 → 下载文件」。文件夹可下载为 ZIP，支持本地目录访问的浏览器也可直接「保存文件夹」。 |
| 断点续传 | 上传中断后，点「继续」并重新选择原文件或文件夹。未完成的上传保留 24 小时，应用重启会清空上传列表。下载内容完整暂存到飞牛后可在 24 小时内续传，文件和 ZIP 可通过支持续传的浏览器恢复下载。再次保存到同一目录会跳过已校验的文件。 |
| 磁盘映射 | 管理员可在 RDP「会话设置 → 磁盘映射」中点「授权目录」选择飞牛文件夹。用户只能选择管理员已授权且自己可读的目录。重连后，在「此电脑」中查看文件。映射默认关闭，选定或切换目录后默认为只读。开启「允许写入和删除」后，远程电脑可在你的权限范围内直接修改原文件。仅通过飞牛桌面连接时挂载。 |
| 剪贴板共享 | 在本机与远程桌面之间复制粘贴文本。开启 RDP 文件剪贴板后，可把本机文件或文件夹拖入远程画面，或用粘贴快捷键放入当前 Windows 桌面或文件夹。请先点选目标位置，鼠标松开时不会自动打开文件夹。上传时可以继续操作当前桌面，文件会粘贴到完成时的活动位置。切换窗口或会话后，回到原桌面再次粘贴同一批文件，或点「粘贴已传文件」。也支持在两个启用了文件剪贴板的 Windows 会话间复制文件或文件夹。每批最多 64 个顶层项目，含子目录和文件共 512 项，合计不超过 2 GiB。 |
| 上传文件 | 在管理页或「文件传输 → 上传文件」选择文件、文件夹或拖入面板即可暂存。拖入远程画面、本机或跨桌面粘贴也会保留在同一列表。多选的文件按批保存，重复上传同名、同顺序、内容一致的本机文件时复用已有批次。切换到任一启用了文件剪贴板的 Windows 桌面，打开「文件传输 → 上传文件」，将文件拖到桌面或已打开文件夹的空白处松开。键盘可聚焦文件后按回车发送到当前窗口。文件按用户隔离，可重复粘贴或手动移除。在「上传文件 → 设置」可按账号调整单文件上限、总容量、文件数量和保留时间。默认单文件最大 2 GiB、总容量 4 GiB、最多 64 个顶层项目，以上三项可调低。保留时间默认 24 小时，可设为 1–720 小时。新设置仅对之后上传的文件生效。应用重启时清空文件，保留设置。 |
| 局域网唤醒 | 填写设备的 MAC 地址后，可从连接卡片或「网络唤醒」页面发送唤醒指令。广播地址默认由 NAS 选择。 |

### 连接与兼容性

- **系统要求**：飞牛统一网关需要 fnOS 1.1.3100 或更高版本。磁盘映射需要 fnOS 1.2.0401 或更高版本。旧版系统保留已保存的目录，连接时跳过挂载。
- **网络路径**：浏览器通过飞牛统一网关访问应用，由 NAS 上的桌面引擎连接目标电脑。应用使用普通应用账号运行，通过私有 Unix Socket 通信，无需为应用另开公网端口。
- **独立远程登录**：管理员可在「设置 → 远程登录」填写监听端口、账号和密码并启用。同一端口支持 HTTP 和 HTTPS，登录后可使用该管理员工作区的连接和凭据。入口默认关闭。HTTP 直连会明文传输登录信息。使用 HTTPS 反向代理时，可将上游指向 `http://NAS地址:端口`，保留浏览器访问的 Host（含非默认端口），由代理覆盖设置 `X-Forwarded-Proto: https` 并转发 WebSocket。修改设置或关闭入口会断开已登录的远程设备。
- **连接排查**：卡片显示“端口可达”表示 NAS 可以建立 TCP 连接。若仍然无法进入桌面，RDP 请检查账号权限、凭据和证书。VNC 请确认连接的认证方式与服务端一致。仅提供 Apple Remote Desktop 账号认证的设备需要调整认证方式。
- **验证范围**：x86 fnOS 真机已有原位升级与网关访问记录，两种架构的安装包均已在隔离 Linux 环境中验证。ARM64 fnOS 真机安装、真实 Windows RDP 和 macOS VNC 登录仍待验证。详见[验证记录](docs/TEST-RESULTS.md)和[兼容性说明](docs/COMPATIBILITY.md)。

## 升级、卸载与备份

升级时，应用先停止服务并备份数据库和配套主密钥。卸载向导默认保留数据，在**原存储空间**重装后可继续使用原有连接和凭据。选择“永久删除”会一并清除配置、数据库、日志和应用内备份。

<details>
<summary>手动备份与恢复</summary>

在 fnOS 应用目录中，`TRIM_PKGETC` 保存配置和主密钥，`TRIM_PKGVAR` 保存数据库、日志和应用内备份，`TRIM_APPDEST` 是程序目录。需要在卸载后保留独立备份时，先停止应用，使用一个位于应用目录之外的新私有目录作为备份目标：

```bash
"$TRIM_APPDEST/bin/remote-desktop" \
  --data "$TRIM_PKGVAR" \
  --key "$TRIM_PKGETC/master.key" \
  --backup /path/to/new/private-backup
```

恢复前停止应用并备份当前数据。从同一份备份恢复 `app.db` 到数据目录、`master.key` 到配置目录，确认文件属主及私有权限正确，清理旧数据库遗留的 WAL / SHM 文件后再启动。回滚程序版本时也要使用匹配的数据与密钥。

</details>

## 本地开发与打包

开发环境使用 Go（版本见 [go.mod](go.mod)）和 Node.js 22+。在仓库根目录启动本地开发服务：

```bash
export RD_DEV_TOKEN="$(openssl rand -hex 32)"
./scripts/dev.sh
```

在浏览器打开 `http://127.0.0.1:18080/app/remote-desktop/`，输入同一终端中的 `RD_DEV_TOKEN`。开发服务仅监听回环地址，数据保存在 `.data`。测试真实桌面连接时，还需在本机运行 guacd，默认地址为 `127.0.0.1:14822`。

构建 FPK 还需要 Docker 和 fnpack 1.2.3。版本取自[应用 manifest](packaging/remote-desktop/manifest)，安装包和 SHA-256 校验文件输出到 `dist/`：

```bash
./scripts/build.sh amd64
./scripts/build.sh arm64
```

<details>
<summary>运行测试</summary>

```bash
go test -race ./...
go vet ./...
npm --prefix web ci
npm --prefix web run build
python3 scripts/test-relay-ui.py
```

最后一项需要 Playwright Chromium，使用独立的本地数据、Go 服务和模拟桌面协议检查浏览器操作流程。

</details>

项目使用 Go、Vue 3 和 Apache Guacamole。第三方组件的版本、来源和许可证见[依赖说明](docs/DEPENDENCIES.md)。参与开发可参阅[需求与设计](doc/fnos_remote_desktop_development_v1.0.md)、[前端开发说明](web/README.md)、[前端迁移记录](docs/FRONTEND_MIGRATION.md)和[桌面缩放说明](docs/display-scaling.md)。
