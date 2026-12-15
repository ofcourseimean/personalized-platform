package com.yiyu.mobile;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

public final class NotificationMirrorService extends NotificationListenerService {
    static final String PREFS = "yiyu_link_mirror";
    static final String KEY_ENABLED = "enabled";
    static final String KEY_QUICK_REPLY = "quickReply";
    static final String KEY_KEEP_ALIVE = "keepAlive";
    static final String KEY_PACKAGES = "packages";

    static final class ReplyResult {
        final boolean ok;
        final String note;
        ReplyResult(boolean ok, String note) { this.ok = ok; this.note = note; }
    }

    private static final class ReplyTarget {
        final PendingIntent intent;
        final RemoteInput[] inputs;
        final String resultKey;
        ReplyTarget(PendingIntent intent, RemoteInput[] inputs, String resultKey) {
            this.intent = intent;
            this.inputs = inputs;
            this.resultKey = resultKey;
        }
    }

    private static final NotificationDispatch DISPATCH = new NotificationDispatch();
    private static final Map<String, ReplyTarget> REPLY_CACHE = Collections.synchronizedMap(
        new LinkedHashMap<>(40, 0.75f, true) {
            @Override protected boolean removeEldestEntry(Map.Entry<String, ReplyTarget> eldest) { return size() > 40; }
        }
    );
    private static final Map<String, Long> RECENT_DEDUP = Collections.synchronizedMap(new HashMap<>());

    private static volatile boolean connected;
    // Only the most recently completed request, without any message or device data.
    private static volatile NotificationTiming latest;

    static void reconnectIfNeeded(Context context) {
        if (connected || !context.getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(KEY_ENABLED, false)) return;
        try {
            if (isPermissionGranted(context)) requestRebind(new ComponentName(context, NotificationMirrorService.class));
        } catch (RuntimeException ignored) { /* Report disconnected until the system actually binds. */ }
    }

    @Override public void onListenerConnected() {
        super.onListenerConnected();
        connected = true;
    }

    @Override public void onListenerDisconnected() {
        super.onListenerDisconnected();
        connected = false;
        reconnectIfNeeded(this);
    }

    @Override public void onDestroy() {
        connected = false;
        super.onDestroy();
    }

    static boolean isPermissionGranted(Context context) {
        String enabled = Settings.Secure.getString(context.getContentResolver(), "enabled_notification_listeners");
        if (enabled == null || enabled.isEmpty()) return false;
        ComponentName target = new ComponentName(context, NotificationMirrorService.class);
        String flat = target.flattenToString();
        String shortFlat = target.flattenToShortString();
        for (String part : enabled.split(":")) {
            String trimmed = part.trim();
            if (trimmed.equals(flat) || trimmed.equals(shortFlat)) return true;
        }
        return false;
    }

