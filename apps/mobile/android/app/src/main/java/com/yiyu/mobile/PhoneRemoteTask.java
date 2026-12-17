package com.yiyu.mobile;

import android.app.KeyguardManager;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import java.util.List;
import java.util.function.BiConsumer;
import java.util.function.BooleanSupplier;

/** Dispatches phone actions from the main thread under the current device policy. */
final class PhoneRemoteTask {
    private PhoneRemoteTask() {}

    static void start(Context context, String key, String action, String goal, boolean confirmed,
                      BiConsumer<String, String> outcome) {
        start(context, key, action, goal, confirmed, () -> true, outcome);
    }

    static void start(Context context, String key, String action, String goal, boolean confirmed,
                      BooleanSupplier authorized, BiConsumer<String, String> outcome) {
        new Handler(Looper.getMainLooper()).post(() -> {
            try {
                if (!authorized.getAsBoolean()) {
                    outcome.accept("cancelled", "当前无法继续这项联动操作。");
                    return;
                }
                if (!MainActivity.foreground && key.contains("/") && !LinkKeepAliveService.isEnabled(context)) {
                    outcome.accept("failed", "手机的一隅未开启后台在线。请回到一隅后重新发起。");
                } else if (!unlocked(context)) {
                    outcome.accept("failed", "手机已熄屏或锁定。请解锁后重新发起。");
                } else if ("open_app".equals(action)) {
                    PhoneAppLaunch.start(context, key, goal, outcome);
                } else if ("open_url".equals(action)) {
                    if (DeviceLinkActions.openUrl(context, goal)) outcome.accept("submitted", "已交给 Android 打开网址。");
                    else outcome.accept("failed", "网址不可打开，请检查 HTTPS 链接。");
                } else if ("assist".equals(action)) {
                    assist(context, key, goal, confirmed, outcome);
                } else outcome.accept("failed", "手机暂不支持这项跨端操作。");
            } catch (RuntimeException error) {
                outcome.accept("failed", "手机无法执行这项跨端操作。");
            }
        });
    }

    static boolean unlocked(Context context) {
        KeyguardManager keyguard = context.getSystemService(KeyguardManager.class);
        android.os.PowerManager power = context.getSystemService(android.os.PowerManager.class);
        return power != null && power.isInteractive() && keyguard != null && !keyguard.isKeyguardLocked() && !keyguard.isDeviceLocked();
    }

    private static void assist(Context context, String key, String goal, boolean confirmed,
                               BiConsumer<String, String> outcome) {
        if (!BuildConfig.PRIVATE_PHONE_USE || !confirmed) {
            outcome.accept("failed", BuildConfig.PRIVATE_PHONE_USE ? "请先在发起设备确认本次手机代办。" : "公开版未启用 App 内代办。");
            return;
        }
        String rawGoal = goal == null ? "" : goal.trim();
        if (rawGoal.length() > 600) {
            outcome.accept("failed", "本次手机代办目标超过 600 字，请缩短后重试。");
            return;
        }
        String safeGoal = PhoneActionPolicy.outbound(rawGoal, 600);
        if (safeGoal.isEmpty() || PhoneActionPolicy.privateField(rawGoal)) {
            outcome.accept("failed", "请提供普通代办目标。账号凭据、验证码和支付步骤需要亲自处理。");
            return;
        }
        PhoneTaskService service = PhoneTaskService.get();
        if (service == null) {
            outcome.accept("failed", "connecting".equals(PhoneAccess.state(context))
                ? "已开启手机代办权限，但无障碍服务尚未连接。请在手机上检查服务状态后重试。"
                : "请先在手机上开启「一隅 · 手机代办」无障碍权限。");
            return;
        }
        if (service.active()) {
            outcome.accept("failed", "手机已有代办正在执行，请先在手机结束上一项。");
            return;
        }
        if (!SecretStore.exists(context, SecretStore.MODEL)) {
            outcome.accept("failed", "请先在手机的一隅设置中配置对话模型。");
            return;
        }
        List<PhoneTaskApps.App> apps = DeviceLinkActions.matchTaskApps(context, safeGoal);
        if (apps.isEmpty() || apps.size() > 5) {
            outcome.accept("failed", "未能唯一匹配手机上可代办的应用。请检查是否已安装，并写明一到五个应用的完整名称。");
            return;
        }
        if (!service.start(service, safeGoal, apps, false, key, outcome)) {
            outcome.accept("failed", "无法启动手机代办，请检查解锁状态、无障碍服务和应用启动权限。");
        }
    }
}
