# Windows：安装可选 PoB2 实算组件

可选实算组件要求 Windows x64、x64 Python 3.9+。工作台已包含 Python Bridge，不需要单独下载 Bridge、安装桌面版 PoB2、Git、Lua 或 Python 扩展包。不支持本地实算的平台仍可编辑、备份和导出构筑。

## 首次安装

1. 打开本机网页的 **构筑 → 打开 PoB2 卡片 → 安装离线引擎**，在「离线组件」内确认联网安装，查看下载、校验和自检进度。建议先预留约 1 GiB 空间；连续切换多个镜像可能保留多份未完成下载。也可双击根目录的 `install-pob2.bat` 使用同一个安装器。
2. 安装器验证固定 PoB2 v0.26.0 源码提交的所需文件，以合成角色做真实实算和 XML 往返；通过后将约 54 MiB 无界面运行时放进 `cache/pob2-v0.26.0`。
3. 看到自检通过后，停止并重新启动工作台服务（仅刷新浏览器不够），打开 **构筑 → 打开 PoB2 卡片 → 组件**，确认 PoB2 v0.26.0 和宝石映射可用。已有可用引擎时侧栏不会显示安装按钮。关闭安装进度弹窗不会中止后台任务，可再打开「离线组件」查询；安装过程中请保持工作台进程运行。

不修改系统 PATH、注册表或已有桌面 PoB2；不会覆盖现有目标目录。重跑可用 `python tools/install_pob2.py --check`。若已设定 `P2F_POB_ROOT` 或 `P2F_BRIDGE_DIR`，环境变量优先于默认目录，需检查实际指向。自定义路径可通过 `--dest` 安装，再在启动前设置 `P2F_POB_ROOT`。

## 国内镜像、回退与续传

- 有发行方提供的 `pob2-sources.local.json` 时，将它放在工作台根目录。安装器按清单顺序尝试镜像，下载或校验失败后尝试下一源，最后回退官方 GitHub。当前候选没有预置国内镜像。
- 没有配置时默认走官方源；`python tools/install_pob2.py --official-only` 可跳过镜像。`--archive` 和 `--source-dir` 始终不联网。
- 下载中断后，重新运行即可尝试续传。只有服务器提供强 ETag、归档长度和匹配的字节范围时才接续；返回完整文件就从头写入，范围不符或哈希错误会丢弃该部分文件。不会把不同源的字节混合。默认下载缓存在 `cache/pob2-downloads`，仅在没有安装任务运行时清理。
- 镜像归档进入解包前核验整个 ZIP 的长度和 SHA-256；**所有来源**还须逐文件通过工作台内置固定版本的 SHA-256 清单和实算自检。不要用陌生人提供的整合包或配置替换本机工作台。

## 离线入口

从 [PoB2 官方 v0.26.0](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/releases/tag/v0.26.0) 下载 **Source code (zip)**，不是 `Portable.zip` 或 `Setup.exe`。下载受阻时，可在另一台机器取得 [固定提交的源码 ZIP](https://codeload.github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/zip/3d6df1a6600976d50131baa5698e606f31e51db5) 后转移文件。

```powershell
python tools/install_pob2.py --archive "D:\Downloads\PoB2-source.zip"
# 或者使用已解压且内容匹配的源码/无界面目录
python tools/install_pob2.py --source-dir "D:\Downloads\PoB2-source"
```

仅提取固定版本清单中列出的文件，逐个核对长度和 SHA-256，隔离校验后才发布到目标目录。无界面目录包含上游 `LICENSE.md`；工作台不再分发引擎数据。大型 GitHub 下载可能因网络受阻；离线安装不会访问网络。安装验收使用经上游固定 Git 提交复核的本机引擎文件与用这些文件生成的本地测试 ZIP，不把此结果冒充 GitHub 大包网络下载通过。

**安全范围：**引擎在独立进程中运行，但不是系统级沙箱。只对可信构筑执行本地实算；请保持工作台本机访问。
