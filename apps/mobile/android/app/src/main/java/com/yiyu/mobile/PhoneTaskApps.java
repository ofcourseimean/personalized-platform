package com.yiyu.mobile;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

final class PhoneTaskApps {
    static final class App {
        final String label;
        final ComponentName component;
        App(String label, ComponentName component) { this.label = label; this.component = component; }
        String owner() { return component.getPackageName(); }
    }

    private PhoneTaskApps() {}

    static List<App> available(Context context) {
        String launcher = DesktopSense.launcher(context);
        Intent query = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        List<ResolveInfo> candidates = context.getPackageManager().queryIntentActivities(query, 0);
        Map<String, App> apps = new LinkedHashMap<>();
        for (ResolveInfo candidate : candidates) {
            if (candidate.activityInfo == null || !candidate.activityInfo.exported || !candidate.activityInfo.enabled) continue;
            String name = candidate.activityInfo.packageName;
            if (!PhoneActionPolicy.canTarget(name, context.getPackageName(), launcher)) continue;
            CharSequence label = candidate.loadLabel(context.getPackageManager());
            String title = PhoneActionPolicy.outbound(label == null ? name : label.toString(), 60);
            apps.putIfAbsent(name, new App(title.isEmpty() ? name : title, new ComponentName(name, candidate.activityInfo.name)));
        }
        List<App> result = new ArrayList<>(apps.values());
        java.text.Collator chinese = java.text.Collator.getInstance(java.util.Locale.SIMPLIFIED_CHINESE);
        result.sort((left, right) -> chinese.compare(left.label, right.label));
        return result;
    }

    static boolean open(Context context, App app) {
        try {
            Intent intent = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setComponent(app.component).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            return true;
        } catch (RuntimeException error) { return false; }
    }
}
