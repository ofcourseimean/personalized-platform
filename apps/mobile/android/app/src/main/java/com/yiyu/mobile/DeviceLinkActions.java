package com.yiyu.mobile;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;

final class DeviceLinkActions {
    private static final int PICK = 311, SAVE = 312, CHUNK = 256 * 1024;
    private static final long LIMIT = 64L * 1024 * 1024;
    private static final Map<String, String[]> APP_ALIASES = new LinkedHashMap<>();
    static {
        APP_ALIASES.put("com.tencent.mm", new String[]{"微信", "wechat", "weixin", "wx"});
        APP_ALIASES.put("com.tencent.mobileqq", new String[]{"qq", "手机qq", "腾讯qq"});
        APP_ALIASES.put("com.android.chrome", new String[]{"chrome", "浏览器"});
        APP_ALIASES.put("com.android.settings", new String[]{"设置", "系统设置", "settings"});
    }

    private final MainActivity activity;
    private final WebView web;
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private final ExecutorService runner = Executors.newCachedThreadPool();
    private ValueCallback<Uri[]> picker;
    private Stage stage;
    private volatile boolean closed;

    private static final class Stage {
        final String id, name;
        final File file;
        long size;
        boolean selecting;
        Stage(String id, String name, File file) { this.id = id; this.name = name; this.file = file; }
    }

