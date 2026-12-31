# LanShare P2P · 局域网快传

给 OpenWrt 路由器用的**实时点对点传输服务**：所有设备打开同一个 Web 页面，页面实时显示在线设备；发送端选择文件或文本、点选接收端，接收端确认后，双方浏览器通过 **WebRTC DataChannel 直接传输**。

路由器只做三件事：提供页面、维护实时 WebSocket 信令、保存极小的传输请求元数据（内存中）。**文件字节和文本内容从不经过路由器，也不写入路由器存储。**

![发送端界面](docs/sender.png)

## 特点

- **真正的点对点**：文件/文本走浏览器之间的 WebRTC DataChannel，建立后不再经过路由器。
- **路由器不存文件**：服务端代码没有任何文件上传/落盘接口；大文件不占路由器内存、闪存或带宽（仅极小的信令）。
- **实时，不轮询**：一条 WebSocket 长连接负责在线状态、请求、确认、SDP/ICE 交换；没有定时 HTTP 轮询。
- **接收端确认**：发送端选中接收端后发出请求，接收端点“接受”后才开始建立直连和传输；可“拒绝”，发送端可取消。
- **传输进度与流控**：带确认窗口和接收端反压，不会把整个文件一次性读入发送端内存。
- **两种保存方式**：
  - 桌面版 Chrome / Edge：接收前可选择保存位置，边收边写入本地磁盘（File System Access API）。
  - 其他浏览器：在接收设备内存中组装，完成后自动触发下载，并提供“保存文件”按钮；大文件受接收设备内存限制。
  - 手机浏览器（包括暴露了 `showSaveFilePicker` 的 Chrome for Android）统一走“完成后下载”，避免移动端保存位置选择器被浏览器静默拒绝导致点击“接受”无反应。桌面端若原生保存选择器无法打开，也可用卡片上的“直接接收下载”兜底。
- **文本消息**：标题 + 多行文本，点对点发送；接收后可复制或保存为 `.txt`。
- **零额外依赖**：单个静态 Go 二进制，不需要在路由器安装 Python、Node、Docker 或任何运行库；界面资源已内嵌。
- **自带 HTTPS**：首次启动自动生成本地 CA 和服务器证书，满足浏览器对 WebRTC 安全上下文的要求；无需外网、无 CDN、无遥测、无 STUN/TURN 服务器。
- **适合弱路由器**：空闲常驻内存实测约 7–9 MB（amd64 Linux 构建，WSL 环境），无常驻文件缓存；只处理信令。
- **快捷管理命令 `lans`**：安装后在 SSH 里输入 `lans` 即可进入交互菜单（风格类似 ShellCrash 的 `crash` 菜单），也可以直接 `lans status`、`lans url`、`lans log`、`lans port 9443` 等。

## 工作原理

```text
发送端浏览器  ── WSS 信令（很小） ──►  OpenWrt 上的 lanshare  ◄── WSS 信令 ──  接收端浏览器
      │                                                                              ▲
      └──────────────── WebRTC DataChannel（DTLS 加密，文件/文本字节）───────────────┘
                           点对点直连，不经过路由器进程
```

路由器上的 `lanshare` 进程只保存类似 `{id, from, to, kind, name, size, state}` 的请求记录，全部在内存里，重启即清空。没有大文件、没有文本正文、没有磁盘缓存。

## 资源要求

- 可用内存：建议至少 **32 MB 总内存**（实际占用取决于架构、连接数和系统，空闲约 7–9 MB RSS；连接较多时通常 10–20 MB）。
- 可用闪存（overlay）：约 **7 MB**（单个二进制实测约 5.6–6.5 MB，另加几十 KB 的 `lans` 脚本、配置和证书）。可用 `df -h /overlay` 查看。空间非常紧的路由器请先确认，必要时使用 extroot。
- 内核：Linux 3.2+（Go 1.23 静态构建）；建议 OpenWrt 18.06 及以上，推荐 21.02/22.03/23.05/24.10/25.12。
- 路由器不需要公网，不需要安装任何软件包。

> 这是一款为了实时信令而常驻的二进制服务。若路由器闪存不足以容纳约 6 MB 的二进制，无法直接安装；请不要强行安装到 `/tmp` 当作长期方案（重启会丢，且占用内存）。

## 选择安装包

`release/` 中为每种 OpenWrt CPU 架构准备了一个小压缩包，只需下载与路由器匹配的一个：

