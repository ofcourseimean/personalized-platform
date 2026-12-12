# 小鱼全身原画与动作

2026-12-12 · DEC129。以用户选定的第一版海洋风连衣裙为参考，经内置 ImageGen 补绘。poses.png 保存站姿和面部，seat.png 提供坐姿下半身，lining.png 只在加载时采样肩膀后方的头发。以上三张均为 1024×1536。parts.png 为 1536×1024，依次保存左右放松手臂与两种张掌手臂。站坐共用上半身，袖口随上臂转动，手腕分别定位。替换图层时须重新检查坐标。

桌面和手机在首次使用时等待 loadXiaoyu 完成，再在 480×960 逻辑画布上调用 drawXiaoyu。站姿鞋底 y 约 936，坐姿接触面 y 约 520。绘制方负责清屏、屏幕方位、缩放和暂停。站坐切换短暂混合。预制动作使用关节关键帧，摄像头、鼠标、语音状态或触摸决定注视与反应。嘴型按说话状态变化，不读取声波。没有引入 Live2D SDK。

改动图集后先构建移动 Web，再运行 node apps/mobile/checks/pet-stage-check.mjs --widgets 导出 Android 两个静态组件。Windows 可在预览入口添加 ?pixel-pet-preview&style=full&side=bottom-edge 检查落座、切换和放大。桌面设置缩略图位于 pixel-pet/full/preview.png。
