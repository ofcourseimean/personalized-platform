# 小鱼全身原画与动作

2026-12-12 · DEC129。以项目的 pixel-free-v1.png 为身份参考，经内置 ImageGen 生成透明站姿、坐姿与分件图。poses.png 保存补绘后的两个躯干和面部采样区，parts.png 保存左右上臂和带手的前臂。两个图集均为 1536×1024，替换原画时须重新检查坐标。

桌面和手机在首次使用时等待 loadXiaoyu 完成，再在 480×960 逻辑画布上调用 drawXiaoyu。站姿鞋底 y 约 936，坐姿接触面 y 约 520。绘制方负责清屏、屏幕方位、缩放和暂停。站坐切换短暂混合。预制动作使用关节关键帧，摄像头、鼠标、语音状态或触摸决定注视与反应。嘴型按说话状态变化，不读取声波。没有引入 Live2D SDK。

改动图集后先构建移动 Web，再运行 node apps/mobile/checks/pet-stage-check.mjs --widgets 导出 Android 两个静态组件。Windows 可在预览入口添加 ?pixel-pet-preview&style=full&side=bottom-edge 检查落座、切换和放大。桌面设置缩略图位于 pixel-pet/full/preview.png。