| 压缩包 | 适用架构 | 常见 `DISTRIB_ARCH` / 说明 |
| --- | --- | --- |
| `lanshare-amd64.tar.gz` | x86_64 | `x86_64`，软路由、x86 虚拟机、NAS 中的 OpenWrt |
| `lanshare-386.tar.gz` | 32 位 x86 | `i386_*`、`i486_*`、`i686_*` |
| `lanshare-arm64.tar.gz` | AArch64 / ARM64 | `aarch64_*`，Cortex-A53/A72 等现代路由器 |
| `lanshare-armv7.tar.gz` | 32 位 ARMv7 | `arm_cortex-a7_*`、`arm_cortex-a9_*`、`arm_cortex-a15_*`、`uname -m` 为 `armv7l` |
| `lanshare-armv5.tar.gz` | 较老的 32 位 ARM | `arm_arm1176*`、`arm_arm926*`、`arm_arm1136*`、`uname -m` 为 `armv6l`/`armv5tel`；比 armv7 慢，但兼容性更好 |
| `lanshare-mipsel.tar.gz` | 小端 MIPS（softfloat） | `mipsel_24kc`、`mipsel_74kc`、`mipsel_1004kc` 等；MT7620/MT7621、Lantiq 等 |
| `lanshare-mips.tar.gz` | 大端 MIPS（softfloat） | `mips_24kc`、`mips_74kc` 等；ath79 / AR71xx 等 |
| `lanshare-riscv64.tar.gz` | RISC-V 64 | `riscv64_*` |

压缩包每个约 2.2–2.6 MB；解压安装后只保留对应架构的一个二进制（约 5.6–6.5 MB），其余文件不需要留在路由器上。
每个压缩包的 SHA-256 校验值在 `release/SHA256SUMS` 中，可用 `sha256sum -c SHA256SUMS` 核对。

例如：`DISTRIB_TARGET='ramips/mt7621'`、`DISTRIB_ARCH='mipsel_24kc'` 的路由器（OpenWrt 25.12 中 `apk --print-arch` 可能只显示 `mipsel`）应选择 `lanshare-mipsel.tar.gz`。

在路由器上确认架构：

```sh
grep -E '^DISTRIB_(ARCH|TARGET|RELEASE)=' /etc/openwrt_release
uname -m
apk --print-arch 2>/dev/null            # OpenWrt 25.12+ 使用 apk
opkg print-architecture 2>/dev/null     # 旧版 OpenWrt（23.05/24.10 及更早）
```

注意：MIPS 小端机器上 `uname -m` 往往也只显示 `mips`，此时以 `DISTRIB_ARCH` 中的 `mipsel_` 为准（`apk --print-arch` 可能只显示 `mipsel`）。ARM 机器若 `DISTRIB_ARCH` 是 `arm_cortex-a7_*` 等用 `armv7`；若是 `arm_arm1176*`/`arm_arm926*` 用 `armv5`。拿不准就把 `DISTRIB_ARCH`、`uname -m` 和 `apk --print-arch` 的输出发给开发者确认。

## 部署到 OpenWrt

下面以最常见的 `mipsel` 为例，把文件名换成你选择的架构包即可。

**1. 从电脑上传压缩包（在电脑的终端执行）**

```sh
scp .\release\lanshare-mipsel.tar.gz root@192.168.1.1:/tmp/
```

（Linux/macOS 用 `scp release/lanshare-mipsel.tar.gz root@192.168.1.1:/tmp/`；也可以使用 WinSCP 等工具上传。）

**2. 登录路由器并安装**

```sh
ssh root@192.168.1.1
cd /tmp
tar -xzf lanshare-mipsel.tar.gz
cd lanshare-mipsel
sh install.sh
```

安装脚本会复制二进制、procd 启动脚本和 `lans` 管理命令，生成 `/etc/lanshare.conf`，启用并启动服务。安装完成后浏览器打开：

```text
https://192.168.1.1:8443/
```

（把 IP 换成你的路由器 LAN IP；安装脚本也会打印检测到的地址。）

