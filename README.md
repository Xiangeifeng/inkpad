# InkPad · 智能手写笔记

一个本地优先的 Windows 手写笔记桌面应用：OneNote 风格界面 + 压感手写 + 套索识别 + AI 讲解 + 数学函数图像 + 本地文件夹持久化。

> 个人项目开源，功能在持续完善；已知限制见下文。

## 功能

- **手写与编辑**：压感笔迹、钢笔 / 荧光笔 / 橡皮 / 文字、撤销重做、套索选区（移动 / 缩放 / 旋转）、双指缩放平移、手掌防误触、无限画布（滚动/平移到右/下边缘自动续纸，书写到视口边缘自动滚屏）。
- **笔记结构**：多层笔记本 → 分区 → 页面 → 子页；页面模板 / 颜色 / 尺寸；拖动排序、复制、移动、合并。
- **数学**：墨迹转文字 / 公式、LaTeX 渲染、显式 / 隐式 / 参数方程函数图像、可拖动 / 缩放 / 改范围的函数卡片。
- **AI（DeepSeek）**：圈选后识别内容 / 解释 / 英语联想 / 画函数，无选区时可直接问当前页；整本笔记多轮对话、摘要、标签；AI 消耗估算。
- **本地数据**：本地文件夹保存（`notes.json` + 每页 JSON）、60 版历史快照、回收站、搜索、备份。
- **导出**：当前页 PNG、多页 / 整本 PDF、打印，导出到 WPS 同步目录或指定文件夹。
- **富文本与链接**：富文本块、超链接、内链与反链。
- **专注模式**：摄像头 + 离线 MediaPipe FaceMesh 检测分心 / 离开；虚拟 / 红外摄像头会在下拉中标注，建议选真实彩色摄像头。
- **界面**：左栏、右侧页面列表栏、AI 助手栏可拖动调宽并记住宽度；双击分隔条恢复默认；支持键盘微调。
- **其他**：手写风格图片卡片、个人笔迹字形库、全屏模式等。

## 近期更新（2026-12-27）

- 无限画布：滚动/滚轮/双指平移到纸面右/下边缘会自动延伸，书写到视口边缘会自动滚屏；状态栏显示无限画布。
- AI：无选区时使用当前页内容发送；JSON 解析容忍未转义换行；支持参数方程 `x=f(t), y=g(t)` 绘图。
- 界面：左右三栏支持拖动/键盘调节宽度，并保存到本地设置。

## 环境要求

- Windows 10 / 11（依赖 WebView2 Runtime、Windows DPAPI；其他平台未测试）
- Python 3.10+（已在 3.13.9 测试）
- 仅在使用 DeepSeek AI 功能时需要联网

## 安装与启动

1. 安装依赖：

   ```powershell
   pip install -r requirements.txt
   ```

2. 启动（任选其一）：
   - 双击 `启动inkpad.bat`（需要 `pythonw` 在 PATH 中）；
   - 命令行运行 `python webview_app.py`（pywebview 原生窗口）；
   - 开发模式：`python server.py` 后浏览器打开 `http://127.0.0.1:8765/`。

3. 首次使用：点右上角设置，填入 DeepSeek API Key（仅保存在本机，Windows DPAPI 加密）。不填 Key 时手写、本地笔记、导出功能仍可用，AI 功能不可用。

## 配置与数据位置

- **配置**：程序目录 `config.json`（首次保存设置时生成，**不要提交到版本库**）；可用 `INKPAD_CONFIG_PATH` 改写。
- **用量统计**：程序目录 `usage.json`（可删除，重新统计）。
- **笔记数据**：默认 `%USERPROFILE%\Documents\InkPad\notes`；可用 `INKPAD_NOTES_DIR` 或 `INKPAD_DATA_HOME` 指定。每页 JSON、`notes.json` 索引、`.versions` 历史快照、回收站等都在此目录。
- **旧版数据迁移**：默认寻找 `%USERPROFILE%\Documents\InkPad\inkpad-data\notes.json`，可用 `INKPAD_LEGACY_NOTES` 指定。
- **导出目录**：设置里的「WPS 云同步目录」；留空时自动检测常见 WPS 同步盘，导出文件在 `<目录>\InkPad`。没有 WPS 时请手动指定一个文件夹。
- **环境变量**：`INKPAD_PORT`（默认 8765）、`INKPAD_MATH_DIR`、`INKPAD_VERSIONS_KEEP`。

## AI 与隐私

- API Key 用 Windows DPAPI 加密后写入本地 `config.json`。
- AI 功能只在你主动点击识别 / 发送时，把圈选区域或当前页截图发送到 DeepSeek API；应用不上传整本笔记，也不含遥测。
- 专注模式使用本地 `vendor/facemesh` 的 MediaPipe FaceMesh，在页面内处理摄像头画面，不上传图像；离开页面会释放摄像头。
- 仓库不包含任何 API Key、个人笔记或用量数据。

## 已知限制

- 搜索和整本 AI 不含未转写的手写内容（尚未做 OCR 索引）；个人笔迹字形库只覆盖已训练字符。
- 内链只在富文本块内，暂无链接图谱视图。
- AI 费用按 DeepSeek 官方价目表与实际 token 用量估算，仅供参考；法定节假日空闲时段未精确判断。
- 数学渲染依赖 matplotlib / numpy / sympy，体积较大；支持显式函数、隐式方程、参数方程 `x=f(t), y=g(t)`、矩阵/LaTeX 及数字点列，复杂分段/任意参数/单位暂不支持。
- 无限画布目前只向右/下延伸，左侧和顶部固定；实用上限为 12000 × 24000 px，超长时笔迹渲染分辨率会自动降低。
- 仅 Windows：依赖 DPAPI 和 `os.startfile`。
- 专注模式的判定阈值需按实际摄像头和环境调整；无声音提醒。

## 目录结构

```
app.js / style.css / index.html  前端界面与逻辑
panel-resize.js                  左右栏宽度拖动/记忆
focus.js                         专注模式
server.py                        本地服务（笔记 / 配置 / AI / 数学渲染 / 导出）
webview_app.py                   pywebview 桌面入口
desktop_launcher.py              Edge --app 启动器（备用）
vendor/facemesh/                 MediaPipe FaceMesh 离线资源
vendor/math_engine.py            数学渲染引擎
启动inkpad.bat                    Windows 启动脚本
```

## 许可证

[MIT](LICENSE)

第三方组件许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
