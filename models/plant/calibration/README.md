# 有毒/有害植物校准集说明

本目录记录用于量化校准和置信度校准的图片元数据，**不包含图片文件**。

- `commons_manifest.json`：54 张 Wikimedia Commons 图片的物种、标题、作者、许可证、页面链接。
  - 7 个模型内物种：蓖麻、石蒜、马缨丹、夹竹桃、天仙子、铃兰、秋水仙（每物种 6 张）
  - 2 个 OOD 物种：颠茄、毒芹（每物种 6 张）
- `calibration_report.json`：每次划分的样本数、top-1、NLL、ECE、OOD 统计和阈值曲线。

图片均按各自 Commons 许可使用（CC BY / CC BY-SA / Public Domain）；如需再分发或随 App 分发，
请保留作者署名与许可信息。校准集很小，只用于技术流程验证，不足以作为生产级模型评估。