> **关于 HTTPS 证书**：首次访问会显示“连接不是私密连接/证书不受信任”。这是因为路由器使用自签证书，不是加密有问题。点“高级 → 继续访问”即可，随后页面就是安全上下文，WebRTC 和剪贴板等功能可正常使用。如果想去掉警告，把路由器上的 `/etc/lanshare/tls/ca.pem` 安装到各设备的“受信任的根证书”中（可选，见下文）。
>
> 已在 Chrome 中实际验证：点击“继续访问”后，`window.isSecureContext` 为 `true`，`RTCPeerConnection` 和 `showSaveFilePicker` API 均可用。

**3. 清理安装包**

安装完成后下载的压缩包和解压目录可以删除（二进制已复制到 `/usr/sbin/lanshare`，管理命令在 `/usr/bin/lans`）：

```sh
cd /tmp
rm -rf lanshare-mipsel lanshare-mipsel.tar.gz
```

## 管理命令 `lans`

安装后在路由器 SSH 里直接输入：

```sh
lans
```

会进入交互式管理菜单，按数字选择：

```text
  1) 查看详细状态
  2) 显示访问地址 / 扫码二维码
  3) 查看实时日志
  4) 重启服务
  5) 停止服务
  6) 启动服务
  7) 查看配置
  8) 修改监听端口
  9) 查看证书信息
 10) 切换开机自启
  0) 退出
```

也可以直接使用子命令，适合脚本或快速查看：

| 命令 | 作用 |
| --- | --- |
| `lans status` 或 `lans info` | 服务状态、开机自启、访问地址、监听地址、在线设备数、信令连接数、待确认/已接受记录数、进程内存、可用内存、overlay 剩余空间 |
| `lans url` 或 `lans qr` | 打印访问地址；如果安装了 `qrencode`，同时显示手机扫码二维码（`apk add qrencode`） |
| `lans log [行数]` | 查看 `logread` 中与 lanshare 相关的日志，默认 40 行 |
| `lans restart` / `lans start` / `lans stop` | 服务操作，并检查进程是否真的起来 |
| `lans enable` / `lans disable` | 启用/禁用开机自启 |
| `lans config` | 打印 `/etc/lanshare.conf` |
| `lans port 9443` | 修改监听端口、保留原监听地址和参数、自动重启并打印新地址 |
| `lans cert` 或 `lans ca` | 查看证书路径、CA、有效期、SHA-256 指纹和 SAN（需要 openssl；没有时仍显示文件路径） |
| `lans version` / `lans help` | 版本与帮助 |

`lans status` 示例（实际数值随系统变化）：

```text
LanShare P2P 状态
  服务状态 : 运行中（PID 2345）
  开机自启 : 已启用
  访问地址 : https://192.168.20.1:8443/
  监听地址 : 0.0.0.0:8443
  在线设备 : 1 台   信令连接 : 1
  待确认   : 0 个   已接受记录 : 0 个
  进程内存 : 8.2 MB
  可用内存 : 114.6 MB   overlay 可用 : 75.4 MB
  证书目录 : /etc/lanshare/tls
  快捷菜单 : 输入 lans 回车；全部命令见 lans help
```

在线设备实时统计来自 `lans` 通过本机 HTTPS 访问 `/healthz`（无文件内容，只有数字）；如果系统没有 `curl`、`uclient-fetch` 或 `wget` 等 HTTPS 客户端，状态页仍会显示基础信息，只是统计行会提示暂时读取不到。OpenWrt 默认通常带有 `uclient-fetch`。

## 使用流程

1. 两台设备连接同一个 Wi‑Fi/LAN，各自用浏览器打开 `https://<路由器IP>:8443/`。稍等 1 秒，双方会实时出现在“在线设备”列表里。
2. 可点击右上角本机名称改名（例如“书房电脑”“口袋手机”），名称会立即同步给其他在线设备。
3. 发送端点选目标设备 → 选择“文件”或“文本” → 点发送。此时接收端会立刻弹出“待我确认”，发送端显示“等待确认”。
4. 接收端点 **接受**：
   - 文件：桌面版 Chrome/Edge 可以立即选择保存位置并直接写入；其他浏览器会进入接收状态，完成后生成下载。
   - 文本：接受后双方建立直连，文本出现在接收端的“我收到的”卡片里，可复制或保存为 `.txt`。
5. 建立直连后卡片上会显示实时百分比与进度条。接收端在文件接收期间请保持页面打开；发送端也要保持页面打开，直到接收完成。
6. 接收端可以 **拒绝**；发送端可在待确认时 **取消请求**，或在传输中取消。传输完成后记录只保留在当前页面，刷新即消失。

