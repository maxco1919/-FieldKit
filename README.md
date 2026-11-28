# 荒野手册 FieldKit

一个**完全离线**的户外生存工具，装成安卓 App 用。核心只有两件事：**出事时知道怎么办**（44 条速查知识），**迷路时知道往哪走**（定位、罗盘、返程导航、离线地图）。

- 不联网、不注册、不上传任何数据，所有轨迹只留在你自己手机里
- 安装包 142 KB，装完即用，没信号照样能查、能算、能导航
- 安卓 7.0 及以上（minSdk 24），targetSdk 34

**[⬇ 下载最新版 APK](https://github.com/maxco1919/-FieldKit/releases/latest)** · 当前版本 [v2.4](https://github.com/maxco1919/-FieldKit/releases/tag/v2.4) · 142 KB

> 内容为通用野外生存常识整理，仅作科普与应急参考，不构成医疗建议。真实险情请优先联系专业救援（中国大陆 110 / 119 / 120）。

<p align="center">
  <img src="docs/screenshots/01-back.png" width="24%" alt="返回页：返程距离、离线示意图、轨迹统计">
  <img src="docs/screenshots/07-vector.png" width="24%" alt="矢量底图：水面、道路、绿地分层绘制，地名带描边">
  <img src="docs/screenshots/03-tools.png" width="24%" alt="工具页：闪光灯、SOS、常亮开关">
  <img src="docs/screenshots/04-light-theme.png" width="24%" alt="日间浅色主题">
</p>

<p align="center"><sub>返回页 · 矢量底图 · 工具页 · 日间浅色主题</sub></p>


---

## 一、功能

### 五个页面

| 页面 | 内容 |
|---|---|
| **现在** | 大时钟、GPS 坐标（度分格式）、海拔、精度、速度；日出日落时间与「距日落还有 X 小时」（天黑前变橙色警告）；气压趋势推测天气；迷路时的 STOP 四步 |
| **罗盘** | 0–360° 刻度盘，16 方位中文名；可把当前朝向锁定为目标方位，走岔路时看偏差往哪边调；也能一键锁定「指向起点」 |
| **返回** | 设起点后实时显示「556 米回到起点，起点在南 180°」，箭头随身体转动；地图可在**本机示意 / 栅格地图 / 矢量地图**之间切换（轨迹 / 起点 / 当前位置 / 精度圈 / 比例尺 / 缩放拖拽 / 全览）；离线地图包下载（MBTiles，栅格与矢量皆可）；轨迹统计与 GPX 导出；后台记录开关 |
| **知识** | 10 类 44 条速查：行前与心态 4、找水净水 5、生火 4、庇护所 3、求救信号 4、急救 7、辨方向 5、食物 4、看天 4、绳结 4。可搜索、可折叠 |
| **工具** | SOS（三短三长三短，频闪 + 蜂鸣 + 震动）、真实闪光灯、常亮白屏 / 爆闪备用照明、求生计算器（按体重算饮水量、按 Naismith 规则算行程时间）、12 项出发清单、摩斯电码表（可点听） |

### 七个原生能力（网页做不到的部分）

| 能力 | 实现 |
|---|---|
| **真实闪光灯** | `CameraManager.setTorchMode` 控制后置 LED，走相机权限，不是拿白屏假装 |
| **后台轨迹（锁屏也记）** | `TrackService` 前台服务（`foregroundServiceType=location`），独立取点、独立落盘，锁屏和息屏期间持续记录 |
| **锁屏看坐标** | 常驻通知（`VISIBILITY_PUBLIC`），锁屏上显示 `N39°54.25′ E116°24.44′ · 12 点 · 0.55 km`，通知内可直接停止。另有「屏幕常亮」开关（`FLAG_KEEP_SCREEN_ON`） |
| **地图跳转** | `androidamap://` 深链 → 系统 `geo:` → 高德网页，三级降级；跳转前把 WGS-84 换算成 GCJ-02 |
| **离线地图包（MBTiles）** | 出发前按「圆心 + 半径 + 缩放级别」把瓦片下到手机，落成标准 `.mbtiles` 文件（SQLite）。3 路并发下载、单写线程批量事务、可随时停止、跑完自检。见[第三节](#mbtiles-离线包v22) |
| **瓦片渲染** | 通过资源拦截把包里的瓦片喂给 WebView，Canvas 按 Web Mercator 逐张画上去；超出包的级别时用最近级别放大（overzoom），而不是留空。见[第三节](#瓦片渲染v23) |
| **矢量瓦片（MVT）** | 原生只负责按 Content-Type 吐字节，解码、样式、标注全在网页层：自写的 MVT 解码器 + 分层样式 + 逐级插值 + 标注贪心避让。矢量包任意级别都清晰，体积约为栅格的 2.5 倍。见[第三节](#矢量底图v24) |

---

## 二、快速开始

### 装到手机

1. 从 [Releases](https://github.com/maxco1919/-FieldKit/releases/latest) 下载 `FieldKit-v2.0.apk`，或直接用仓库内的 `dist/荒野手册.apk`（同一文件）
2. 点开安装，允许「未知来源应用」这一次
3. 首次打开授予**定位**权限；再授予**通知**权限，否则锁屏看不到坐标

国内 ROM（小米 / 华为 / OPPO / vivo）建议再补两步，否则锁屏后轨迹可能停更：

- 位置权限改为「**始终允许**」
- 关闭本应用的**电池优化**

### 网页版

```bash
# 方式一：本地服务（定位、罗盘可用）
双击 启动本地服务.bat        # 或 python -m http.server 8321
# 浏览器打开 http://localhost:8321

# 方式二：单文件，双击即开（纯离线查阅）
dist/荒野手册.html
```

⚠️ 直接双击 HTML 时浏览器判定为不安全上下文，**定位和罗盘会失效**，只能查知识、看工具。要用传感器必须走 `localhost` 或 `https://`。

---

## 三、架构

```
┌─────────────────────────────────────────────────┐
│  WebView（界面 100% 是网页）                      │
│  https://appassets.local/index.html              │
│    app.js   逻辑 / 传感器 / 地图 / 算法           │
│    data.js  知识库 44 条                          │
│    styles.css  暗 / 日双主题                      │
└───────────────┬─────────────────────────────────┘
                │  window.AndroidBridge（26 个方法）
┌───────────────┴─────────────────────────────────┐
│  MainActivity                                     │
│    · shouldInterceptRequest 拦截虚拟域名 → assets │
│    · 权限申请（定位 / 相机 / 通知）                │
│    · 返回键、震动、Toast、状态栏配色               │
├───────────────────────────────────────────────────┤
│  TrackService（前台服务，location 类型）           │
│    · LocationManager 取点，锁屏不断               │
│    · 轨迹写内部存储，是唯一数据真相               │
│    · 常驻通知显示实时坐标                          │
├───────────────────────────────────────────────────┤
│  TileDownloader（后台线程组，v2.2）                │
│    · 3 个下载线程 → 有界队列 → 1 个写库线程        │
│    · 每 50 张一个事务，落成标准 .mbtiles           │
│    · 完成后用只读方式重新打开自检                  │
├───────────────────────────────────────────────────┤
│  TileServer（资源拦截，v2.3）                      │
│    · /tile/{pack}/{z}/{x}/{y}.png|.pbf 取瓦片      │
│    · MIME 按包 metadata 的 format 决定             │
│    · 跑在 WebView 的 IO 线程，不占 UI              │
│    · 包句柄 LRU（同时最多开 4 个）                 │
├───────────────────────────────────────────────────┤
│  TileFormat（纯逻辑，v2.4）                        │
│    · Accept 头 / MIME / 单张体积估计               │
│    · 字节魔数：挡住「200 但返回 HTML 错误页」       │
└───────────────────────────────────────────────────┘
```

MVT 解码在网页层（`mvt.js`），不在原生：解码结果是几何和属性，接下来要按样式匹配、
算屏幕坐标、排标注，全都在 JS 这一侧，跨一次 JNI 只是白白多一次序列化。

地图渲染在网页层：Canvas 2D 按 Web Mercator 算出可视瓦片，逐张 `drawImage`，
瓦片本身由上面的资源拦截提供。这样不需要引入 Leaflet / MapLibre 这类几十万行的
地图库——本项目的需求（贴图 + 叠轨迹 + 拖拽缩放）用两百行就够了。

矢量模式走同一条资源拦截，只是拿回来的不是图片而是 pbf 字节，交给 `mvt.js` 解成
几何再按 `V_STYLE` 画。两条路共用一套投影和缓存淘汰策略，切图层时视野不跳。

### 为什么不用 `file://` 加载页面

这是把网页装进 App 最常见的坑：WebView 用 `file://` 打开页面时，浏览器判定不是安全上下文，`navigator.geolocation` **直接失效**——App 能开，GPS 永远是「未定位」。

本项目改为拦截虚拟域名 `https://appassets.local/*`，把 `assets/www/` 里的文件按 https 资源返回。页面拿到 https 源，定位和方向传感器才正常工作。

### 为什么轨迹要放在原生层

屏幕一锁，WebView 的定位回调就被系统掐断。唯一能在锁屏后继续拿 GPS 的是带 `location` 类型的前台服务。所以轨迹的**唯一真相在原生文件**里，网页每 4 秒调 `trackSince(n)` 把新点拉回来画，网页刷新、App 被系统杀掉重开都不丢。

服务没在运行时，网页仍可通过静态方法 `peekStateJson()` 读到已落盘的轨迹，不会显示成「轨迹丢了」。

### 坐标系

手机 GPS 输出 WGS-84，高德 / 腾讯地图用 GCJ-02。直接丢过去在国内偏移 500–800 米（实测北京偏移 **555 米**）。跳转前先做 WGS-84 → GCJ-02 换算，只在国境范围内生效。

### 低功耗采样（v2.1）

v2.0 的定位请求是 `1000ms / 0m`——**每秒一次，无论走没走**。这是长线徒步最大的耗电源。

省电的主杠杆是**定位间隔**，它直接决定 GPS 芯片的占空比；距离阈值只是额外过滤，不是省电手段。所以按移动状态分四档：

| 档位 | 间隔 | 距离阈值 | 触发条件 | 相比 v2.0 |
|---|---|---|---|---|
| `wait` 定位中 | 3 s | 0 | 刚启动，拿到首个可用定位前 | — |
| `walk` 徒步 | 20 s | 5 m | 默认档，速度 < 7 m/s | 约 1/20 |
| `fast` 快速 | 8 s | 5 m | 速度 ≥ 7 m/s（骑行 / 车载） | 约 1/8 |
| `still` 省电 | 60 s | **0** | 连续静止 90 秒 | 约 1/60 |

**这里有个必须绕开的坑：静止档的距离阈值必须是 0。** 如果按直觉设成 80 米，设备静止后就不再产生位置更新，服务永远收不到回调，也就永远发现不了用户重新开始走动——会卡在省电档里再也出不来，轨迹从那一刻起全是断的。所以静止档保留「每分钟一次心跳」，靠时间而非距离保证可恢复性。

其余两条设计：

- **切换带驻留期**（45 秒），避免 GPS 抖动导致定位会话被反复重建，重建本身也耗电；
- **但从静止恢复必须立即响应**，不受驻留期限制，否则用户走出几十米才被记录。

记点规则也随档位变：静止档要求位移 ≥ 25 米才记，否则每分钟往原地堆一个重复点，既让轨迹文件膨胀，也让「轨迹点数」这个指标失去意义。

决策逻辑抽在 `TrackPolicy` 里，不 import 任何 Android 类，因此可以用纯 JDK 跑单元测试，不必为验证几条阈值去开模拟器。当前采样档位会显示在「返回」页本段行程卡片上（`省电 · 静止` / `标准 · 徒步` / `高精度 · 移动`），也写进锁屏通知，用户能看出现在是不是在省电。

### MBTiles 离线包（v2.2）

**为什么是 MBTiles**：它就是一个按固定表结构组织的 SQLite 文件，一个包 = 一个文件。比起一堆散落的 `{z}/{x}/{y}.png`，好管理、好备份、好删，而且 QGIS、MapTiler 这类工具都能直接读。

**怎么用**：在「返回」页的离线地图包卡片里选半径（3 / 5 / 10 km）和级别（粗略 z12–14 / 推荐 z13–16 / 精细 z14–17），先看清楚「多少张、多大、多久」，再点下载。圆心取当前定位；没定位就用已设起点，再退到上次位置。

北京城区 5 km 半径、z13–16 的实际量级：z13 约 28 张、z14 约 110 张、z15 约 274 张，合计 **412 张 / 7 MB**；10 km 半径约 4 倍。单包上限 12000 张，超了直接禁用按钮，不会让你误点出一个几百 MB 的任务。

**三个关键设计**：

1. **瓦片数学只写一遍。** `TileMath.java` 管 lon/lat↔瓦片、TMS 翻转、张数统计、体积估算，纯 JDK 不依赖 Android。网页端不重复实现，只调 `tilePlan()` 拿结果——两边算出不同张数是最容易犯也最难查的错。
2. **单写线程 + 批量事务。** `SQLiteDatabase` 的事务是数据库级的，多个线程各自 `beginTransaction` 会直接抛异常；而逐条 insert 每条都要 fsync，一万张能慢到几分钟。所以 3 个下载线程只负责拉字节塞进 192 容量的有界队列，1 个写线程消费、每 50 张提交一次。
3. **写完必须自检。** 任务结束时用标准 READONLY 方式把文件重新打开一遍，确认表结构和瓦片真的读得出来，结果放进 `tileState().verify`。**"下载完成但文件是坏的"比下载失败更糟**——用户会以为有地图，进山才发现打不开。

**关于瓦片源**：默认是 `tile.openstreetmap.org`，由志愿者出资维护，官方政策**明确禁止批量下载**。这个功能面向的是「一个山头、几公里」的小范围（几百张），不是拿来扒一个省。要下大片区域请自备瓦片源（卡片里的「高级」可改 URL 模板，支持 `{z}` `{x}` `{y}` `{-y}`）。`metadata.attribution` 会按源自动写版权，这是规范要求。

**在电脑上验包**：`tools/mbtiles-check.py` 是只读检查器，能查表结构、必填 metadata、TMS 行号范围、瓦片魔数、重复索引。手机的包在 `Android/data/com.fieldkit.app/files/tiles/`，拷出来直接跑。

### 瓦片渲染（v2.3）

v2.2 只是把瓦片存下来了，v2.3 才把它贴到画布上。地图卡片右上角那个 chip 现在可以点，在**本机示意**和**离线地图**之间切换。

**为什么走资源拦截，而不是把图片转成 base64 传进 JS。** 一张 256×256 的 PNG 约 6–18 KB，base64 要膨胀三分之一，一路 String 跨 JNI 进 JS，一屏十几张就是二十几万字符。而拦截 `https://appassets.local/tile/...` 之后，WebView 自己会请求、解码、进内存缓存、甚至复用解码结果，JS 侧只需要一个 `<img src>`。附带好处：`shouldInterceptRequest` 天生在 IO 线程上跑，读 SQLite 不卡界面。

**投影必须换成 Web Mercator。** 原来的示意图用「等距圆柱 + 每像素固定米数」的近似，在几百米范围内看不出问题；但瓦片是按 Mercator 切的，用它贴图会让轨迹和街道差几百米，而且越往南北越离谱——这种错在低纬度小范围内几乎看不出来，最容易上线后才发现。现在的实现：

```
世界像素 = 256 × 2^z
x = (lon + 180) / 360 × 世界像素
y = (0.5 − ln((1+sinφ)/(1−sinφ)) / 4π) × 世界像素
```

`TileMath` 那套离线瓦片数学在 Java 侧，渲染这套在 JS 侧，两边都在同一份 Mercator 定义上——测试里用「±85.0511° 必须正好贴住世界上下边缘」「(0,0) 必须落在世界像素正中」这种不依赖实现的恒等式卡住。

**级别取整，但视野连续。** 瓦片只有整数级，`MAP.z` 却是小数。做法是 `zi = round(MAP.z)`，每张瓦片按 `2^(MAP.z−zi)` 放大绘制。所以拖动缩放时画面连续变化，又不会每变 0.1 级就去重新取图。

**超出包的级别不能留白。** 包可能只存到 z16，用户能拖到 z18。这时如果按「z18 没有瓦片」直接不画，用户看到的就是一片空白——他会以为地图坏了。正确做法是退到 z16 把瓦片放大 2.6 倍显示（overzoom），糊但位置正确。反过来缩小到包的最低级之下也同理。`chooseZoom()` 负责这件事，顺序是「同级 → 降级 → 升级」。

**状态分清楚。** 一张瓦片取不到有三种原因，给用户的提示必须不同：

| 情况 | 提示 |
|---|---|
| 位置不在任何包范围内 | 这里不在离线包范围内 → 回下面下载这一片 |
| 位置在包内，但这一级没存 | 这一级没有瓦片 → 缩小到 z16 以内就有 |
| 正在加载 | 画半透明占位，不提示 |

混成一句"没有地图"会让人把「没下过这一片」和「功能坏了」搞混。

**缓存与并发。** 瓦片缓存上限 180 张（约三屏），同时最多 6 个请求在飞——SQLite 是单写多读，压太多并发反而更慢。图加载完由 120ms 防抖触发重绘，不会一屏 12 张图各重绘一次。

<p align="center">
  <img src="docs/screenshots/06-tiles.png" width="300" alt="离线地图模式：绿色轨迹叠在街道瓦片上，起点圆圈带底衬标签，右下角显示 m/px 与瓦片级别">
</p>
<p align="center"><sub>轨迹叠在瓦片上：加了深色描边，压在任何底图上都看得清；比例尺、指北、级别标签都做了浮层底衬<br>（这张底图是测试脚本画的模拟街道，不是真实 OSM 瓦片）</sub></p>

<p align="center">
  <img src="docs/screenshots/05-offline.png" width="300" alt="离线地图包卡片：半径与级别选择、预估张数与体积、下载进度、已下载包列表">
</p>
<p align="center"><sub>选范围 → 看预估 → 下载 → 包列表（这张是测试环境下的模拟数据）</sub></p>

### 矢量底图（v2.4）

v2.3 的栅格瓦片是"图片":每个级别一组图，放大到没有的级别就开始糊。矢量瓦片是**数据**——里面存的是"这条路叫长安街，几何是这几个点"，画成什么样由客户端决定。所以任意级别都清晰，能显示路名，几公里范围的数据比一组图片还小。

**先说清楚：这不是 MapLibre，是照它的模型自己写的一层。** 原因很实在：

| | MapLibre GL JS | 这里的实现 |
|---|---|---|
| 体积 | 引擎约 900 KB（min） | 41 KB 未压缩 |
| 字体 | 必须自带 glyph（中文一套十几 MB） | 用系统字体，中文天然就有 |
| 渲染 | WebGL，需要 GPU 管线 | Canvas 2D，够用 |
| 图标 | 需要 sprite 精灵图 | 只画文字，不画图标 |

一个 142 KB 的 App 里塞不进一套 WebGL 地图引擎，更塞不进中文字体。而真正需要的只是"按样式把 MVT 画出来"——这部分 334 行 `mvt.js` 加两百行绘制代码就够了。

**和 MapLibre 保持一致的部分**（这样以后要换过去，样式表能直接搬）：

- 同一份 MVT 规范（v2）：图层 → 要素 → 标签 → 几何命令
- 同一套样式思路：`source-layer` + `filter` + `paint`，属性按 zoom 插值
- 同一套标注模型：候选点 → 按优先级排 → 贪心避让 → 放不下的丢掉

**样式是一张表，不是一堆 if。** `V_STYLE` 里每个图层声明"从哪个 source-layer 取、什么条件算命中、怎么画"：

```js
{ id: 'road', type: 'line', src: 'transportation', minz: 11,
  color: (p, pal) => MAJOR[clsOf(p)] ? pal.roadMajor : pal.road,
  dash:  (p) => PAVED[clsOf(p)] ? [2, 2] : null,
  width: (p, z) => roadWidth(p, z) }
```

加减要素、换配色都只改这张表。`filter` 用的是 MapLibre 表达式的一个子集（`get` / `==` / `!=` / `in` / `has` / `all` / `any` / `!` / 比较运算），求值器三十行。

**有一处刻意的偏离。** `['get','class']` 在要素没有 `class` 时返回 `type`。因为 OpenMapTiles 写 `class`、Mapbox Streets 写 `type`——同一个样式表要能吃两种数据源，否则用户换一个源整张底图就空了，而且从画面上完全看不出原因。

**标注靠避让，不靠运气。** 中文地名动辄四五个字，挤在一起谁也读不出来。做法是按优先级（地名 > 路名 > POI，同级里 rank 小的优先）从高到低试放，和已放下的框重叠就丢掉，贴边的直接丢。这是贪心，不是全局最优——MapLibre 用的是更复杂的网格索引加多轮尝试。贪心的代价是偶尔少放一个本可以放下的标注，好处是三十行、可单测、一屏几百个候选也只要几毫秒。

**取不到瓦片和"图层名不认识"要分开说。** 后者是新出现的失败模式：用户把矢量源换成了自建 tilemaker 或别的 schema，图层叫 `road_network` 而不是 `transportation`。这时渲染器什么也画不出来，但**必须把读到的图层名列出来**——

> 矢量包读到了，但图层名不认识
> road_network、water_area
> 样式按 OpenMapTiles 命名编写

不然用户只看到一张空底图，会把"能用的功能"当成"坏掉的功能"。

<p align="center">
  <img src="docs/screenshots/07b-vector-unknown.png" width="300" alt="图层名不认识时的诊断提示：把读到的图层名直接列在底图上">
</p>
<p align="center"><sub>换了一份命名体系不同的矢量包时，把读到的图层名直接列出来</sub></p>

<p align="center">
  <img src="docs/screenshots/07-vector.png" width="300" alt="矢量底图：水面、道路、绿地按样式分层绘制，地名与路名带描边压在底图上">
</p>
<p align="center"><sub>矢量底图：水面 / 绿地 / 建筑 / 道路（含描边）/ 地名。底图是测试脚本按 MVT 规范编码的模拟瓦片</sub></p>

**下载分两种格式。** 栅格要 `.png` 模板，矢量要 `.pbf` 模板，两者不能混用（把 `.png` 地址填进矢量下载，每张都会因为魔数不对被丢弃）。所以界面里给了独立的格式切换和各自记住的源地址：

| | 默认源 | 单张估体积 |
|---|---|---|
| 栅格 | `tile.openstreetmap.org/{z}/{x}/{y}.png` | 18 KB |
| 矢量 | `tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf` | 45 KB |

**原生这边只多做一件事：按格式给文件打标签。** `TileFormat` 决定 Accept 头、metadata 里的 `format`、回给 WebView 的 Content-Type，以及**字节魔数校验**——服务端返回 200 但内容是 HTML 错误页是这类下载最常见的坑，光按长度过滤挡不住，几千行垃圾写进 SQLite 之后包看着是好的、地图却打不开。

---

## 四、目录结构

```
fieldkit/
├─ index.html                    界面骨架（5 个页面 + 底部导航）
├─ styles.css                    样式，暗 / 日双主题
├─ app.js                        全部逻辑，3035 行，零依赖
├─ data.js                       知识库数据，44 条 / 10 类
├─ mvt.js                        MVT 矢量瓦片解码器，334 行，零依赖、可 Node 单测
├─ icon.svg                      App 图标源文件
├─ manifest.webmanifest          PWA 清单
├─ sw.js                         Service Worker（仅网页版）
├─ build.mjs                     打包单文件 HTML
├─ test-v2.mjs                   网页层端到端测试（84 项断言）
├─ test-mvt.mjs                  MVT 解码单测（31 项断言，纯 Node）
├─ 启动本地服务.bat               一键起 http.server 8321
├─ .gitignore                    排除密钥、构建产物、工具链
├─ docs/screenshots/             README 配图
├─ tools/
│  ├─ mbtiles-check.py           离线包规范检查器（只读，可查任意 .mbtiles）
│  ├─ verify-schema.py           把 TileSchema.java 的 SQL 在真实 SQLite 上跑一遍
│  ├─ mvt-gen.py                 纯 Python 的 MVT 编码器，造测试瓦片
│  ├─ mvt-sample.b64             正常瓦片（10 个图层，含中文、负增量、bool、double）
│  └─ mvt-alien.b64              图层名不认识的瓦片，验证诊断分支
│
├─ android/
│  ├─ AndroidManifest.xml        11 项权限 + 服务声明 + queries
│  ├─ build-apk.sh               手动构建链（aapt2→javac→d8→zipalign→apksigner）
│  ├─ version.txt                版本号唯一来源：第一行 code，第二行 name
│  ├─ debug.keystore             本机首次构建自动生成，不入库
│  ├─ src/com/fieldkit/app/
│  │  ├─ MainActivity.java       原生外壳 + 桥接
│  │  ├─ TrackService.java       后台轨迹服务（前台服务 + 通知）
│  │  ├─ TrackPolicy.java        采样策略，纯逻辑、不依赖 Android，可单测
│  │  ├─ TileMath.java           瓦片坐标数学，纯逻辑、不依赖 Android，可单测
│  │  ├─ TileSchema.java         MBTiles 的全部 SQL（独立成类，便于在 PC 上验证）
│  │  ├─ TileStore.java          MBTiles 读写（SQLite + 预编译语句 + 批量事务）
│  │  ├─ TileDownloader.java     离线包下载：3 下载线程 + 1 写库线程 + 自检
│  │  ├─ TileFormat.java         栅格/矢量的 Accept、MIME、体积估计、魔数校验
│  │  └─ TileServer.java         把包暴露成 /tile/{pack}/{z}/{x}/{y}，句柄 LRU
│  ├─ test/
│  │  ├─ TrackPolicyTest.java    策略单元测试，24 项断言，纯 JDK 运行
│  │  ├─ TileMathTest.java       瓦片数学单元测试，44 项断言，纯 JDK 运行
│  │  └─ TileFormatTest.java     格式判定单元测试，19 项断言，纯 JDK 运行
│  ├─ res/
│  │  ├─ mipmap-*/ic_launcher.png   5 套密度图标
│  │  ├─ drawable/ic_stat.xml       通知栏图标
│  │  └─ values/                    主题、颜色、字符串
│  └─ assets/www/                网页资源（由根目录同步而来）
│
└─ dist/
   ├─ 荒野手册.apk                142 KB，可直接安装
   └─ 荒野手册.html               185 KB，单文件离线版
```

---

## 五、原生桥 API

网页侧统一通过 `call(name, ...args)` 调用，任何异常都被吞掉，保证网页版照常运行。`typeof window.AndroidBridge !== 'undefined'` 即判定运行在 App 内。

| 方法 | 返回 | 说明 |
|---|---|---|
| `platform()` | string | `"android"` |
| `version()` | string | versionName |
| `vibrate(ms)` | void | 原生震动，不依赖 `navigator.vibrate` |
| `toast(text)` | void | 原生提示 |
| `hasFlash()` | boolean | 设备是否有闪光灯 |
| `torchOn()` | string | 开灯，返回错误信息（成功为空串） |
| `torchOff()` | void | 关灯 |
| `torchState()` | boolean | 当前是否亮着 |
| `keepScreenOn(on)` | void | 屏幕常亮开关 |
| `beginTrack(record)` | string | 启动前台服务；`record=false` 时只显示坐标不记轨迹 |
| `endTrack()` | void | 停止服务 |
| `trackState()` | JSON string | 服务状态 + 最新坐标 + 点数 / 距离 / 最高海拔 + 采样档位（`profile` / `profileLabel`） |
| `trackSince(from)` | JSON array | 第 `from` 个点之后的轨迹点 `[[lat,lon,alt,t],…]` |
| `clearTrack()` | void | 清空轨迹（保留起点） |
| `setRecording(rec)` | void | 切换「记轨迹 / 只显示坐标」 |
| `exportGpx(content, name)` | string | 写 GPX 到系统下载目录（API 29+ 走 MediaStore），返回落地路径或错误 |
| `openMap(lat, lon, name)` | string | 跳地图，内部完成 WGS→GCJ 换算与三级降级 |
| `tilePlan(lat, lon, km, zMin, zMax, format)` | JSON | 预估一笔下载：bbox、张数、体积、耗时、每级明细、是否超上限。`format` 决定单张体积估计（png 18 KB / pbf 45 KB） |
| `tileStart(lat, lon, km, zMin, zMax, title, url, format)` | string | 启动下载，返回 `ok` / `busy` / `too_many` / `bad_url` / `empty`。`format` 写进包 metadata，决定 Accept 头与字节校验 |
| `tileState()` | JSON | 任务状态：`state` `total` `done` `failed` `missing` `bytes` `elapsed` `verify` `msg` |
| `tileCancel()` | void | 停止下载（已写入的瓦片保留） |
| `tilePacks()` | JSON array | 本机所有包：名称、**格式（png/pbf）**、张数、级别、体积、时间、是否可读 |
| `tileDelete(name)` | string | 删除一个包 |
| `tileProbe(name, z, x, y)` | boolean | 抽查某张瓦片是否存在 |
| `tileInfo()` | JSON | 包目录路径与占用空间 |
| `tileUrl(pack, z, x, y)` | string | 拼出这张瓦片的 URL；路径规则只在原生一处 |

JSON 返回的字段名与网页状态对象对齐，避免二次映射出错。瓦片下载采用**轮询**而不是回调推送：用户切到后台、Activity 被回收时下载仍在继续，回到前台只需重新拉一次 `tileState()`。

`tileUrl()` 看起来是"让浏览器去拼一个字符串"这种没必要的事，但把路径规则收在原生一处有两个实际好处：改了拦截路径不用同步改两遍；测试里可以直接返回 data URL，不必起真 WebView 就能验证渲染。

---

## 六、构建

### 环境

- JDK 17
- Android SDK：`platforms;android-34`、`build-tools;34.0.0`、`platform-tools`
- Python 3（构建脚本用它把 dex 与 assets 写入 APK）

工具链位置可用环境变量指定，脚本会做存在性检查并在缺失时给出提示：

| 变量 | 作用 | 默认 |
|---|---|---|
| `FIELDKIT_TOOLS` | 工具链根目录（内含 `jdk-17.0.2/` 与 `sdk/`） | 仓库上两级的 `.tools/` |
| `ANDROID_SDK_ROOT` / `ANDROID_HOME` | 单独指定 SDK | `$FIELDKIT_TOOLS/sdk` |
| `JAVA_HOME` | 单独指定 JDK | `$FIELDKIT_TOOLS/jdk-17.0.2` |

脚本按平台自动选择可执行文件后缀（Windows 走 `.exe` / `.bat`，Linux 与 macOS 不带），Windows / macOS / Linux 均可构建。

没走 Gradle（要拉一堆 Maven 依赖，网络不可控），而是用 `aapt2 → javac → d8 → zipalign → apksigner` 手动串起来，全程只依赖 JDK 和 build-tools。

### 打包 APK

```bash
# 1. 同步网页资源到 assets（改了 index.html / app.js / data.js / styles.css 必须做）
cp index.html styles.css app.js data.js icon.svg manifest.webmanifest android/assets/www/

# 2. 构建
cd android && bash build-apk.sh
# 产物：../dist/荒野手册.apk
```

**改版本号只改 `android/version.txt`**，第一行 `versionCode`，第二行 `versionName`：

```
6
2.4
```

脚本会读出来注入 `aapt2`，并且 `AndroidManifest.xml` 里**故意不写** versionCode / versionName。原因见踩坑表——`aapt2` 的注入参数不会覆盖 manifest 里的显式声明，两边各写一份必然对不上，v2.1 构建时就踩过这个坑（改了脚本，APK 里仍是旧版本号）。

### 跑纯逻辑单元测试

`TrackPolicy`（采样策略）和 `TileMath`（瓦片坐标）都不依赖 Android，可以用纯 JDK 直接跑，不需要模拟器：

```bash
cd android

# 采样策略：24 项
javac -encoding UTF-8 -d /tmp/tpt src/com/fieldkit/app/TrackPolicy.java test/TrackPolicyTest.java
java -Dfile.encoding=UTF-8 -cp /tmp/tpt com.fieldkit.app.TrackPolicyTest

# 瓦片数学：44 项（含天安门 z12/z14/z16 的索引对表、TMS 翻转往返、任务展开无重无漏）
javac -encoding UTF-8 -d /tmp/tmt src/com/fieldkit/app/TileMath.java test/TileMathTest.java
java -Dfile.encoding=UTF-8 -cp /tmp/tmt com.fieldkit.app.TileMathTest

# 瓦片格式：19 项（魔数识别、PNG 当矢量要被拒、HTML 错误页要被拒、体积估计）
javac -encoding UTF-8 -d /tmp/tft src/com/fieldkit/app/TileFormat.java test/TileFormatTest.java
java -Dfile.encoding=UTF-8 -cp /tmp/tft com.fieldkit.app.TileFormatTest
```

### 跑 MVT 解码单测

```bash
node test-mvt.mjs     # 31 项，不需要浏览器
```

测试瓦片由 `tools/mvt-gen.py` 按同一份规范**编码**出来（纯标准库，不依赖 protobuf 库）。
这么做的理由：离线环境拿不到真实矢量瓦片，而 MVT 最容易错的地方恰恰是二进制细节——
zigzag 增量的负数分支、packed 字段边界、ClosePath 要不要补起点。用相反方向的实现
对一遍，才能证明解码是对的。

```bash
python tools/mvt-gen.py --dump     # 重新生成 tools/mvt-*.b64 并打印图层摘要
```

### 验证 MBTiles 的 SQL

SQL 打错一个列名，编译期绝对发现不了，要等用户下完几千张瓦片、写库那一刻才炸。所以 `TileSchema` 被独立成一个纯 Java 类，脚本会直接从源码里抠出字符串，在真 SQLite 上跑：

```bash
python tools/verify-schema.py
# 18 项：建表、列名顺序、参数绑定、TMS 翻转方向、唯一索引去重、metadata 往返
# 最后交给 mbtiles-check.py 判定规范合规
```

`tools/mbtiles-check.py` 也可以单独用来查任意 `.mbtiles`：

```bash
python tools/mbtiles-check.py 某个包.mbtiles           # 文本报告
python tools/mbtiles-check.py --selftest               # 自检检查器本身
```

### 打包单文件 HTML

```bash
node build.mjs     # 产物：dist/荒野手册.html
```

### 跑测试

```bash
python -m http.server 8321        # 先起本地服务
node test-v2.mjs                  # 84 项断言 + 截图到 shots-v2/
```

测试通过 CDP 注入假的 `AndroidBridge`（带模拟轨迹数组和假的瓦片包状态），验证「原生记了 12 个点 → 网页补齐 → 地图画出 → 距离 / 返程方位正确 → 导出 GPX → 跳转用 GCJ 坐标 → 离线包预估/超限拦截/进度 50%/完成列表/删除 → 切图层贴瓦片 → 格式切换与源地址校验 → 矢量解码/样式/标注避让/水面像素」。

矢量那一段用的**不是模拟数据**：假桥的 `tileUrl()` 返回 Python 编码出来的 MVT 原始字节（data URL），`fetch → arrayBuffer → MVT.decode` 全程真的跑；断言里直接读画布像素，确认水面多边形真的画上去了（实测 4.8 万个水色像素）——只断言"状态变了"查不出几何投影写错。

瓦片那一段是真的在画：假桥的 `tileUrl()` 返回一张 256×256 的模拟街道 PNG（data URL），断言里直接读画布像素，确认颜色确实从底色变成了街道色——只断言"状态变了"是查不出 `drawImage` 参数写反的。

**测试每次都会 `localStorage.clear()`。** 不清的话，上一次跑留下的半径档位和常亮开关会被当成默认值，断言基准跟着漂，失败还极难查（这次就是被抓到的）。

---

## 七、验证状态

### 已验证

- **网页层 84 项断言全过**：定位链路、轨迹补齐、地图绘制、全览缩放、坐标换算、开关状态、采样档位显示、离线包预估与超限拦截、下载进度、完成列表与删除、**Mercator 投影恒等式 / 瓦片覆盖 / 画布真实像素 / overzoom**、**格式切换与源地址校验 / 表达式求值 / 逐级插值 / 标注避让 / 矢量绘制与图层诊断**、主题重绘、零 JS 异常、零横向溢出
- **采样策略 24 项单测全过**（纯 JDK，无需模拟器）：间隔单调性、静止档距离阈值为 0、档位决策、驻留期滞回、静止恢复立即响应、各档位记点条件
- **瓦片数学 44 项单测全过**（纯 JDK）：天安门 z12/z14/z16 索引对表（参考值由独立 Python 实现算出）、极点与 ±180° 钳制、TMS 翻转往返、bbox 的 cos 修正、任务线性展开无重无漏、超界返回 null
- **MBTiles SQL 18 项全过**：把 `TileSchema.java` 的语句抠出来在真 SQLite 上建表、绑参、读回；`tile_row` 落库值确实是 10175（= 16383−6208，翻转方向正确），用未翻转的 y 查不到，重复写入是替换而非追加，最后交 `mbtiles-check.py` 判定合规
- **日出日落算法** 对表 5 地：北京 07:13 / 16:51、广州 06:49 / 17:40、赤道、特罗姆瑟（正确判定极夜），与中国气象台误差 1–2 分钟
- **定位全流程**：模拟 GPS 向北移动 550 米，显示「556 米 / 起点在南 180°」，与 haversine 计算一致
- **Mercator 投影 5 项恒等式**：(0,0) 必须落在世界像素正中、±85.0511° 必须正好贴住世界上下边缘、经纬往返误差 < 1e-9、z16 在北京必须约 1.83 m/px 且每降一级翻倍、瓦片经纬度范围与独立 Python 实现逐个对上。这些断言不依赖实现细节，写错了必然被卡住
- **瓦片渲染 6 项**：切图层后 `cov.ok > 0`、级别取整、包内不缺瓦片、y 是 XYZ 而非 TMS、**读画布像素确认颜色真的从底色变成街道色**、包外如实报「一张也没有」
- **overzoom 2 项**：放大到 z18.4 时退到 z16 放大显示（而不是空白），缩小到 z11.2 时退到 z13
- **MVT 解码 31 项**（纯 Node，不用浏览器）：10 个图层全部解出、图层顺序、extent 与 version、面环闭合、四个角的坐标与规范一致、bbox、中文属性往返、要素 id、含负增量的线、未知字段被跳过、bool true/false 与 double、zigzag 往返与具体值（−1100 → 2199）、空数据/全 0xFF/截断/HTML/纯文本五种坏数据都必须抛错
- **矢量渲染 6 项**：解出的瓦片数、要素真的进了绘制、标注放了出来、不认识的图层不影响渲染但被记录、**画布上 4.8 万个水色像素**、图层名不认识时不崩且报出图层名
- **样式引擎 9 项**：`==` / `in` / `!` / `all` / `has` 的正反两面、数据源写 `type` 也能命中、逐级插值端点与不外推、道路宽度分级与未知等级兜底
- **标注避让 3 项**：重叠时只放优先级高的、不重叠都放、贴边的直接丢
- **格式切换 6 项**：切矢量重算预估并传格式、地址模板自动换成 `.pbf`、缺 `{y}` 时禁用下载、切回栅格恢复 OSM 地址、下载参数含格式
- **瓦片格式 19 项**（纯 JDK）：PNG/JPEG/WebP/MVT 魔数识别、PNG 当矢量要拒、MVT 当栅格要拒、HTML 与 JSON 错误页要拒、短数据要拒
- **APK 静态校验**：权限清单 11 项、`foregroundServiceType=0x8`（location）、dex 内含 `TrackService` / `TrackPolicy` / `TileDownloader` / `TileStore` / `TileServer` / **`TileFormat`** / 9 个 `tile*` 桥接方法 / `serveTile` / `mimeOf` / `looksLike` / `setTorchMode` / `MediaStore`、`<queries>` 声明、启动入口与图标正确、版本号注入正确（`versionCode=6` / `versionName=2.4`）、v2 + v3 签名验证通过、APK 内资源与源码逐字节一致（含 `mvt.js`）

### 未验证

**没有在真机或模拟器上运行过。** 本机虚拟化固件开启但 hypervisor 未启动，跑模拟器需改系统设置并重启电脑。

**离线包下载链路也没有真机跑过**，具体未验证：手机网络下能否真正从瓦片源拿到图、`SQLiteDatabase` 批量事务在真实 eMMC 上的写入速度、1080p 下 400 张瓦片实际耗时。本机到 `tile.openstreetmap.org` 直连超时（无外网），连一张真实瓦片都没能取到；格式与 SQL 的正确性靠 `verify-schema.py` 在 PC 的 SQLite 上兜住。

**渲染器只用模拟瓦片验证过。** 测试里那张 256×256 的街道图是脚本画的，不是真的 OSM 瓦片。所以「投影对不对」有恒等式卡着，「贴图流程通不通」有像素采样卡着，但「真实 OSM 瓦片在真机 WebView 里能不能解码、拖动时够不够流畅」没有数据。真机上最可能的两处问题：一是 WebView 对 `shouldInterceptRequest` 的并发限制（一屏十几张图可能排队），二是大包（几十 MB）下 SQLite 的查询延迟。

**矢量链路同样只用自造瓦片验证过。** `tools/mvt-gen.py` 编码的瓦片守规范，但只有 864 字节、10 个图层。真实的 OpenMapTiles z15 瓦片动辄几十 KB、上万个要素、几何点数以万计——**解码耗时和每帧绘制耗时完全没有数据**。真机上最可能出问题的地方：

1. **解码开销**：一张 z15 瓦片解出上万个点，`decode` 是纯 JS 循环。缓存了 60 张，但首次进入一片新区域会在几帧里连续解 4–6 张，可能卡顿。缓解办法是解到 Web Worker 里（本项目没做，因为主线程现在还没被压到）。
2. **每帧绘制**：每个样式层都重走一遍要素，道路还要描边（同一批几何画两遍）。z16 城区一屏可能有几千条线段，Canvas 2D 到这里就开始掉帧。真需要的话得换 WebGL 或者做几何缓存。
3. **标注**：贪心避让在几百个候选时是毫秒级，上千个就未必。当前上限是 140 个框。

**矢量包的下载也没有真机跑过。** `tiles.openfreemap.org` 这个默认源本机连不上，连一份真实 pbf 都没下到过。魔数校验能保证"下到的不是错误页"，但保证不了"下到的是能画出来的包"。

因此若安装后打开是白屏，**最可能是资源拦截那一段的问题，不是内容问题**。排查顺序：

1. 确认 `assets/www/` 里七个文件都在（`aapt2 link` 不打包 assets，靠脚本追加，漏了必然白屏）
2. 用 `adb logcat | grep -i fieldkit` 看异常
3. 反馈现象，可加一层可见错误提示把真实原因打印到页面上

---

## 八、踩过的坑（改代码前先读）

| 坑 | 现象 | 处理 |
|---|---|---|
| `aapt2 link` 不打包 `assets/` | APK 只有 45 KB，装上是白屏 | 构建脚本末尾手动把 assets 追加进 zip |
| `.replace()` 替换串里 `$$` 是转义 | 单文件版把 `const $$ = …` 改成 `const $ = …`，报重复声明，整页白屏 | `build.mjs` 改用函数式替换，并对占位符缺失、残留外链做硬校验 |
| WebView 里 `a[download]` + blob 静默失败 | GPX 导出从来没成功过 | 改走原生 `MediaStore` 写入系统下载目录 |
| `file://` 不是安全上下文 | 定位 / 罗盘永远不可用 | 拦截 `https://appassets.local/*` 注入资源 |
| Android 11 包可见性 | 装了高德却跳浏览器 | Manifest 加 `<queries>` 声明 amap 包名与 scheme |
| 普通 App 不能画锁屏 | —— | 用 `VISIBILITY_PUBLIC` 常驻通知在锁屏展示坐标，这是合规且唯一可行的做法 |
| 二进制资源按 utf-8 文本返回 | 图片 / 字体可能损坏 | `WebResourceResponse` 对二进制资源传 `null` 编码 |
| `aapt2` 的版本注入参数不覆盖 manifest 显式声明 | 改了脚本里的 `--version-code 3`，构建出来的 APK 仍是 2.0 | manifest 里**不写** versionCode / versionName，版本号只留 `version.txt` 一处 |
| XML 注释里写了 `--` | `aapt2` 报 `not well-formed`，构建直接失败 | XML 注释中 `--` 非法，把参数名改写掉 |
| 自适应采样的静止档把距离阈值设大 | 静止后不再产生回调 → 永远发现不了重新移动，卡在省电档 | 静止档 `minDistance = 0`，用时间保底心跳；这条有单测守着 |
| `SQLiteDatabase` 的事务是**数据库级**的 | 多个下载线程各自 `beginTransaction()` 直接抛 `IllegalStateException` | 下载线程只拉字节入队，单独一个写线程消费并批量提交 |
| MBTiles 的 `tile_row` 是 **TMS**，不是 XYZ | 包能生成、能打开，但地图上下颠倒 / 位置全错，很难一眼看出 | `TileMath.yToTms(y,z) = 2^z−1−y`，落库前统一翻转；`verify-schema.py` 断言落库值必须是 10175 |
| 逐条 `insert` 每张都 fsync | 一万张要几分钟，用户以为卡死 | 批量事务（50 张一次）+ `SQLiteStatement` 预编译复用 + `synchronous=NORMAL` |
| 类选择器会盖掉 `[hidden]` | 用 `hidden` 属性藏按钮，结果 `display:grid` 让它照样显示 | 全局加 `[hidden]{display:none!important}` |
| `.btnrow` 固定两列 | 藏掉一个按钮后，剩下的那个只占半行，看着像布局错 | 改 `grid-auto-flow:column` + `auto-columns:1fr`，剩一个就自动占满 |
| 瓦片按 Mercator 切，示意图按「每像素固定米数」算 | 贴上去的瓦片和轨迹差几百米，越往南北越离谱；局部小范围看着像对的 | 整个投影换成 Web Mercator，用「(0,0) 必在正中」「±85.05° 必贴边」这类恒等式做单测 |
| 超出包的级别就「没瓦片」 | 用户放大到 z18、包只到 z16，看到一片空白，以为功能坏了 | `chooseZoom()` 退到 z16 把瓦片放大（overzoom），糊但位置对 |
| 一张瓦片取不到就只说「没有地图」 | 「这一片没下过」和「这一级没存」混成一句话，用户不知道该怎么办 | 统计里分开 `inBounds` 与 `zoomMiss`，给两种不同提示 |
| 一屏十几张图加载完各触发一次重绘 | 拖动时反复重绘，卡 | 加载完成只调 `scheduleMap()`，120ms 防抖合并成一次 |
| 提示卡写死宽度 | 第二行文字顶出卡片，压在缩放按钮上 | 宽度按 `measureText` 最长行算，上限再留出按钮位置 |
| 测试没清 `localStorage` | 上一次跑留下的半径档位、常亮开关被当默认值，断言基准漂移；失败现象与代码无关，极难查 | 测试注入的 INIT 里先 `localStorage.clear()`，每次都当刚装好的手机 |
| 函数参数里「先取游标、再读变长长度」 | `utf8(b, c.i, c.i + varint(c))`：JS 从左到右求值，第二个 `c.i` 是在游标被推进后才读的，偏移翻倍、直接越界 | 长度先落进局部变量再算区间（`strField`）。这条被 31 项 MVT 单测当场抓住 |
| 表达式求值把字面量转成布尔 | `if (!Array.isArray(e)) return !!e` → `'primary'` 变成 `true`，于是 `['==', ['get','class'], 'primary']` 永远不命中，整张底图空白 | 字面量原样返回。**这种错不会报错，只会让样式静默失效** |
| 栅格包被拿去当矢量数据画 | 每张都解码失败，用户看到"这里没地图"，但其实是图层选错了 | `packFor` / `chooseZoom` 都按 `format` 过滤，两种包互不串用 |
| 矢量源填了栅格地址（或反过来） | 状态全是 200，落库的却是错东西；包看着正常、地图打不开 | `TileFormat.looksLike` 按魔数筛：PNG 当矢量、MVT 当栅格都直接丢弃 |
| 矢量与栅格的单张体积当成一样 | 预估 7 MB 实际下 20 MB，用户以为出错 | `TileFormat.avgBytes` 分格式（18 KB / 45 KB），预估跟着格式走 |
| 每帧重算图层名 / 重解瓦片 | 拖动时 CPU 吃满 | 解码结果按 `pack/z/x/y` 缓存（60 张），图层名在解码时算一次 |

---

## 九、已知限制

- **矢量样式只有一套，且是按 OpenMapTiles 命名写的**。换一个 schema（比如自建 tilemaker 用 `road` / `water_area`）就什么都不画——好在会明确把图层名报出来。样式在 `V_STYLE` 表里，改起来不难，但**没有样式编辑器，也不支持加载外部 style.json**。
- **标注是贪心避让，不是全局最优**。MapLibre 用网格索引 + 多轮尝试，能放下更多且更均匀。这里为了三十行能跑、能单测，选择先放优先级高的、撞了就丢。密集城区会少放一些次要标注。
- **没有图标、没有线型图案**。POI 只有文字，没有咖啡杯那种小图标（那需要 sprite 精灵图）；虚线只有一种 dash 数组，没有铁路那种横杠纹理。
- **没有路名的逐字沿路弯曲**。路名是整串旋转贴上去的，弯曲的道路会偏离中线。这是 MapLibre 的 `text-repeat` + 字形排布才做得到的。
- **栅格与矢量不能混在一个包里**。一个 MBTiles 只有一种 `format`，想同时有两种就要下两个包——界面里两个都保留，切图层时各用各的。
- **没有瓦片时仍是示意图**。这是有意的：离线包是可选功能，不下载也能用，只是看不到街道。
- **单包上限 12000 张**。按 18 KB/张估，约 200 MB。要更大范围请分多个包下（每个包一个圆心）。
- **锁屏只能显示通知，不是壁纸级常驻**。要往锁屏上一直画东西需要系统级权限，普通应用做不到。
- **后台续航**。v2.1 起按移动状态自动分档采样（静止 60 秒一次、徒步 20 秒一次），比 v2.0 的每秒采样省得多，但**没有真机实测数据**，长线徒步仍建议配充电宝。锁定静止档后，最快也要一分钟才能发现你重新出发。
- **没有真机验证**（见第七节）。
- **知识库为通用常识整理**，不针对特定地区物种与法规，采食类内容请以当地实际为准。

---

## 十、后续可做

1. **解码放进 Web Worker**：现在解码在主线程，首次进入新区域会连解 4–6 张瓦片。挪到 Worker 里能彻底消除卡顿，代价是要处理瓦片缓存的消息传递
2. **几何缓存 + WebGL**：同一批道路几何每帧重走两遍（描边 + 路面）。城区几千条线段时这是主要的绘制开销
3. **外部 style.json**：让用户能加载 MapLibre 的样式文件，这样自建源也能用现成样式
4. **图标与 sprite**：POI 只有文字，缺图标
2. **收藏点**：水源、避难所、营地标记，带备注和距离
3. **轨迹回放与海拔剖面图**
4. **多语言**：目前全中文
5. **电量实测**：当前的低功耗策略只有逻辑单测，还缺真机上的实际耗电对比数据

---

## 十一、来源与致谢

界面与功能设计参考了两个开源项目，**代码与文案全部重写，未复制其源码**：

- [hehuaqitom/survival-guide](https://github.com/hehuaqitom/survival-guide) — 离线单文件、暗色风格、知识分类的组织方式
- [kylecorry31/Trail-Sense](https://github.com/kylecorry31/Trail-Sense) — 「用手机传感器算出救命信息」的产品思路（返程导航、日照倒计时、气压推测天气）

原仓库中的「武器大全」板块未采用。

---

## 十二、签名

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
