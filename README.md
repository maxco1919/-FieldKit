# 荒野手册 FieldKit

一个**完全离线**的户外生存工具，装成安卓 App 用。核心只有两件事：**出事时知道怎么办**（44 条速查知识），**迷路时知道往哪走**（定位、罗盘、返程导航、本机绘制的轨迹地图）。

- 不联网、不注册、不上传任何数据，所有轨迹只留在你自己手机里
- 安装包 105 KB，装完即用，没信号照样能查、能算、能导航
- 安卓 7.0 及以上（minSdk 24），targetSdk 34

**[⬇ 下载最新版 APK](https://github.com/maxco1919/-FieldKit/releases/latest)**

> 内容为通用野外生存常识整理，仅作科普与应急参考，不构成医疗建议。真实险情请优先联系专业救援（中国大陆 110 / 119 / 120）。

> **v3.0 变更**：移除了 v2.2–v2.4 的离线地图包（MBTiles / 矢量瓦片）下载、加载和显示。地图现在只做本机绘制——用 GPS 坐标和轨迹直接画，不联网、不读地图文件。同时修正了本机绘制的点位精度问题，详见[第三节](#三本机绘制与点位精度)。

---

## 一、功能

### 五个页面

| 页面 | 内容 |
|---|---|
| **现在** | 大时钟、GPS 坐标（度分格式）、海拔、精度、速度；日出日落时间与「距日落还有 X 小时」（天黑前变橙色警告）；气压趋势推测天气；迷路时的 STOP 四步 |
| **罗盘** | 0–360° 刻度盘，16 方位中文名；可把当前朝向锁定为目标方位，走岔路时看偏差往哪边调；也能一键锁定「指向起点」 |
| **返回** | 设起点后实时显示「556 米回到起点，起点在南 180°」，箭头随身体转动；本机绘制地图（网格 / 轨迹 / 起点 / 当前位置 / 精度圈 / 比例尺 / 拖动 / 缩放 / 全览）；轨迹统计与 GPX 导出；后台记录开关 |
| **知识** | 10 类 44 条速查：行前与心态 4、找水净水 5、生火 4、庇护所 3、求救信号 4、急救 7、辨方向 5、食物 4、看天 4、绳结 4。可搜索、可折叠 |
| **工具** | SOS（三短三长三短，频闪 + 蜂鸣 + 震动）、真实闪光灯、常亮白屏 / 爆闪备用照明、求生计算器（按体重算饮水量、按 Naismith 规则算行程时间）、12 项出发清单、摩斯电码表（可点听） |

### 七个原生能力（网页做不到的部分）

| 能力 | 实现 |
|---|---|
| **真实闪光灯** | `CameraManager.setTorchMode` 控制后置 LED，走相机权限，不是拿白屏假装 |
| **后台轨迹（锁屏也记）** | `TrackService` 前台服务（`foregroundServiceType=location`），独立取点、独立落盘，锁屏和息屏期间持续记录 |
| **锁屏看坐标** | 常驻通知（`VISIBILITY_PUBLIC`），锁屏上显示 `N39°54.25′ E116°24.44′ · 12 点 · 0.55 km`，通知内可直接停止。另有「屏幕常亮」开关（`FLAG_KEEP_SCREEN_ON`） |
| **地图跳转** | `androidamap://` 深链 → 系统 `geo:` → 高德网页，三级降级；跳转前把 WGS-84 换算成 GCJ-02 |
| **自适应采样** | `TrackPolicy` 按移动状态分四档：静止 60 秒、徒步 20 秒、快速移动 8 秒、等待 3 秒，省电但不丢轨迹 |
| **GPX 导出** | 写进系统下载目录（API 29+ 走 `MediaStore`），不是靠浏览器的 `a[download]` |
| **锁屏常亮通知** | 通知内直接停止服务，不必解锁手机 |

---

## 二、快速开始

### 装到手机

1. 从 [Releases](https://github.com/maxco1919/-FieldKit/releases) 下载最新的 `FieldKit-vX.Y.apk`
2. 安卓会提示「未知来源安装」，允许即可
3. 打开 App → 到「现在」页点「开始定位」→ 到「返回」页点「设此处为起点」

不需要账号、不需要联网。第一次定位要在户外等几十秒。

### 网页版

```bash
python -m http.server 8321
# 浏览器打开 http://127.0.0.1:8321/
```

网页版没有闪光灯、后台服务和 GPX 落地文件（浏览器权限限制），其余功能都在。双击 `dist/荒野手册.html` 也能用，但 `file://` 下定位不可用。

---

## 三、本机绘制与点位精度

地图卡片上的所有东西——网格、轨迹、起点、当前位置、精度圈、比例尺——都由 **GPS 的 WGS-84 经纬度直接投影**到画布上。没有瓦片、没有底图服务、没有任何外部数据。

### 为什么原来的点位会显得"不准"

排查下来是四个具体原因，不是 GPS 本身的问题：

**1. 两套投影混着用**

点位用 Web Mercator 投影，网格却用「每度固定 110540 米」的等距圆柱近似。两者在中心纬度就差约 **0.7%**，越往南北差得越多。画面上的表现是：网格说这一格是 100 米，比例尺说 99 米，而点位按第三套尺度画——看着就像位置偏了。

**改法**：网格线改在 Mercator 世界像素的整数倍上排列，间距直接取 `step / mpp`，和比例尺完全同源。测试里直接读画布像素找网格线，确认实测间距与理论值一致。

**2. 全览的中心用了经纬度算术平均**

`(minLat + maxLat) / 2` 看着合理，但 Mercator 的纵坐标是 `log(tan(π/4+φ/2))`，不是纬度的线性函数。跨纬度大时会偏得很明显——10° 到 70° 的轨迹，算术平均给 40°，Mercator 中点其实在 **47.92°**，差了快 8 度。

**改法**：在世界像素域取中点，再用 `invMercY` 反算中心纬度。

**3. 精度圈拿屏幕中心的尺度去量边缘的点**

原来的半径是 `S.acc / mpp`，`mpp` 取的是屏幕中心纬度。点位在视野边缘时，那里的实际米/像素不同，圈会偏大或偏小。另外「每度纬度多少米」全球并不是常数，从赤道 110574 到两极 111694 都在变，用 110574 在 40° 附近又会差 0.3%。

**改法**：用点位自己的纬度算当地每度米数（椭球近似公式），再做一次中心差分求 Mercator 像素半径。测试断言 39.9° 下 100 米的圈半径与理论值误差 < 0.5%，并验证高纬度同样 100 米的圈确实更大。

**4. 画布尺寸用了整数，指针用了小数**

`clientWidth` 是取整后的整数，CSS 布局在缩放比例非 100% 时常给出 `342.5px`。绘制用整数、指针事件用小数，拖动和点选就会差半像素。

**改法**：统一用 `canvas.getBoundingClientRect()` 的浮点尺寸；后备像素另按 DPR 放大，绘图坐标始终是 CSS 像素。另外加了 `ResizeObserver`，横竖屏切换也会重绘。

### 数据来源

- 网页版：`navigator.geolocation.watchPosition`
- App 版：原生 `TrackService`（LocationManager），网页只读取显示。锁屏期间由原生服务继续记录

两者都是 **WGS-84**。App 里绘制**不做** GCJ-02 转换——火星坐标是给国内商业地图用的，转换了反而会把自己画偏。只有点「在手机地图打开」跳外部地图时，才调用 `wgs2gcj()` 换算（实测北京偏移约 555 米）。

### 坐标系

```
所有点位  ─┬─ 本机绘制：WGS-84 原样 → Web Mercator → 屏幕像素
           └─ 跳高德/腾讯：WGS-84 → GCJ-02 → 外部 App（深链 / geo: / 网页三级降级）
```

<p align="center">
  <img src="docs/screenshots/05-sketch.png" width="300" alt="本机绘制地图：网格、绿色轨迹、起点、当前位置、比例尺">
</p>
<p align="center"><sub>绿色轨迹从起点连到当前位置，底下的网格与左下角比例尺用的是同一套刻度</sub></p>

---

## 四、架构

```
┌───────────────────────────────────────────────────┐
│  WebView（https://appassets.local，安全上下文）    │
│  index.html / styles.css / app.js / data.js       │
│    · app.js 全部逻辑，1794 行，零依赖              │
│    · 本机绘制：Mercator 投影 + Canvas 2D           │
└───────────────┬─────────────────────────────────┘
                │  window.AndroidBridge（17 个方法）
┌───────────────▼─────────────────────────────────┐
│  MainActivity  资源拦截 + 权限 + 桥接             │
├───────────────────────────────────────────────────┤
│  TrackService（前台服务，location 类型）           │
│    · LocationManager 取点，锁屏不断               │
│    · 轨迹写内部存储，是唯一数据真相               │
│    · 常驻通知显示实时坐标                          │
├───────────────────────────────────────────────────┤
│  TrackPolicy（纯逻辑，不依赖 Android）            │
│    · 四档自适应采样，24 项单测                     │
└───────────────────────────────────────────────────┘
```

网页通过 `shouldInterceptRequest` 从虚拟域名加载资源，绕开 `file://` 不是安全上下文的问题——否则定位和罗盘永远拿不到权限。

---

## 五、目录结构

```
fieldkit/
├─ index.html                    页面结构，5 个 tab
├─ app.js                        全部逻辑，1794 行，零依赖
├─ data.js                       知识库数据，44 条 / 10 类
├─ icon.svg                      App 图标源文件
├─ manifest.webmanifest          PWA 清单
├─ sw.js                         Service Worker（仅网页版）
├─ build.mjs                     打包单文件 HTML
├─ test-v2.mjs                   网页层端到端测试（44 项断言）
├─ 启动本地服务.bat               一键起 http.server 8321
├─ .gitignore                    排除密钥、构建产物、工具链
├─ docs/screenshots/             README 配图
├─ android/
│  ├─ AndroidManifest.xml
│  ├─ build-apk.sh               构建脚本，工具链路径可覆盖
│  ├─ version.txt                版本号单一真相（第一行 code，第二行 name）
│  ├─ src/com/fieldkit/app/
│  │  ├─ MainActivity.java       原生外壳 + 桥接 + 资源拦截
│  │  ├─ TrackService.java       后台轨迹服务（前台服务 + 通知）
│  │  └─ TrackPolicy.java        采样策略，纯逻辑、不依赖 Android
│  └─ test/TrackPolicyTest.java  策略单元测试，24 项断言
└─ dist/
   ├─ 荒野手册.apk                105 KB，可直接安装
   └─ 荒野手册.html               122 KB，单文件离线版
```

---

## 六、原生桥 API

网页侧统一通过 `call(name, ...args)` 调用，任何异常都被吞掉，保证网页版照常运行。

| 方法 | 返回 | 说明 |
|---|---|---|
| `platform()` | string | `"android"` |
| `version()` | string | versionName |
| `vibrate(ms)` | void | 原生震动 |
| `toast(text)` | void | 原生提示 |
| `hasFlash()` | boolean | 设备是否有闪光灯 |
| `torchOn()` | string | 开灯，返回错误信息（成功为空串） |
| `torchOff()` | void | 关灯 |
| `torchState()` | boolean | 当前是否亮着 |
| `keepScreenOn(on)` | void | 屏幕常亮开关 |
| `beginTrack(record)` | string | 启动前台服务；`record=false` 时只显示坐标不记轨迹 |
| `endTrack()` | void | 停止服务 |
| `trackState()` | JSON string | 服务状态 + 最新坐标 + 点数 / 距离 / 最高海拔 + 采样档位 |
| `trackSince(from)` | JSON array | 第 `from` 个点之后的轨迹点 |
| `clearTrack()` | void | 清空轨迹（保留起点） |
| `setRecording(rec)` | void | 切换「记轨迹 / 只显示坐标」 |
| `exportGpx(content, name)` | string | 写 GPX 到系统下载目录，返回落地路径或错误 |
| `openMap(lat, lon, name)` | string | 跳地图，内部完成 WGS→GCJ 换算与三级降级 |

v3.0 起不再有 `tilePlan` / `tileStart` / `tileState` / `tilePacks` 等方法。

---

## 七、构建

### 环境

需要 JDK 17 + Android SDK（platform 34、build-tools 34.0.0）。工具链统一放在 `D:\Workbuddy\.tools`，构建脚本按以下顺序查找：

| 变量 | 作用 | 默认 |
|---|---|---|
| `FIELDKIT_TOOLS` | 工具链根目录（统一布局 `jdk/jdk-17.0.2` + `android-sdk`，也兼容旧布局） | 优先 `D:\Workbuddy\.tools`，其次仓库上两级的 `.tools/` |
| `ANDROID_SDK_ROOT` / `ANDROID_HOME` | 单独指定 SDK | 统一布局 `$FIELDKIT_TOOLS/android-sdk` |
| `JAVA_HOME` | 单独指定 JDK | 统一布局 `$FIELDKIT_TOOLS/jdk/jdk-17.0.2` |

一键环境脚本见 `D:\Workbuddy\.tools\README.md`。

### 打包 APK

```bash
cd android
bash build-apk.sh
# 产物：../dist/荒野手册.apk
```

手动构建链：`aapt2 → javac → d8 → zipalign → apksigner`，不用 Gradle。注意 `aapt2 link` 不会打包 `assets/`，脚本末尾用 Python 把 assets 追加进 zip。

### 版本号

`android/version.txt` 是唯一真相：第一行 `versionCode`，第二行 `versionName`。manifest 里不要写版本号。

---

## 八、测试

```bash
python -m http.server 8321        # 先起本地服务
node test-v2.mjs                  # 44 项断言 + 截图到 shots-v2/

cd android
javac -encoding UTF-8 -d /tmp/tpt src/com/fieldkit/app/TrackPolicy.java test/TrackPolicyTest.java
java -Dfile.encoding=UTF-8 -cp /tmp/tpt com.fieldkit.app.TrackPolicyTest   # 24 项
```

网页层测试通过 CDP 注入假的 `AndroidBridge`，验证「原生轨迹 → 网页补齐 → 地图绘制 → 距离 / 返程方位正确 → 导出 GPX → 跳转用 GCJ 坐标 → 闪光灯 / 常亮 / 锁屏通知 → 主题重绘 → 零 JS 异常 → 零横向溢出」。

精度部分有专门的恒等式断言：

- `(0,0)` 必须落在世界像素正中；±85.0511° 必须正好贴住上下边缘；经纬往返误差 < 1e-9
- 跟随模式下当前点必须落在画布中心（误差 < 0.01px）
- 直接读画布像素找网格线，实测间距必须与比例尺长度一致
- 精度圈半径与该纬度的 `米 ÷ 米每像素` 误差 < 0.5%；高纬度同距离的圈更大
- 全览中心等于 Mercator 像素中点，而不是算术平均
- 缩放锚点下的地面保持不动（误差 < 1px）

测试每次都会 `localStorage.clear()`，并且禁用 CDP 缓存——不清的话，上一次跑留下的档位和开关会变成默认值；不关缓存的话，复用调试 profile 时会拿到旧的 `app.js`，白改代码。

---

## 九、验证状态

### 已验证

- **网页层 44 项断言全过**：定位链路、轨迹补齐、返程距离与方位、地图绘制、全览缩放、锚点缩放、坐标换算、闪光灯 / 常亮 / 锁屏通知、主题重绘、离线功能已移除、点位精度恒等式、零 JS 异常、零横向溢出
- **采样策略 24 项单测全过**（纯 JDK，无需模拟器）：间隔单调性、静止档距离阈值为 0、档位决策、驻留期滞回、静止恢复立即响应、各档位记点条件
- **日出日落算法** 对表 5 地：北京 07:13 / 16:51、广州 06:49 / 17:40、赤道、特罗姆瑟（正确判定极夜），与中国气象台误差 1–2 分钟
- **定位全流程**：模拟 GPS 向北移动 550 米，显示「556 米 / 起点在南 180°」，与 haversine 计算一致
- **APK 静态校验**：dex 内只有 `TrackService` / `TrackPolicy` / `setTorchMode` / `MediaStore` 等非地图类，无 `TileServer` / `TileDownloader` / `tilePlan` 等瓦片符号；assets 内 6 个文件与源码逐字节一致；版本号 `versionCode=7` / `versionName=3.0`；v2 + v3 签名验证通过

### 未验证

**没有在真机或模拟器上运行过。** 本机虚拟化固件开启但 hypervisor 未启动，跑模拟器需改系统设置并重启电脑。所以从 v2.0 到现在，全部原生代码都只有静态校验。

若安装后打开是白屏，排查顺序：

1. 确认 `assets/www/` 里六个文件都在（`aapt2 link` 不打包 assets，靠脚本追加，漏了必然白屏）
2. 用 `adb logcat | grep -i fieldkit` 看异常
3. 反馈现象，可加一层可见错误提示把真实原因打印到页面上

---

## 十、踩过的坑（改代码前先读）

| 坑 | 现象 | 处理 |
|---|---|---|
| `aapt2 link` 不打包 `assets/` | APK 只有 45 KB，装上是白屏 | 构建脚本末尾手动把 assets 追加进 zip |
| `.replace()` 替换串里 `$$` 是转义 | 单文件版脚本被改坏，整页白屏 | `build.mjs` 改用函数式替换，并硬校验占位符与残留外链 |
| WebView 里 `a[download]` + blob 静默失败 | GPX 导出从来没成功过 | 改走原生 `MediaStore` 写入系统下载目录 |
| `file://` 不是安全上下文 | 定位 / 罗盘永远不可用 | 拦截 `https://appassets.local/*` 注入资源 |
| Android 11 包可见性 | 装了高德却跳浏览器 | Manifest 加 `<queries>` 声明 amap 包名与 scheme |
| 普通 App 不能画锁屏 | —— | 用 `VISIBILITY_PUBLIC` 常驻通知在锁屏展示坐标，这是合规且唯一可行的做法 |
| 二进制资源按 utf-8 文本返回 | 图片 / 字体可能损坏 | `WebResourceResponse` 对二进制资源传 `null` 编码 |
| XML 注释里写了 `--` | `aapt2` 报 `not well-formed` | XML 注释中 `--` 非法 |
| 自适应采样的静止档把距离阈值设大 | 静止后不再产生回调 → 永远发现不了重新移动 | 静止档 `minDistance = 0`，用时间保底心跳；有单测守着 |
| 网格用等距圆柱、点位用 Mercator | 网格与点位对不上，看着像位置偏了 | 统一到 Mercator 像素域，网格间距直接取 `step / mpp` |
| `fitMap` 用经纬度算术平均 | 跨纬度大时中心偏好几度 | 世界像素域取中点再 `invMercY` |
| 精度圈用屏幕中心的 mpp | 视野边缘的圈偏大偏小 | 用点位自己的纬度算当地每度米数 + 中心差分 |
| `clientWidth` 是整数、指针是小数 | 拖动点选差半像素 | 统一用 `getBoundingClientRect()` |
| 测试没清 `localStorage` / 没关缓存 | 断言基准漂移、拿到旧脚本，失败现象与代码无关 | 注入脚本里 `localStorage.clear()`；CDP 里 `Network.setCacheDisabled` |

---

## 十一、已知限制

- **地图上没有街道、路名和 POI**。这是有意的取舍：v3.0 起只做本机绘制，需要街道就点「在手机地图打开」（需联网）。
- **锁屏只能显示通知，不是壁纸级常驻**。要往锁屏上一直画东西需要系统级权限，普通应用做不到。
- **后台续航**。按移动状态自动分档采样（静止 60 秒一次、徒步 20 秒一次），比每秒采样省得多，但**没有真机实测数据**，长线徒步建议配充电宝。锁定静止档后最快也要一分钟才能发现重新出发。
- **没有真机验证**（见第九节）。
- **知识库为通用常识整理**，不针对特定地区物种与法规，采食类内容请以当地实际为准。

---

## 十二、后续可做

1. 收藏点：水源、避难所、营地标记，带备注和距离
2. 轨迹回放与海拔剖面图
3. 多语言：目前全中文
4. 电量实测：低功耗策略只有逻辑单测，缺真机耗电对比数据

---

## 十三、来源与致谢

界面与功能设计参考了两个开源项目，**代码与文案全部重写，未复制其源码**：

- [hehuaqitom/survival-guide](https://github.com/hehuaqitom/survival-guide) — 离线单文件、暗色风格、知识分类的组织方式
- [kylecorry31/Trail-Sense](https://github.com/kylecorry31/Trail-Sense) — 「用手机传感器算出救命信息」的产品思路（返程导航、日照倒计时、气压推测天气）

原仓库中的「武器大全」板块未采用。

---

## 十四、签名

**仓库不包含签名密钥。** `android/debug.keystore` 已在 `.gitignore` 中排除——把私钥推到公开仓库等于允许任何人签发可覆盖安装的伪造版本。

首次执行 `build-apk.sh` 时会自动生成本地证书：

```
别名：fieldkit
密码：android / android（store 与 key 相同，脚本内固定）
签名方案：v1 + v2 + v3（Android 7 以上均可安装）
```

注意两点：

1. **换机器构建会得到不同证书。** 覆盖安装前必须先卸载旧版，本地轨迹数据会一并清空。要长期维护同一个 App，请自己备份 `debug.keystore`。
2. 这是**调试证书**，不能上架应用商店。正式分发请生成正式密钥并替换脚本里的 `KS` 路径与口令，同时把 `debug.keystore` 从 `.gitignore` 之外的备份位置妥善保存。
