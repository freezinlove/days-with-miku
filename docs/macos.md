# macOS 实验版

在目标 Mac 上安装 Git 和 Node.js 24 或更高版本，使用完整的 Git 工作区。请在本机安装依赖，打包架构跟随 Node.js。Apple 芯片上运行 `node -p process.arch` 应显示 `arm64`，Intel 对应 `x64`。

## 本地运行

```sh
npm ci
npm run desktop
```

关窗后任务继续运行。用 Dock 图标或菜单栏「打开 Days with Miku」恢复窗口，用菜单栏「退出」或 ⌘Q 结束应用。Fufu 桌宠与自动更新目前仅在 Windows 启用。

Skill 扫描和补丁需要 Python 3.11 或更高版本。后台默认查找 `python3`，也可以在启动进程的环境中用 `MIKU_PYTHON` 指定解释器的绝对路径。由 Finder 启动时可能没有终端中的 PATH。

## 制作和验证本机安装包

先退出正在运行的应用，再执行以下命令。

```sh
npm run check
npm run scene:check
npm run build
npm run desktop:check
npm run desktop:check -- --exit
npm run pack:mac
```

在 `release/local/` 下生成带临时签名的 DMG 和 ZIP，仅供本机测试。其他平台可以运行 `npm run pack:mac -- --check` 校验打包清单与场景哈希，这一步不会生成安装包。

挂载 DMG，把应用拖到「应用程序」后启动。检查房间、镜头切换、音乐、后台任务、关窗恢复和退出后重启。确认菜单栏静音选项生效，且没有 Windows 桌宠菜单。

## 正式发布

1. 检出与本次发布对应的 Git 标签，确保标签为 `v` 加 `package.json` 中的版本号。执行 `npm ci`。
2. 在钥匙串安装 Developer ID Application 证书，用 `xcrun notarytool store-credentials` 配置公证凭据。将 `APPLE_KEYCHAIN_PROFILE` 设为保存的配置名称。勿将凭据写入仓库。
3. 执行 `npm run pack:mac -- --release`。electron-builder 会对应用签名并提交给 Apple 公证，产物位于 `release/`，不会自动上传到 GitHub。
4. 对本次生成的 DMG 执行 `hdiutil verify 文件路径`，挂载后在包含应用的卷目录内运行下列命令。检查通过后，使用干净的 Mac 环境验证下载安装和首次启动。

```sh
codesign --verify --deep --strict --verbose=2 "Days with Miku.app"
xcrun stapler validate "Days with Miku.app"
spctl --assess --type execute --verbose "Days with Miku.app"
```

对最终的 DMG 运行 `shasum -a 256 文件路径`。将安装包和独立的校验文件附到同版本的 GitHub Release 草稿，保留 Windows 产物与校验文件。