    DeviceLinkActions(MainActivity activity, WebView web) {
        this.activity = activity;
        this.web = web;
        File[] old = activity.getCacheDir().listFiles((folder, name) -> name.startsWith("yiyu-link-"));
        if (old != null) for (File file : old) if (file.lastModified() < System.currentTimeMillis() - 86_400_000) file.delete();
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (!foreground() || picker != null || !localPage()) return false;
                picker = callback;
                try {
                    activity.startActivityForResult(params.createIntent().addCategory(Intent.CATEGORY_OPENABLE), PICK);
                } catch (RuntimeException error) { picker = null; callback.onReceiveValue(null); }
                return true;
            }
        });
    }

    private boolean localPage() { return "https://appassets.androidplatform.net/assets/web/index.html".equals(web.getUrl()); }
    private boolean foreground() { return !closed && MainActivity.foreground && activity.hasWindowFocus() && !activity.isFinishing(); }

    private void emit(String id, String status, String note) {
        if (closed) return;
        String detail = "{\"id\":" + JSONObject.quote(id) + ",\"status\":" + JSONObject.quote(status) + ",\"note\":" + JSONObject.quote(note) + "}";
        web.post(() -> { if (!closed && localPage()) web.evaluateJavascript("window.dispatchEvent(new CustomEvent('yiyu-device-link',{detail:" + detail + "}))", null); });
    }

    static PhoneTaskApps.App findApp(Context context, String rawTarget) {
        if (rawTarget == null || rawTarget.trim().isEmpty() || rawTarget.length() > 120) return null;
        String target = rawTarget.trim();
        String lower = target.toLowerCase(Locale.ROOT);
        List<PhoneTaskApps.App> all = PhoneTaskApps.available(context);
        List<PhoneTaskApps.App> exact = new ArrayList<>();
        for (PhoneTaskApps.App app : all) {
            if (app.label.equalsIgnoreCase(target) || app.owner().equalsIgnoreCase(target)) exact.add(app);
        }
        if (exact.size() == 1) return exact.get(0);

        for (Map.Entry<String, String[]> entry : APP_ALIASES.entrySet()) {
            for (String alias : entry.getValue()) {
                if (lower.equals(alias)) {
                    for (PhoneTaskApps.App app : all) if (app.owner().equals(entry.getKey())) return app;
                }
            }
        }
        List<PhoneTaskApps.App> partial = new ArrayList<>();
        for (PhoneTaskApps.App app : all) {
            if (app.label.toLowerCase(Locale.ROOT).contains(lower) || lower.contains(app.label.toLowerCase(Locale.ROOT))) {
                partial.add(app);
            }
        }
        return partial.size() == 1 ? partial.get(0) : null;
    }

    static List<PhoneTaskApps.App> matchTaskApps(Context context, String goal) {
        String lower = goal.toLowerCase(Locale.ROOT);
        List<PhoneTaskApps.App> all = PhoneTaskApps.available(context);
        List<PhoneTaskApps.App> matched = new ArrayList<>();
        for (PhoneTaskApps.App app : all) {
            if (app.label.length() >= 2 && (goal.contains(app.label) || lower.contains(app.label.toLowerCase(Locale.ROOT)))) {
                matched.add(app);
            }
        }
        for (Map.Entry<String, String[]> entry : APP_ALIASES.entrySet()) {
            boolean aliasHit = false;
            for (String alias : entry.getValue()) if (lower.contains(alias)) { aliasHit = true; break; }
            if (!aliasHit) continue;
            for (PhoneTaskApps.App app : all) {
                if (app.owner().equals(entry.getKey()) && !matched.contains(app)) matched.add(app);
            }
        }
        return matched.size() > 5 ? matched.subList(0, 5) : matched;
    }

    private static boolean openUrl(Context context, String target) {
        if (target == null || target.length() > 1600 || target.indexOf('\\') >= 0) return false;
        Uri uri = Uri.parse(target);
        String host = uri.getHost();
        if (!"https".equals(uri.getScheme()) || host == null || !host.contains(".") || uri.getUserInfo() != null) return false;
        for (String parameter : uri.getQueryParameterNames()) {
            if (parameter.toLowerCase(Locale.ROOT).matches(".*(token|secret|password|passwd|authorization|api_?key|session|cookie|signature|credential).*")) return false;
        }
        context.startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        return true;
    }

    static JSONObject executeRemoteTaskHeadless(Context context, String action, String goal, boolean confirmedBySender) {
        JSONObject out = new JSONObject();
        try {
            KeyguardManager km = context.getSystemService(KeyguardManager.class);
            if (km != null && km.isDeviceLocked()) {
                return out.put("phase", "failed").put("answer", "手机当前处于锁屏状态，请先解锁手机后再执行操作。");
            }
            if ("open_app".equals(action)) {
                PhoneTaskApps.App app = findApp(context, goal);
                boolean ok = app != null && PhoneTaskApps.open(context, app);
                return out.put("phase", ok ? "completed" : "failed")
                    .put("answer", ok ? "已在手机上打开「" + app.label + "」。" : "找不到唯一匹配的手机应用「" + goal + "」。");
            }
            if ("open_url".equals(action)) {
                boolean ok = openUrl(context, goal);
                return out.put("phase", ok ? "completed" : "failed")
                    .put("answer", ok ? "已在手机浏览器打开网址。" : "网址无效或仅支持 HTTPS 链接。");
            }
            if ("assist".equals(action)) {
                if (!BuildConfig.PRIVATE_PHONE_USE) {
                    return out.put("phase", "failed").put("answer", "当前安卓安装包为公开版，未启用手机代办自动化功能。");
                }
                if (!confirmedBySender) {
                    return out.put("phase", "failed").put("answer", "跨端手机代办需要在发起设备先确认后才能自动执行。");
                }
                String safeGoal = PhoneActionPolicy.outbound(goal == null ? "" : goal.trim(), 600);
                if (safeGoal.isEmpty()) {
                    return out.put("phase", "failed").put("answer", "代办目标为空。");
                }
                if (PhoneActionPolicy.privateField(safeGoal)) {
                    return out.put("phase", "failed").put("answer", "账号凭据、验证码或支付相关操作不会自动执行，请在本机手动完成。");
                }
                PhoneTaskService service = PhoneTaskService.get();
                if (service == null) {
                    return out.put("phase", "failed").put("answer", "手机尚未开启“一隅 · 手机代办”无障碍权限，无法自动执行软件操作。");
                }
                if (!SecretStore.exists(context, SecretStore.MODEL)) {
                    return out.put("phase", "failed").put("answer", "手机端尚未配置模型密钥，无法执行手机代办。");
                }
                List<PhoneTaskApps.App> apps = matchTaskApps(context, safeGoal);
                if (apps.isEmpty()) {
                    return out.put("phase", "waiting").put("answer", "未能从指令识别具体要打开的手机应用，请在指令中写明应用名称（例如微信或 QQ）。");
                }
                CountDownLatch done = new CountDownLatch(1);
                AtomicReference<String> finalPhase = new AtomicReference<>("waiting");
                AtomicReference<String> finalText = new AtomicReference<>("手机代办已触发，请在手机查看执行结果。");
                PhoneTaskStatus.Listener listener = status -> {
                    String p = status.optString("phase", "");
                    String t = status.optString("text", "");
                    if ("ended".equals(p) || "waiting".equals(p) || "paused".equals(p)) {
                        finalPhase.set("ended".equals(p) ? "completed" : "waiting");
                        if (!t.isEmpty()) finalText.set(t);
                        done.countDown();
                    }
                };
                PhoneTaskStatus.add(listener);
                AtomicReference<Boolean> started = new AtomicReference<>(false);
                CountDownLatch startLatch = new CountDownLatch(1);
                new Handler(Looper.getMainLooper()).post(() -> {
                    try {
                        started.set(service.start(context, safeGoal, apps, false));
                    } finally { startLatch.countDown(); }
                });
                startLatch.await(5, TimeUnit.SECONDS);
                if (!started.get()) {
                    PhoneTaskStatus.remove(listener);
                    return out.put("phase", "failed").put("answer", "手机端无法启动手机代办（可能已有任务进行中或屏幕未解锁）。");
                }
                try {
                    done.await(110, TimeUnit.SECONDS);
                } finally {
                    PhoneTaskStatus.remove(listener);
                }
                return out.put("phase", finalPhase.get()).put("answer", finalText.get());
            }
            return out.put("phase", "failed").put("answer", "手机端暂不支持该跨端操作：" + action);
        } catch (Exception error) {
            try { return out.put("phase", "failed").put("answer", "手机执行跨端任务失败。"); } catch (Exception ignored) { return out; }
        }
    }

    void run(String id, String action, String value) {
        run(id, action, value, true);
    }

    void run(String id, String action, String value, boolean confirmedBySender) {
        runner.execute(() -> {
            JSONObject res = executeRemoteTaskHeadless(activity, action, value, confirmedBySender);
            String p = res.optString("phase", "failed");
            String status = "completed".equals(p) ? "submitted" : "waiting".equals(p) ? "waiting" : "failed";
            emit(id, status, res.optString("answer", ""));
        });
    }

    String capabilities() { return BuildConfig.PRIVATE_PHONE_USE ? "assist" : ""; }

    String listLaunchableAppsJson() {
        JSONArray arr = new JSONArray();
        for (PhoneTaskApps.App app : PhoneTaskApps.available(activity)) {
            try { arr.put(new JSONObject().put("pkg", app.owner()).put("label", app.label)); } catch (Exception ignored) { }
        }
        return arr.toString();
    }

    private synchronized void dropStage(Stage current) {
        current.file.delete();
        if (current == stage) stage = null;
    }

    synchronized boolean stage(String id, String name, String encoded) {
        if (closed || id == null || !id.matches("[a-f0-9-]{36}") || name == null || name.trim().isEmpty() || name.length() > 160
            || !name.equals(new File(name).getName()) || name.contains("\\") || name.equals(".") || name.equals("..")
            || encoded == null || encoded.length() > 350_000) return false;
        try {
            if (stage == null) stage = new Stage(id, name, File.createTempFile("yiyu-link-" + UUID.randomUUID(), ".bin", activity.getCacheDir()));
            if (!stage.id.equals(id) || !stage.name.equals(name) || stage.selecting) return false;
            byte[] part = Base64.decode(encoded, Base64.NO_WRAP);
            if (part.length > CHUNK || stage.size + part.length > LIMIT) return false;
            try (FileOutputStream output = new FileOutputStream(stage.file, true)) { output.write(part); }
            stage.size += part.length;
            return true;
        } catch (Exception error) { if (stage != null) dropStage(stage); return false; }
    }

    synchronized void discard(String id) { if (stage != null && stage.id.equals(id) && !stage.selecting) dropStage(stage); }

    String autoSave(String id, String name, String mime) {
        final Stage current;
        synchronized (this) {
            if (stage == null || !stage.id.equals(id) || stage.selecting) {
                return "{\"ok\":false,\"error\":\"没有待落盘的临时文件。\"}";
            }
            current = stage;
            stage = null;
        }
        try (FileInputStream input = new FileInputStream(current.file)) {
            JSONObject saved = saveStreamToDownloads(activity, name != null && !name.isEmpty() ? name : current.name, mime, input);
            return saved.toString();
        } catch (Exception error) {
            return "{\"ok\":false,\"error\":\"自动保存到 Download/一隅 失败。\"}";
        } finally {
            current.file.delete();
        }
    }

    static JSONObject saveBytesToDownloads(Context context, String name, String mime, byte[] data) throws Exception {
        try (ByteArrayInputStream input = new ByteArrayInputStream(data)) {
            return saveStreamToDownloads(context, name, mime, input);
        }
    }

    private static JSONObject saveStreamToDownloads(Context context, String rawName, String rawMime, InputStream input) throws Exception {
        String name = new File(rawName).getName();
        String mime = (rawMime == null || rawMime.trim().isEmpty()) ? guessMime(name) : rawMime;
        if (Build.VERSION.SDK_INT >= 29) {
            ContentResolver resolver = context.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
            values.put(MediaStore.Downloads.MIME_TYPE, mime);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/一隅");
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new java.io.IOException("MediaStore insert failed");
            try (OutputStream out = resolver.openOutputStream(uri, "w")) {
                if (out == null) throw new java.io.IOException("openOutputStream null");
                copyStream(input, out);
            } catch (Exception error) {
                resolver.delete(uri, null, null);
                throw error;
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(uri, done, null, null);
            String label = "Download/一隅/" + name;
            return new JSONObject().put("ok", true).put("uri", uri.toString()).put("label", label);
        }
        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "一隅");
        if (!dir.exists() && !dir.mkdirs()) dir = new File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "一隅");
        dir.mkdirs();
        File target = uniqueLegacyFile(dir, name);
        try (FileOutputStream out = new FileOutputStream(target)) { copyStream(input, out); }
        return new JSONObject().put("ok", true).put("uri", Uri.fromFile(target).toString()).put("label", "Download/一隅/" + target.getName());
    }

    private static File uniqueLegacyFile(File dir, String name) {
        File candidate = new File(dir, name);
        if (!candidate.exists()) return candidate;
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; i < 1000; i++) {
            File next = new File(dir, stem + "(" + i + ")" + ext);
            if (!next.exists()) return next;
        }
        return new File(dir, UUID.randomUUID() + ext);
    }

    private static void copyStream(InputStream in, OutputStream out) throws java.io.IOException {
        byte[] buf = new byte[64 * 1024];
        int n;
        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
        out.flush();
    }

    private static String guessMime(String name) {
        int dot = name.lastIndexOf('.');
        if (dot > 0) {
            String ext = name.substring(dot + 1).toLowerCase(Locale.ROOT);
            String guessed = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
            if (guessed != null && !guessed.isEmpty()) return guessed;
        }
        return "application/octet-stream";
    }

    boolean openSaved(String target) {
        if (target == null || target.trim().isEmpty()) return false;
        try {
            Uri uri = Uri.parse(target);
            if (!"content".equals(uri.getScheme())) return false;
            String mime = activity.getContentResolver().getType(uri);
            Intent view = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, mime == null || mime.isEmpty() ? "*/*" : mime)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.startActivity(Intent.createChooser(view, "打开已保存文件"));
            return true;
        } catch (RuntimeException error) {
            return false;
        }
    }

    void save(String id) {
        activity.runOnUiThread(() -> {
            synchronized (this) {
                if (stage == null || !stage.id.equals(id) || stage.selecting || !foreground() || !localPage()) {
                    emit(id, "failed", "请在一隅前台选择保存位置。");
                    return;
                }
                stage.selecting = true;
                try {
                    Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("application/octet-stream").putExtra(Intent.EXTRA_TITLE, stage.name);
                    activity.startActivityForResult(save, SAVE);
                } catch (RuntimeException error) { dropStage(stage); emit(id, "failed", "系统文件选择器不可用。"); }
            }
        });
    }

    boolean result(int request, int result, Intent data) {
        if (request == PICK) {
            if (picker != null) {
                ValueCallback<Uri[]> callback = picker; picker = null;
                callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            }
            return true;
        }
        if (request != SAVE) return false;
        final Stage current;
        synchronized (this) { current = stage; }
        if (current == null) return true;
        if (result != Activity.RESULT_OK || data == null || data.getData() == null) {
            dropStage(current); emit(current.id, "failed", "未选择保存位置。"); return true;
        }
        Uri uri = data.getData();
        writer.execute(() -> {
            try (FileInputStream input = new FileInputStream(current.file); OutputStream output = activity.getContentResolver().openOutputStream(uri, "w")) {
                if (output == null) throw new java.io.IOException();
                copyStream(input, output);
            } catch (Exception error) {
                emit(current.id, "failed", "系统未能完整保存文件，请重试。");
                return;
            } finally { dropStage(current); }
            emit(current.id, "completed", "文件已保存。");
        });
        return true;
    }

    synchronized void close() {
        closed = true;
        if (picker != null) { picker.onReceiveValue(null); picker = null; }
        if (stage != null && !stage.selecting) dropStage(stage);
        writer.shutdown();
        runner.shutdown();
    }
}
