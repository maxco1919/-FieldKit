# 植物识别用到的外部资料与参考

本模块在 Android 端离线运行，不联网。以下为查阅过的公开资料，仅作整理参考，不是权威鉴定依据。

## 开源项目

- [quarrying/quarrying-plant-id](https://github.com/quarrying/quarrying-plant-id)
  - 模型本体：`plantid/models/quarrying_plantid_model.onnx`（4000+ 类，约 29.5 MB，3-clause BSD）
  - 预处理：短边缩放到 224 → 中心裁剪 → ImageNet mean/std
  - 标签：`quarrying_plantid_label_map.json`（含中文名 `科_属_种` 与拉丁名）
- [plantnet/PlantNet-300K](https://github.com/plantnet/PlantNet-300K)
  - 1,000 种、306,087 张图的植物数据集，含 DINOv3 微调模型；BSD-2-Clause，数据集在 Zenodo，图片许可逐张标注；模型体积对离线手机偏大，仅作未来训练/评估数据来源参考
- [Pl@ntNet offline documentation](https://docs.plantnet.org/en/tutorials/install-the-offline-embedded-mode/)
  - 官方 App 提供离线/嵌入式识别模式，需登录后下载离线模型；模型不对外提供下载
- [mohamedaminehamdi/leaf-and-gill](https://github.com/mohamedaminehamdi/leaf-and-gill)
  - 开源离线植物/真菌识别 PWA，BioCLIP 2，约 11,896 类，约 600 MB fp16 ONNX；提供“很可能是/可能/不确定”可信度条、有毒相似种警告、Wikipedia 摘要、易混种列表的思路，本模块借鉴了其可信度条与“易混种警告”交互
- [saulshanabrook/pfaf-data](https://github.com/saulshanabrook/pfaf-data)
  - Plants For A Future 网站抓取的植物用途数据库（8,796 种，含用途/养护/图片），数据版权归 PFAF，未直接复制；用途字段整理了常见植物与有毒植物

## 内置资料

- `models/plant/labels.json`：模型自带的 4,066 个分类单元标签（中文名按 `科_属_种` 格式，另有拉丁名）
- `web/plant-facts.json`：约 56 条手动整理的常见植物用途/可食性/毒性提示
- `web/plant-lookalikes.json`：22 个属的易混/有毒近缘属提示

## 说明

- 所有识别结果只供科普参考，不可作为采食、药用或专业鉴定的依据；
- 野外采食风险极高，请务必以当地专业人士意见为准。
