# promo-video

制作产品宣传片、功能演示、音乐卡点片、动态图形讲解、真人口播和竖屏短视频的中文技能。覆盖写稿、分镜、配音、配乐、音效、自动质检和 4K 导出。

从 [SKILL.md](SKILL.md) 开始。

## 能做什么

- **写稿与分镜**：[写稿与设计](参考/写稿与设计.md) · [分镜与节奏](参考/宣传片分镜与节奏.md)
- **画面与声音**：[画面与手法](参考/画面与手法.md) · [配音与配乐](参考/配音.md) · [口播粗剪](参考/口播粗剪.md)
- **三维**：[三维与出图](参考/3D与出图.md) · [写实镜头盲审](参考/写实镜头盲审.md)
- **检查与交付**：[局部复核](参考/局部复核.md) · [多版本与续做](参考/多版本与续做.md) · [审片与交付](参考/审片与交付.md)

## 安装

把仓库放进您的技能目录，文件夹名保持 `promo-video`：

```bash
git clone https://github.com/XX888QM/promo-video-skill.git 您的技能目录/promo-video
```

需要 Node、Python 3、FFmpeg 和一个 Remotion 工程。Remotion 有自己的许可，公司使用前请查看 [remotion.dev/license](https://www.remotion.dev/license)。

下面这些按需安装，缺了只影响对应功能：

| 功能 | 需要 | 默认位置或环境变量 |
|---|---|---|
| 镜头检索、节拍、配乐跟随人声、音效试听页 | [zmcutskill](https://github.com/zmskill/zmcutskill)、[video-shotcraft](https://github.com/Vincentwei1021/video-shotcraft) | 与本技能同级目录 |
| 本地音效库 | SFX Kit | `SFX_KIT_DIR` |
| 自有镜头库 | 自己登记的镜头卡 | `PROMO_SHOTS_DIR` |
| 配音 | IndexTTS 或 Breeze，自备有授权的参考录音 | `VO_REF`、`VO_REF_TEXT`、`BREEZE_DIR` |
| 配乐生成 | ACE-Step 1.5 | `ACE_DIR` |
| 照片放大 | Real-ESRGAN | `REALESRGAN` |

多素材粗剪需要 Python 3.11 或更高版本、NumPy、FFmpeg 和 FFprobe。导出初剪需要 FFmpeg 的 `scale` 滤镜支持 `reset_sar`，并提供 `libx264` 编码器。语音识别沿用[口播粗剪](参考/口播粗剪.md)的环境。用一张剪辑表记录重录取舍和调色选择，先试听，再导出 720p 初剪。工作目录含原片路径、台词和试听文件，请放在仓库之外。

同一台设备上的多个客户端可以通过目录软链接共用一份技能。先保留各自的改动，再让入口指向同一个真实目录。配套镜头库默认放在真实目录旁边，音效也可通过 `SHOTCRAFT_DIR` 指定镜头库根目录。

多个客户端共用时，让它们读取同一个真实技能目录。若客户端会将链接转换为独立副本，优先用它的目录发现设置直接指定主库，避免同名旧副本优先加载。可选的镜头和配乐工具也能单独存放，设置 `PROMO_RESOURCE_DIR` 指向包含 `zm-promo-freedom` 和 `zm-talk-visual` 的父目录。默认仍查找同级目录，第三方资源须自行取得并遵守原许可。

用 `node scripts/shots.mjs --brief "功能演示"` 查[标杆索引](参考/工具与范例.md#标杆索引)。首次使用请填写[用户偏好](用户偏好.md)。脚本主要在 macOS（Apple 芯片）上使用过，其他系统未验证。

## 本地复盘

授权记录后，按[交付写回](参考/审片与交付.md#交付写回)将脱敏经验合并到 `经验记录.md`。同一版本共用一节，无新增不改文件。仅把明确认可的范围作为标杆。通过 `--brief "项目名 · 版本"` 检索。普通质检不写入，单独导出视频也不会触发写回。

复盘使用 Python 3 的 `fcntl` 文件锁，适用于支持目录锁的本地文件系统。经验文件是版本库中的模板，填写后请将私人改动留在本机。不要将客户原文、身份信息或凭证交给脚本。

## 自检

```bash
node --test scripts/*.test.mjs
node scripts/duck.test.mts
python3 scripts/takes_test.py
python3 scripts/recap_test.py
```

音效测试需要本机有 SFX Kit。

## 致谢

本技能借鉴了 [Table-VideoSOP](https://github.com/duoduoler-ops/Table-VideoSOP)、[garden-skills](https://github.com/ConardLi/garden-skills)、[zmcutskill](https://github.com/zmskill/zmcutskill)、[video-shotcraft](https://github.com/Vincentwei1021/video-shotcraft) 等项目，完整名单、用在哪里和各自许可见[致谢](致谢.md)。

## 许可

自有代码和文字采用 [MIT](LICENSE)。第三方部分按各自许可，见[致谢](致谢.md)。