![接收端界面](docs/receiver.png)

移动端（窄屏）会自动改为上下排列：

<img src="docs/mobile.png" alt="移动端界面" width="320">

## 首次访问时的证书处理

自动生成的证书由 `lanshare` 自己创建，有效期固定为 2020–2040 年（因此路由器时钟不准也不会导致证书过期），SAN 包含当前所有网卡 IP、主机名和 `localhost`。

- 最简单：每台设备首次访问时选择“继续访问/高级 → 继续访问”。
- 想去掉警告（可选）：
  1. 把路由器的 `/etc/lanshare/tls/ca.pem` 复制到你的设备；
  2. 将 `ca.pem` 安装为“受信任的根证书/受信任的 CA”：
     - Windows：双击证书 → 安装证书 → 本地计算机 → 将所有的证书都放入下列存储 → 受信任的根证书颁发机构。
     - macOS：双击加入“钥匙串访问”，在“系统”钥匙串中设为“始终信任”。
     - Android：设置 → 安全 → 加密与凭据 → 安装证书 → CA 证书。
     - iOS：安装描述文件后，在“设置 → 通用 → 关于本机 → 证书信任设置”中启用完全信任。
  3. 重新打开页面。

如果路由器 LAN IP 改变，服务重启时会用同一个本地 CA 自动补发包含新 IP 的服务器证书；已经信任 CA 的设备仍然信任。不要删除 `/etc/lanshare/tls/ca-key.pem`（它是本地 CA 私钥，权限为 600）。

## 配置

配置文件：`/etc/lanshare.conf`（安装脚本生成；默认值为例子）：

```sh
LANSHARE_LISTEN=0.0.0.0:8443
LANSHARE_CERT_DIR=/etc/lanshare/tls
LANSHARE_EXTRA_ARGS=""
```

修改后重启服务生效；也可以直接用 `lans port 9443` 修改端口，或 `lans config` 查看配置：

```sh
/etc/init.d/lanshare restart
```

`LANSHARE_EXTRA_ARGS` 会按空格拆分成参数追加给二进制，支持的可选参数：

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `-grace 8s` | `6s` | 设备 WebSocket 断开后的宽限期；宽限期内同一页面重连会保留待确认请求和传输。调大能容忍更差的 Wi-Fi，但设备离线状态会晚一点显示。 |
| `-offer-ttl 15m` | `10m` | 待确认请求的最长等待时间，超时自动取消并通知双方。 |
| `-accepted-ttl 24h` | `24h` | 已接受请求记录的安全清理时间（不涉及文件，只清理元数据）。 |
| `-max-conns 48` | `64` | 最大同时 WebSocket 连接数。 |
| `-cert-dir /path` | `/etc/lanshare/tls` | 自动证书目录。 |
| `-cert /path/cert.pem -key /path/key.pem` | 无 | 使用你自己的证书（例如内部 CA 签发），同时提供 `-cert` 和 `-key`。 |

示例：

```sh
# 只监听 LAN 地址，并稍微放宽重连宽限期
LANSHARE_LISTEN=192.168.1.1:8443
LANSHARE_EXTRA_ARGS="-grace 8s -offer-ttl 15m"
```

> 不要用 `-tls=false` 对外提供服务：现代浏览器通常要求 HTTPS 安全上下文才允许 WebRTC；安装脚本也不会生成这种配置。

其他命令：

```sh
/etc/init.d/lanshare enable    # 开机自启
/etc/init.d/lanshare disable
/etc/init.d/lanshare start
/etc/init.d/lanshare stop
/etc/init.d/lanshare restart
logread -e lanshare             # 查看日志
```

## 限制与边界

- 每次只能发给**一个**接收端、一次发送一个文件或一条文本；不支持一个请求发给多人。
- 单文件上限 100 GB（路由器不存文件；实际受接收设备磁盘/内存限制）；文本上限 1 MB；标题最多 80 字符；文件名最多 255 字符；设备名最多 32 字符（安装后的页面输入框限制为 24 个字符）。
- **两台设备必须能直接互访**：需要在同一 LAN/VLAN；AP 隔离/客户端隔离、访客网络隔离、不同 VLAN 都会导致 WebRTC 直连失败。若网络禁用了 mDNS/组播，浏览器的主机候选（`.local`）可能无法解析，也会失败。
- 不支持断点续传：连接中断后本次传输作废，需要重新发送。
- 手机浏览器和非 Chrome/Edge 桌面浏览器没有可靠的 File System Access 保存流程，接收文件会缓存在接收设备内存中，完成后下载；超大文件在手机/平板上可能因内存不足失败。传输大文件请优先使用桌面版 Chrome/Edge，或先确认接收设备内存充足。
- 页面刷新会清空当前页面的传输记录（未完成的请求在刷新后由服务端清理）。服务重启会清空所有请求记录。
- 浏览器后台标签页可能被系统节流/冻结；传输期间请保持页面处于前台。
- 不保存聊天/传输历史；没有账号和登录。

