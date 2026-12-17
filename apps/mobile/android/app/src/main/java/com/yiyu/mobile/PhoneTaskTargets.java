package com.yiyu.mobile;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/** Resolve only the applications addressed by the user, never navigation or search content. */
final class PhoneTaskTargets {
    private static final Map<String, String[]> APP_ALIASES = new LinkedHashMap<>();
    static {
        APP_ALIASES.put("tv.danmaku.bili", new String[]{"bilibili", "哔哩哔哩", "b站", "b 站"});
        APP_ALIASES.put("tv.danmaku.bilibilihd", new String[]{"bilibili hd", "哔哩哔哩hd", "b站hd", "bilibili", "哔哩哔哩", "b站"});
        APP_ALIASES.put("com.bilibili.app.in", new String[]{"bilibili国际版", "哔哩哔哩国际版", "bilibili", "哔哩哔哩", "b站"});
        APP_ALIASES.put("com.tencent.mm", new String[]{"微信", "wechat", "weixin", "wx"});
        APP_ALIASES.put("com.tencent.mobileqq", new String[]{"qq", "手机qq", "腾讯qq"});
        APP_ALIASES.put("com.tencent.qqmusic", new String[]{"qq音乐", "qqmusic", "手机qq音乐", "腾讯qq音乐"});
        APP_ALIASES.put("com.android.chrome", new String[]{"chrome", "浏览器"});
        APP_ALIASES.put("com.android.settings", new String[]{"设置", "系统设置", "settings"});
    }

    private PhoneTaskTargets() {}

    private static String normalized(String value) {
        return value.toLowerCase(Locale.ROOT).replaceAll("[\\s　]+", "");
    }

    // Keep known names reserved even if the package is missing. In particular,
    // a missing QQ Music must never make a music request fall through to QQ.
    private static Map<String, Set<String>> names(Map<String, String> available) {
        Map<String, Set<String>> names = new LinkedHashMap<>();
        APP_ALIASES.forEach((owner, aliases) -> {
            for (String alias : aliases) {
                Set<String> owners = names.computeIfAbsent(normalized(alias), ignored -> new LinkedHashSet<>());
                if (available.containsKey(owner)) owners.add(owner);
            }
        });
        available.forEach((owner, label) -> {
            String title = normalized(label);
            if (!title.isEmpty()) names.computeIfAbsent(title, ignored -> new LinkedHashSet<>()).add(owner);
        });
        return names;
    }

    static String single(Map<String, String> available, String target) {
        String name = normalized(target);
        if (name.isEmpty()) return null;
        if (available.containsKey(name)) return name;
        Set<String> owners = names(available).get(name);
        if (owners != null) return owners.size() == 1 ? owners.iterator().next() : null;
        String partial = null;
        for (Map.Entry<String, String> entry : available.entrySet()) {
            if (!normalized(entry.getValue()).contains(name)) continue;
            if (partial != null) return null;
            partial = entry.getKey();
        }
        return partial;
    }

    private static boolean latin(char ch) {
        return ch >= 'a' && ch <= 'z' || ch >= '0' && ch <= '9';
    }

    static List<String> match(Map<String, String> available, String goal) {
        String text = normalized(goal);
        Map<String, Set<String>> names = names(available);
        List<String> result = new ArrayList<>();
        int end = 0;
        for (int at = 0; at < text.length(); at++) {
            String best = "";
            for (String name : names.keySet()) {
                if (name.length() <= best.length() || !text.startsWith(name, at)) continue;
                int after = at + name.length();
                if (at > 0 && latin(text.charAt(at - 1)) && latin(name.charAt(0))
                    || after < text.length() && latin(text.charAt(after)) && latin(name.charAt(name.length() - 1))) continue;
                best = name;
            }
            if (best.isEmpty()) continue;
            if ((best.equals("手机") || best.equals("平板")) && at + best.length() < text.length()
                && "上的".indexOf(text.charAt(at + best.length())) >= 0) continue;
            String before = text.substring(end, at);
            boolean directed = before.matches(".*(?:打开|启动|进入|前往|切换到|转到|使用|用|在|操作|进入到|手机|平板)(?:一下)?(?:我的|我这台)?(?:手机|平板)?(?:上)?(?:面)?(?:的)?[「“《]?");
            if (result.isEmpty()) {
                if (!directed && (best.length() == 1 || before.matches(".*(?:播放|搜索|查找|输入|填写|打开|启动|进入|使用|操作).*"))) continue;
            } else {
                if (!directed && !before.matches("(?:和|与|、|以及)")) continue;
                if (before.matches(".*(?:播放|搜索|查找|输入|填写).*") && !before.matches(".*(?:再|然后|接着)(?:打开|启动|切换到|用|进入|在)$")) continue;
            }
            Set<String> owners = names.get(best);
            if (owners.size() != 1) return Collections.emptyList();
            String owner = owners.iterator().next();
            if (!result.contains(owner)) result.add(owner);
            end = at + best.length();
            at = end - 1;
        }
        return result;
    }
}
