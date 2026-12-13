# ScholarLite 图标

- `app-mark.png`：透明底的蓝色折纸 S，供书库侧栏使用。
- `app-icon.png`：白色满版底图，供页面、非 macOS 窗口和 macOS 图标生成器使用。不要预先绘制圆角或叠加底板。

图标原图由生成式图像工具制作。macOS 通过 `sips` 和 `iconutil` 从白底原图生成多分辨率
`ScholarLite.icns`，直接写入临时应用包的 `Contents/Resources/`，不回写源码目录。
Dock 与“关于”窗口使用系统提供的图标蒙版，不应覆盖为 PNG。

`npm start` 会在图标、打包脚本、Electron 或应用版本变化时更新本地入口；
`npm run app:mac` 可强制重建。替换应用包时只刷新已指向该入口的桌面符号链接，
不创建桌面快捷方式，也不替换用户的其他启动器。
