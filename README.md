# 荒野生存手册 — survival-guide × FieldKit 合体安卓版

把三份开源项目的设计思路合成一个**完全离线**的安卓 App：

| 来源 | 在这个 App 里的角色 |
|---|---|
| [hehuaqitom/survival-guide](https://github.com/hehuaqitom/survival-guide)（末日生存手册） | **全部功能原样保留**：21 个板块、25 份速查资料、原版数据与交互逻辑 |
| [maxco1919/-FieldKit](https://github.com/maxco1919/-FieldKit)（荒野手册 FieldKit v3.0） | 完整的户外导航/求生模块：定位、日出日落、气压天气、罗盘、返程导航、离线轨迹地图、SOS、真实闪光灯、后台轨迹、GPX 导出 |
| [kylecorry31/Trail-Sense](https://github.com/kylecorry31/Trail-Sense) | 思路来源：FieldKit 已实现的日照倒计时、气压推测天气、返程导航、传感器信息等「用手机传感器算出救命信息」的 Trail-Sense 路线 |

> 内容为通用野外生存常识整理，仅作科普与应急参考，不构成医疗、法律或军事建议。真实险情请优先联系专业救援（中国大陆 110 / 119 / 120）。

**安装包**：[`dist/荒野生存手册.apk`](dist/荒野生存手册.apk)（约 1.22 MB，debug 签名，仅供自己安装测试）

- 包名 `com.survival.fieldkit`，应用名「荒野生存手册」
- 版本 `1.0`（versionCode 1），最低 Android 7.0（API 24），targetSdk 34
- 需要较新的 Android System WebView（新代码用了可选链等语法，老系统请先在应用商店更新 WebView）
- 首次打开请授予定位、通知权限；国产 ROM 建议把位置权限设为「始终允许」并关闭电池优化

---

## 一、功能清单

### 1. survival-guide —— 全部 21 个板块（原版内容未改动）

- **核心管理**：总览、物资储备（30 天过期预警）、农事饲养、团队管理
- **知识储备**：基础百科（249 条）、医疗常识（116 条记录）、野外生存、武器大全、末日预演
- **实用工具**：生存检查清单、生存计算器、高级计算器、单位换算、摩尔斯密码、电子罗盘、30 天健身计划、离线翻译（1.2 万词）、离线专家系统
- **休闲娱乐**：9 个小游戏（飞机大战、打砖块、俄罗斯方块、井字棋、贪吃蛇、五子棋、2048、数独、记忆翻牌）、自由绘画、解压空间（3D 四季小屋、本地音乐 + 虚拟钢琴、白噪音、呼吸灯、帮我决策）
- **25 份内置速查资料**：元素周期表、物理/数学公式、地质年代表、生命进化史、动物分类、人体九大系统、电路、材料、工程参数、云图识别、文明史时间轴、中国历朝历代、二十四节气、三十六计、世界神话、一千零一夜、可食植物、烹饪技巧、紧急电话、无线电频道、呼号手册、房车改装、天文导航星图、心理健康自评等

> 已验证：`survival-guide.html` 去掉新加的 `<link rel="stylesheet" href="embed.css">` 与 `<script src="embed.js"></script>` 两行后，与原版文件 SHA-256 完全一致 —— 内容、数据、原有逻辑一字未改。

### 2. FieldKit —— 完整的户外导航模块

- **现在**：坐标、海拔、精度、速度、日出日落与剩余日照倒计时、气压趋势推测天气、STOP 四步
- **罗盘**：0–360° 刻度、16 方位、锁定目标方位、一键指向起点
- **返回**：返程距离/方位箭头、本机绘制离线轨迹地图（网格/轨迹/起点/精度圈/比例尺/缩放/全览）、GPX 导出、后台记录
- **知识**：44 条野外速查（10 类），与 survival-guide 知识库互补
- **工具**：SOS 三短三长三短（白色频闪 + 蜂鸣 + 震动）、常亮白屏 / 爆闪、真实 LED 闪光灯、求生计算器（饮水/Naismith 行程时间）、12 项出发清单、摩斯电码点听
- **原生能力**：`TrackService` 前台服务（锁屏继续记轨迹、常驻坐标通知）、`TrackPolicy` 四档自适应采样、`MediaStore` 写 GPX、高德/geo 三级跳转并自动 WGS-84→GCJ-02

FieldKit 的 44 条断言在合体后的页面里仍然 **44/44 通过**（见「五、验证」）。

### 3. 合体后的衔接（新增部分）

- 启动页是 survival-guide（完整手册）。新增以下入口打开 FieldKit：
  - 左侧导航底部「户外导航 · FieldKit」分组：现在 / 罗盘 / 返程导航 / SOS 与照明 / 野外速查
  - 顶栏「🧭 户外」按钮（小屏只显示图标）
  - 总览首页顶部的「户外导航 · FieldKit」卡片
- FieldKit 顶栏新增「← 手册」返回入口，并支持 `index.html#now|#compass|#back|#guide|#tools` 深链
- **WebView 内原本会静默失败的导出**已接通原生：统一备份 JSON、自由绘画 PNG/JPG 通过 `embed.js` 拦截 `a[download]`（包括不挂到 DOM 上的 `a.click()`）→ `AndroidBridge.saveFile()` → 系统「下载」目录
- **文件导入可用**：备份导入、绘画导入图片、导入本地 MP3 通过原生文件选择器完成（`onShowFileChooser`）
- **`alert()` 可用**：原生 `AlertDialog` 接住 survival-guide 的提示框
- **零外联**：`shouldInterceptRequest` 只放行虚拟域名 `https://appassets.local`，其它 http/https 请求直接 403，页面跳转也拦截；应用自身不发起任何网络请求
- **总览页栏目可点击跳转**：
  - 顶部 6 个栏目 → 对应主板块：物资管理→物资储备、基础百科→基础百科、医疗常识→医疗常识、野外生存→野外生存、武器大全→武器大全、末日预演→末日预演
  - 下方 6 张知识卡片 → 对应板块的具体子栏目：水的获取→野外生存/取水净水、生火技术→野外生存/生火技术、庇护所搭建→野外生存/庇护所、食物获取→野外生存/觅食与陷阱、急救技能→医疗常识/急救技能、导航定向→野外生存/导航定向
  - 4 张统计卡（物资总类 / 物资即将过期 / 知识条目 / 医疗记录）→ 对应主板块；全部支持鼠标点击与键盘 Enter / 空格
- **移除打赏入口与作者联系方式**：顶栏「请作者喝杯咖啡」按钮与二维码弹窗已移除；总览页底部的「Designed By Hehuaqi 2025 / 微信：hehuaqitom / 邮箱：541574844@qq.com」段落已移除；下面的版权声明段落保留
- **手机端版面优化（320–768px）**：
  - 物资储备、农事饲养的数据表格自动切换为手机卡片列表，带字段标签和并排的编辑/删除按钮（原 JS 重绘后自动补回）
  - 医疗/百科/摩斯等宽表格自动加「⇆ 左右滑动查看完整表格」提示，表头和首列在横滑时保持吸附
  - 分类子导航横滑更顺手：显示细滚动条、滚动吸附、按钮触控高度 ≥ 40px；从总览卡片跳转时会自动把当前子栏目滚到可见位置
  - 离线翻译由两栏改为单栏，末日预演由三列改为单列，生存计算器的倒计时器由四横排改为 2×2
  - 统一收紧手机端卡片/面板 padding、内容区留白，并适配 320px 窄屏；横滑容器加 `overscroll-behavior` 防止带动整页
- **系统返回键逐级返回**：
  - 手册内：任意板块 → 上一级板块（最终回到总览）；子栏目 → 上一级子栏目；弹窗 → 关闭弹窗；小游戏 → 小游戏列表；解压空间（3D 小屋 / 音乐房 / 钢琴页）→ 关闭或回上一视图
  - FieldKit 内：求救/照明全屏层 → 关闭；标签页 → 上一个标签；标签栈空后 → 返回手册
  - 手册与 FieldKit 之间用浏览器历史记录衔接；从 FieldKit 返回手册时会恢复离开前所在的板块和子栏目，再次按返回才回到总览/退出
  - 回到总览再无上一级时沿用原来的「再按一次退出」；原生层通过 `window.__fkBack()` 和 `web.canGoBack()` 协作（见 `MainActivity.handleBackKey()`）

---

## 二、架构

```
┌─────────────────────────────────────────────────────────────────┐
│  MainActivity（原生壳）                                          │
│  · WebView + shouldInterceptRequest：assets/www → https://appassets.local │
│  · AndroidBridge：FieldKit 的 17 个方法 + saveFile()             │
│  · 定位/相机/通知权限、JS 对话框、文件选择器、拦外部请求         │
├───────────────────────────┬─────────────────────────────────────┤
│ survival-guide.html      │ index.html（FieldKit）              │
│  · 原版 21 板块全部代码   │  · app.js + data.js + styles.css    │
│  · embed.js 注入入口/导出 │  · embed.js 注入返回手册/hash 路由  │
├───────────────────────────┴─────────────────────────────────────┤
│  TrackService（前台服务，LocationManager，锁屏记录轨迹 + 通知）  │
│  TrackPolicy（纯逻辑，四档自适应采样；24 项单测）                 │
└─────────────────────────────────────────────────────────────────┘
```

`embed.js` 只在 WebView/浏览器里做接线，不改两个上游模块的内部逻辑；浏览器里直接打开时没有 `AndroidBridge`，原生相关部分会安全跳过。

### 目录结构

```
fieldkit-handbook/
├─ build_apk.py                 一键构建（不用 Gradle）
├─ dist/荒野生存手册.apk         构建产物
├─ web/
│  ├─ survival-guide.html       原版 + 两行 embed 引用
│  ├─ index.html                FieldKit + 两行 embed 引用
│  ├─ app.js / data.js / styles.css / icon.svg / manifest.webmanifest
│  └─ embed.js / embed.css      合体接线（入口、导出、路由、响应式样式）
├─ android/
│  ├─ AndroidManifest.xml
│  ├─ version.txt               第一行 versionCode，第二行 versionName
│  ├─ res/                      图标、通知图标、主题、文案
│  ├─ src/com/survival/fieldkit/
│  │  ├─ MainActivity.java      原生壳 + 桥
│  │  ├─ TrackService.java      后台轨迹服务（FieldKit 移植，改包名）
│  │  └─ TrackPolicy.java       采样策略（纯逻辑）
│  └─ test/TrackPolicyTest.java 24 项单测
└─ tests/
   ├─ fieldkit-web-test.mjs     原 FieldKit 44 项 CDP 测试（仅改路径）
   ├─ merge-web-test.mjs        合体层 31 项 CDP 测试
   ├─ mobile-layout-test.mjs    手机布局专项 15 项测试（390×844）
   ├─ mobile-layout-audit.mjs   21 个板块/全部子栏目布局巡检（可用 MOBILE_W 指定宽度）
   ├─ back-navigation-test.mjs  系统返回键逐级返回 29 项测试
   ├─ verify_bundle.py          上游完整性 + APK 资源一致性校验
   ├─ source-checksums.json     上游原始文件 SHA-256
   └─ shots-*/                 测试截图（.gitignore 忽略）
```

---

## 三、构建

环境：**JDK 17 + Android SDK platform 34 + build-tools 34.0.0**（脚本会按以下顺序查找工具链）

1. 环境变量 `JAVA_HOME` / `ANDROID_SDK_ROOT` / `ANDROID_HOME` / `FIELDKIT_TOOLS`
2. 本工程同级的 `_tools/` 或 `.tools/` 目录（本工作区开发时放在 `default-workspace/_tools`）
3. 系统 `PATH` 的 `javac`

```bash
python build_apk.py
# 或 Linux/macOS：python3 build_apk.py
```

流程：`web/` 同步到 `android/assets/www` → `aapt2 compile/link` → `javac` → `d8` → 追加 `classes.dex` 与 `assets` → `zipalign` → `apksigner`。

- 首次构建会用 `keytool` 生成本地调试证书 `android/debug.keystore`（别名 `fieldkit`，口令 `android`）
- **换机器/换证书后不能覆盖安装**，需要先卸载旧版（会清空本地数据）；这是调试签名，不能上架应用商店
- 环境不想装在工程旁时，把 `android/build-tools/34.0.0` 与 `platforms/android-34` 的路径写进环境变量即可；SDK 官方布局或本仓库用的 `_tools/<zip名>` 布局都自动识别

网页版预览（不需要 Android 工具链）：

```bash
python -m http.server 8321 --bind 127.0.0.1 --directory web
# 浏览器打开 http://127.0.0.1:8321/survival-guide.html 或 /index.html
```

---

## 四、当前 APK 校验

```
文件       dist/荒野生存手册.apk
大小       1,287,633 字节（约 1.23 MiB）
包名       com.survival.fieldkit
应用名     荒野生存手册
版本       1.0（versionCode 1）
minSdk     24（Android 7.0）
targetSdk  34
SHA-256    7e2ec1c760e9209fd4fe1b6a24defd5a3464aed4c7f5fb47682db4f654401952
签名证书   CN=FieldKit, OU=Personal, O=FieldKit, L=Beijing, C=CN
证书 SHA-256  29104f3d4c89c7894aa0dbb4859873e1f0c73c2faba1bbe0946e9f4765a84589
```

---

## 五、验证

已在本机完成的验证：

| 测试 | 结果 |
|---|---|
| `TrackPolicyTest`（纯 JDK，24 项） | **24 / 24 通过** |
| FieldKit 原版网页端到端测试（CDP + 无头 Edge，44 项） | **44 / 44 通过** |
| 合体层网页端到端测试（CDP + 无头 Edge，31 项） | **31 / 31 通过** |
| 手机布局专项测试（390×844，15 项） | **15 / 15 通过** |
| 手机布局巡检（390 / 360 / 320 宽，21 个板块 + 全部子栏目） | 整页零横向溢出；控制台零错误 |
| 返回键逐级返回专项测试（29 项） | **29 / 29 通过** |
| 上游完整性 + APK 资源一致性校验 | **全部通过** |

合体测试覆盖：survival-guide 21 个导航板块、20 个 section DOM、入口注入、原有导航、总览页 16 个可点击栏目跳转（含子栏目与键盘触发）、打赏入口/署名联系方式移除、真实 `exportUnified()` 备份导出接到 `saveFile`、data URL 导出、FieldKit hash 路由、返回手册、全程零 JS 异常。手机布局专项覆盖：全板块整页不溢出、物资/农事卡片化及字段标签、翻译/预演单列、倒计时 2×2、宽表格滑动提示与首列吸附、子导航触控高度。返回键专项覆盖：板块/子栏目逐级返回、弹窗/游戏/音乐房/3D 小屋关闭、FieldKit 标签回退与 SOS 层关闭，以及跨页面返回手册恢复原板块。

复跑方法：

```bash
# 1) 单元测试（用本工程的工具链；路径按实际修改）
_tools/jdk/jdk-17.0.21.1+2/bin/javac -encoding UTF-8 -d _tmp/tpt \
  android/src/com/survival/fieldkit/TrackPolicy.java android/test/TrackPolicyTest.java
_tools/jdk/jdk-17.0.21.1+2/bin/java -Dfile.encoding=UTF-8 -cp _tmp/tpt com.survival.fieldkit.TrackPolicyTest

# 2) 先起本地服务（另一个终端保持运行）
python -m http.server 8321 --bind 127.0.0.1 --directory web

# 3) 浏览器测试（需要 Node 22+，脚本使用全局 WebSocket；Edge 路径按本机修改）
node tests/fieldkit-web-test.mjs
node tests/merge-web-test.mjs
node tests/mobile-layout-test.mjs
node tests/back-navigation-test.mjs

# 可选：在其它手机宽度下巡检整页溢出（默认 390×844）
MOBILE_W=360 MOBILE_H=740 node tests/mobile-layout-audit.mjs

# 4) 静态校验
python tests/verify_bundle.py
```

> 浏览器测试脚本里的 Edge 路径写死为 `C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`，换机器请改脚本顶部常量。无头 Edge 需要能创建命名管道/调试端口；在本会话的文件沙箱内会因 0x5 拒绝访问，所以当时是在完整权限下运行的。

### 未验证的部分（重要）

- **没有真机/模拟器运行验证。** 原生壳的权限提示、WebView 虚拟域名拦截、文件选择器、`MediaStore` 保存、闪光灯、`TrackService` 前台服务、`FileChooser` 等只做了编译与静态校验；这是本环境限制，安装后若有白屏或某个原生功能不工作，请先看 `adb logcat -s SurvivalHandbook`（TAG 为 `SurvivalHandbook`）
- survival-guide 的 3D 小屋需要 WebView 具备 WebGL；个别老旧 WebView 可能无法渲染
- 没有实测后台耗电与锁屏行为（与 FieldKit 原版相同的已知限制）

---

## 六、已知限制与注意事项

1. **调试签名**：只用于本机安装测试；每次换机器构建证书会变，需卸载旧版
2. **上游许可证**：survival-guide 与 FieldKit 仓库目前都没有 LICENSE 文件，本合体版仅按原样集成用于个人使用；**公开分发前请先确认上游许可或取得作者授权**。Trail-Sense 为 MIT，本仓库未复制其代码，只参考产品思路
3. **内容合规**：manual 中包含「武器大全」等板块，属原项目内容；请遵守所在地法律法规，仅作了解/参考
4. **完全离线**：应用内 WebView 的外部 http/https 请求会被拦截；需要看街道地图时由 FieldKit 的「在手机地图打开」走后高德/geo 外部 Intent，那一步会由外部 App 联网
5. 文件导出在 Android 10+ 写入公共「下载」目录；Android 7–9 写入应用专属 Downloads 目录（无需存储权限）

---

## 七、致谢与来源

- survival-guide：<https://github.com/hehuaqitom/survival-guide>（末日生存手册 v2.0，离线单文件）
- FieldKit：<https://github.com/maxco1919/-FieldKit>（荒野手册 FieldKit v3.0，纯本机绘制）
- Trail-Sense：<https://github.com/kylecorry31/Trail-Sense>（开源 MIT，户外多工具安卓应用；产品思路参考）

本合体工程只新增了原生壳、桥接层、`embed.js`/`embed.css` 与构建/测试脚本，两个上游模块的页面内容与逻辑保持原样。
