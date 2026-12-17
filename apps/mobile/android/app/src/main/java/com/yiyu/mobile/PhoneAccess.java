package com.yiyu.mobile;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.provider.Settings;
import android.view.accessibility.AccessibilityManager;
import android.widget.Toast;

/** Distinguish the task service from the independent launcher decoration service. */
final class PhoneAccess {
    private PhoneAccess() {}

    static String state(Context context) {
        if (!BuildConfig.PRIVATE_PHONE_USE) return "unsupported";
        if (PhoneTaskService.get() != null) return "connected";
        try {
            AccessibilityManager manager = context.getSystemService(AccessibilityManager.class);
            if (manager == null) return "unknown";
            ComponentName target = new ComponentName(context, PhoneTaskService.class);
            for (AccessibilityServiceInfo info : manager.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)) {
                if (info.getResolveInfo() == null || info.getResolveInfo().serviceInfo == null) continue;
                android.content.pm.ServiceInfo service = info.getResolveInfo().serviceInfo;
                if (target.equals(new ComponentName(service.packageName, service.name))) return "connecting";
            }
            return "disabled";
        } catch (RuntimeException unavailable) { return "unknown"; }
    }

    static void settings(MainActivity activity) {
        if (!BuildConfig.PRIVATE_PHONE_USE) return;
        activity.runOnUiThread(() -> {
            if (!activity.hasWindowFocus() || activity.isFinishing()) return;
            try { activity.startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)); }
            catch (RuntimeException unavailable) {
                Toast.makeText(activity, "请在系统无障碍设置中找到「一隅 · 手机代办」", Toast.LENGTH_LONG).show();
            }
        });
    }
}