## 安全说明

- 本服务面向**可信局域网**，没有登录口令。同一局域网内能打开页面的设备都可以看到在线名称并发起请求；请求仍需要接收端点击“接受”后才会建立连接。不要把 8443 端口暴露到 WAN 或公网。
- 页面与信令使用 WSS（自签证书）；WebRTC DataChannel 使用 DTLS 加密。文件内容不经过路由器存储或转发。
- WebSocket 握手检查 `Origin` 与 `Host` 同源，防止跨站页面直接连入信令。
- 文件名/标题/文本在界面中通过 `textContent` 渲染；文件内容不进入页面 HTML/静态资源路径；静态资源带严格 CSP、`nosniff`、`no-store` 等响应头。
- 安装脚本与二进制均可审查，服务不需要公网访问。

## 常见问题

**页面打不开 / 连接被拒绝**

- 确认地址是 `https://` 而不是 `http://`，端口是 8443（或你在配置里改的端口）。
- 确认服务在运行：`lans status`、`ps | grep lanshare`，以及 `lans log`。
- 确认选择了正确的架构包：`DISTRIB_ARCH`、`uname -m`、`apk --print-arch`，以及启动日志里是否有 `exec format error`。如果二进制架构不对，重新下载对应架构包并运行 `sh install.sh` 即可。
- 端口被占用时用 `lans port <新端口>`，或修改 `/etc/lanshare.conf` 里的 `LANSHARE_LISTEN` 后重启服务。

**两端都显示在线，但一直卡在“正在建立点对点直连…”**

- 两台设备是否在同一 Wi‑Fi/LAN，且没有 AP 隔离、访客网络隔离或 VLAN 隔离？请先用手机/电脑互相 `ping` 对方 IP。
- 某些路由器/企业 Wi‑Fi 会屏蔽 mDNS（组播）或客户端互访；这种情况下浏览器无法完成无 STUN 的点对点直连。本服务故意不把文件经路由器中转；可调整无线设置关闭 AP 隔离/允许组播，或换用普通家庭 SSID。
- 确认浏览器是较新的 Chrome/Edge/Firefox/Safari，并且页面地址栏显示为 HTTPS 安全连接（点继续访问后刷新一次再试）。

**怎么确定文件真的没经过路由器？**

- 可以查看进程网络流量或抓包：建立连接后传输期间，路由器只有很小的 WSS 信令帧（SDP/ICE 和确认），文件数据由两个浏览器直接互传。路由器的磁盘上也不会有上传目录或临时文件，服务代码中没有任何接收文件内容的接口。
- 在 Chrome 打开 `chrome://webrtc-internals`（或 `edge://webrtc-internals`），选中对应连接可看到 DataChannel 的 `bytesSent/bytesReceived`，以及 ICE 候选。 

**手机接收大文件失败 / 页面崩溃**

- 多数手机浏览器不支持 File System Access API，文件先进入手机内存。请改用桌面版 Chrome/Edge（可以边收边写盘），或把文件拆小后发送。

**证书警告每次出现**

- 这是自签证书的正常现象。按“首次访问时的证书处理”把 `ca.pem` 安装为受信任根证书即可。

**请求一直没人处理，后来消失了**

- 待确认请求默认 10 分钟后自动过期，双方会收到实时通知/卡片变为“请求已超时”。

**路由器可用闪存不足**

- `df -h /overlay` 查看可用空间；二进制约 6 MB。闪存不足时请勿把二进制放在 `/tmp` 长期运行（会占内存且重启丢失），可以考虑 extroot 或改用更大闪存的设备。

## 卸载

在解压目录里运行：

```sh
sh uninstall.sh
```