    static JSONObject getConfigStatus(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, MODE_PRIVATE);
        Set<String> packages = allowedPackages(prefs);
        JSONArray arr = new JSONArray();
        for (String pkg : packages) arr.put(pkg);
        JSONObject obj = new JSONObject();
        try {
            obj.put("permissionGranted", isPermissionGranted(context));
            obj.put("enabled", prefs.getBoolean(KEY_ENABLED, false));
            obj.put("quickReply", prefs.getBoolean(KEY_QUICK_REPLY, true));
            obj.put("keepAlive", prefs.getBoolean(KEY_KEEP_ALIVE, false));
            obj.put("packages", arr);
            obj.put("listenerConnected", connected);
            NotificationTiming sample = latest;
            if (sample != null && prefs.getBoolean(KEY_ENABLED, false)) {
                obj.put("lastDelivery", new JSONObject().put("at", sample.at())
                    .put("listenerMs", sample.listenerMs()).put("prepareMs", sample.prepareMs())
                    .put("requestMs", sample.requestMs()).put("stored", sample.stored()));
            }
            LinkKeepAliveService.describe(context, prefs, obj);
        } catch (Exception ignored) { }
        return obj;
    }

    static boolean updateConfig(Context context, String json) {
        try {
            JSONObject obj = new JSONObject(json);
            SharedPreferences prefs = context.getSharedPreferences(PREFS, MODE_PRIVATE);
            SharedPreferences.Editor editor = prefs.edit();
            if (obj.has(KEY_ENABLED)) editor.putBoolean(KEY_ENABLED, obj.getBoolean(KEY_ENABLED));
            if (obj.has(KEY_QUICK_REPLY)) editor.putBoolean(KEY_QUICK_REPLY, obj.getBoolean(KEY_QUICK_REPLY));
            if (obj.has(KEY_PACKAGES)) {
                JSONArray arr = obj.getJSONArray(KEY_PACKAGES);
                Set<String> pkgs = new HashSet<>();
                for (int i = 0; i < arr.length(); i++) {
                    String pkg = arr.optString(i, "").trim();
                    if (!pkg.isEmpty() && pkg.length() <= 120) pkgs.add(pkg);
                }
                editor.putStringSet(KEY_PACKAGES, pkgs);
            }
            boolean saved = editor.commit();
            if (saved && obj.optBoolean(KEY_ENABLED)) reconnectIfNeeded(context);
            if (saved && !prefs.getBoolean(KEY_ENABLED, false)) latest = null;
            return saved;
        } catch (Exception ignored) {
            return false;
        }
    }

    private static Set<String> allowedPackages(SharedPreferences prefs) {
        Set<String> stored = prefs.getStringSet(KEY_PACKAGES, null);
        if (stored != null) return stored;
        Set<String> defaults = new HashSet<>();
        defaults.add("com.tencent.mm");
        defaults.add("com.tencent.mobileqq");
        return defaults;
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;
        long now = System.currentTimeMillis();
        long started = SystemClock.elapsedRealtime();
        long posted = sbn.getPostTime();
        String pkg = sbn.getPackageName();
        if (pkg == null || pkg.equals(getPackageName())) return;
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        if (!prefs.getBoolean(KEY_ENABLED, false)) return;
        if (!allowedPackages(prefs).contains(pkg)) return;

        Notification notification = sbn.getNotification();
        if (notification == null) return;
        if ((notification.flags & Notification.FLAG_ONGOING_EVENT) != 0) return;
        if ((notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;

        Bundle extras = notification.extras;
        String title = safeText(extras != null ? extras.getCharSequence(Notification.EXTRA_TITLE) : null, 120);
        CharSequence bigText = extras != null ? extras.getCharSequence(Notification.EXTRA_BIG_TEXT) : null;
        CharSequence plainText = extras != null ? extras.getCharSequence(Notification.EXTRA_TEXT) : null;
        String text = safeText(bigText != null && bigText.length() > 0 ? bigText : plainText, 1200);
        if (title.isEmpty() && text.isEmpty()) return;

        String dedupKey = pkg + "\n" + title + "\n" + text;
        synchronized (RECENT_DEDUP) {
            Long last = RECENT_DEDUP.get(dedupKey);
            if (last != null && now - last < 5_000L) return;
            RECENT_DEDUP.put(dedupKey, now);
            if (RECENT_DEDUP.size() > 80) RECENT_DEDUP.entrySet().removeIf(e -> now - e.getValue() > 15_000L);
        }

        ReplyTarget replyTarget = extractReplyTarget(notification);
        String key = sbn.getKey();
        if (key != null && !key.isEmpty() && replyTarget != null) {
            REPLY_CACHE.put(key, replyTarget);
        } else if (key == null || key.isEmpty()) {
            key = pkg + ":" + sbn.getId() + ":" + now;
        }
        boolean canReply = replyTarget != null && prefs.getBoolean(KEY_QUICK_REPLY, true);
        new Forward(pkg, resolveAppLabel(pkg), title, text, key, canReply, posted, now, started)
            .enqueue(getApplicationContext(), prefs);
    }

    private record Forward(String pkg, String app, String title, String text, String key,
                           boolean canReply, long posted, long at, long started) {
        void enqueue(Context context, SharedPreferences prefs) {
            String conversation = pkg + "\n" + title;
            DISPATCH.submit(conversation, () -> {
                JSONObject expected = LinkBackgroundClient.readConfig(context);
                JSONObject peers = expected == null ? null : expected.optJSONObject("peers");
                if (peers == null) return;
                for (java.util.Iterator<String> it = peers.keys(); it.hasNext();) {
                    String peer = it.next();
                    DISPATCH.submitTarget(conversation, peer, () -> send(context, prefs, expected, peer));
                }
            });
        }

        private void send(Context context, SharedPreferences prefs, JSONObject expected, String peer) {
            long request = -1;
            boolean stored = false;
            try {
                JSONObject cfg = LinkBackgroundClient.currentPeerConfig(context, expected, peer);
                if (cfg == null || !prefs.getBoolean(KEY_ENABLED, false) || !allowedPackages(prefs).contains(pkg)
                        || !isPermissionGranted(context)) return;
                JSONObject payload = new JSONObject().put("type", "notification").put("pkg", pkg)
                    .put("app", app).put("title", title).put("text", text).put("key", key)
                    .put("canReply", canReply && prefs.getBoolean(KEY_QUICK_REPLY, true)).put("at", at);
                JSONObject envelope = LinkBackgroundClient.sealPayload(context, cfg, peer, payload, 86_400_000L);
                request = SystemClock.elapsedRealtime();
                LinkBackgroundClient.sendEnvelope(cfg, envelope);
                stored = true;
            } catch (Exception ignored) { /* Never log payloads or retry an ambiguous send. */ }
            if (request >= 0 && prefs.getBoolean(KEY_ENABLED, false)) {
                latest = NotificationTiming.sample(posted, at, started, request, SystemClock.elapsedRealtime(), stored);
            }
        }
    }

    @Override
    public void onNotificationRemoved(StatusBarNotification sbn) {
        if (sbn != null && sbn.getKey() != null) REPLY_CACHE.remove(sbn.getKey());
    }

    static ReplyResult reply(Context context, String key, String text) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, MODE_PRIVATE);
        if (!prefs.getBoolean(KEY_QUICK_REPLY, true)) {
            return new ReplyResult(false, "手机端未开启通知快捷回复。");
        }
        if (key == null || key.isEmpty() || text == null || text.trim().isEmpty()) {
            return new ReplyResult(false, "回复内容或通知标识无效。");
        }
        ReplyTarget target = REPLY_CACHE.get(key);
        if (target == null) {
            return new ReplyResult(false, "手机上这条通知已关闭或暂不支持快捷回复。");
        }
        try {
            Intent intent = new Intent();
            Bundle results = new Bundle();
            results.putCharSequence(target.resultKey, text.trim());
            RemoteInput.addResultsToIntent(target.inputs, intent, results);
            target.intent.send(context, 0, intent);
            return new ReplyResult(true, "已通过手机通知栏发出回复。");
        } catch (PendingIntent.CanceledException canceled) {
            REPLY_CACHE.remove(key);
            return new ReplyResult(false, "通知回复入口已过期，请直接在手机上回复。");
        } catch (Exception error) {
            return new ReplyResult(false, "发送通知快捷回复失败，请直接在手机上操作。");
        }
    }

    private String resolveAppLabel(String pkg) {
        if ("com.tencent.mm".equals(pkg)) return "微信";
        if ("com.tencent.mobileqq".equals(pkg)) return "QQ";
        try {
            PackageManager pm = getPackageManager();
            ApplicationInfo info = pm.getApplicationInfo(pkg, 0);
            CharSequence label = pm.getApplicationLabel(info);
            String s = safeText(label, 60);
            return s.isEmpty() ? pkg : s;
        } catch (Exception ignored) {
            return pkg;
        }
    }

    private static ReplyTarget extractReplyTarget(Notification notification) {
        if (notification.actions == null) return null;
        for (Notification.Action action : notification.actions) {
            if (action == null || action.actionIntent == null) continue;
            RemoteInput[] inputs = action.getRemoteInputs();
            if (inputs == null || inputs.length == 0) continue;
            for (RemoteInput input : inputs) {
                if (input != null && input.getAllowFreeFormInput() && input.getResultKey() != null) {
                    return new ReplyTarget(action.actionIntent, inputs, input.getResultKey());
                }
            }
        }
        return null;
    }

    private static String safeText(CharSequence raw, int maxLen) {
        if (raw == null) return "";
        String s = raw.toString().replace('\0', ' ').trim();
        return s.length() > maxLen ? s.substring(0, maxLen) : s;
    }
}
