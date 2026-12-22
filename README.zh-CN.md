# Homeio

**把一台迷你主机或树莓派，变成属于你自己的家庭服务器。**

Homeio 是一个开源的 Web 桌面：Docker 应用商店、文件、照片、虚拟机、备份和远程访问，全部在一个界面里。你的数据在你自己的硬件上，文件就是普通文件，放在属于你的文件夹里。

[在线演示](https://demo.homeio.app) · [官网](https://homeio.app) · [GitHub](https://github.com/doctor-io/homeio)

## 为什么用 Homeio

- **一个桌面，管好整台服务器**：应用、文件、照片、系统状态，一眼看清，不用在十个后台之间来回切换。
- **应用商店**：一键安装 Docker 应用（Jellyfin、Nextcloud、Vaultwarden、Pi-hole 等），兼容 CasaOS 应用格式。
- **照片**：按天整理、地图足迹、人脸分组、自然语言搜索（比如「海滩上的狗」）。人脸识别和搜索都在你的服务器本地运行，照片不离开你的机器。照片依然是普通文件。
- **虚拟机**：可以在 Homeio 里运行虚拟机，例如把 Home Assistant OS 装进虚拟机，和 Docker 应用并排运行。
- **文件与终端**：网页文件管理器和终端，日常维护不用 SSH。
- **备份与远程访问**：内置备份和远程访问，让服务器在家里也好用、出门也能用。
- **真正开源**：AGPL-3.0，代码公开，可以自己改、自己部署。

## 安装

支持 Debian / Ubuntu / Raspberry Pi OS，一条命令：

```bash
curl -fsSL https://get.homeio.app | sudo bash
```

安装完成后，在浏览器打开服务器的地址即可进入桌面。

## 在线演示

不用安装，先看演示：https://demo.homeio.app （只读演示环境）

## 适合谁

- 想把闲置迷你主机、旧电脑或树莓派变成家庭服务器的人；
- 想自托管照片、文件和常用服务，又不想维护一堆配置文件的人；
- 喜欢开源、希望数据真正掌握在自己手里的人。

## 说明

- Homeio 还在快速迭代中，社区规模不大，欢迎提 issue 和反馈。
- 照片的人脸识别与搜索是可选功能，开启时会下载约 1 GB 的模型（仅一次），之后完全本地运行。

## 许可证

AGPL-3.0。源代码：https://github.com/doctor-io/homeio

## 致谢

感谢 [LINUX DO](https://linux.do) 社区的分享与反馈。