它会停止并禁用服务，删除 `/etc/init.d/lanshare`、`/usr/sbin/lanshare`、`/usr/bin/lans`、`/etc/lanshare.conf` 和 `/etc/lanshare`（包含自动生成的证书）。若你通过额外参数使用了 `/etc/lanshare` 之外的自定义证书目录，脚本不会替你删除，请自行处理。卸载后路由器上不保留任何上传文件（本来就没有）。

## 安装包内容

每个 `lanshare-<arch>.tar.gz` 解压后包含：

```text
lanshare-<arch>/
├── ARCH              # 架构说明
├── README.md         # 本文件
├── install.sh        # OpenWrt 安装脚本
├── uninstall.sh      # 卸载脚本
├── lanshare          # 静态可执行文件（已内嵌网页）
├── lanshare.init     # procd 启动脚本
└── lans              # 快捷管理命令（交互菜单 + 子命令）
```

## 开发与验证

源码结构：

```text
main.go / hub.go / ws.go / cert.go    Go 服务端（仅标准库）
web/                                  内嵌网页（index.html / app.js / style.css / favicon.svg）
files/                                OpenWrt init 脚本、安装/卸载脚本、lans 管理命令
tests/                                协议测试、真实浏览器端到端测试、安装脚本与 CLI 测试
docs/                                 截图
scripts/                              构建与打包脚本
```

本版本已通过的自动化验证：

- `go test .`：证书生成/复用/补发、名称校验、静态资源安全头、同源检查、Hub 请求生命周期/越权/取消/宽限重连/过期清理。
- `node tests/signaling-test.mjs`：真实 WebSocket 客户端验证在线/改名/请求/接受/信令转发/完成/拒绝/取消/双标签页替换/离线清理。
- `node tests/browser-test.mjs`：两个隔离的真实 Chrome 158 上下文（相当于两台设备）通过真实 WebRTC DataChannel 传输：
  - 文本逐字符一致；
  - 8,388,929 字节文件字节级一致（下载后 SHA-256 相同）；
  - File System Access 分块写盘分支（用写盘接口桩验证完整写入与关闭）；
  - 拒绝、取消、页面关闭后的离线与重连在线状态。
- `node tests/mobile-file-test.mjs`：模拟 Android 手机 Chrome（移动 UA + 触摸事件）并故意提供一个会直接抛 `AbortError` 的 `showSaveFilePicker`，验证真实触摸点击“接受”文件时不调用该 API、立刻进入接收，下载文件 SHA-256 一致。
- `tests/linux-smoke.sh`：Linux 构建的 HTTPS、页面/资源、CSP 头、证书文件权限验证。
- `tests/wsl-installer-test.sh`：在 WSL 的隔离环境用 `--no-start` 验证安装、保留配置、参数校验和卸载。
- `tests/cli-test.sh` + `tests/ws_probe.py`：在 WSL 安装真实 Linux 二进制并用测试 init 桩运行，验证 `lans` 菜单、状态、在线实时统计（连接一个真实 TLS WebSocket 设备）、改端口并重启、开机自启、日志命令、卸载。

重新构建（需要 Go 1.23+；只使用标准库，无需第三方模块）：

```sh
# 单个当前平台
go build -trimpath -buildvcs=false -ldflags="-s -w" -o lanshare .

# 交叉编译示例：小端 MIPS（softfloat）
CGO_ENABLED=0 GOOS=linux GOARCH=mipsle GOMIPS=softfloat \
  go build -trimpath -buildvcs=false -ldflags="-s -w" -o lanshare .
```

`scripts/build.ps1` 会在 Windows 上构建全部架构并生成 `release/` 下的压缩包和 `SHA256SUMS`。

## 已知未验证范围

- 自动化真实浏览器测试使用的是 Chrome 158（headless，忽略自签证书错误）；Firefox、Safari、iOS/Android 真机未做自动化验证。它们使用标准 WebRTC/Blob/Clipboard API，理论上兼容，但首次在特定设备使用时建议先用小文本和小文件试传。
- 交叉编译出的 ARM/MIPS/RISC-V 二进制未在对应真实路由器硬件上运行验证（只实际运行过 linux/amd64 Linux 构建和 Windows 测试构建）；已采用 `CGO_ENABLED=0`、softfloat 和 Go 1.23 的标准 Linux 目标以保证兼容性。若遇到启动错误，请提供路由器型号、`DISTRIB_ARCH`、`apk --print-arch` 和 `lans log` / `logread -e lanshare` 输出。
