# 植物识别模型（v2：有毒植物校准试用）

来源：[quarrying/quarrying-plant-id](https://github.com/quarrying/quarrying-plant-id)

- 原模型：`plantid/models/quarrying_plantid_model.onnx`（Git LFS，30,986,056 字节，4,066 类）
- 本目录 `model.onnx`：**QDQ 静态 INT8、opset 13、8,164,260 字节**
  - SHA-256：`cdaf16c04f0edee97093d6c531eb23e8e54a712666af4008933caab3cfd4e3dc`
  - 量化：先把原模型从 opset 9 转到 opset 13，再用 `onnxruntime.quantization.quantize_static`
    （QDQ，per-channel，activation=QUInt8，weight=QInt8，MinMax）。
  - **量化校准集（36 张）**：仓库 3 张示例图各做 6 种增强（18 张） + 9 种有毒/有害植物各取前 2 张
    Wikimedia Commons 图片（18 张）。9 种为：蓖麻、石蒜、马缨丹、夹竹桃、天仙子、铃兰、秋水仙
    + OOD 的颠茄、毒芹。与第一版只用 18 张示例图增强相比，这次把有毒植物图片也纳入了量化校准。
- `labels.json`：原仓库标签映射（4066 物种，中文名 `科_属_种` + 拉丁名，约 1 MB）。
- 预处理：短边缩放到 224 → 中心裁剪 224×224 → RGB → ImageNet mean/std → NCHW float32。
- 输入：`input.1` `[1,3,224,224]` float32；输出：`477` `[1,4066]` logits。
- 运行时：Android 里用 ONNX Runtime 1.18.0；先对 logits 除以温度，再做 softmax。
- `manifest.json` 中记录：`temperature = 0.6`、`low_confidence_threshold = 0.5`，App 会读取这两个值。
- 许可证：原模型与代码为 **3-clause BSD**，见 `LICENSE-quarrying-plant-id.txt`。

## 置信度校准记录（非常小的试校准集，不能当作正式评估）

数据来源：Wikimedia Commons 的 9 种有毒/有害植物各 6 张，共 54 张（下载清单与许可见
`calibration/commons_manifest.json`；图片本身不入库，只在本地用于校准/评估）。
其中 7 种在模型 4066 类里有标签（蓖麻、石蒜、马缨丹、夹竹桃、天仙子、铃兰、秋水仙），
颠茄与毒芹不在模型标签里，仅作为 OOD 负样。

划分：
- 量化校准：每种前 2 张 + 示例图增强 18 张 = 36 张；
- 温度拟合（需要真实标签）：7 种 in-distribution 的第 3–4 张，共 14 张；
- 留出评估：7 种的第 5–6 张，共 14 张；
- OOD 检测：颠茄、毒芹各 6 张，共 12 张。

结果（ONNX Runtime 1.32，桌面 CPU；温度为在拟合集上最小化 NLL 选出的）：

| 模型/设置 | 留出集 top-1 | NLL | ECE(5 bin) |
|---|---|---|---|
| 旧量化模型（未含毒植物校准），T=1 | 6/14 = 0.429 | 3.962 | 0.182 |
| 旧模型拟合温度 T=0.55 | 0.429 | 4.544（变差） | 0.244（变差） |
| 新模型（含毒植物校准），T=1 | 0.429 | 4.263 | 0.206 |
| 新模型拟合温度 T=0.6 | 0.429 | 4.760（变差） | **0.162（改善）** |

- 温度 T=0.6 是根据校准集 NLL 选出的；但在仅 14 张的留出集上 NLL 变差、ECE 改善，样本太小，
  **这个“校准”只能验证流程，不能当作可靠结论**；
- 7 种有毒植物留出集上模型 top-1 只有 43%（6/14），多张图片置信度在 0.05–0.3，说明模型对
  Commons 照片域的识别并不可靠；
- 新模型在 3 张仓库示例图上 top-1 仍全对；但温度 0.6 会把概率锐化（示例：一串红 0.36→0.96），
  容易让用户误以为更可信，所以 UI 仍需保留低置信度警告；
- OOD 检测很弱：T=0.6、阈值 0.5 时，OOD 12 张中拒绝 66.7%，in-distribution 42 张中也会拒绝 33.3%；
- 因而 App 只把置信度当“参考”，所有结果都明确提示：不可用于判断可食性；可食/用途资料仅覆盖部分物种。

**后续必须做的事**：
1. 扩大有标签的数据集（尤其中国野外照片），按物种分层做校准/评估；
2. 重新选温度（或使用 focal loss / 校准集交叉验证），要求 NLL 与 ECE 同时改善；
3. 训练独立的“有毒/有害 vs 未知”拒识头，或对 OOD 做专门检测；
4. 完备的用途/可食性资料库需要权威、可再分发的数据来源与专业审校。

桌面耗时（样本图，30 次平均；ORT 1.32 CPU）：FP32 约 3.7 ms，第一版 QDQ 约 9.6 ms；新模型未单独测。
真机耗时与内存未验证。

原始模型与标签版权归原作者所有（License Agreement For quarrying-plant-id,
Copyright (c) 2021, Kang Kai (quarrying@qq.com), all rights reserved.）。
Commons 图片来源、许可与作者见 `calibration/commons_manifest.json`；使用/再分发图片前请按各自许可执行。
